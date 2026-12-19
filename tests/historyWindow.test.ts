import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archiveMinutes } from "@/server/barArchive";
import { historyWindow, sessionDays } from "@/server/history/window";
import { sessionPreset, sessionsFrom, sessionOn } from "@/lib/practice/sessions";
import type { Bar } from "@/lib/market/types";

// Older history for practice from the kept minutes: windows of any timeframe
// around an old moment, and the sessions the minutes cover

let dir: string;
let before: string | undefined;
beforeAll(() => {
  before = process.env.SINKTRADES_DATA_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sinktrades-window-"));
  process.env.SINKTRADES_DATA_DIR = dir;
});
afterAll(() => {
  process.env.SINKTRADES_DATA_DIR = before;
  fs.rmSync(dir, { recursive: true, force: true });
});

const DAY = 86_400;
/** Every minute from `from` to `to`, rising a point a minute */
const minutes = (from: number, to: number, start = 100): Bar[] =>
  Array.from({ length: (to - from) / 60 }, (_, i) => ({ time: from + i * 60, open: start + i, high: start + i + 0.5, low: start + i - 0.5, close: start + i + 0.25, volume: 1 }));

describe("an older history window", () => {
  // Thursday 30 May 2024 (EDT), 06:00 to 13:00 New York, then Friday the same
  const thu = Date.UTC(2024, 4, 30, 10) / 1000;
  const fri = Date.UTC(2024, 4, 31, 10) / 1000;
  beforeAll(() => {
    archiveMinutes("MES", [...minutes(thu, thu + 7 * 3600), ...minutes(fri, fri + 7 * 3600, 1000)]);
  });

  it("builds the timeframe from the minutes, the app's own way, ending before `end`", () => {
    const bars = historyWindow("MES", "5m", thu + 3600, 3);
    expect(bars.map((b) => b.time)).toEqual([thu + 3600 - 900, thu + 3600 - 600, thu + 3600 - 300]);
    // Five minutes in each: open of the first, close of the last, the extremes
    expect(bars[0]).toMatchObject({ open: 145, high: 149.5, low: 144.5, close: 149.25, volume: 5 });
  });

  it("gives every minute between two moments", () => {
    const bars = historyWindow("MES", "1m", fri + 120, 0, fri);
    expect(bars.map((b) => b.close)).toEqual([1000.25, 1001.25]);
  });

  it("lists the sessions the minutes cover, across a month's edge", () => {
    const days = sessionDays("MES", Date.UTC(2026, 9, 1) / 1000);
    // 06:00-13:00 covers New York's morning (08:00-12:00) on both days, nothing else
    expect(days["ny-am"]).toEqual(["2024-05-30", "2024-05-31"]);
    expect(days["ny-pm"]).toEqual([]);
  });
});

describe("the sessions practice deals from", () => {
  it("joins those in the minutes loaded with the kept ones' dates, oldest first, once each", () => {
    const am = sessionPreset("ny-am");
    const loaded = [sessionOn(Date.UTC(2026, 8, 29) / 1000 / DAY, am)!];
    const all = sessionsFrom(["2024-05-30", "2026-09-29", "2026-10-02"], am, loaded, Date.UTC(2026, 9, 1) / 1000);
    // 2 Oct 2026 has not finished yet
    expect(all.map((s) => s.date)).toEqual(["2024-05-30", "2026-09-29"]);
    expect(all[1]).toBe(loaded[0]);
  });
});
