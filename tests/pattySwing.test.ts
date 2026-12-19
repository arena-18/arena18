import { describe, expect, it } from "vitest";
import { pattyRun, pattySwingIndicator, tradeR } from "@/lib/indicators/pattySwing";
import type { LabelDrawing, Params } from "@/lib/indicators/types";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { context, et } from "./helpers";

// A New York morning on NQ 1m: a quiet night at 20,000 (19,998-20,002), a 5m swing low at 19,990 in the 08:40 candle,
// then from the bell a leg down that takes it at 09:32 (the key level), leaves gaps at 09:32 and 09:33 at the leg's low,
// and the 09:35 candle closes back above the 09:33 gap's top (19,992): PB+ at 19,994, the stop two ticks under the
// leg's low of 19,976.
type Row = [number, number, number, number];
const LEG: Row[] = [
  [20_000, 20_002, 19_996, 19_997],
  [19_997, 19_998, 19_992, 19_993],
  [19_993, 19_993, 19_985, 19_986],
  [19_986, 19_987, 19_978, 19_980],
  [19_980, 19_983, 19_976, 19_982],
  [19_982, 19_995, 19_981, 19_994],
];
const UP: Row = [19_994, 20_015, 19_993, 20_014];
const DOWN: Row = [19_994, 19_995, 19_970, 19_972];

function morning(options: { swingLow?: number | null; swingHigh?: number; after?: Row[]; until?: [number, number] } = {}): Bar[] {
  const bars: Bar[] = [];
  const bell = et(29, 9, 30);
  for (let t = et(28, 18, 0); t < bell; t += 60) {
    let low = 19_998;
    let high = 20_002;
    if (options.swingLow !== null && t === et(29, 8, 42)) low = options.swingLow ?? 19_990;
    if (options.swingHigh !== undefined && t === et(29, 7, 42)) high = options.swingHigh;
    bars.push({ time: t, open: 20_000, high, low, close: 20_000, volume: 100 });
  }
  const rows = [...LEG, ...(options.after ?? [])];
  rows.forEach(([open, high, low, close], k) => bars.push({ time: bell + k * 60, open, high, low, close, volume: 100 }));
  if (options.until) {
    const last = bars[bars.length - 1];
    for (let t = last.time + 60; t <= et(29, ...options.until); t += 60) bars.push({ time: t, open: last.close, high: last.close + 1, low: last.close - 1, close: last.close, volume: 100 });
  }
  return bars;
}

const NQ = getSymbol("NQ");
const params = (more: Params = {}): Params => ({ ...pattySwingIndicator.defaults, ...more });
const run = (bars: Bar[], more: Params = {}) => pattyRun(bars, "1m", NQ, params(more));

describe("PSwingPlus: the New York open sequence", () => {
  it("tracks the premarket range and its sweep after the open", () => {
    const s = run(morning());
    expect(s.day).toMatchObject({ pmHi: 20_002, pmLo: 19_998, rLo: 19_976 });
    expect(s.day.swLo).not.toBeNull();
  });

  it("takes PB+ once a key level was tapped and a gap at the leg's low is closed through", () => {
    const s = run(morning({ after: [UP] }));
    expect(s.taken).toHaveLength(1);
    const [t] = s.taken;
    expect(t).toMatchObject({ dir: 1, entry: 19_994, sl: 19_975.5, risk: 18.5, keyTxt: "5m low", gTop: 19_992, gBot: 19_987 });
    // No key level beyond 1R, so 1R
    expect(t.tp).toBe(19_994 + 18.5);
    expect(t.tpName).toBe("fixed R");
    expect(t.state).toBe(2);
    expect(tradeR(t)).toBe(1);
    expect(s.wins).toBe(1);
  });

  it("needs a key level: no tap, no entry", () => {
    expect(run(morning({ swingLow: null, after: [UP] })).taken).toHaveLength(0);
  });

  it("targets the nearest key level at least 1R away", () => {
    const [t] = run(morning({ swingHigh: 20_030 })).taken;
    expect(t.tp).toBe(20_030);
    expect(t.tpName).toBe("5m high");
  });

  it("counts a stop as −1R and takes the stopped trade off the chart", () => {
    const s = run(morning({ after: [DOWN] }));
    expect(s.taken[0].state).toBe(4);
    expect(s.losses).toBe(1);
    expect(s.trades).toHaveLength(0);
    expect(run(morning({ after: [DOWN] }), { delStopped: false }).trades).toHaveLength(1);
  });

  it("closes a trade still open at 11:00", () => {
    const [t] = run(morning({ until: [11, 5] })).taken;
    expect(t.state).toBe(5);
    expect(t.rExit).toBeCloseTo((19_994 - 19_994) / 18.5);
  });

  it("Filtered blocks a long against the 1H bias and says why", () => {
    const s = run(morning({ after: [UP] }), { preset: "filtered" });
    expect(s.taken).toHaveLength(0);
    // As the Pine counts: the next bar closes through the other armed gap and is blocked again
    expect(s.blocked).toBe(2);
    expect(s.blockedTxt).toBe("long · 1H bias against");
  });

  it("draws the entry and the setup panel", () => {
    const output = pattySwingIndicator.compute({ ...context(morning({ after: [UP] }), "NQ", "1m"), now: et(29, 9, 40) }, params());
    const labels = (output.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label");
    expect(labels.some((l) => l.text.startsWith("PB+"))).toBe(true);
    const rows = output.tables![0].rows.map((r) => r.map((c) => c.text));
    expect(rows).toContainEqual(["Record", "1W 0L 0BE · 1.00R avg"]);
  });

  it("asks for a chart of 5m or less", () => {
    const output = pattySwingIndicator.compute(context(morning(), "NQ", "15m"), params());
    expect(output.drawings).toBeUndefined();
    expect(output.tables![0].rows[0][1].text).toBe("use a 1m to 5m chart");
  });
});
