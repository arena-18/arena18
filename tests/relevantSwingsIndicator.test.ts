import { describe, expect, it } from "vitest";
import { drawReachedAt } from "@/lib/drawings/geometry";
import { dailyCandles, relevantSwingsIndicator } from "@/lib/indicators/relevantSwings";
import type { LabelDrawing, LineDrawing } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { before, NQ_DAYS } from "./amTradesWeek";
import { context } from "./helpers";

// The relevant swings on the chart, in the look the trader set in the private app this edition came from (purple, 2px, dashed, prices on the
// scale; the one engaged today amber), and the draw on liquidity tool's "reached"

const DAY = 86_400;
/** NQ's daily candles before Wednesday 14 Oct 2026, as the market's own daily bars (stamped at midnight UTC of the date) */
const daily: Bar[] = before(NQ_DAYS, "10-14").map((d) => ({ time: d.day * DAY, open: d.open, high: d.high, low: d.low, close: d.close, volume: 1 }));
/** 5m bars from Tuesday's 18:00 open (22:00 UTC) to Wednesday 09:00, drifting from 30,750 down through Tuesday's low, 30,591.25 */
const OPEN = Date.UTC(2026, 9, 13, 22) / 1000;
const today: Bar[] = Array.from({ length: 180 }, (_, i) => {
  const mid = 30750 - (190 * i) / 179;
  return { time: OPEN + i * 300, open: mid + 1, high: mid + 5, low: mid - 5, close: mid - 1, volume: 1 };
});

describe("the relevant swings indicator", () => {
  const out = relevantSwingsIndicator.compute({ ...context(today, "NQ", "5m"), also: { "1D": daily } }, relevantSwingsIndicator.defaults);
  const lines = (out.drawings ?? []).filter((d): d is LineDrawing => d.kind === "line");
  const labels = (out.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label");

  it("draws each standing swing purple, 2px, dashed, with its price on the scale", () => {
    expect(lines.find((l) => l.y1 === 30356.75)).toMatchObject({ color: "#9333ea", width: 2, dash: [6, 4], axisTag: true, x2: today.length + 1 });
    expect(labels.find((l) => l.y === 30356.75)?.text).toBe("RL");
  });

  it("draws the one today traded through amber, watching for its read", () => {
    expect(lines.find((l) => l.y1 === 30591.25)).toMatchObject({ color: "#f59e0b", width: 2, axisTag: true });
    expect(labels.find((l) => l.y === 30591.25)?.text).toBe("RL · watching");
  });

  it("draws each standing swing's body, the 1H's, from the market's 15m candles of its day", () => {
    // 28 Sep's low, 30,356.75: its hour 09:00-10:00 as four 15m candles, the body's bottom at 30,380
    const nine = Date.UTC(2026, 8, 28, 13) / 1000;
    const quarters: Bar[] = [
      [30420, 30425, 30390, 30395],
      [30395, 30400, 30370, 30375],
      [30375, 30378, 30356.75, 30370],
      [30370, 30392, 30365, 30380],
    ].map(([open, high, low, close], i) => ({ time: nine + i * 900, open, high, low, close, volume: 1 }));
    const withBodies = relevantSwingsIndicator.compute({ ...context(today, "NQ", "5m"), also: { "1D": daily, "15m": quarters } }, relevantSwingsIndicator.defaults);
    const body = (withBodies.drawings ?? []).find((d): d is LineDrawing => d.kind === "line" && d.y1 === 30380);
    expect(body).toMatchObject({ dash: [3, 3], width: 1 });
    expect((withBodies.drawings ?? []).find((d): d is LabelDrawing => d.kind === "label" && d.y === 30380)?.text).toBe("1H body");
    // Asked for the daily candles and the 15m, and the daily alone with the bodies off
    expect(relevantSwingsIndicator.alsoReads?.("5m", { ...relevantSwingsIndicator.defaults, fourH: false })).toEqual(["1D", "15m"]);
    expect(relevantSwingsIndicator.alsoReads?.("15m", { ...relevantSwingsIndicator.defaults, body: false, fourH: false })).toEqual(["1D"]);
    // …and the 4H candles where the 4H swings show: charts of 4H or less, the chart's own on a 4H chart
    expect(relevantSwingsIndicator.alsoReads?.("5m", relevantSwingsIndicator.defaults)).toEqual(["1D", "15m", "4h"]);
    expect(relevantSwingsIndicator.alsoReads?.("4h", relevantSwingsIndicator.defaults)).toEqual(["1D", "15m"]);
    expect(relevantSwingsIndicator.alsoReads?.("1D", relevantSwingsIndicator.defaults)).toEqual(["15m"]);
  });

  it("reads nothing on a weekly chart", () => {
    expect(relevantSwingsIndicator.compute({ ...context(today, "NQ", "1W"), also: { "1D": daily } }, relevantSwingsIndicator.defaults)).toEqual({});
  });
});

describe("the daily candles it reads", () => {
  it("are the market's own where it has them, the chart's otherwise, with today's from the chart since 18:00", () => {
    const { days, today: now } = dailyCandles(today, daily.slice(-3), false);
    expect(days.map((d) => d.day).slice(-3)).toEqual(
      before(NQ_DAYS, "10-14")
        .slice(-3)
        .map((d) => d.day),
    );
    expect(now).toMatchObject({ high: 30755, low: 30555 });
    // Without the market's, the chart's first day (cut short) is left out
    expect(dailyCandles(today, [], false).days).toEqual([]);
  });
});

describe("a draw on liquidity", () => {
  const bars: Bar[] = [100, 101, 102, 104, 103].map((h, i) => ({ time: 1000 + i * 60, open: h - 1, high: h, low: h - 2, close: h - 1, volume: 1 }));
  const line = { price: 103.5, from: { time: 1000, price: 103.5 }, draw: true };

  it("is reached by the first candle after the one it was marked on to trade to it", () => {
    expect(drawReachedAt(bars, line)).toBe(1180);
    expect(drawReachedAt(bars, { ...line, price: 110 })).toBeNull();
    // Below the marked candle's close, a low reaching it
    expect(drawReachedAt(bars, { ...line, from: { time: 1180, price: 101.5 }, price: 101.5 })).toBe(1240);
  });

  it("is not a draw unless marked one", () => {
    expect(drawReachedAt(bars, { ...line, draw: false })).toBeNull();
    expect(drawReachedAt(bars, { price: 103.5, draw: true })).toBeNull();
  });
});
