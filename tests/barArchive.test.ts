import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archiveMinutes, archiveSpan, readMinutes } from "@/server/barArchive";
import type { Bar } from "@/lib/market/types";

let dir: string;
let before: string | undefined;
beforeAll(() => {
  before = process.env.SINKTRADES_DATA_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sinktrades-bars-"));
  process.env.SINKTRADES_DATA_DIR = dir;
});
afterAll(() => {
  // Back to the tests' own folder (vitest.config.mts), never the real one
  process.env.SINKTRADES_DATA_DIR = before;
  fs.rmSync(dir, { recursive: true, force: true });
});

// 30 Sep 2026 23:58 UTC, so the minutes run into October
const START = Date.UTC(2026, 8, 30, 23, 58) / 1000;
const bar = (i: number, close = 100 + i): Bar => ({ time: START + i * 60, open: close, high: close + 1, low: close - 1, close, volume: 10 + i });

describe("the bar archive", () => {
  it("keeps minutes by month, reads them back in order, and counts only what is new", () => {
    expect(archiveMinutes("MNQ", [bar(0), bar(1), bar(2), bar(3)])).toBe(4);
    expect(fs.readdirSync(path.join(dir, "bars", "MNQ")).sort()).toEqual(["2026-09.json.gz", "2026-10.json.gz"]);
    // The same minutes again change nothing; a minute read again with a new close is kept
    expect(archiveMinutes("MNQ", [bar(0), bar(1)])).toBe(0);
    expect(archiveMinutes("MNQ", [bar(3, 999), bar(4)])).toBe(2);
    const back = readMinutes("MNQ", START, START + 10 * 60);
    expect(back.map((b) => b.time - START)).toEqual([0, 60, 120, 180, 240]);
    expect(back[3].close).toBe(999);
    // Only the window asked for
    expect(readMinutes("MNQ", START + 60, START + 180).map((b) => b.time - START)).toEqual([60, 120]);
    expect(archiveSpan("MNQ")).toEqual({ first: START, last: START + 240 });
    expect(archiveSpan("ES")).toBeNull();
    expect(readMinutes("ES", START, START + 600)).toEqual([]);
  });
});
