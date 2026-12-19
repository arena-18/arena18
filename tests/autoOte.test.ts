import { describe, expect, it } from "vitest";
import { autoOteIndicator, legTimeframe, oteRun, pivotAt, tfText } from "@/lib/indicators/autoOte";
import type { BoxDrawing, Drawing, LabelDrawing, LineDrawing, Params } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context } from "./helpers";

const params = (over: Params = {}): Params => ({ ...autoOteIndicator.defaults, ...over });

/** 5m bars from a list of closes, each bar one point either side of its close */
function series(closes: number[], t0 = 1_790_000_100): Bar[] {
  return closes.map((c, i) => ({ time: t0 + i * 300, open: c, high: c + 1, low: c - 1, close: c, volume: 1 }));
}

// Flat at 100 (ATR 2), down to a low of 70, up to a high of 140, then back down to 115 and flat
const UP_LEG = [
  ...Array(30).fill(100),
  ...[95, 90, 85, 80, 75, 70],
  ...[80, 90, 100, 110, 120, 130, 140],
  ...[135, 130, 125, 120, 115],
  ...Array(15).fill(115),
];

describe("AutoOTE+ legs", () => {
  it("finds pivots with TradingView's tie rule", () => {
    const bars = series([1, 2, 5, 2, 1, 5, 2]);
    expect(pivotAt(bars, 4, 2, 0, true)).toBe(6);
    // An equal high to its right does not rule the first out; the second is ruled out by the first
    expect(pivotAt(bars, 7 - 1, 2, 0, true)).toBeNull();
  });

  it("arms a bull leg from the low to the high once the high is confirmed, its pocket near the low", () => {
    const bars = series(UP_LEG);
    const run = oteRun(bars, 0, bars.length - 1, params({ sens: "Strict" }), null);
    expect(run.bull).toMatchObject({ dir: 1, p0: 141, p1: 69 });
    expect(run.bull!.t1).toBe(bars[35].time);
    expect(run.bullDrawn).toBe(1);
    expect(run.bear).toBeNull();
  });

  it("drops the leg on a close through its 0.79 and counts it", () => {
    // 0.79 of the leg from 141 down to 69: 84.12; a close at 80 is through it
    const bars = series([...UP_LEG, 100, 90, 80, 80]);
    const run = oteRun(bars, 0, bars.length - 1, params(), null);
    expect(run.bull).toBeNull();
    expect(run.bullBroken).toBe(1);
  });

  it("needs the leg to be the sensitivity's ATRs long", () => {
    const small = UP_LEG.map((c) => 100 + (c - 100) / 20);
    const run = oteRun(series(small), 0, small.length - 1, params({ sens: "Strict" }), null);
    expect(run.bullDrawn).toBe(0);
  });

  it("holds a longer timeframe's leg on the chart, read from its last closed candle", () => {
    expect(legTimeframe("5m", "60")).toBe("1h");
    expect(legTimeframe("1h", "15")).toBe("1h");
    expect(tfText("4h")).toBe("4H");
    expect(tfText("1D")).toBe("D");
    // The 15m leg built from the 5m bars three at a time
    const five = series(UP_LEG.flatMap((c) => [c, c, c]));
    const quarter: Bar[] = [];
    for (let i = 0; i < five.length; i += 3)
      quarter.push({ time: five[i].time, open: five[i].open, high: Math.max(...five.slice(i, i + 3).map((b) => b.high)), low: Math.min(...five.slice(i, i + 3).map((b) => b.low)), close: five[i + 2].close, volume: 3 });
    const run = oteRun(five, 0, five.length - 1, params(), quarter);
    expect(run.bull).toMatchObject({ p0: 141, p1: 69, t1: quarter[35].time });
  });
});

describe("AutoOTE+ on the chart", () => {
  it("draws the levels from the leg's start to the last bar, the pocket boxed, and the panel", () => {
    const bars = series(UP_LEG);
    const out = autoOteIndicator.compute({ ...context(bars, "MNQ", "5m"), now: 0 }, params());
    const d = (out.drawings ?? []) as Drawing[];
    const lines = d.filter((x): x is LineDrawing & Drawing => x.kind === "line");
    const labels = d.filter((x): x is LabelDrawing & Drawing => x.kind === "label");
    const box = d.find((x): x is BoxDrawing & Drawing => x.kind === "box")!;
    expect(lines).toHaveLength(7);
    expect(lines.every((l) => l.x1 === 35 && l.x2 === bars.length - 1 && l.color === "#089981")).toBe(true);
    expect(labels.map((l) => l.text)).toEqual(["0.000", "0.250", "0.500", "0.620", "0.705", "0.790", "1.000"]);
    expect(box.top).toBeCloseTo(141 - 0.62 * 72);
    expect(box.bottom).toBeCloseTo(141 - 0.79 * 72);
    const rows = out.tables![0].rows.map((r) => r.map((c) => c.text));
    expect(rows[1][1]).toBe("5m · Strict 8/3x ATR");
    expect(rows[2][1]).toBe("96.25 – 84.00");
    expect(rows[3][1]).toBe("none");
    expect(rows[4][1]).toBe("1 drawn · 0 closed through");
  });

  it("uses each level's own colour on one side only", () => {
    const out = autoOteIndicator.compute({ ...context(series(UP_LEG), "MNQ", "5m"), now: 0 }, params({ bias: "Bullish" }));
    const colors = (out.drawings ?? []).filter((x) => x.kind === "line").map((l) => (l as LineDrawing).color);
    expect(colors).toEqual(["#787B86", "#787B86", "#FF9800", "#FDD835", "#00E676", "#FDD835", "#787B86"]);
    expect(out.tables![0].rows[3][1].text).toBe("off");
  });
});
