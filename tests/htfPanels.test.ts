import { describe, expect, it } from "vitest";
import { c123Of, featureFlags } from "@/lib/htf/flags";
import { buildPanel, candlesOf, openGaps, pairsOf, panelTimeframes, type PanelCandle } from "@/lib/htf/panels";
import type { Bar } from "@/lib/market/types";

const H = 3600;
const T0 = 1_764_600_000 - (1_764_600_000 % (4 * H));
const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: T0 + i * 4 * H, open: o, high: h, low: l, close: c, volume: 1 });
const candle = (o: number, h: number, l: number, c: number, closed = true): PanelCandle => ({ o, h, l, c, ot: 0, closed });

describe("higher-timeframe panels", () => {
  it("shows only the chosen timeframes longer than the chart's, shortest first", () => {
    expect(panelTimeframes(["1D", "15m", "4h", "30m"], "15m")).toEqual(["30m", "4h", "1D"]);
    expect(panelTimeframes(["15m", "30m"], "1h")).toEqual([]);
  });

  it("reads the index triad, the Dow with the Russell, crude with its products", () => {
    expect(pairsOf("MNQ")).toEqual(["MES", "MYM"]);
    expect(pairsOf("MYM")).toContain("M2K");
    expect(pairsOf("RB")).toEqual(["CL", "HO"]);
    expect(pairsOf("ZN")).toEqual([]);
  });

  it("marks an SMT where one market takes the low the other holds, and a PSP when they also close opposite ways", () => {
    const a = [
      { o: 10, h: 12, l: 9, c: 11, ot: 1 },
      { o: 11, h: 11.5, l: 8, c: 11.2, ot: 2 },
    ];
    const b = [
      { o: 20, h: 22, l: 19, c: 21, ot: 1 },
      { o: 21, h: 21.5, l: 19.5, c: 20.5, ot: 2 },
    ];
    const [first, second] = featureFlags(a, [b]);
    expect(first).toEqual({ smtBull: false, smtBear: false, pspBull: false, pspBear: false });
    expect(second.smtBull).toBe(true);
    expect(second.pspBull).toBe(true);
    expect(second.smtBear).toBe(false);
  });

  it("finds open gaps, shrinks them as price trades in, and drops them once traded through", () => {
    const up = [candle(10, 11, 9, 10.5), candle(10.5, 14, 10.5, 13.8), candle(13.8, 15, 12, 14.5)];
    expect(openGaps(up)).toEqual([{ from: 1, top: 12, bottom: 11, bull: true }]);
    expect(openGaps([...up, candle(14.5, 15, 11.5, 14)])).toEqual([{ from: 1, top: 11.5, bottom: 11, bull: true }]);
    expect(openGaps([...up, candle(14.5, 15, 10.8, 14)])).toEqual([]);
    // A gap left by a candle still forming does not count yet
    expect(openGaps([up[0], up[1], { ...up[2], closed: false }])).toEqual([]);
  });

  it("builds a panel's last candles, the last closed candle's 50% and the forming candle's open", () => {
    const bars = [bar(0, 100, 110, 95, 105), bar(1, 105, 120, 104, 118), bar(2, 118, 119, 112, 114)];
    const now = T0 + 2 * 4 * H + 60;
    const panel = buildPanel("4h", bars, [], now, 2)!;
    expect(panel.candles.map((c) => c.o)).toEqual([105, 118]);
    expect(panel.candles[1].closed).toBe(false);
    expect(panel.mid).toEqual({ from: 0, price: 112 });
    expect(panel.open).toEqual({ from: 1, price: 118 });
    expect(candlesOf(bars, "4h", 3, T0 + 3 * 4 * H).every((c) => c.closed)).toBe(true);
  });
});

describe("C1-C3", () => {
  const c = (o: number, h: number, l: number, cl: number, closed = true) => ({ o, h, l, c: cl, ot: 0, closed });

  it("labels C2 sweeping C1's low and closing back inside, then C3 taking C2's high", () => {
    const seq = c123Of([c(10, 12, 9, 11), c(11, 11.5, 8, 10.5), c(10.5, 13, 10, 12.5), c(12.5, 13.2, 12, 13, false)]);
    expect(seq).toEqual({ c1: 0, bull: true, c3: true, state: "live" });
  });

  it("drops a sequence once a candle closes back below the swept low or trades under C2's low", () => {
    expect(c123Of([c(10, 12, 9, 11), c(11, 11.5, 8, 10.5), c(10.5, 11, 8.5, 8.8)])).toBeNull();
    // Trading under C2's low ends it; closing back above, that candle is C2 of a newer sequence
    expect(c123Of([c(10, 12, 9, 11), c(11, 11.5, 8, 10.5), c(10.5, 11, 7.9, 10)])).toMatchObject({ c1: 1, bull: true });
    expect(c123Of([c(10, 12, 9, 11), c(11, 11.5, 8, 10.5), c(10.5, 11, 7.9, 7.95)])).toBeNull();
  });

  it("is not a sweep when C2 closes beyond C1's level, and fades then plays out as candles pass", () => {
    expect(c123Of([c(10, 12, 9, 11), c(11, 11.5, 8, 8.5)])).toBeNull();
    const base = [c(10, 12, 9, 11), c(11, 11.5, 8, 10.5)];
    const later = (n: number) => Array.from({ length: n }, () => c(10.6, 11.4, 10.1, 10.8));
    expect(c123Of([...base, ...later(1)])!.state).toBe("live");
    expect(c123Of([...base, ...later(2)])!.state).toBe("fading");
    expect(c123Of([...base, ...later(3)])!.state).toBe("played");
  });

  it("labels a bearish sequence where C2 sweeps C1's high", () => {
    expect(c123Of([c(10, 12, 9, 11), c(11, 12.5, 10, 11.2)])).toMatchObject({ c1: 0, bull: false, c3: false });
  });
});
