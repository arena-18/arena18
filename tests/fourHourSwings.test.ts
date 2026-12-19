import { describe, expect, it } from "vitest";
import { fourHourDrawings, relevantSwingsIndicator } from "@/lib/indicators/relevantSwings";
import type { LabelDrawing, LineDrawing } from "@/lib/indicators/types";
import { fourHourCandles, fourHourSwings, FOUR_HOURS } from "@/lib/levels/fourHourSwings";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { context } from "./helpers";

// 4H candles from Sunday 18:00 New York (22:00 UTC, 6 Dec 2026), each `range` tall about its middle
const OPEN = Date.UTC(2026, 11, 6, 23) / 1000;
const candle = (i: number, mid: number, range = 20): Bar => ({ time: OPEN + i * FOUR_HOURS, open: mid - 2, high: mid + range / 2, low: mid - range / 2, close: mid + 2, volume: 1 });
// A rise to a peak at candle 20 (high 1,310), a fall to a trough at candle 40 (low 970), then a climb back to the middle
const mids = Array.from({ length: 60 }, (_, i) => (i <= 20 ? 1000 + i * 15 : i <= 40 ? 1300 - (i - 20) * 16 : 980 + (i - 40) * 7));
const closed = mids.map((mid, i) => candle(i, mid));

describe("the 4H relevant swings", () => {
  it("are the peak and the trough still standing, each with its candle's time", () => {
    const swings = fourHourSwings(closed, null);
    expect(swings.find((s) => s.side === 1)).toEqual({ side: 1, price: 1310, time: closed[20].time });
    expect(swings.find((s) => s.side === -1)).toEqual({ side: -1, price: 970, time: closed[40].time });
  });

  it("lose one the forming candle trades through", () => {
    const through = { ...candle(60, 1300), high: 1311 };
    expect(fourHourSwings(closed, through).some((s) => s.price === 1310)).toBe(false);
    expect(fourHourSwings(closed, candle(60, 1140)).some((s) => s.price === 1310)).toBe(true);
  });

  it("read nothing from a handful of candles", () => {
    expect(fourHourSwings(closed.slice(0, 6), null)).toEqual([]);
  });
});

describe("the 4H candles a chart can know", () => {
  const hours: Bar[] = closed.slice(-3).flatMap((c, k) => Array.from({ length: 4 }, (_, h) => ({ ...c, time: c.time + h * 3600, volume: 1 + k })));

  it("are the chart's own on a 4H chart, the last one forming", () => {
    const { closed: was, forming } = fourHourCandles(closed, FOUR_HOURS, undefined, false);
    expect(was).toHaveLength(59);
    expect(forming).toBe(closed[59]);
  });

  it("are built from a shorter chart's bars, with the held ones before them and the cut first one from the held", () => {
    const { closed: was, forming } = fourHourCandles(hours, 3600, closed, false);
    expect(was.map((b) => b.time)).toEqual(closed.slice(0, 59).map((b) => b.time));
    expect(forming?.time).toBe(closed[59].time);
    // With nothing held, only what the chart's bars build
    expect(fourHourCandles(hours, 3600, undefined, false).closed).toHaveLength(2);
  });

  it("are the held ones alone on a chart that does not fit a 4H whole, the newest left out in a replay", () => {
    const odd = hours.map((b, i) => ({ ...b, time: hours[0].time + i * 7 * 60 }));
    expect(fourHourCandles(odd, 7 * 60, closed, false).forming).toBe(closed[59]);
    const replay = fourHourCandles(odd, 7 * 60, closed, true);
    expect(replay.forming).toBeNull();
    expect(replay.closed).toHaveLength(59);
  });
});

describe("the 4H relevant swings on the chart", () => {
  const NQ = getSymbol("NQ");
  const palette = context([], "NQ", "1h").palette;
  // An hourly chart of the last 30 candles' hours
  const bars: Bar[] = closed.slice(30).flatMap((c) => Array.from({ length: 4 }, (_, h) => ({ ...c, time: c.time + h * 3600 })));
  const swings = fourHourSwings(closed, null);
  const draw = (daily: number[], params = relevantSwingsIndicator.defaults) => fourHourDrawings(bars, swings, daily, 3600, params, palette, NQ);

  it("draws each from its candle, thin and lighter, named 4H RH or 4H RL, with no price on the scale", () => {
    const out = draw([]);
    const low = out.find((d): d is LineDrawing => d.kind === "line" && d.y1 === 970)!;
    // The trough is candle 40: the chart's 11th 4H candle, its first hour bar
    expect(low).toMatchObject({ x1: 40, x2: bars.length + 1, color: "#c084fc", width: 1, dash: [6, 4] });
    expect(low.axisTag).toBeUndefined();
    expect(out.find((d): d is LabelDrawing => d.kind === "label" && d.y === 970)?.text).toBe("4H RL");
    // The peak is older than the chart's bars: from the left edge
    expect(out.find((d): d is LineDrawing => d.kind === "line" && d.y1 === 1310)?.x1).toBe(0);
    expect(out.find((d): d is LabelDrawing => d.kind === "label" && d.y === 1310)?.text).toBe("4H RH");
  });

  it("leaves a swing at a daily relevant swing's price to the daily line", () => {
    const out = draw([970]);
    expect(out.some((d) => d.kind === "line" && d.y1 === 970)).toBe(false);
    expect(out.some((d) => d.kind === "line" && d.y1 === 1310)).toBe(true);
  });

  it("puts the price on the scale when asked", () => {
    const out = draw([], { ...relevantSwingsIndicator.defaults, fourAxis: true });
    expect(out.find((d): d is LineDrawing => d.kind === "line" && d.y1 === 970)?.axisTag).toBe(true);
  });
});

describe("an indicator added before the 4H settings existed", () => {
  it("draws the 4H lines in their default look", () => {
    const bars: Bar[] = closed.flatMap((c) => Array.from({ length: 4 }, (_, h) => ({ ...c, time: c.time + h * 3600 })));
    const daily: Bar[] = Array.from({ length: 12 }, (_, i) => ({ time: OPEN - (12 - i) * 86_400, open: 1100, high: 1500 + i, low: 900 - i, close: 1100, volume: 1 }));
    const { fourColor: _c, fourWidth: _w, fourDash: _d, fourAxis: _a, fourH: _f, lookback: _l, ...old } = relevantSwingsIndicator.defaults;
    const out = relevantSwingsIndicator.compute({ ...context(bars, "NQ", "1h"), also: { "1D": daily } }, old);
    const four = (out.drawings ?? []).find((d): d is LineDrawing => d.kind === "line" && d.y1 === 970);
    expect(four).toMatchObject({ color: "#c084fc", width: 1, dash: [6, 4] });
  });
});
