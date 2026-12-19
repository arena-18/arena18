import { describe, expect, it } from "vitest";
import {
  atrIndicator,
  bollingerIndicator,
  macdIndicator,
  openingRangeIndicator,
  prevDayIndicator,
  rsiIndicator,
  sessionLevelsIndicator,
  volumeIndicator,
} from "@/lib/indicators/standard";
import { rsi } from "@/lib/indicators/ta";
import type { LineDrawing } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context, et, flatBars } from "./helpers";

const run = (closesIn: number[]): Bar[] =>
  closesIn.map((c, i) => ({
    time: et(1, 10, i),
    open: i ? closesIn[i - 1] : c,
    high: Math.max(c, i ? closesIn[i - 1] : c) + 1,
    low: Math.min(c, i ? closesIn[i - 1] : c) - 1,
    close: c,
    volume: 10 + i,
  }));

describe("standard indicators", () => {
  it("works RSI out Wilder's way: all gains 100, all losses 0, a known series as TradingView gives it", () => {
    expect(rsi([1, 2, 3, 4, 5, 6], 3).slice(3)).toEqual([100, 100, 100]);
    expect(rsi([6, 5, 4, 3, 2, 1], 3).slice(3)).toEqual([0, 0, 0]);
    // Gains 1, 1, losses 2: averages 2/3 and 2/3, so 50
    expect(rsi([10, 11, 12, 10], 3)[3]).toBeCloseTo(50, 10);
    // Then a loss of 1: up (2/3 * 2 + 0) / 3 = 4/9, down (2/3 * 2 + 1) / 3 = 7/9
    expect(rsi([10, 11, 12, 10, 9], 3)[4]).toBeCloseTo(100 - 100 / (1 + 4 / 7), 10);
  });

  it("draws RSI, MACD, ATR and volume in a pane of their own, the others over the price", () => {
    expect([rsiIndicator, macdIndicator, atrIndicator, volumeIndicator].every((d) => d.pane === "own")).toBe(true);
    expect([bollingerIndicator, prevDayIndicator, openingRangeIndicator, sessionLevelsIndicator].every((d) => d.pane === undefined)).toBe(true);
    const out = rsiIndicator.compute(context(run([1, 2, 3, 2, 3, 4, 5, 4, 3, 4, 5, 6, 7, 6, 5, 6, 7])), rsiIndicator.defaults);
    expect(out.guides?.map((g) => g.price)).toEqual([70, 50, 30]);
  });

  it("colours volume by the candle and MACD's histogram in its four shades", () => {
    const bars = run([10, 11, 10]);
    const vol = volumeIndicator.compute(context(bars), volumeIndicator.defaults).lines!;
    expect(vol[0].style).toBe("histogram");
    expect(vol[0].values).toEqual([10, 11, 12]);
    expect(vol[0].colors![1]).not.toBe(vol[0].colors![2]);
    const closesIn = Array.from({ length: 60 }, (_, i) => 100 + 10 * Math.sin(i / 5));
    const hist = macdIndicator.compute(context(run(closesIn)), macdIndicator.defaults).lines!.find((l) => l.id === "hist")!;
    const shades = new Set(hist.colors!.filter(Boolean));
    expect(shades.size).toBe(4);
    expect(hist.values.slice(0, 33).every((v) => v === null)).toBe(true);
    expect(hist.values[33]).not.toBeNull();
  });

  it("puts Bollinger Bands the standard deviations either side of their average", () => {
    const lines = bollingerIndicator.compute(context(run([1, 2, 3, 4, 5])), { ...bollingerIndicator.defaults, length: 5, mult: 2 }).lines!;
    const [basis, upper, lower] = lines.map((l) => l.values[4]);
    expect(basis).toBe(3);
    expect(upper).toBeCloseTo(3 + 2 * Math.sqrt(2), 10);
    expect(lower).toBeCloseTo(3 - 2 * Math.sqrt(2), 10);
  });

  it("carries yesterday's high and low across today, the day starting at 18:00", () => {
    const bars = flatBars([1, 2], 100, { "1 11:00": { high: 130 }, "1 12:00": { low: 80 }, "1 19:00": { high: 140 } });
    const [high, low] = prevDayIndicator.compute(context(bars), prevDayIndicator.defaults).lines!;
    const at = (h: number, m = 0) => bars.findIndex((b) => b.time === et(2, h, m));
    // 2 Sep 10:00 is in the trading day that opened at 18:00 on the 1st: its previous day holds the 1st's 11:00 high
    expect(high.values[at(10)]).toBe(130);
    expect(low.values[at(10)]).toBe(80);
    // The 1st's 19:00 candle opened the 2nd's trading day, so it is today's, not yesterday's
    expect(high.values[at(10)]).not.toBe(140);
  });

  it("holds the opening range's high and low from its end to the session's", () => {
    const bars = flatBars([1], 100, { "1 09:30": { high: 105 }, "1 09:40": { low: 96 }, "1 09:50": { high: 120 } });
    const [high, low] = openingRangeIndicator.compute(context(bars), { ...openingRangeIndicator.defaults, minutes: 15 }).lines!;
    const at = (h: number, m: number) => bars.findIndex((b) => b.time === et(1, h, m));
    expect(high.values[at(9, 40)]).toBeNull();
    expect(high.values[at(9, 45)]).toBe(105);
    expect(low.values[at(9, 45)]).toBe(96);
    expect(high.values[at(15, 55)]).toBe(105);
    expect(high.values[at(16, 0)]).toBeNull();
    // A 1h chart has no candle inside a 15 minute range
    expect(openingRangeIndicator.compute(context(bars, "MNQ", "1h"), openingRangeIndicator.defaults)).toEqual({});
  });

  it("draws each session's high and low until price trades through it", () => {
    const bars = flatBars([1], 100, { "1 02:30": { high: 110 }, "1 03:00": { low: 95 }, "1 10:00": { high: 111 } });
    const lines = (sessionLevelsIndicator.compute(context(bars), { ...sessionLevelsIndicator.defaults, asia: false, ny: false }).drawings ?? []) as LineDrawing[];
    const high = lines.find((l) => l.label === "London H")!;
    const low = lines.find((l) => l.label === "London L")!;
    expect(high.y1).toBe(110);
    expect(high.x2).toBe(bars.findIndex((b) => b.time === et(1, 10, 0)));
    expect(low.y1).toBe(95);
    expect(low.x2).toBe(bars.length - 1);
    expect(low.labelAt).toBe("after");
  });
});
