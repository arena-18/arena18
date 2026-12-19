import { describe, expect, it } from "vitest";
import { aggregateBars } from "@/lib/market/aggregate";
import { barsAt } from "@/lib/market/replay";
import type { Bar } from "@/lib/market/types";
import { et } from "./helpers";

// A replay's forming daily candle opens at the 18:00 open (13 Dec 2026: a backtest's daily panel candle opened at the
// minute of midnight UTC, 20:00 New York in summer, so it sat apart from the chart's D.O. line)

/** One minute a price from 18:00 on 14 Sep 2026 (New York) to `hours` later, each minute's open one point up */
function minutesFrom(hours: number): Bar[] {
  const start = et(14, 18);
  return Array.from({ length: hours * 60 }, (_, i) => ({ time: start + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1 }));
}

describe("a replay's forming daily candle", () => {
  it("opens at the 18:00 minute, not the minute its label falls on", () => {
    const minutes = minutesFrom(4);
    const at = et(14, 22, 8);
    const day = barsAt(aggregateBars(minutes, "1D"), "1D", at, minutes);
    const forming = day[day.length - 1];
    expect(forming.open).toBe(100);
    expect(forming.low).toBe(99);
    // The same as the whole day built from the minutes up to then
    const upTo = minutes.filter((m) => m.time < at - 59);
    expect(forming.open).toBe(aggregateBars(upTo, "1D").at(-1)!.open);
  });

  it("does the same for a week, from its Sunday 18:00", () => {
    // 13 Sep 2026 is a Sunday: the week opens at its 18:00
    const start = et(13, 18);
    const minutes: Bar[] = Array.from({ length: 300 }, (_, i) => ({ time: start + i * 60, open: 200 + i, high: 201 + i, low: 199 + i, close: 200 + i, volume: 1 }));
    const week = barsAt(aggregateBars(minutes, "1W"), "1W", et(13, 22, 0), minutes);
    expect(week.at(-1)!.open).toBe(200);
  });
});
