import { describe, expect, it } from "vitest";
import { ifvgIndicator, ifvgSetups, parseRatios, type IfvgOptions } from "@/lib/indicators/ifvg";
import type { LabelDrawing } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context, et } from "./helpers";

// A bullish IFVG on 1-minute bars from 09:30 ET: a swing high at 105 (bar 2), a leg down leaving a bearish FVG over
// bars 4-6 (101 to 99), a low at 94 (bar 8), then bar 10 closing at 101.8, back through the gap, and bar 12 at B.E.
const LEG: [number, number, number, number][] = [
  [100, 101, 99, 100],
  [100, 102, 99.5, 101],
  [101, 105, 100, 104],
  [104, 104.5, 102, 102.5],
  [102.5, 103, 101, 101.5],
  [101.5, 101.5, 97, 97.5],
  [97.5, 99, 96, 96.5],
  [96.5, 97, 95, 95.5],
  [95.5, 96, 94, 95.8],
  [95.8, 98, 95.5, 97.8],
  [97.8, 102, 97.5, 101.8],
  [101.8, 102.5, 101, 102],
  [102, 105.5, 101.9, 105.2],
];

function barsOf(rows: [number, number, number, number][], start = et(29, 9, 30)): Bar[] {
  return rows.map(([open, high, low, close], k) => ({ time: start + k * 60, open, high, low, close, volume: 100 }));
}

/** The same leg upside down: a bearish IFVG */
const mirror = (rows: [number, number, number, number][]) => rows.map(([o, h, l, c]): [number, number, number, number] => [200 - o, 200 - l, 200 - h, 200 - c]);

const plain: Partial<IfvgOptions> = { sweepTf: null, fvgTf: null, history: 0 };
const run = (rows: [number, number, number, number][], options: Partial<IfvgOptions> = {}) => ifvgSetups(barsOf(rows), "1m", { ...plain, ...options });

describe("IFVG engine (Canto Lab's IFVG Ultimate+)", () => {
  it("enters on the close back through the leg's FVG, stop at the leg's low, B.E at the swing it came from", () => {
    const [s] = run(LEG).all;
    expect(s).toMatchObject({ dir: 1, top: 101, bottom: 99, bar3: 4, bar1: 6, entryBar: 10, confirmBar: 11, entry: 101.8, stop: 94, stopBar: 8, be: 105, beBar: 2 });
    expect(s.outcome).toBe("be");
    expect(s.endAt).toBe(12);
  });

  it("keeps the deeper of two gaps on the same leg (Single)", () => {
    // Bars 3-5 leave a gap too (102 to 101.5), found first; the one over bars 4-6 reaches lower and replaces it
    expect(run(LEG).all).toHaveLength(1);
  });

  it("places the stop by wick, body or the IFVG", () => {
    expect(run(LEG, { stop: "body" }).all[0].stop).toBe(95.5);
    expect(run(LEG, { stop: "ifvg" }).all[0].stop).toBe(99);
  });

  it("skips a setup whose confirming close already reached B.E, unless asked not to", () => {
    const rows = LEG.slice(0, 11).map((r) => [...r] as [number, number, number, number]);
    rows[10] = [97.8, 105.5, 97.5, 105.2];
    rows.push([105, 105.5, 104, 105]);
    expect(run(rows).all).toHaveLength(0);
    expect(run(rows, { requireBe: false }).all).toHaveLength(1);
  });

  it("is stopped at the leg's low, and hides it only when asked", () => {
    const rows = [...LEG.slice(0, 12), [102, 102.2, 93.5, 94] as [number, number, number, number]];
    const shown = run(rows);
    expect(shown.all[0].outcome).toBe("stop");
    expect(shown.shown).toHaveLength(1);
    const hidden = run(rows, { hideLosing: true });
    expect(hidden.all).toHaveLength(1);
    expect(hidden.shown).toHaveLength(0);
  });

  it("drops a gap not inverted within 6 candles unless 7-15 are allowed", () => {
    const flat: [number, number, number, number] = [97.8, 98, 95.5, 97.8];
    const late = (n: number) => [...LEG.slice(0, 10), ...Array.from({ length: n }, () => flat), ...LEG.slice(10)];
    expect(run(late(2), { extended: false }).all).toHaveLength(1);
    expect(run(late(3), { extended: false }).all).toHaveLength(0);
    expect(run(late(3), { extended: true }).all).toHaveLength(1);
  });

  it("finds the bearish one the same way", () => {
    const [s] = run(mirror(LEG)).all;
    expect(s).toMatchObject({ dir: -1, entry: 98.2, stop: 106, be: 95, top: 101, bottom: 99 });
  });

  it("follows the bias", () => {
    expect(run(LEG, { bias: "bearish" }).all).toHaveLength(0);
    expect(run(mirror(LEG), { bias: "bullish" }).all).toHaveLength(0);
  });

  it("reads the last bar's close as it stands when asked, apart from the setups it has confirmed", () => {
    const upTo = LEG.slice(0, 11);
    expect(run(upTo).all).toHaveLength(0);
    expect(run(upTo).pending).toHaveLength(0);
    const read = run(upTo, { readLast: true });
    expect(read.all).toHaveLength(0);
    expect(read.pending).toHaveLength(1);
    expect(read.pending[0]).toMatchObject({ dir: 1, entryBar: 10, confirmBar: 11, entry: 101.8, stop: 94, be: 105 });
    // Back inside the gap, nothing
    const inside = upTo.map((r) => [...r] as [number, number, number, number]);
    inside[10] = [97.8, 102, 97.5, 100.5];
    expect(run(inside, { readLast: true }).pending).toHaveLength(0);
    // The bearish one, still below the gap
    expect(run(mirror(upTo), { readLast: true }).pending[0]).toMatchObject({ dir: -1, entry: 98.2 });
  });

  it("keeps the newest setups only", () => {
    const twice = [...LEG, ...LEG.map(([o, h, l, c]): [number, number, number, number] => [o + 20, h + 20, l + 20, c + 20])];
    const result = run(twice, { history: 1 });
    expect(result.all.length).toBeGreaterThan(1);
    expect(result.shown).toEqual([result.all[result.all.length - 1]]);
  });
});

describe("IFVG engine: this app's filters", () => {
  it("asks for the confirming close inside the time window", () => {
    // Bar 10 opens 09:40 and closes 09:41
    expect(run(LEG, { window: { start: 9 * 60 + 30, end: 9 * 60 + 40 } }).all).toHaveLength(0);
    expect(run(LEG, { window: { start: 9 * 60 + 30, end: 12 * 60 } }).all).toHaveLength(1);
  });

  it("asks for the other index's IFVG the same way, no later than the entry", () => {
    const entryTime = et(29, 9, 40);
    expect(run(LEG, { aligned: [] }).all).toHaveLength(0);
    expect(run(LEG, { aligned: [{ time: entryTime + 60, dir: 1 }] }).all).toHaveLength(0);
    expect(run(LEG, { aligned: [{ time: entryTime - 120, dir: -1 }] }).all).toHaveLength(0);
    expect(run(LEG, { aligned: [{ time: entryTime - 120, dir: 1 }] }).all).toHaveLength(1);
  });

  it("asks for displacement through the gap", () => {
    // Bar 10's range is 4.5 against about 3 before it: not twice the usual
    expect(run(LEG, { displacement: true }).all).toHaveLength(0);
    const rows = LEG.map((r) => [...r] as [number, number, number, number]);
    rows[10] = [96.8, 104.2, 96.6, 103.9];
    expect(run(rows, { displacement: true }).all).toHaveLength(1);
  });

  it("limits the setups a day", () => {
    const twice = [...LEG, ...LEG.map(([o, h, l, c]): [number, number, number, number] => [o + 20, h + 20, l + 20, c + 20])];
    const all = run(twice).all.length;
    expect(all).toBeGreaterThan(1);
    expect(run(twice, { maxPerDay: 1 }).all).toHaveLength(1);
  });

  it("targets the nearest HTF high not yet taken, and after B.E runs to it with the stop at entry", () => {
    // A 3m candle up to 108 just before the leg's, so 108 is the 3m swing high standing above the entry (the leg's own
    // 105 is not one beside it)
    const before: [number, number, number, number][] = [
      ...Array.from({ length: 9 }, (): [number, number, number, number] => [99, 100, 98, 99]),
      ...Array.from({ length: 3 }, (): [number, number, number, number] => [99, 108, 98, 99]),
    ];
    const after: [number, number, number, number][] = [
      [105.2, 106, 104, 105],
      [105, 108.5, 104.5, 108],
    ];
    const bars = barsOf([...before, ...LEG, ...after], et(29, 9, 18));
    const [s] = ifvgSetups(bars, "1m", { ...plain, sweepTf: "3m", target: "liquidity", afterBe: "run" }).all;
    expect(s.target?.price).toBe(108);
    expect(s.beAt).toBe(12 + 12);
    expect(s.outcome).toBe("target");
    const [done] = ifvgSetups(bars, "1m", { ...plain, sweepTf: "3m", target: "liquidity", afterBe: "done" }).all;
    expect(done.outcome).toBe("be");
  });
});

describe("IFVG indicator", () => {
  it("draws the setup on the chart, named as the original does", () => {
    const output = ifvgIndicator.compute(context(barsOf([...LEG, [105.2, 105.4, 104, 104.5]]), "CL", "1m"), ifvgIndicator.defaults);
    const labels = (output.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label");
    expect(labels.some((l) => l.text.startsWith("IFVG+"))).toBe(true);
    expect((output.drawings ?? []).some((d) => d.kind === "box")).toBe(true);
  });

  it("draws a forming IFVG dashed while its candle is still through the gap, and as confirmed once it has closed", () => {
    const bars = barsOf(LEG.slice(0, 11));
    const at = (now: number) => {
      const output = ifvgIndicator.compute({ ...context(bars, "CL", "1m"), now }, ifvgIndicator.defaults);
      return (output.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label" && d.text.startsWith("IFVG"));
    };
    // 09:40:30, inside the 09:40 candle
    const [forming] = at(et(29, 9, 40) + 30);
    expect(forming.text).toBe("IFVG+ forming");
    expect(forming.hint?.join(" ")).toContain("not closed yet");
    // 09:41 with no newer bar yet (or a shut market): it closed through the gap
    expect(at(et(29, 9, 41) + 5).map((l) => l.text)).toEqual(["IFVG+"]);
  });

  it("asks for the other index only when alignment is on", () => {
    const es = context([], "MES").symbol;
    expect(ifvgIndicator.relatedSymbols?.(es, { ...ifvgIndicator.defaults, aligned: true })).toEqual(["MNQ"]);
    expect(ifvgIndicator.relatedSymbols?.(es, ifvgIndicator.defaults)).toEqual([]);
  });

  it("reads RR ratios as the original does", () => {
    expect(parseRatios("1, 2,x,3.5")).toEqual([1, 2, 3.5]);
  });
});
