import { describe, expect, it } from "vitest";
import { pairedSmts, swingReach, swingSmts } from "@/lib/smt/swingSmt";
import type { Bar } from "@/lib/market/types";

// Swing SMTs on the chart's own timeframe: two swing highs (lows) on this market, the compared markets' on the same
// candles, one past its earlier swing and another short of it

const bar = (i: number, high: number, low = high - 4): Bar => ({ time: 1_000_000 + i * 300, open: low + 1, high, low, close: high - 1, volume: 1 });
const series = (highs: number[]) => highs.map((h, i) => bar(i, h));

describe("swing SMTs", () => {
  // Two swing highs at 3 and 14: this market's second is lower, the compared one's higher
  const own = series([100, 102, 104, 110, 105, 103, 101, 100, 102, 103, 101, 100, 104, 106, 109, 105, 100, 98, 97]);
  const pair = series([200, 202, 204, 210, 205, 203, 201, 200, 202, 203, 201, 200, 206, 210, 214, 208, 200, 198, 197]);

  it("finds the SMT between two swing highs an hour apart, this market holding and the other taking it", () => {
    const found = swingSmts(own, [{ name: "NQ", bars: pair }], "MES");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ dir: -1, a: 3, b: 14, aPrice: 110, bPrice: 109, ownTook: false, voided: false });
    expect(found[0].held.map((m) => m.name)).toEqual(["MES"]);
    expect(found[0].took).toEqual([{ name: "NQ", from: 210, to: 214 }]);
  });

  it("finds none when every market takes the earlier swing, or none has a compared market", () => {
    const together = series([200, 202, 204, 210, 205, 203, 201, 200, 202, 203, 201, 200, 206, 208, 209, 205, 200, 198, 197]);
    expect(swingSmts(own, [{ name: "NQ", bars: together }], "MES").filter((s) => s.dir === -1)).toEqual([]);
    expect(swingSmts(own, [], "MES")).toEqual([]);
  });

  it("does not join swings a higher high stands between", () => {
    const blocked = own.map((b, i) => (i === 9 ? { ...b, high: 115 } : b));
    expect(swingSmts(blocked, [{ name: "NQ", bars: pair }], "MES").some((s) => s.a === 3 && s.b === 14)).toBe(false);
  });

  it("reads an inverse market upside down, and voids the SMT once price runs past both swings", () => {
    const inverse = pair.map((b) => ({ ...b, high: -b.low, low: -b.high, open: -b.open, close: -b.close }));
    expect(swingSmts(own, [{ name: "DX", bars: inverse, inverse: true }], "MES")[0]).toMatchObject({ a: 3, b: 14, ownTook: false });
    const run = [...own, bar(19, 112)];
    expect(swingSmts(run, [{ name: "NQ", bars: [...pair, bar(19, 216)] }], "MES").find((s) => s.b === 14)?.voided).toBe(true);
  });

  it("reaches by time: 3 hours back and 10 minutes either side, never under 36 bars and one bar", () => {
    expect(swingReach(60)).toEqual({ lookback: 180, slack: 10 });
    expect(swingReach(180)).toEqual({ lookback: 60, slack: 3 });
    expect(swingReach(300)).toEqual({ lookback: 36, slack: 2 });
    expect(swingReach(900)).toEqual({ lookback: 36, slack: 1 });
    expect(swingReach(3600)).toEqual({ lookback: 36, slack: 1 });
  });

  // 25 Nov 2026, NQ 1m: an 08:30 high, a lower high 90 minutes later; YM past its 08:30 high only six minutes after NQ's
  it("finds a 1m SMT 90 bars apart whose compared market takes its high minutes after this market's", () => {
    const n = 110;
    const own: Bar[] = [];
    const pair: Bar[] = [];
    for (let i = 0; i < n; i++) {
      const t = (h: number) => ({ time: 2_000_000 + i * 60, open: h - 2, high: h, low: h - 4, close: h - 1, volume: 1 });
      // This market: 110 at 5, lower high 109 at 95, nothing near either in between or after
      own.push(t(i === 5 ? 110 : i === 95 ? 109 : i === 94 || i === 96 ? 104 : 100));
      // YM: 210 at 5, 205 at 95, its higher high 214 six bars later
      pair.push(t(i === 5 ? 210 : i === 95 ? 205 : i === 101 ? 214 : 200));
    }
    const at1m = swingReach(60);
    expect(swingSmts(own, [{ name: "YM", bars: pair }], "NQ").filter((s) => s.dir === -1)).toEqual([]);
    const found = swingSmts(own, [{ name: "YM", bars: pair }], "NQ", 0, at1m.lookback, undefined, at1m.slack).filter((s) => s.dir === -1);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ a: 5, b: 95, aPrice: 110, bPrice: 109, ownTook: false });
    expect(found[0].took).toEqual([{ name: "YM", from: 210, to: 214 }]);
  });
});

describe("pairedSmts: a clean chart's SMTs", () => {
  // Highs only matter here; lows sit well under them
  const bar = (time: number, high: number, low = high - 10): Bar => ({ time, open: low + 2, high, low, close: low + 3, volume: 1 });
  const series = (highs: number[], t0 = 1_000_000) => highs.map((h, i) => bar(t0 + i * 180, h));

  it("pairs a lower high with the last swing it failed to take, named by the markets that took theirs", () => {
    // This market: swing 100 at 1, lower swings at 3 and 5 (each a three-candle fractal), then 98 at 7: under 100
    const own = series([90, 100, 91, 95, 92, 97, 93, 98, 94, 95]);
    // The other made a higher high at 7
    const other = series([90, 100, 91, 95, 92, 97, 93, 103, 94, 95]);
    const found = pairedSmts(own, [{ name: "NQ", bars: other }], "YM", 0, 50, 1, 0);
    const highs = found.filter((s) => s.dir === -1);
    expect(highs).toHaveLength(1);
    expect(highs[0]).toMatchObject({ a: 1, b: 7, aPrice: 100, bPrice: 98, ownTook: false, voided: false });
    expect(highs[0].took.map((m) => m.name)).toEqual(["NQ"]);
  });

  it("keeps only the newest failure against one earlier swing", () => {
    const own = series([90, 100, 91, 97, 92, 98, 93, 94]);
    const other = series([90, 100, 91, 101, 92, 102, 93, 94]);
    const highs = pairedSmts(own, [{ name: "NQ", bars: other }], "YM", 0, 50, 1, 0).filter((s) => s.dir === -1);
    expect(highs.map((s) => [s.a, s.b])).toEqual([[1, 5]]);
  });

  it("counts no swing at a tie, as TradingView's pivots", () => {
    const own = series([90, 100, 91, 97, 97, 92, 93]);
    const other = series([90, 100, 91, 103, 103, 92, 93]);
    expect(pairedSmts(own, [{ name: "NQ", bars: other }], "YM", 0, 50, 1, 0).filter((s) => s.dir === -1)).toEqual([]);
  });

  it("marks one run once price goes past the earlier swing", () => {
    const own = series([90, 100, 91, 98, 92, 101, 95]);
    const other = series([90, 100, 91, 103, 92, 101, 95]);
    const [smt] = pairedSmts(own, [{ name: "NQ", bars: other }], "YM", 0, 50, 1, 0).filter((s) => s.dir === -1);
    expect(smt).toMatchObject({ a: 1, b: 3, voided: true });
  });
});
