import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archiveMinutes, fillMinutes, readMinutes } from "@/server/barArchive";
import { continuousSymbol, importPlans, monthsOf, parseBars } from "@/server/history/databento";
import type { Bar } from "@/lib/market/types";

// Older minute history from Databento: its CSV read as bars, asked for month
// by month, only for the days before what is kept, never over ProjectX's

let dir: string;
let before: string | undefined;
beforeAll(() => {
  before = process.env.SINKTRADES_DATA_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sinktrades-databento-"));
  process.env.SINKTRADES_DATA_DIR = dir;
});
afterAll(() => {
  process.env.SINKTRADES_DATA_DIR = before;
  fs.rmSync(dir, { recursive: true, force: true });
});

const DAY = 86_400;

describe("Databento's 1-minute bars", () => {
  it("reads its CSV (prices written out, times in nanoseconds at the minute's start)", () => {
    const csv = [
      "ts_event,rtype,publisher_id,instrument_id,open,high,low,close,volume",
      "1717200000000000000,33,1,42005347,18601.250000000,18603.000000000,18600.500000000,18602.750000000,212",
      "1717200060000000000,33,1,42005347,18602.750000000,18604.000000000,18601.000000000,18603.500000000,98",
      "",
    ].join("\n");
    expect(parseBars(csv)).toEqual([
      { time: 1717200000, open: 18601.25, high: 18603, low: 18600.5, close: 18602.75, volume: 212 },
      { time: 1717200060, open: 18602.75, high: 18604, low: 18601, close: 18603.5, volume: 98 },
    ]);
    expect(() => parseBars("ts_event,price\n1,2")).toThrow();
  });

  it("asks for the front month by volume", () => {
    expect(continuousSymbol("MNQ")).toBe("MNQ.v.0");
  });

  it("asks month by month", () => {
    const start = Date.UTC(2026, 0, 15) / 1000;
    const end = Date.UTC(2026, 2, 10) / 1000;
    expect(monthsOf(start, end)).toEqual([
      [start, Date.UTC(2026, 1, 1) / 1000],
      [Date.UTC(2026, 1, 1) / 1000, Date.UTC(2026, 2, 1) / 1000],
      [Date.UTC(2026, 2, 1) / 1000, end],
    ]);
  });

  it("plans only the days before what is kept, or before ProjectX's 60 days", () => {
    const now = Date.UTC(2026, 9, 1, 15) / 1000;
    const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    archiveMinutes("MES", [bar(Date.UTC(2026, 6, 24, 13) / 1000)]);
    const [mes, nq] = importPlans(["MES", "NQ"], 2, now);
    expect(mes).toEqual({ symbol: "MES", start: Math.floor((now - 2 * 365.25 * DAY) / DAY) * DAY, end: Date.UTC(2026, 6, 24) / 1000 });
    expect(nq.end).toBe(Math.floor((now - 59 * DAY) / DAY) * DAY);
  });

  it("takes up a stopped import where it left off, buying nothing twice", () => {
    const now = Date.UTC(2026, 9, 1, 15) / 1000;
    const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    // ProjectX's run from 2 Aug 2026; an import got from Oct 2025 to the end of Feb 2026 and stopped
    archiveMinutes("NQ", [bar(Date.UTC(2026, 7, 2, 22) / 1000), bar(Date.UTC(2026, 8, 30, 13) / 1000)]);
    for (let m = 9; m < 14; m++) archiveMinutes("NQ", [bar(Date.UTC(2025, m, 3, 14) / 1000)]);
    expect(importPlans(["NQ"], 1, now)).toEqual([{ symbol: "NQ", start: Date.UTC(2026, 2, 1) / 1000, end: Date.UTC(2026, 7, 2) / 1000 }]);
  });

  it("fills only minutes not kept, so ProjectX's stay", () => {
    const t = Date.UTC(2025, 4, 5, 13, 30) / 1000;
    archiveMinutes("MNQ", [{ time: t, open: 10, high: 11, low: 9, close: 10.5, volume: 5 }]);
    const added = fillMinutes("MNQ", [
      { time: t, open: 99, high: 99, low: 99, close: 99, volume: 1 },
      { time: t + 60, open: 10.5, high: 12, low: 10, close: 11, volume: 7 },
    ]);
    expect(added).toBe(1);
    expect(readMinutes("MNQ", t, t + 120).map((b) => b.close)).toEqual([10.5, 11]);
  });
});
