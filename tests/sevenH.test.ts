import { describe, expect, it } from "vitest";
import { adrOf, cisdMarks, sessionOf, sevenHIndicator, sevenHPairs, sourceTimeframe } from "@/lib/indicators/sevenH";
import type { BoxDrawing, Drawing, LabelDrawing, LineDrawing, Params } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context, et, flatBars } from "./helpers";

const params = (over: Params = {}): Params => ({ ...sevenHIndicator.defaults, ...over });
const labels = (d: unknown[]) => d.filter((x): x is LabelDrawing => (x as LabelDrawing).kind === "label");
const boxes = (d: Drawing[]) => d.filter((x): x is BoxDrawing & Drawing => x.kind === "box");
const lines = (d: unknown[]) => d.filter((x): x is LineDrawing => (x as LineDrawing).kind === "line");

describe("7h° sessions", () => {
  it("splits the day at 18:00, 01:00, 08:00 and 15:00 New York", () => {
    expect(sessionOf(et(8, 17, 59))).toBe(3);
    expect(sessionOf(et(8, 18, 0))).toBe(0);
    expect(sessionOf(et(9, 0, 59))).toBe(0);
    expect(sessionOf(et(9, 1, 0))).toBe(1);
    expect(sessionOf(et(9, 7, 59))).toBe(1);
    expect(sessionOf(et(9, 8, 0))).toBe(2);
    expect(sessionOf(et(9, 14, 59))).toBe(2);
    expect(sessionOf(et(9, 15, 0))).toBe(3);
  });

  it("reads charts nesting in the hour as they are, others from the largest timeframe nesting in both", () => {
    for (const tf of ["1m", "3m", "5m", "15m", "30m", "1h"] as const) expect(sourceTimeframe(tf)).toBeNull();
    expect(sourceTimeframe("90m")).toBe("30m");
    expect(sourceTimeframe("45m")).toBe("15m");
    expect(sourceTimeframe("4h")).toBe("1h");
    expect(sourceTimeframe("7h")).toBe("1h");
    expect(sourceTimeframe("1D")).toBe("1h");
  });
});

describe("7h° pairs", () => {
  it("pairs futures as the script does, micros with micros", () => {
    expect(sevenHPairs("MNQ", params())).toMatchObject({ p1: "MES", p2: "MYM" });
    expect(sevenHPairs("M2K", params())).toMatchObject({ p1: "MES", p2: "MNQ" });
    expect(sevenHPairs("YM", params())).toMatchObject({ p1: "ES", p2: "NQ" });
    expect(sevenHPairs("MCL", params())).toMatchObject({ p1: "RB", p2: "HO" });
    // Its gold pairs (SIL, OANDA's XAUEUR) are not markets here
    expect(sevenHPairs("MGC", params())).toMatchObject({ p1: "", p2: "" });
    expect(sevenHPairs("MNQ", params({ useSecondPair: false }))).toMatchObject({ p1: "MES", p2: "" });
    expect(sevenHPairs("NQ", params({ pairMode: "Custom", pair1: "NQ", pair2: "RTY", pair2Inv: true }))).toEqual({ p1: "", p2: "RTY", inv1: false, inv2: true });
  });
});

describe("7h° ADR", () => {
  it("averages the completed days' ranges, as of the hour before the newest", () => {
    // Twelve trading days of hourly bars, day d's range 10 + d
    const hours: Bar[] = [];
    for (let d = 0; d < 12; d++)
      for (let h = 0; h < 23; h++) {
        const time = et(1 + d, 18, 0) + h * 3600;
        const range = 10 + d;
        hours.push({ time, open: 100, high: h === 5 ? 100 + range : 100, low: 100, close: 100, volume: 1 });
      }
    // The last day is today: the ten complete before it are days 1-10, ranges 11-20
    expect(adrOf(hours, 10)).toBeCloseTo(15.5);
    // On today's first hour, the ADR is still the one before yesterday was added (days 0-9)
    expect(adrOf(hours.slice(0, 11 * 23 + 1), 10)).toBeCloseTo(14.5);
    expect(adrOf(hours.slice(0, 5 * 23), 10)).toBeNull();
  });
});

describe("7h° CISD", () => {
  it("confirms on a close through the open of the opposing run, its swing the lowest pivot low", () => {
    const row = (o: number, h: number, l: number, c: number, i: number): Bar => ({ time: et(9, 9, 30) + i * 60, open: o, high: h, low: l, close: c, volume: 1 });
    const bars = [
      row(100, 100.5, 99.5, 100, 0),
      row(100, 100.2, 98.8, 99, 1), // down: arms the bullish CISD, level 100
      row(99, 99.1, 97.8, 98, 2), // down: a new low, the level the run's first open (100)
      row(98, 98.2, 96.5, 97, 3), // down: the low, 96.5
      row(97, 99, 96.8, 98.8, 4), // up, below 100
      row(98.8, 100.6, 98.6, 100.4, 5), // closes through 100: confirmed
      row(100.4, 100.8, 100.2, 100.6, 6), // forming
    ];
    const marks = cisdMarks(bars, 0);
    const bull = marks.find((m) => m.bull);
    expect(bull).toMatchObject({ lvl: 100, i1: 1, i2: 6, ext: 96.5, extI: 3, takenI: null });
  });
});

describe("7h° on the chart", () => {
  // MNQ on 5m: the 01:00 session takes the 18:00 session's low (93 under 95) while MES holds its own (47 over 45)
  const mnq = flatBars([8, 9], 100, { "8 20:00": { low: 95 }, "9 03:00": { low: 93 }, "9 09:00": { high: 104 } }).filter((b) => b.time <= et(9, 12, 0));
  const mes = flatBars([8, 9], 50, { "8 20:00": { low: 45 }, "9 03:00": { low: 47 } }).filter((b) => b.time <= et(9, 12, 0));

  it("draws today's 7h candles and the Daily candle right of price, with their titles", () => {
    const ctx = { ...context(mnq, "MNQ"), related: { MES: mes, MYM: [] }, now: et(9, 12, 0) };
    const out = sevenHIndicator.compute(ctx, params());
    const d = out.drawings ?? [];
    const candles = boxes(d).filter((b) => b.role === "candle");
    // 18:00, 01:00 and 08:00, then the Daily candle
    expect(candles).toHaveLength(4);
    expect(Math.min(...candles.map((c) => c.x1))).toBe(mnq.length - 1 + 10);
    const texts = labels(d).map((l) => l.text);
    expect(texts).toEqual(expect.arrayContaining(["18:00", "01:00", "08:00", "7h", "D", "PDH", "PDL"]));
    // 08:00 closes at 15:00: three hours left at noon
    expect(texts).toContain("(3:00:00)");
    expect(out.rightPadding).toBeGreaterThan(10);
  });

  it("marks the 7h SMT on the strip and on the chart, named by the market that held", () => {
    const ctx = { ...context(mnq, "MNQ"), related: { MES: mes, MYM: [] }, now: et(9, 12, 0) };
    const out = sevenHIndicator.compute(ctx, params());
    const texts = labels(out.drawings ?? []).map((l) => l.text);
    expect(texts).toContain("ES 7h");
    expect(texts).toContain("ES");
    const chartLine = lines(out.drawings ?? []).find((l) => l.y1 === 95 && l.y2 === 93 && l.x2 < mnq.length);
    expect(chartLine).toBeDefined();
  });

  it("says so in the info table when a pair has no data", () => {
    const ctx = { ...context(mnq, "MNQ"), related: { MES: mes, MYM: [] }, now: et(9, 12, 0) };
    const out = sevenHIndicator.compute(ctx, params());
    const rows = out.tables?.[0].rows.map((r) => [r[0].text, r[1].text]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["Asset", "MNQ (5m)"],
        ["Session", "08:00"],
        ["SMT", "MES, MYM (no data)"],
      ]),
    );
    expect(out.tables?.[0].position).toBe("bottom-right");
  });
});
