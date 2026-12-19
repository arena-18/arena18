import { beforeEach, describe, expect, it } from "vitest";
import { resetIncrementalCache } from "@/lib/indicators/incremental";
import type { BoxDrawing, Params } from "@/lib/indicators/types";
import { profileNodes, scaleAt, shownZones, tzoneInIndicator, tzoneRun, type TzoneState } from "@/lib/indicators/tzoneIn";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { context, et } from "./helpers";

const NQ = getSymbol("NQ");
const params = (more: Params = {}): Params => ({ ...tzoneInIndicator.defaults, ...more });
const bar = (i: number, high: number, low: number, close: number, volume = 100): Bar => ({ time: et(1, 10) + i * 60, open: close, high, low, close, volume });

// NQ 1m: ten light bars 19,980-20,020, twenty heavy ones 19,998-20,002 (the POC near 20,000), then a drop to 19,970 and
// a quiet stretch under the zone; at bar 41 a rally tops inside it at 20,003, bar 42 drops 48 points (a reaction: a
// frozen copy), and bar 43 closes back above it (a break after a reaction: removed)
function morning(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 10; i++) bars.push(bar(i, 20_020, 19_980, 20_000));
  for (let i = 10; i < 30; i++) bars.push(bar(i, 20_002, 19_998, 20_000, 5_000));
  bars.push(bar(30, 19_975, 19_965, 19_970));
  for (let i = 31; i < 41; i++) bars.push(bar(i, 19_972, 19_968, 19_970));
  bars.push(bar(41, 20_003, 19_970, 20_000));
  bars.push(bar(42, 20_002, 19_955, 19_958));
  bars.push(bar(43, 20_012, 19_958, 20_010));
  return bars;
}

const poc = (S: TzoneState) => S.zs.find((z) => z.kind === "POC" && Math.abs(z.c - 20_000) < 2);

beforeEach(() => resetIncrementalCache());

describe("TZoneIN+: the profile", () => {
  it("puts the POC on the heavy volume and the value area around it", () => {
    const bars = morning();
    const nodes = profileNodes(bars, 30, 30);
    const p = nodes.find((n) => n.kind === "POC")!;
    // 60 rows from 19,965 to 20,020: within a row of the heavy bars' middle
    expect(Math.abs(p.px - 20_000)).toBeLessThan(55 / 60);
    expect(p).toMatchObject({ prim: true, strong: true });
    const vah = nodes.find((n) => n.kind === "VAH")!.px;
    const val = nodes.find((n) => n.kind === "VAL")!.px;
    expect(val).toBeLessThan(p.px);
    expect(vah).toBeGreaterThan(p.px);
    // 70% of the volume sits in the heavy bars' rows
    expect(vah - val).toBeLessThan(6);
  });

  it("makes zones 9 NQ points tall every 10 bars from the 30th, on the chart's bars", () => {
    const S = tzoneRun(morning().slice(0, 31), 0, NQ, "1m", params({ sec: false }));
    const z = poc(S)!;
    expect(z.top - z.bot).toBeCloseTo(9, 6);
    expect(z).toMatchObject({ born: 30, side: -1, taps: 0, tf: 1 });
    expect(tzoneRun(morning().slice(0, 30), 0, NQ, "1m", params()).zs).toHaveLength(0);
  });
});

describe("TZoneIN+: taps, reactions and breaks", () => {
  it("counts a tap, freezes the turn and removes the zone when it then breaks", () => {
    const bars = morning();
    const at42 = tzoneRun(bars.slice(0, 43), 0, NQ, "1m", params({ sec: false }));
    expect(poc(at42)).toMatchObject({ taps: 1, reacts: 1, breaks: 0, cdir: 0, waitDir: -1 });
    const f = at42.frz.find((m) => m.bar === 41)!;
    expect(f).toMatchObject({ x1: 36, x2: 46, ext: 20_003 });
    const at43 = tzoneRun(bars, 0, NQ, "1m", params({ sec: false }));
    expect(poc(at43)).toBeUndefined();
    // The frozen copy stays
    expect(at43.frz.some((m) => m.bar === 41)).toBe(true);
  });

  it("keeps a broken zone that never reacted until its third break", () => {
    const bars = morning();
    // A bounce of 100 points is never reached, so no reaction
    const S = tzoneRun(bars, 0, NQ, "1m", params({ sec: false, bounce: 100 }));
    expect(poc(S)).toMatchObject({ breaks: 1, reacts: 0, side: 1 });
    expect(S.frz).toHaveLength(0);
  });

  it("keeps the zone from tap to turn when held zones are on", () => {
    const S = tzoneRun(morning().slice(0, 43), 0, NQ, "1m", params({ sec: false, keep: true }));
    expect(S.frz).toHaveLength(0);
    expect(S.held.find((m) => m.bar === 41)).toMatchObject({ x1: 41, x2: 44 });
  });

  it("leaves out a forming last bar, as the Pine runs on closed bars", () => {
    const bars = morning().slice(0, 43);
    expect(poc(tzoneRun(bars, 0, NQ, "1m", params({ sec: false }), true))).toMatchObject({ taps: 1, reacts: 0 });
  });

  it("gives the same state stepped bar by bar as run whole", () => {
    const bars = morning();
    const key = "test";
    for (let n = 32; n <= bars.length; n++) tzoneRun(bars.slice(0, n), 0, NQ, "1m", params(), false, key);
    expect(tzoneRun(bars, 0, NQ, "1m", params(), false, key)).toEqual(tzoneRun(bars, 0, NQ, "1m", params()));
  });
});

describe("TZoneIN+: what is drawn", () => {
  it("draws the nearest zone each side, merging those that overlap", () => {
    const S: TzoneState = { zs: [], frz: [], held: [] };
    const zone = (c: number, prim = true) => ({ tf: 1, c, top: c + 4.5, bot: c - 4.5, born: 0, prim, strong: false, side: 1 as const, taps: 0, breaks: 0, reacts: 0, inZ: false, cdir: 0 as const, ext: NaN, extBar: -1, clean: false, waitDir: 0 as const, tapBar: -1, kind: "HVN" as const });
    S.zs.push(zone(20_050), zone(20_020, false), zone(20_024), zone(19_980), zone(19_900), zone(21_000));
    const shown = shownZones(S, 20_000, 1, params(), 100).map((s) => s.zone.c);
    expect(shown).toEqual([20_020, 19_980]);
    expect(shownZones(S, 20_000, 1, params({ perSide: 0 }), 100).map((s) => s.zone.c).sort()).toEqual([19_900, 19_980, 20_024, 20_050]);
    // Secondary zones are a step lighter
    expect(shownZones(S, 20_000, 1, params(), 100)[0].tr).toBe(100 - 14 + 4);
  });

  it("draws each zone as four stacked layers and says the nearest above and below", () => {
    const bars = morning().slice(0, 43);
    const out = tzoneInIndicator.compute(context(bars, "NQ", "1m"), params({ sec: false }));
    const boxes = (out.drawings ?? []).filter((d): d is BoxDrawing => d.kind === "box");
    expect(boxes.length % 4).toBe(0);
    expect(out.tables?.[0].rows[1][1].text).toMatch(/shown · \d+ tracked/);
  });
});

describe("TZoneIN+: the scale", () => {
  it("uses the Pine's numbers for NQ, ES, GC, CL and SI, and the daily ATR elsewhere", () => {
    const bars = morning();
    expect(scaleAt(bars, "MNQ", "auto", "1m")(0)).toBe(1);
    expect(scaleAt(bars, "MES", "auto", "1m")(0)).toBe(0.25);
    expect(scaleAt(bars, "MYM", "nq", "1m")(0)).toBe(1);
    // A market with no number and no daily history yet: close / 30,000
    expect(scaleAt(bars, "MYM", "auto", "1m")(0)).toBeCloseTo(20_000 / 30_000, 9);
    // 20 days of 400-point ranges: the day after 14 of them reads ATR 400, so 1
    const days: Bar[] = [];
    for (let d = 1; d <= 20; d++) days.push({ time: et(d, 10), open: 40_000, high: 40_200, low: 39_800, close: 40_000, volume: 1 });
    const k = scaleAt(days, "MYM", "auto", "1h");
    expect(k(14)).toBeCloseTo(1, 9);
    expect(k(13)).toBeCloseTo(40_000 / 30_000, 9);
  });
});
