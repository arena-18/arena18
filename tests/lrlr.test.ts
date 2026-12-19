import { beforeEach, describe, expect, it } from "vitest";
import { resetIncrementalCache } from "@/lib/indicators/incremental";
import { lineAt, lrlrIndicator, lrlrRun } from "@/lib/indicators/lrlr";
import type { LineDrawing, Params } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context, et } from "./helpers";

const params = (more: Params = {}): Params => ({ ...lrlrIndicator.defaults, ...more });
const T0 = et(1, 10);
const at = (i: number) => T0 + i * 60;

/** Flat 1m bars 99.5-100.5 closing 100, with chosen bars changed */
function flat(count: number, changes: Record<number, Partial<Bar>> = {}): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) bars.push({ time: at(i), open: 100, high: 100.5, low: 99.5, close: 100, volume: 100, ...changes[i] });
  return bars;
}

/** Swing highs at bars 20, 30 and 40, each confirmed three bars later */
const highs = (a = 110, b = 110, c = 110) => ({ 20: { high: a }, 30: { high: b }, 40: { high: c } });

beforeEach(() => resetIncrementalCache());

describe("LRLR: finding a line", () => {
  it("draws nothing through two swings and a line through three, once the third is confirmed", () => {
    expect(lrlrRun(flat(43, highs()), 0, "1m", params()).lines).toHaveLength(0);
    const S = lrlrRun(flat(44, highs()), 0, "1m", params());
    expect(S.lines).toHaveLength(1);
    expect(S.lines[0]).toMatchObject({ dir: 1, tA: at(20), pA: 110, iA: 20, tB: at(30), tL: at(40), iL: 40, touches: 3, ran: false, shown: true });
  });

  it("joins swing lows the same way", () => {
    const S = lrlrRun(flat(44, { 20: { low: 90 }, 30: { low: 90.1 }, 40: { low: 90.2 } }), 0, "1m", params());
    expect(S.lines).toHaveLength(1);
    expect(S.lines[0]).toMatchObject({ dir: -1, pA: 90, touches: 3 });
    expect(lineAt(S.lines[0], at(40))).toBeCloseTo(90.2, 9);
  });

  it("follows Show: highs only, lows only", () => {
    const bars = flat(44, { 20: { high: 110, low: 90 }, 30: { high: 110, low: 90 }, 40: { high: 110, low: 90 } });
    expect(lrlrRun(bars, 0, "1m", params()).lines.map((l) => l.dir).sort()).toEqual([-1, 1]);
    expect(lrlrRun(bars, 0, "1m", params({ side: "highs" })).lines.map((l) => l.dir)).toEqual([1]);
    expect(lrlrRun(bars, 0, "1m", params({ side: "lows" })).lines.map((l) => l.dir)).toEqual([-1]);
  });

  it("is cancelled by a swing beyond it, and skips a line too steep", () => {
    // The middle high stands 4 above the line through the outer two
    expect(lrlrRun(flat(44, highs(110, 114, 110)), 0, "1m", params()).lines).toHaveLength(0);
    // 5 points every 10 bars on an ATR of about 2: far past 1.5 ATR per 10 bars
    expect(lrlrRun(flat(44, highs(110, 115, 120)), 0, "1m", params()).lines).toHaveLength(0);
  });

  it("asks for more touches when told to, and moves the line as they come", () => {
    const four = { ...highs(), 50: { high: 110 } };
    expect(lrlrRun(flat(44, four), 0, "1m", params({ minTouch: 4 })).lines).toHaveLength(0);
    const S = lrlrRun(flat(54, four), 0, "1m", params());
    // The same line, from the same first swing, now to the fourth
    expect(S.lines).toHaveLength(1);
    expect(S.lines[0]).toMatchObject({ tA: at(20), tL: at(50), iL: 50, touches: 4 });
  });

  it("takes the earlier of two equal highs in a window as the swing", () => {
    const S = lrlrRun(flat(44, { ...highs(), 21: { high: 110 } }), 0, "1m", params());
    expect(S.hi.i.slice(0, 1)).toEqual([20]);
  });
});

describe("LRLR: run and expiry", () => {
  it("goes once a bar closes through it, or stays as run when asked", () => {
    const bars = flat(46, { ...highs(), 45: { high: 111.5, close: 111 } });
    const gone = lrlrRun(bars, 0, "1m", params());
    expect(gone.lines).toHaveLength(0);
    expect(gone.run).toBe(1);
    const kept = lrlrRun(bars, 0, "1m", params({ showRun: true }));
    expect(kept.lines[0]).toMatchObject({ ran: true, ranT: at(45), shown: true });
  });

  it("is not run by a wick through it", () => {
    const S = lrlrRun(flat(46, { ...highs(), 45: { high: 112 } }), 0, "1m", params());
    expect(S.lines).toHaveLength(1);
  });

  it("goes after its days unrun, counted from its first swing", () => {
    const bars = flat(44, highs());
    const later = (seconds: number): Bar => ({ time: at(20) + seconds, open: 100, high: 100.5, low: 99.5, close: 100, volume: 100 });
    expect(lrlrRun([...bars, later(86400)], 0, "1m", params({ days: 1 })).lines).toHaveLength(1);
    expect(lrlrRun([...bars, later(86400 + 60)], 0, "1m", params({ days: 1 })).lines).toHaveLength(0);
  });

  it("leaves out a forming last bar, as the Pine runs on closed bars", () => {
    const bars = flat(46, { ...highs(), 45: { high: 111.5, close: 111 } });
    expect(lrlrRun(bars, 0, "1m", params(), true).lines).toHaveLength(1);
  });

  it("gives the same state stepped bar by bar as run whole", () => {
    const bars = flat(70, { ...highs(), 50: { high: 110 }, 22: { low: 90 }, 33: { low: 90 }, 44: { low: 90 }, 60: { low: 89, close: 89.5 } });
    for (let n = 16; n <= bars.length; n++) lrlrRun(bars.slice(0, n), 0, "1m", params(), false, "test");
    expect(lrlrRun(bars, 0, "1m", params(), false, "test")).toEqual(lrlrRun(bars, 0, "1m", params()));
  });
});

describe("LRLR: what is drawn", () => {
  it("draws the line from its first swing to past its last touch, floated off the wicks", () => {
    const bars = flat(44, highs());
    const S = lrlrRun(bars, 0, "1m", params());
    const out = lrlrIndicator.compute(context(bars, "NQ", "1m"), params());
    const lines = (out.drawings ?? []).filter((d): d is LineDrawing => d.kind === "line");
    expect(lines).toHaveLength(1);
    const off = 0.3 * S.lines[0].atr;
    expect(off).toBeGreaterThan(0);
    expect(lines[0]).toMatchObject({ x1: 20, x2: 48 });
    expect(lines[0].y1).toBeCloseTo(110 + off, 9);
    expect(lines[0].y2).toBeCloseTo(110 + off, 9);
    // It ends 5 bars past the last bar, so the chart keeps room for it
    expect(out.rightPadding).toBe(6);
    const onWicks = lrlrIndicator.compute(context(bars, "NQ", "1m"), params({ float: 0 })).drawings as LineDrawing[];
    expect(onWicks[0].y1).toBe(110);
  });

  it("shows only the newest when told to, the others still tracked", () => {
    // Highs touched last at bar 40, lows at bar 44
    const bars = flat(48, { ...highs(), 22: { low: 90 }, 33: { low: 90 }, 44: { low: 90 } });
    const S = lrlrRun(bars, 0, "1m", params({ showN: "1" }));
    expect(S.lines.map((l) => [l.dir, l.shown])).toEqual([
      [1, false],
      [-1, true],
    ]);
    expect(lrlrIndicator.compute(context(bars, "NQ", "1m"), params({ showN: "1" })).drawings).toHaveLength(1);
  });
});
