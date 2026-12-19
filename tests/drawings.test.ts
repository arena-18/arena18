import { describe, expect, it } from "vitest";
import {
  candleSnap,
  dragDrawing,
  extendSegment,
  findGap,
  gapBox,
  gapFilledAt,
  hitTest,
  levelSnap,
  sideSnap,
  textBox,
  logicalToTime,
  pointOnChart,
  rangeStats,
  shapeOf,
  snapEnd,
  timeToLogical,
  type ScreenMap,
} from "@/lib/drawings/geometry";
import { fibPrice, FIB_LEVELS, shownChoice, shownFor, shownOn, type Drawing, type Rectangle, type TrendLine } from "@/lib/drawings/model";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";

const STYLE = { color: "#2962ff", width: 2 as const, dash: "solid" as const };
const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close, volume: 1 });

// 5m bars from a session's 10:00 New York (a Tuesday in Nov 2026, 15:00 UTC)
const T0 = Date.UTC(2026, 10, 10, 15, 0) / 1000;
const fives: Bar[] = Array.from({ length: 48 }, (_, i) => bar(T0 + i * 300, 100 + i, 101 + i, 99 + i, 100.5 + i));

describe("time and bars", () => {
  it("goes from a moment to a bar index and back, past the last bar too", () => {
    expect(timeToLogical(fives, 300, T0 + 600)).toBe(2);
    expect(timeToLogical(fives, 300, T0 + 750)).toBe(2.5);
    const past = T0 + 47 * 300 + 900;
    expect(timeToLogical(fives, 300, past)).toBe(50);
    expect(logicalToTime(fives, 300, 50)).toBe(past);
    expect(logicalToTime(fives, 300, 2.5)).toBe(T0 + 750);
  });

  it("puts a point caught on a longer candle's low on the bar inside it that made it", () => {
    // An hour candle from 10:00 whose low, 97, was made by the 10:25 5m bar
    const bars = fives.map((b, i) => (i === 5 ? { ...b, low: 97 } : b));
    const point = { time: T0, price: 97, span: 3600, on: "low" as const };
    expect(pointOnChart(point, bars, "5m", 300, 0.25)).toEqual({ time: T0 + 1500, price: 97, span: 300, on: "low" });
    // Placed freely, it stays on its time
    expect(pointOnChart({ time: T0, price: 97, span: 3600 }, bars, "5m", 300, 0.25)).toEqual({ time: T0, price: 97, span: 3600 });
  });
});

describe("catching candles", () => {
  const xOf = (i: number) => i * 10;
  const yOf = (p: number) => 1000 - p * 5;
  it("takes the nearest wick tip or body edge within reach, near or not at all", () => {
    // Pointer by bar 3's high (104 → y 480)
    expect(candleSnap({ bars: fives, x: 31, y: 478, index: 3, spacing: 10, xOf, yOf, reach: 10 })).toEqual({ index: 3, part: "high", price: 104 });
    expect(candleSnap({ bars: fives, x: 31, y: 440, index: 3, spacing: 10, xOf, yOf, reach: 10 })).toBeNull();
  });
  it("takes the candle's nearest price however far when strong", () => {
    expect(candleSnap({ bars: fives, x: 31, y: 400, index: 3, spacing: 10, xOf, yOf, reach: null })?.part).toBe("high");
  });
  it("keeps a line level near its start's level, and level or vertical with Shift", () => {
    expect(snapEnd({ start: { x: 0, y: 100 }, pointer: { x: 80, y: 104 }, straight: false, reach: 6, magnetY: null })).toBe("level");
    expect(snapEnd({ start: { x: 0, y: 100 }, pointer: { x: 80, y: 140 }, straight: false, reach: 6, magnetY: null })).toBe("free");
    expect(snapEnd({ start: { x: 0, y: 100 }, pointer: { x: 10, y: 140 }, straight: true, reach: 6, magnetY: null })).toBe("vertical");
  });
});

const map: ScreenMap = { x: (t) => (t - T0) / 30, y: (p) => 1000 - p * 5, width: 400, height: 600, measure: (text, px) => text.length * px * 0.6 };
const line = (extend: TrendLine["extend"]): TrendLine => ({
  id: "t",
  kind: "trend",
  a: { time: T0 + 3000, price: 150 },
  b: { time: T0 + 6000, price: 160 },
  extend,
  style: STYLE,
  created: 0,
});

describe("on screen", () => {
  it("carries a ray to the pane's edge, and an extended line both ways", () => {
    expect(extendSegment(100, 250, 200, 200, "right", 400, 600)).toEqual([100, 250, 400, 100]);
    expect(extendSegment(100, 250, 200, 200, "both", 400, 600)).toEqual([0, 300, 400, 100]);
    const shape = shapeOf(line("none"), map);
    expect(shape?.segments).toEqual([[100, 250, 200, 200]]);
  });

  it("grabs the selected drawing's handle before any line, and a line before a rectangle's inside", () => {
    const rect: Rectangle = { id: "r", kind: "rect", a: { time: T0, price: 140 }, b: { time: T0 + 9000, price: 170 }, fill: 0.1, style: STYLE, created: 0 };
    const shapes = [shapeOf(rect, map)!, shapeOf(line("none"), map)!];
    // On the line's first point: its handle once the line is selected, the line itself otherwise
    expect(hitTest(shapes, 101, 250, 6, "t")).toEqual({ id: "t", part: "a" });
    expect(hitTest(shapes, 150, 225, 6, null)).toEqual({ id: "t", part: "body" });
    // Inside the rectangle, away from the line: only once the rectangle is selected
    expect(hitTest(shapes, 60, 230, 6, null)).toBeNull();
    expect(hitTest(shapes, 60, 230, 6, "r")).toEqual({ id: "r", part: "body" });
    // A rectangle's other corner
    expect(hitTest(shapes, 0, 150, 6, "r")).toEqual({ id: "r", part: "c" });
  });

  it("grabs a text by its words", () => {
    const note: Drawing = { id: "n", kind: "text", at: { time: T0, price: 100 }, text: "PDH", size: "m", bold: false, style: STYLE, created: 0 };
    expect(hitTest([shapeOf(note, map)!], 10, 500, 6, null)).toEqual({ id: "n", part: "body" });
  });
});

describe("reshaping", () => {
  it("moves a rectangle's other corners one edge each way, and the whole by the pointer's move", () => {
    const rect: Rectangle = { id: "r", kind: "rect", a: { time: 0, price: 10 }, b: { time: 100, price: 20 }, fill: 0.1, style: STYLE, created: 0 };
    expect(dragDrawing(rect, "c", { time: 0, price: 20 }, { time: 10, price: 25 })).toMatchObject({ a: { time: 10, price: 10 }, b: { time: 100, price: 25 } });
    expect(dragDrawing(rect, "body", { time: 50, price: 15 }, { time: 60, price: 16 })).toMatchObject({ a: { time: 10, price: 11 }, b: { time: 110, price: 21 } });
  });
  it("moves a horizontal ray's start with its level", () => {
    const ray: Drawing = { id: "h", kind: "hline", price: 50, from: { time: 0, price: 50 }, style: STYLE, created: 0 };
    expect(dragDrawing(ray, "a", { time: 0, price: 50 }, { time: 30, price: 52 })).toMatchObject({ price: 52, from: { time: 30, price: 52 } });
  });
});

describe("Fibonacci, the range tool and visibility", () => {
  it("puts 0 at the move's end and 1 at its start", () => {
    const fib = { a: { time: 0, price: 100 }, b: { time: 1, price: 200 } };
    expect(fibPrice(fib, 0)).toBe(200);
    expect(fibPrice(fib, 1)).toBe(100);
    expect(fibPrice(fib, 0.618)).toBeCloseTo(138.2);
    expect(FIB_LEVELS.filter((l) => l.on).map((l) => l.value)).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  });

  it("measures a move in points, ticks, dollars a contract, bars and time", () => {
    const mnq = getSymbol("MNQ");
    const [move, span] = rangeStats({ time: T0, price: 21000 }, { time: T0 + 3600, price: 21025.5 }, mnq, fives, 300);
    expect(move).toBe("+25.50 (+0.12%) · +102 ticks · $51.00 / contract");
    expect(span).toBe("12 bars · 1h");
  });

  it("shows a drawing on its timeframes only", () => {
    const drawing = { ...line("none"), shown: shownFor("lower", 3600) };
    expect(shownOn(drawing, 300)).toBe(true);
    expect(shownOn(drawing, 14_400)).toBe(false);
    expect(shownChoice(drawing, 3600)).toBe("lower");
    expect(shownChoice(line("none"), 300)).toBe("all");
  });
});

describe("fair value gaps", () => {
  // Three candles leaving a gap up (candle 1's high 104 under candle 3's low 107), then three leaving one down
  const bars: Bar[] = [
    bar(T0, 100, 102, 99, 101),
    bar(T0 + 300, 101, 104, 100, 103),
    bar(T0 + 600, 103, 110, 103, 109),
    bar(T0 + 900, 109, 112, 107, 111),
    bar(T0 + 1200, 111, 111, 106, 106),
    bar(T0 + 1500, 106, 106, 98, 99),
    bar(T0 + 1800, 99, 103, 97, 100),
  ];
  it("catches the gap at the click, the one holding the pointer's price first", () => {
    expect(findGap(bars, 2, 105)).toEqual({ index: 2, dir: "bull", top: 107, bottom: 104 });
    // Candle 5's low 106 over candle 7's high 103: a gap down between them
    expect(findGap(bars, 5, 104.5)).toEqual({ index: 5, dir: "bear", top: 106, bottom: 103 });
    // Off both gaps' prices, the nearer in its own heights wins
    expect(findGap(bars, 3, 108)?.dir).toBe("bull");
    // Candles whose wicks overlap leave none
    expect(findGap([bar(T0, 100, 102, 99, 101), bar(T0 + 300, 101, 104, 100, 103), bar(T0 + 600, 103, 105, 101.5, 104)], 1, 100)).toBeNull();
  });
  it("boxes a gap from candle 1 to candle 3, its points on the wicks that make it", () => {
    const { a, b } = gapBox(bars, findGap(bars, 2, 105)!, 300);
    expect(a).toEqual({ time: T0 + 300, price: 104, span: 300, on: "high" });
    expect(b).toEqual({ time: T0 + 900, price: 107, span: 300, on: "low" });
  });
  it("says when price filled it: a bullish gap's bottom traded, a bearish gap's top", () => {
    const up = { ...gapBox(bars, findGap(bars, 2, 105)!, 300), fvg: "bull" as const };
    expect(gapFilledAt(bars, up)).toBe(T0 + 1500);
    const down = { ...gapBox(bars, findGap(bars, 5, 104.5)!, 300), fvg: "bear" as const };
    expect(gapFilledAt(bars, down)).toBeNull();
    expect(gapFilledAt([...bars, bar(T0 + 2100, 100, 106, 99, 105)], down)).toBe(T0 + 2100);
  });
});

describe("box sides and running right", () => {
  const rect: Rectangle = { id: "r", kind: "rect", a: { time: 0, price: 10 }, b: { time: 100, price: 20 }, fill: 0.1, style: STYLE, created: 0 };
  it("moves one side alone: wider by its right side, taller by its top", () => {
    expect(dragDrawing(rect, "right", { time: 100, price: 15 }, { time: 160, price: 99 })).toMatchObject({ a: { time: 0, price: 10 }, b: { time: 160, price: 20 } });
    expect(dragDrawing(rect, "left", { time: 0, price: 15 }, { time: -30, price: 99 })).toMatchObject({ a: { time: -30, price: 10 }, b: { time: 100, price: 20 } });
    expect(dragDrawing(rect, "top", { time: 50, price: 20 }, { time: 999, price: 22.5 })).toMatchObject({ a: { time: 0, price: 10 }, b: { time: 100, price: 22.5 } });
    // Drawn the other way round, the same sides move
    const flipped: Rectangle = { ...rect, a: rect.b, b: rect.a };
    expect(dragDrawing(flipped, "bottom", { time: 50, price: 10 }, { time: 0, price: 8 })).toMatchObject({ a: { time: 100, price: 20 }, b: { time: 0, price: 8 } });
  });
  it("stops running right once its right side is moved, not its left", () => {
    const running: Rectangle = { ...rect, extend: "fill", fvg: "bull" };
    expect(dragDrawing(running, "right", { time: 100, price: 15 }, { time: 200, price: 15 })).toMatchObject({ extend: "none" });
    expect(dragDrawing(running, "left", { time: 0, price: 15 }, { time: 20, price: 15 })).toMatchObject({ extend: "fill" });
    expect(dragDrawing(running, "d", { time: 100, price: 10 }, { time: 200, price: 12 })).toMatchObject({ extend: "none" });
  });
  it("grabs a selected box's sides to resize, and is drawn to the chart's edge when it runs right", () => {
    const box: Rectangle = { ...rect, a: { time: T0, price: 140 }, b: { time: T0 + 3000, price: 170 }, extend: "right" };
    const shape = shapeOf(box, map)!;
    expect(shape.area?.right).toBe(400);
    // On the right side (the chart's edge), half way down: the side, once selected
    expect(hitTest([shape], 399, 225, 6, "r")).toEqual({ id: "r", part: "right" });
    expect(hitTest([shape], 399, 225, 6, null)).toEqual({ id: "r", part: "body" });
    expect(hitTest([shape], 50, 151, 6, "r")).toEqual({ id: "r", part: "top" });
  });
});

describe("words and levels", () => {
  const measure = (text: string, px: number) => text.length * px * 0.5;
  it("puts a text's words where asked round its point", () => {
    const note = { text: "abcd", size: "m" as const, bold: false };
    // 4 letters at 13px: 26 wide, plus 6 padding each side; one line 17.55 tall plus padding
    expect(textBox(note, 100, 50, measure)).toMatchObject({ left: 100, right: 138 });
    expect(textBox({ ...note, pos: { h: "left", v: "top" } }, 100, 50, measure)).toMatchObject({ left: 62, right: 100, bottom: 50 });
    expect(textBox({ ...note, pos: { h: "center", v: "bottom" } }, 100, 50, measure)).toMatchObject({ left: 81, right: 119, top: 50 });
  });
  it("lines a box's top up with a wick among the candles it spans, by height alone", () => {
    const yOf = (p: number) => 1000 - p * 5;
    // Bar 10's high is 111 (y 445); the pointer a pixel over it, wherever along the box
    expect(sideSnap({ bars: fives, from: 8, to: 10, y: 444, yOf, reach: 10 })).toEqual({ index: 10, part: "high", price: 111 });
    // Outside the box's candles, nothing
    expect(sideSnap({ bars: fives, from: 0, to: 3, y: 444, yOf, reach: 10 })).toBeNull();
  });
  it("catches the nearest of the trader's levels within reach", () => {
    const levels = [
      { y: 100, price: 20 },
      { y: 108, price: 19 },
    ];
    expect(levelSnap(levels, 104.5, 6)).toEqual({ y: 108, price: 19 });
    expect(levelSnap(levels, 120, 6)).toBeNull();
  });
});
