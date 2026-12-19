import { beforeEach, describe, expect, it } from "vitest";
import { ictSetupBuilderIndicator, isbRun } from "@/lib/indicators/ictSetupBuilder";
import { resetIncrementalCache } from "@/lib/indicators/incremental";
import type { Params } from "@/lib/indicators/types";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { context, et, flatBars } from "./helpers";

const NQ = getSymbol("NQ");
const params = (more: Params = {}): Params => ({ ...ictSetupBuilderIndicator.defaults, ...more });
const T0 = et(1, 10);
const at = (i: number) => T0 + i * 60;
type Ohlc = [number, number, number, number];

/** Flat 1m bars 99.5-100.5 closing 100 from 10:00, with chosen bars given as [open, high, low, close] */
function bars1m(count: number, changes: Record<number, Ohlc> = {}): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const c = changes[i];
    out.push(c ? { time: at(i), open: c[0], high: c[1], low: c[2], close: c[3], volume: 100 } : { time: at(i), open: 100, high: 100.5, low: 99.5, close: 100, volume: 100 });
  }
  return out;
}

const run = (bars: Bar[], more: Params = {}) => isbRun(bars, 0, "1m", NQ, params(more));

/** A bullish gap at bars 30-32, closed through by bar 33: a bearish IFVG */
const ifvg: Record<number, Ohlc> = {
  31: [100.5, 103, 100.4, 103],
  32: [103, 103.5, 101.5, 102],
  33: [102, 102, 99.8, 100],
};

beforeEach(() => resetIncrementalCache());

describe("ICT Setup Builder: IFVG", () => {
  // The bars also make a bearish FVG rejection at bar 35, left out here
  const run = (bars: Bar[], more: Params = {}) => isbRun(bars, 0, "1m", NQ, params({ mRej: "Off", ...more }));

  it("turns a gap closed through within 5 bars into a zone the other way, a setup skipped with no liquidity to aim at", () => {
    const S = run(bars1m(40, ifvg));
    expect(S.zns).toHaveLength(1);
    expect(S.zns[0]).toMatchObject({ mdl: 0, d: -1, top: 101.5, bot: 100.5, b0: 30, b1: 33, setup: true });
    expect(S.nSetup).toBe(1);
    expect(S.xs.map((x) => x.why)).toEqual(["no liquidity to target"]);
    expect(S.pls).toHaveLength(0);
  });

  it("with a fixed R:R, plans it at market: the stop 2 ticks past the swing, the target at 2R, sized to $500", () => {
    const S = run(bars1m(40, ifvg), { aTp: "Fixed R:R" });
    expect(S.pls).toHaveLength(1);
    // Swing: the highest high from the gap's first candle, 103.5; risk 4 points, $80 a contract on NQ
    expect(S.pls[0]).toMatchObject({ d: -1, mdl: 0, en: 100, sl: 104, tp: 92, tpNm: "2R", n: 6, rUsd: 480, st: 1 });
    expect(S.alerts.map((a) => a.text)).toEqual(["Short IFVG NQ entry 100.00 market stop 104.00 tp 92.00 2R size 6"]);
  });

  it("scores the plan when price reaches the target", () => {
    const S = run(bars1m(45, { ...ifvg, 40: [100, 100, 91, 91.5] }), { aTp: "Fixed R:R" });
    expect(S.pls[0]).toMatchObject({ st: 2, res: 2, endB: 40 });
  });

  it("is held to its session: outside London no setup is made and nothing is drawn", () => {
    const S = run(bars1m(40, ifvg), { fSess: "London" });
    expect(S.zns).toHaveLength(0);
    expect(S.nSetup).toBe(0);
    expect(S.xs).toHaveLength(0);
    expect(run(bars1m(40, ifvg), { fSess: "NY AM" }).nSetup).toBe(1);
  });

  it("Off finds none", () => {
    expect(run(bars1m(40, ifvg), { mIfvg: "Off" }).zns).toHaveLength(0);
  });
});

describe("ICT Setup Builder: breaker block", () => {
  // A swing low (10), the up-close run to a swing high (11-13), a lower low (16), then a close above the high (18)
  const brk: Record<number, Ohlc> = {
    10: [100, 100.5, 95, 96],
    11: [96, 99, 96, 98.5],
    12: [98.5, 103, 98, 102.5],
    13: [102.5, 106, 102, 105.5],
    14: [105.5, 105.8, 100, 100.5],
    15: [100.5, 101, 94, 94.5],
    16: [94.5, 97, 93, 96.5],
    17: [96.5, 104, 96, 103.5],
    18: [103.5, 108, 103, 107],
  };

  it("zones the up-close run that built the high, its swing the lower low", () => {
    const S = run(bars1m(20, brk), { aTp: "Fixed R:R" });
    const z = S.zns.find((q) => q.mdl === 1);
    expect(z).toMatchObject({ d: 1, top: 106, bot: 96, b0: 11, b1: 18, setup: true });
    expect(S.pls.find((p) => p.mdl === 1)).toMatchObject({ d: 1, en: 107, sl: 92.5 });
  });

  it("Unicorn needs a 2 point gap overlapping it", () => {
    expect(run(bars1m(20, brk), { mBrk: "Unicorn" }).zns.find((q) => q.mdl === 1)).toBeUndefined();
  });
});

describe("ICT Setup Builder: FVG rejection", () => {
  const rej: Record<number, Ohlc> = {
    41: [100.5, 104, 100.4, 104],
    42: [104, 105, 102, 104.5],
    43: [104.5, 104.6, 101.5, 103],
  };

  it("paints the candle that rejected the gap and zones it", () => {
    const bars = bars1m(46, rej);
    const S = run(bars);
    expect(S.paint).toEqual([bars[43].time]);
    expect(S.zns.find((z) => z.mdl === 5)).toMatchObject({ d: 1, top: 102, bot: 100.5, b0: 40, setup: true });
    const out = ictSetupBuilderIndicator.compute({ ...context(bars, "NQ", "1m"), now: bars[45].time + 3600 }, params());
    expect(out.candleColors).toEqual([{ time: bars[43].time, body: "#4FC3F7", border: "#4FC3F7", wick: "#4FC3F7" }]);
  });
});

describe("ICT Setup Builder: CISD", () => {
  it("On: a close back above the open of the first down candle after an up one", () => {
    const S = run(bars1m(30, { 10: [100, 101, 99.9, 101], 11: [101, 101.2, 99, 99.5], 12: [99.5, 99.6, 98, 98.5], 13: [98.5, 101.5, 98.4, 101.4] }), { mCisd: "On" });
    expect(S.zns.find((z) => z.mdl === 2)).toMatchObject({ d: 1, top: 101, bot: 98, b0: 11, b1: 13 });
  });

  it("is off by default", () => {
    const S = run(bars1m(30, { 10: [100, 101, 99.9, 101], 11: [101, 101.2, 99, 99.5], 12: [99.5, 99.6, 98, 98.5], 13: [98.5, 101.5, 98.4, 101.4] }));
    expect(S.zns.find((z) => z.mdl === 2)).toBeUndefined();
  });
});

describe("ICT Setup Builder: liquidity", () => {
  it("adds the previous day's high and low at the new day, and marks one taken", () => {
    const bars = flatBars([1, 2], 100, { "1 10:00": { high: 101 }, "1 11:00": { low: 99 }, "2 13:00": { high: 102 } }).filter((b) => b.time < et(2, 18));
    const S = isbRun(bars, 0, "5m", NQ, params());
    const pdh = S.lqs.find((q) => q.nm === "PDH")!;
    const pdl = S.lqs.find((q) => q.nm === "PDL")!;
    expect(pdh).toMatchObject({ p: 101, d: 1, kind: 0, taken: true });
    expect(bars[pdh.takenB].time).toBe(et(2, 13));
    expect(pdl).toMatchObject({ p: 99, d: -1, taken: false });
    // The day's line starts at the 18:00 open
    expect(bars[pdl.x0].time).toBe(et(1, 18));
  });

  it("keeps Asia's high and low once the session ends", () => {
    const bars = flatBars([1, 2], 100, { "1 21:00": { high: 100.75 }, "1 23:00": { low: 99.25 } });
    const S = isbRun(bars, 0, "5m", NQ, params({ lDay: false, lWeek: false }));
    // The first Asia, on flat bars, is taken at once; the next is the one kept
    expect(S.lqs.findLast((q) => q.nm === "Asia H")).toMatchObject({ p: 100.75, d: 1, kind: 1, taken: false });
    expect(S.lqs.findLast((q) => q.nm === "Asia L")).toMatchObject({ p: 99.25, d: -1, kind: 1, taken: false });
  });
});

describe("ICT Setup Builder: the chart", () => {
  it("lists the models in use and the nearest levels on its dashboard", () => {
    const bars = bars1m(40, ifvg);
    const out = ictSetupBuilderIndicator.compute({ ...context(bars, "NQ", "1m"), now: bars[39].time + 3600 }, params({ mRej: "Off" }));
    const rows = out.tables![0].rows;
    expect(rows[0][0].text).toBe("ISB");
    expect(rows[0][1].text).toBe("liquidity tp · 5R max");
    expect(rows.find((r) => r[0].text === "Models")![1].text).toBe("IFVG S · BRKR · SB A+ · MSS disp");
    expect(rows.find((r) => r[0].text === "Plans")![1].text).toBe("0 live · 1 setups · 0 skipped");
    expect(rows.find((r) => r[0].text === "⚠")![1].text).toBe("no target either side");
    expect(out.tables![0].position).toBe("top-right");
    expect(ictSetupBuilderIndicator.compute({ ...context(bars, "NQ", "1m"), now: bars[39].time + 3600 }, params({ aDashPos: "Top left" })).tables![0].position).toBe("top-left");
  });

  it("draws plans only when asked", () => {
    const bars = bars1m(40, ifvg);
    const ctx = { ...context(bars, "NQ", "1m"), now: bars[39].time + 3600 };
    const plain = ictSetupBuilderIndicator.compute(ctx, params({ aTp: "Fixed R:R" }));
    const shown = ictSetupBuilderIndicator.compute(ctx, params({ aTp: "Fixed R:R", aPlans: true }));
    const texts = (o: typeof plain) => (o.drawings ?? []).flatMap((d) => (d.kind === "label" ? [d.text] : []));
    expect(texts(plain)).toContain("-IFVG");
    expect(texts(plain).some((t) => t.startsWith("▼ IFVG"))).toBe(false);
    expect(texts(shown)).toContain("▼ IFVG · 6 ct");
  });

  it("steps new bars on top of what it kept, the same as working them out whole", () => {
    const bars = bars1m(45, { ...ifvg, 40: [100, 100, 91, 91.5] });
    const key = "test";
    for (let n = 20; n <= bars.length; n++) isbRun(bars.slice(0, n), 0, "1m", NQ, params({ aTp: "Fixed R:R" }), false, key);
    const kept = isbRun(bars, 0, "1m", NQ, params({ aTp: "Fixed R:R" }), false, key);
    expect(kept).toEqual(run(bars, { aTp: "Fixed R:R" }));
  });
});
