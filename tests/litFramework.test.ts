import { beforeEach, describe, expect, it } from "vitest";
import { resetIncrementalCache } from "@/lib/indicators/incremental";
import { chartFits, litFrameworkIndicator, litRun, priorPeriods } from "@/lib/indicators/litFramework";
import type { BoxDrawing, LabelDrawing, Params } from "@/lib/indicators/types";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { context, et } from "./helpers";

// LIT Framework (24 Nov 2026), ported from arleay's Pine: a level swept, the 3m structure broken back, the order block

const params = (more: Params = {}): Params => ({ ...litFrameworkIndicator.defaults, ...more });
const MNQ = getSymbol("MNQ");

/**
 * 1m bars from Tue 1 Sep 18:00 (trade date Wed 2 Sep) to `end` on Thu 3 Sep, flat at 100 (99.5-100.5) but for a 95 low
 * on Wed at 10:00 (yesterday's low on Thursday) and the bars in `changes`, keyed by minute time
 */
function morning(end: number, changes: Record<number, Partial<Bar>> = {}, skip: number[] = []): Bar[] {
  const bars: Bar[] = [];
  for (let t = et(1, 18); t <= end; t += 60) {
    // The 17:00-18:00 halt
    if (t >= et(2, 17) && t < et(2, 18)) continue;
    if (skip.includes(t)) continue;
    const bar: Bar = { time: t, open: 100, high: 100.5, low: 99.5, close: 100, volume: 100 };
    if (t === et(2, 10)) bar.low = 95;
    bars.push({ ...bar, ...changes[t] });
  }
  return bars;
}

/** Thursday 09:30: a red candle sweeping yesterday's 95 low to 94, then a rally through the 3m swing high */
const sweep = {
  [et(3, 9, 30)]: { open: 100, high: 100.2, low: 94, close: 94.5 },
  [et(3, 9, 31)]: { open: 94.5, high: 99, low: 94.4, close: 99 },
  [et(3, 9, 32)]: { open: 99, high: 101.5, low: 98.9, close: 101.4 },
};
const after = (from: number, to: number, bar: Partial<Bar>) => {
  const out: Record<number, Partial<Bar>> = {};
  for (let t = from; t <= to; t += 60) out[t] = bar;
  return out;
};
const above = after(et(3, 9, 33), et(3, 9, 45), { open: 101, high: 101.5, low: 100.8, close: 101 });

beforeEach(() => resetIncrementalCache());

describe("LIT Framework: the chart it runs on", () => {
  it("wants a minutes chart the structure and liquidity timeframes are whole multiples of", () => {
    expect(chartFits("1m", params())).toBe(true);
    expect(chartFits("3m", params())).toBe(true);
    expect(chartFits("5m", params())).toBe(false);
    expect(chartFits("5m", params({ structTf: "5" }))).toBe(true);
    expect(chartFits("2m", params())).toBe(false);
    expect(chartFits("1D", params())).toBe(false);
  });

  it("says so in its panel and draws nothing on one it does not fit", () => {
    const out = litFrameworkIndicator.compute(context(morning(et(3, 9, 45)), "MNQ", "5m"), params());
    expect(out.drawings).toEqual([]);
    expect(out.tables![0].rows.map((r) => r.map((c) => c.text))).toEqual([
      ["LIT AMD", "Use a standard 1m chart"],
      ["Credit", "free · @arleaynt"],
    ]);
  });
});

describe("LIT Framework: candles and levels", () => {
  it("builds 3m candles from the chart's minutes, dropping one with a minute missing", () => {
    const S = litRun(morning(et(3, 9, 0), {}, [et(3, 8, 31)]), 0, "1m", MNQ, params());
    const times = S.a3.at;
    expect(times[times.length - 1]).toBe(et(3, 8, 57));
    expect(times.every((t) => t % 180 === 0)).toBe(true);
    expect(times).not.toContain(et(3, 8, 30));
    expect(times).toContain(et(3, 8, 27));
    expect(times).toContain(et(3, 8, 33));
  });

  it("reads the previous trade day from the 18:00 open", () => {
    const bars = morning(et(3, 9, 0));
    const P = priorPeriods(bars, 0, bars.length);
    expect(P.days.map((d) => [d.high, d.low, d.time])).toEqual([
      [100.5, 95, et(1, 18)],
      [100.5, 99.5, et(2, 18)],
    ]);
  });

  it("adds yesterday's high and low as levels at the open", () => {
    const S = litRun(morning(et(3, 9, 0)), 0, "1m", MNQ, params());
    const pd = S.pools.filter((p) => p.kind === "PD");
    expect(pd.map((p) => [p.dir, p.p, p.t])).toEqual([
      [1, 100.5, et(2, 18)],
      [-1, 95, et(2, 18)],
    ]);
    expect(litRun(morning(et(3, 9, 0)), 0, "1m", MNQ, params({ pd: false })).pools.some((p) => p.kind === "PD")).toBe(false);
  });
});

describe("LIT Framework: a sweep, the break back and the order block", () => {
  it("arms a sweep of yesterday's low, waiting for the break", () => {
    const S = litRun(morning(et(3, 9, 30), sweep), 0, "1m", MNQ, params());
    const s = S.setups.find((x) => x.kind === "PD")!;
    expect(s).toMatchObject({ dir: 1, state: 0, lvl: 95, armT: et(3, 9, 30), ext: 94, run: 100.5 });
    // The internal swings it also took had no order block or gap behind them
    expect(S.X.blocked).toBe("NO ZONE");
  });

  it("confirms on the 3m close through the swing and takes the 1m order block at the low", () => {
    const S = litRun(morning(et(3, 9, 45), { ...sweep, ...above }), 0, "1m", MNQ, params());
    const s = S.setups.find((x) => x.kind === "PD" && x.dir === 1)!;
    expect(s).toMatchObject({ state: 1, confT: et(3, 9, 32), poiTf: 1, poiTop: 100.2, poiBot: 94, poiT: et(3, 9, 30), live: true });
    expect(S.X.broken).toBe(1);
    // The rally went past the range's far side, so the low it leaves is weak at once
    expect(S.prots).toHaveLength(1);
    expect(S.prots[0]).toMatchObject({ dir: 1, p: 94, t: et(3, 9, 30), state: 1 });
  });

  it("closes the block when its 50% is tapped", () => {
    const tap = { [et(3, 9, 40)]: { open: 101, high: 101.2, low: 97, close: 98 } };
    const S = litRun(morning(et(3, 9, 45), { ...sweep, ...above, ...tap }), 0, "1m", MNQ, params());
    const s = S.setups.find((x) => x.kind === "PD" && x.dir === 1)!;
    expect(s).toMatchObject({ state: 4, why: "TAPPED 50%", tapped: true, endT: et(3, 9, 40), live: false });
  });

  it("gives up on a sweep with no break in time", () => {
    const low = after(et(3, 9, 31), et(3, 11, 40), { open: 95, high: 95.5, low: 94.5, close: 95 });
    const S = litRun(morning(et(3, 11, 30), { [et(3, 9, 30)]: sweep[et(3, 9, 30)], ...low }), 0, "1m", MNQ, params());
    const s = S.setups.find((x) => x.kind === "PD" && x.dir === 1)!;
    expect(s).toMatchObject({ state: 3, why: "NO BREAK" });
  });

  it("draws the block, its 50% and the sweep, and fills the panel", () => {
    const bars = morning(et(3, 9, 45), { ...sweep, ...above });
    const out = litFrameworkIndicator.compute(context(bars, "MNQ", "1m"), params());
    const box = out.drawings!.find((d): d is BoxDrawing => d.kind === "box")!;
    const at930 = bars.findIndex((b) => b.time === et(3, 9, 30));
    expect(box).toMatchObject({ x1: at930, x2: bars.length, top: 100.2, bottom: 94 });
    const texts = out.drawings!.filter((d): d is LabelDrawing => d.kind === "label").map((l) => l.text);
    // The weak low's label and the block's 50% sit within 40 ticks at the same place, so they read as one
    expect(texts).toContain("WEAK L · POI 1m 50%");
    expect(texts).toContain("M · IDM");
    expect(texts.some((t) => t.includes("D · RBOS"))).toBe(true);
    const rows = Object.fromEntries(out.tables![0].rows.map((r) => [r[0].text, r[1].text]));
    expect(rows["LIT AMD"]).toBe("Concepts");
    expect(rows["Low side"]).toBe("RBOS · POI 1m 50% 97.10");
    expect(rows["Structure"]).toBe("30m unset · 3m RBOS");
  });

  it("merges labels at one place into one, and leaves them out with Chart labels off", () => {
    const bars = morning(et(3, 9, 45), { ...sweep, ...above });
    const labels = (p: Params) => litFrameworkIndicator.compute(context(bars, "MNQ", "1m"), params(p)).drawings!.filter((d) => d.kind === "label") as LabelDrawing[];
    expect(labels({}).some((l) => l.text.includes(" · "))).toBe(true);
    expect(labels({ labels: false })).toHaveLength(0);
  });
});
