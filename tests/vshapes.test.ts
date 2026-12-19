import { beforeEach, describe, expect, it } from "vitest";
import { resetIncrementalCache } from "@/lib/indicators/incremental";
import type { Params } from "@/lib/indicators/types";
import { lookbackStart, pairOf, vshapesIndicator, vshapesRun } from "@/lib/indicators/vshapes";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { et } from "./helpers";

const NQ = getSymbol("NQ");
const params = (more: Params = {}): Params => ({ ...vshapesIndicator.defaults, ...more });
const T0 = et(1, 9);
const at = (i: number) => T0 + i * 60;
type Ohlc = [number, number, number, number];

/** Flat 1m bars 19,999.5-20,000.5 closing 20,000 from 09:00 New York, with chosen bars given as [open, high, low, close] */
function bars1m(count: number, changes: Record<number, Ohlc> = {}, base = 20000): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const c = changes[i];
    out.push(c ? { time: at(i), open: c[0], high: c[1], low: c[2], close: c[3], volume: 100 } : { time: at(i), open: base, high: base + 0.5, low: base - 0.5, close: base, volume: 100 });
  }
  return out;
}

beforeEach(() => resetIncrementalCache());

// 10:02-10:05 a 2m bullish gap 20,000.50-20,009 (the 10:00 candle's high to the 10:04 candle's low) and a 1m swing high
// at 20,015; 10:07-10:10 a pullback rejected from the gap and a 1m V back up through the 10:07 candle's low
const continuation: Record<number, Ohlc> = {
  62: [20000, 20005, 19999.8, 20005],
  63: [20005, 20010, 20004.8, 20010],
  64: [20010, 20015, 20009, 20014],
  65: [20012, 20014.5, 20010, 20011],
  66: [20010, 20013, 20009.5, 20012.8],
  67: [20009, 20009.5, 20007.5, 20008],
  68: [20007.6, 20007.6, 20003, 20007],
  69: [20001.5, 20006, 20001, 20005],
  70: [20005, 20012, 20004.8, 20011.5],
};

describe("VShapeS+: a continuation", () => {
  it("takes the V off the 2m gap with the trend: grade A, the stop tightened to 1R of the session high", () => {
    const S = vshapesRun({ bars: bars1m(71, continuation), timeframe: "1m", symbol: NQ, params: params() });
    expect(S.gs.pLast).toBe("1M long 10:10 taken");
    expect(S.gs).toMatchObject({ pModel: "Continuation", pStat: "Long", pGrade: "A" });
    expect(S.gs.pNm).toEqual(["LTF rejection", "V shape", "Obvious bias", "Clear targets", "HTF sponsored"]);
    expect(S.gs.pVal).toEqual([1, 1, 1, 1, 2]);
    expect(S.tds).toHaveLength(1);
    const t = S.trades[S.tds[0]];
    // The V's gap (1.5 points) is under 10, so the stop goes past its last wick (20,001 less 2 ticks); no draw is 1R
    // from there, so it moves in to 1R of the nearest one, the NY AM session's high
    expect(t).toMatchObject({ dir: 1, sig: "1M CONT", en: 20011.5, sl0: 20008, tp1: 20015, fillB: 70, n: 8 });
    expect(Number.isNaN(t.tp2)).toBe(true);
    // A 3m gap formed over the same move (10:00-10:08) and was rejected too: the Pine names the last gap in its list that matches
    expect(t.note).toContain("LTF rejection: 3M FVG");
    expect(t.note).toContain("targets: AM.H 1R");
    expect(S.alerts.map((a) => a.text)).toEqual(["VShapeS+ NQ · 1m continuation long · entry 20,011.50"]);
    expect(S.sgs[0].bx).toMatchObject({ t0: at(67), top: 20007.5, bot: 20006, t1: at(70) });
  });

  it("scores it at the target the next minute, and counts it on the panel", () => {
    const S = vshapesRun({ bars: bars1m(72, { ...continuation, 71: [20011.5, 20015.5, 20011, 20015] }), timeframe: "1m", symbol: NQ, params: params() });
    expect(S.tds).toHaveLength(0);
    const t = S.trades[S.sgs[0].td];
    expect(t).toMatchObject({ st: 1, res: "TP1", r: 1, endB: 71 });
    expect(S.gs).toMatchObject({ nTr: 1, nW: 1, sumR: 1 });
  });

  it("removes a stopped setup whole, as its Delete stopped setups does", () => {
    const S = vshapesRun({ bars: bars1m(72, { ...continuation, 71: [20011.5, 20012, 20007, 20007.5] }), timeframe: "1m", symbol: NQ, params: params() });
    expect(S.sgs).toHaveLength(0);
    expect(S.gs).toMatchObject({ nTr: 1, nL: 1, sumR: -1 });
    const kept = vshapesRun({ bars: bars1m(72, { ...continuation, 71: [20011.5, 20012, 20007, 20007.5] }), timeframe: "1m", symbol: NQ, params: params({ delSl: false }) });
    expect(kept.trades[kept.sgs[0].td]).toMatchObject({ res: "SL", r: -1 });
  });

  it("with continuations off reads the same V as a reversal, which misses the HTF gap, the sweep and the side", () => {
    const S = vshapesRun({ bars: bars1m(71, continuation), timeframe: "1m", symbol: NQ, params: params({ conOn: false }) });
    expect(S.tds).toHaveLength(0);
    // The leg's range is 120 bars of ta.highest, na on a chart of 71, so the side reads no as in the Pine
    expect(S.gs.pLast).toBe("1M long 10:10 checklist 0/3 no HTF gap sweep side");
    expect(S.gs).toMatchObject({ pModel: "Reversal", pStat: "Incomplete", pGrade: "-" });
  });

  it("outside the trade window misses time: a grade B, taken at the default min grade and not at A", () => {
    // The same bars an hour earlier: 09:10, outside 09:30-12:00, and its first target a swing, not a strong draw
    const early = bars1m(71, continuation).map((b) => ({ ...b, time: b.time - 3600 }));
    const B = vshapesRun({ bars: early, timeframe: "1m", symbol: NQ, params: params() });
    expect(B.gs).toMatchObject({ pLast: "1M long 09:10 taken", pGrade: "B" });
    expect(B.trades[B.tds[0]].note).toContain("misses: time");
    const A = vshapesRun({ bars: early, timeframe: "1m", symbol: NQ, params: params({ minGrade: "A" }) });
    expect(A.tds).toHaveLength(0);
    expect(A.gs.pLast).toBe("1M long 09:10 grade B (time)");
  });
});

describe("VShapeS+: draws on liquidity", () => {
  it("makes equal highs from two swings at one price and removes them when swept, recording the sweep", () => {
    const eq: Record<number, Ohlc> = { 10: [20000, 20004, 19999.5, 20001], 20: [20000, 20004, 19999.5, 20001] };
    const before = vshapesRun({ bars: bars1m(25, eq), timeframe: "1m", symbol: NQ, params: params() });
    expect(before.lvs.filter((v) => v.kind === 1).map((v) => [v.nm, v.p2, v.b1, v.b2])).toEqual([["EQH", 20004, 10, 20]]);
    const swept = vshapesRun({ bars: bars1m(27, { ...eq, 26: [20000, 20005, 19999.5, 20000] }), timeframe: "1m", symbol: NQ, params: params() });
    expect(swept.lvs.filter((v) => v.kind === 1)).toHaveLength(0);
    expect(swept.gs).toMatchObject({ sbH: 26, snH: "EQH", ssH: true, lastSw: "buyside · EQH" });
  });

  it("sets the previous day's high and low as each day opens, once the day before is known", () => {
    const day = (open: number, n: number, hl?: [number, number]): Bar[] =>
      Array.from({ length: n }, (_, i) => ({ time: open + i * 60, open: 20000, high: i === 5 && hl ? hl[0] : 20000.5, low: i === 5 && hl ? hl[1] : 19999.5, close: 20000, volume: 1 }));
    // Pine's pdh != pdh[1] is false while pdh[1] is na, so the first day's levels never come in
    const S = vshapesRun({ bars: [...day(et(1, 9), 30), ...day(et(1, 18), 30, [20020, 19990]), ...day(et(2, 18), 5)], timeframe: "1m", symbol: NQ, params: params() });
    expect(S.lvs.filter((v) => v.kind === 2).map((v) => [v.nm, v.p2])).toEqual([
      ["PDH", 20020],
      ["PDL", 19990],
    ]);
  });
});

describe("VShapeS+: SMT", () => {
  it("pairs NQ with ES and MYM with MES, or the one picked", () => {
    expect(pairOf("NQ", params())).toBe("ES");
    expect(pairOf("MYM", params())).toBe("MES");
    expect(pairOf("CL", params())).toBe("");
    expect(pairOf("NQ", params({ smtMode: "Manual", smtSym: "YM" }))).toBe("YM");
  });

  it("marks two swing highs where NQ made a higher high and ES a lower one, and draws it on the short that follows", () => {
    // Swings of 8 bars each side (Medium) at bars 20 and 40
    const nq = bars1m(60, { 20: [20000, 20010, 19999.5, 20000], 40: [20000, 20012, 19999.5, 20000] });
    const es = bars1m(60, { 20: [6000, 6008, 5999.5, 6000], 40: [6000, 6006, 5999.5, 6000] }, 6000);
    const S = vshapesRun({ bars: nq, timeframe: "1m", symbol: NQ, params: params(), pair: es });
    expect(S.smMk).toHaveLength(1);
    expect(S.smMk[0]).toMatchObject({ dir: -1, tag: "1m", a: { price: 20010, t: at(20) }, b: { price: 20012, t: at(40) } });
    expect(S.smMk[0].tip).toBe("Bearish SMT [1m]\nNQ higher high 20,010.00 > 20,012.00\nES lower high 6,008.00 > 6,006.00");
  });
});

describe("VShapeS+: lookback", () => {
  it("counts the week back from the newest bar to the hour", () => {
    const bars = Array.from({ length: 10 * 24 * 60 }, (_, i) => ({ time: at(i), open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const start = lookbackStart(bars, "1 Week");
    const cut = Math.floor((bars[bars.length - 1].time - 7 * 86400) / 3600) * 3600;
    expect(bars[start].time).toBe(cut);
    expect(lookbackStart(bars.slice(0, 1000), "1 Week")).toBe(0);
  });
});
