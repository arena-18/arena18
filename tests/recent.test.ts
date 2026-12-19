import { describe, expect, it } from "vitest";
import { barsFromTime, recentStart, shiftDrawings } from "@/lib/indicators/recent";
import { tradeDay } from "@/lib/market/time";
import type { Bar } from "@/lib/market/types";

// Entry models worked out on the newest bars only: a start that moves once a trading day, drawings moved back

/** 1m bars every minute from a Monday 18:00 New York (22:00 UTC in summer) for `days` days */
const minutes = (days: number): Bar[] => {
  const open = Date.UTC(2026, 9, 18, 22) / 1000;
  return Array.from({ length: days * 1440 }, (_, i) => ({ time: open + i * 60, open: 1, high: 2, low: 0, close: 1, volume: 1 }));
};

describe("where an indicator on the newest bars starts", () => {
  const bars = minutes(5);

  it("is the first bar of the trading day holding the bar `least` from the end", () => {
    const start = recentStart(bars, 3000);
    expect(tradeDay(bars[start].time)).toBe(tradeDay(bars[bars.length - 3000].time));
    expect(tradeDay(bars[start - 1].time)).toBeLessThan(tradeDay(bars[start].time));
  });

  it("holds still as bars come in, until that bar is in the next day", () => {
    const start = recentStart(bars, 3000);
    expect(recentStart([...bars, ...minutes(6).slice(bars.length, bars.length + 30)], 3000)).toBe(start);
  });

  it("is the first bar when there are no more than that", () => {
    expect(recentStart(bars, bars.length + 10)).toBe(0);
  });

  it("finds another market's bars from a time", () => {
    expect(barsFromTime(bars, bars[100].time)[0]).toBe(bars[100]);
    expect(barsFromTime(bars, 0)).toBe(bars);
  });
});

describe("drawings on a window of bars", () => {
  it("move to the whole chart's bar indexes, leaving the originals alone", () => {
    const line = { kind: "line" as const, x1: 2, x2: 5, y1: 1, y2: 1, color: "red" };
    const label = { kind: "label" as const, x: 3, y: 1, text: "IFVG", color: "red" };
    expect(shiftDrawings([line, label], 100)).toEqual([
      { ...line, x1: 102, x2: 105 },
      { ...label, x: 103 },
    ]);
    expect(line.x1).toBe(2);
  });
});
