import { describe, expect, it } from "vitest";
import type { BoxDrawing, Drawing, IndicatorContext, LineDrawing } from "@/lib/indicators/types";
import { volumeRightIndicator } from "@/lib/indicators/volumeRight";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { palette } from "./helpers";

// The volume profile at the chart's right edge

// New York wall time on a day of Oct 2026 (UTC-4)
const et = (day: number, hour: number, minute = 0) => Date.UTC(2026, 9, day, hour + 4, minute) / 1000;

// Tuesday 20 Oct from the 18:00 open on Monday to 10:30: most of the volume at 100, a little at 98 and 104
function minutes(): Bar[] {
  const out: Bar[] = [];
  for (let t = et(19, 18); t < et(20, 10, 30); t += 60) {
    const i = (t - et(19, 18)) / 60;
    const price = i % 10 === 0 ? 104 : i % 7 === 0 ? 98 : 100;
    out.push({ time: t, open: price, high: price, low: price, close: price, volume: 10 });
  }
  return out;
}

const ctx = (bars: Bar[], now: number): IndicatorContext => ({ bars, timeframe: "1m", symbol: getSymbol("MES"), palette, lower: { timeframe: "1m", bars }, now });
const rows = (out: ReturnType<typeof volumeRightIndicator.compute>) =>
  (out.drawings ?? []).filter((d): d is BoxDrawing & Pick<Drawing, "part" | "column"> => d.kind === "box" && Boolean(d.pinned));

describe("the volume profile at the right edge", () => {
  it("reads today from the 18:00 open, its rows held to the right edge behind the candles", () => {
    const out = volumeRightIndicator.compute(ctx(minutes(), et(20, 10, 30)), volumeRightIndicator.defaults);
    const drawn = rows(out);
    expect(drawn.length).toBeGreaterThan(2);
    // Every row ends at the same place, 3% short of the right edge, the largest 22% of the chart wide
    expect(new Set(drawn.map((d) => d.pinned!.to)).size).toBe(1);
    expect(drawn[0].pinned!.to).toBeCloseTo(0.97, 10);
    expect(Math.max(...drawn.map((d) => d.pinned!.to - d.pinned!.from))).toBeCloseTo(0.22, 10);
    expect(drawn.every((d) => d.behind && d.pinned!.thick === 2)).toBe(true);
  });

  it("names its POC the VPOC and marks its row", () => {
    const out = volumeRightIndicator.compute(ctx(minutes(), et(20, 10, 30)), volumeRightIndicator.defaults);
    const vpoc = out.levels?.find((l) => l.name === "VPOC");
    expect(vpoc?.price).toBeCloseTo(100, 0);
    const poc = rows(out).find((d) => d.top >= 100 && d.bottom <= 100);
    expect(poc?.fill).toMatch(/^rgba\(232, 180, 0/);
  });

  it("keeps the day just closed up while none trades", () => {
    // 17:30, between the 17:00 close and the 18:00 open: the day that closed is still shown
    const out = volumeRightIndicator.compute(ctx(minutes(), et(20, 17, 30)), volumeRightIndicator.defaults);
    expect(rows(out).length).toBeGreaterThan(2);
    expect(out.levels?.find((l) => l.name === "VPOC")?.price).toBeCloseTo(100, 0);
  });
});

describe("what the right edge reads", () => {
  // Minutes from Monday 18:00 to Tuesday 16:00: the overnight trades at 100, New York at 110
  function day(): Bar[] {
    const out: Bar[] = [];
    for (let t = et(19, 18); t < et(20, 16); t += 60) {
      const price = t < et(20, 9, 30) ? 100 : 110;
      out.push({ time: t, open: price, high: price, low: price, close: price, volume: 10 });
    }
    return out;
  }

  it("reads the overnight that closed at the bell all through New York, as OPOC is read", () => {
    const out = volumeRightIndicator.compute(ctx(day(), et(20, 11)), { ...volumeRightIndicator.defaults, reads: "overnight" });
    expect(out.levels?.find((l) => l.name === "VPOC")?.price).toBeCloseTo(100, 0);
  });

  it("reads the overnight forming before the bell", () => {
    const out = volumeRightIndicator.compute(ctx(day(), et(20, 3)), { ...volumeRightIndicator.defaults, reads: "overnight" });
    expect(out.levels?.find((l) => l.name === "VPOC")?.price).toBeCloseTo(100, 0);
  });
});

describe("the overnight on the right edge's profile", () => {
  const lines = (out: ReturnType<typeof volumeRightIndicator.compute>) => (out.drawings ?? []).filter((d): d is LineDrawing => d.kind === "line");
  // Monday 18:00 to Tuesday 11:00: the overnight trades at 100 (a little at 98 and 104), New York at 110
  function day(): Bar[] {
    const out: Bar[] = [];
    for (let t = et(19, 18); t < et(20, 11); t += 60) {
      const i = (t - et(19, 18)) / 60;
      const price = t >= et(20, 9, 30) ? 110 : i % 10 === 0 ? 104 : i % 7 === 0 ? 98 : 100;
      out.push({ time: t, open: price, high: price, low: price, close: price, volume: 10 });
    }
    return out;
  }

  it("draws its VAH, POC and VAL across the chart from the bell, on filled tags and the price scale", () => {
    const out = volumeRightIndicator.compute(ctx(day(), et(20, 10, 45)), volumeRightIndicator.defaults);
    const opoc = lines(out).find((l) => l.label?.includes("OPOC"))!;
    expect(opoc).toMatchObject({ y1: 100, width: 2, extendRight: true, labelFill: true, axisTag: true });
    expect(day()[opoc.x1].time).toBe(et(20, 9, 30));
    expect(out.levels?.map((l) => l.name)).toEqual(expect.arrayContaining(["OVAH", "OPOC", "OVAL"]));
  });

  it("names them so far while the overnight forms, and leaves them off when asked", () => {
    const forming = volumeRightIndicator.compute(ctx(day(), et(20, 4)), volumeRightIndicator.defaults);
    expect(lines(forming).some((l) => l.label?.includes("OPOC so far"))).toBe(true);
    expect(lines(volumeRightIndicator.compute(ctx(day(), et(20, 10, 45)), { ...volumeRightIndicator.defaults, onLevels: false }))).toEqual([]);
  });

  it("sets its bars just left of this profile when asked", () => {
    const params = { ...volumeRightIndicator.defaults, onBars: true };
    const bars = rows(volumeRightIndicator.compute(ctx(day(), et(20, 10, 45)), params)).filter((d) => d.pinned!.to < 0.97);
    expect(bars.length).toBeGreaterThan(0);
    expect(bars[0].pinned!.to).toBeCloseTo(0.97 - 0.22 - 0.01, 10);
    expect(Math.max(...bars.map((d) => d.pinned!.to - d.pinned!.from))).toBeCloseTo(0.12, 10);
  });
});

describe("the volume bars' switch", () => {
  it("tags every row it holds at the right as volume bars, its levels left untagged", () => {
    const out = volumeRightIndicator.compute(ctx(minutes(), et(20, 10, 30)), { ...volumeRightIndicator.defaults, onBars: true });
    expect(rows(out).every((d) => (d as { part?: string }).part === "volumeBars")).toBe(true);
    expect((out.drawings ?? []).filter((d) => d.kind === "line").every((d) => d.part === undefined)).toBe(true);
  });
});

describe("fainter bars", () => {
  it("scales every row's strength by its setting, the overnight's by its own", () => {
    const alpha = (fill?: string) => Number(/,\s*([\d.]+)\)$/.exec(fill ?? "")?.[1]);
    const full = rows(volumeRightIndicator.compute(ctx(minutes(), et(20, 10, 30)), volumeRightIndicator.defaults));
    const half = rows(volumeRightIndicator.compute(ctx(minutes(), et(20, 10, 30)), { ...volumeRightIndicator.defaults, strength: 50 }));
    expect(half.length).toBe(full.length);
    half.forEach((d, i) => expect(alpha(d.fill)).toBeCloseTo(alpha(full[i].fill) / 2, 5));
  });
});

describe("last week's at the very right", () => {
  // Two weeks of minutes: last week (Sunday 11 Oct 18:00 to Friday 16 Oct 17:00) at 90, this week at 100
  function twoWeeks(): Bar[] {
    const out: Bar[] = [];
    for (let t = et(11, 18); t < et(20, 10, 30); t += 300) {
      const price = t < et(16, 17) ? 90 : 100;
      out.push({ time: t, open: price, high: price + 1, low: price - 1, close: price, volume: 10 });
    }
    return out;
  }
  const c = () => ({ ...ctx(twoWeeks(), et(20, 10, 30)), timeframe: "5m" as const, lower: { timeframe: "5m" as const, bars: twoWeeks() } });

  it("sets last week's bars by the price scale, this profile to its left, each tagged by its profile", () => {
    const drawn = rows(volumeRightIndicator.compute(c(), volumeRightIndicator.defaults));
    const week = drawn.filter((d) => d.column === "week");
    const today = drawn.filter((d) => d.column === "today");
    expect(week.length).toBeGreaterThan(0);
    expect(week.every((d) => Math.abs(d.pinned!.to - 0.97) < 1e-9 && d.top < 95)).toBe(true);
    expect(today.every((d) => Math.abs(d.pinned!.to - (0.97 - 0.12 - 0.01)) < 1e-9)).toBe(true);
  });

  it("leaves it out when asked, this profile back at the edge", () => {
    const drawn = rows(volumeRightIndicator.compute(c(), { ...volumeRightIndicator.defaults, weekBars: false }));
    expect(drawn.some((d) => d.column === "week")).toBe(false);
    expect(drawn.every((d) => Math.abs(d.pinned!.to - 0.97) < 1e-9)).toBe(true);
  });
});
