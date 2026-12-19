import { periodOf } from "@/lib/market/periods";
import { formatPrice, pnlForMove, type SymbolInfo } from "@/lib/market/symbols";
import { barOpenUtc, bucketStart } from "@/lib/market/time";
import type { Bar, Timeframe } from "@/lib/market/types";
import { halfLevels, fibPrice, posOf, TEXT_PX, type Drawing, type HorizontalLine, type Note, type Point, type Rectangle } from "./model";

// The maths behind drawings, kept free of the chart library so it can be tested: where a moment sits among the bars,
// where a point lands on another timeframe, which candle price a point catches, what is under the pointer, and how a
// drag reshapes a drawing. Screen positions are the chart pane's pixels.

/** How near, in pixels, the pointer must be to grab a line, an edge or a handle (a finger is less exact) */
export const REACH = { mouse: 6, touch: 14 };
/** How far a press must move before it drags, so a click never moves anything */
export const DRAG_THRESHOLD = 4;

// ── Time and bars ──

/**
 * A moment as a fractional bar index. Between two bars it is interpolated across whatever gap separates them (a
 * weekend); before the first bar or after the last it goes on a bar length at a time, so drawings reach into the empty
 * space past the newest candle.
 */
export function timeToLogical(bars: readonly Bar[], barSeconds: number, time: number): number | null {
  if (bars.length === 0) return null;
  const last = bars.length - 1;
  if (time >= bars[last].time) return last + (time - bars[last].time) / barSeconds;
  if (time <= bars[0].time) return (time - bars[0].time) / barSeconds;
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo + (time - bars[lo].time) / (bars[lo + 1].time - bars[lo].time);
}

/** The inverse of timeToLogical */
export function logicalToTime(bars: readonly Bar[], barSeconds: number, logical: number): number | null {
  if (bars.length === 0) return null;
  const last = bars.length - 1;
  if (logical >= last) return bars[last].time + (logical - last) * barSeconds;
  if (logical <= 0) return bars[0].time + logical * barSeconds;
  const lo = Math.floor(logical);
  return bars[lo].time + (logical - lo) * (bars[lo + 1].time - bars[lo].time);
}

/** The first bar at or after `time` (bars.length when none) */
function firstAtOrAfter(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The span [start, end) of real time the candle labelled `time` covers, `span` seconds long */
function candleWindow(time: number, span: number): { start: number; end: number } {
  if (span >= 7 * 86_400) {
    const start = barOpenUtc(time, "1W");
    return { start, end: start + 7 * 86_400 };
  }
  if (span >= 86_400) {
    const start = barOpenUtc(time, "1D");
    return { start, end: start + 23 * 3600 };
  }
  // A candle closes at 17:00 at the latest, so a short last one of a session never reaches into the next
  const close = periodOf(time, "1D")?.close ?? time + span;
  return { start: time, end: Math.min(time + span, close) };
}

/**
 * Where a point placed on one timeframe sits on this chart's. On a finer chart, a point that caught a candle's price
 * goes on the bar inside that candle that made it (the first whose high or low is that price, else the highest high or
 * lowest low; the first bar for its open, the last for its close), and stays where it is when the chart's bars do not
 * reach the candle. On a longer chart, on the candle holding it. A point placed freely stays on its time.
 */
export function pointOnChart(point: Point, bars: readonly Bar[], timeframe: Timeframe, barSeconds: number, tick: number): Point {
  const span = point.span;
  if (span === undefined || span === barSeconds || bars.length === 0) return point;
  if (span < barSeconds) return { ...point, time: bucketStart(point.time, timeframe), span: barSeconds };
  if (!point.on) return point;
  const { start, end } = candleWindow(point.time, span);
  if (bars[0].time > start) return point;
  const from = firstAtOrAfter(bars, start);
  const to = firstAtOrAfter(bars, end);
  if (from >= to) return point;
  const near = (a: number) => Math.abs(a - point.price) <= tick / 2 + 1e-9;
  let pick = -1;
  if (point.on === "open") pick = from;
  else if (point.on === "close") pick = to - 1;
  else {
    for (let i = from; i < to && pick < 0; i++) if (near(point.on === "high" ? bars[i].high : bars[i].low)) pick = i;
    if (pick < 0) {
      pick = from;
      for (let i = from + 1; i < to; i++) if (point.on === "high" ? bars[i].high > bars[pick].high : bars[i].low < bars[pick].low) pick = i;
    }
  }
  return { ...point, time: bars[pick].time, span: barSeconds };
}

/** A drawing as this chart draws it: each point by `pointOnChart` */
export function drawingOnChart(drawing: Drawing, bars: readonly Bar[], timeframe: Timeframe, barSeconds: number, tick: number): Drawing {
  const on = (p: Point) => pointOnChart(p, bars, timeframe, barSeconds, tick);
  switch (drawing.kind) {
    case "hline":
      return drawing.from ? { ...drawing, from: on(drawing.from) } : drawing;
    case "vline":
      return drawing;
    case "text":
      return { ...drawing, at: on(drawing.at), ...(drawing.to && { to: on(drawing.to) }) };
    default:
      return { ...drawing, a: on(drawing.a), b: on(drawing.b) };
  }
}

// ── Catching candles ──

/** How near, in pixels, a point must come to a candle's price to catch it when the magnet is on "near" */
export const CANDLE_REACH = { mouse: 10, touch: 16 };

export type CandlePart = "high" | "low" | "open" | "close";
const CANDLE_PARTS: CandlePart[] = ["high", "low", "open", "close"];

export interface CandlePoint {
  index: number;
  part: CandlePart;
  price: number;
}

/**
 * The candle price a point catches, if any.
 * - `reach` null (the magnet on "strong"): the nearest of the four prices of the candle under the pointer.
 * - `reach` in pixels ("near"): the nearest wick tip or body edge on screen among the candles around the pointer, not
 *   only the one under it (zoomed out, candles are a few pixels wide), within `reach`.
 */
export function candleSnap(o: {
  bars: readonly Bar[];
  x: number;
  y: number;
  /** The candle under the pointer */
  index: number;
  /** Pixels from one candle to the next */
  spacing: number;
  xOf: (index: number) => number | null;
  yOf: (price: number) => number | null;
  reach: number | null;
}): CandlePoint | null {
  const { bars } = o;
  if (o.reach === null) {
    const bar = bars[o.index];
    if (!bar) return null;
    let best: { part: CandlePart; distance: number } | null = null;
    for (const part of CANDLE_PARTS) {
      const py = o.yOf(bar[part]);
      if (py === null) continue;
      const distance = Math.abs(py - o.y);
      if (!best || distance < best.distance) best = { part, distance };
    }
    return best && { index: o.index, part: best.part, price: bar[best.part] };
  }
  const span = Math.min(12, Math.ceil(o.reach / Math.max(1, o.spacing)));
  let best: { point: CandlePoint; distance: number } | null = null;
  for (let i = Math.max(0, o.index - span); i <= Math.min(bars.length - 1, o.index + span); i++) {
    const px = o.xOf(i);
    if (px === null) continue;
    for (const part of CANDLE_PARTS) {
      const py = o.yOf(bars[i][part]);
      if (py === null) continue;
      const distance = Math.hypot(px - o.x, py - o.y);
      if (distance <= o.reach && (!best || distance < best.distance)) best = { point: { index: i, part, price: bars[i][part] }, distance };
    }
  }
  return best?.point ?? null;
}

/** How near, in pixels, a line's moving end must come to its start's level to snap level */
export const LEVEL_REACH = { mouse: 6, touch: 12 };

/**
 * Where a two-point drawing's moving end lands: with Shift (`straight`) level or vertical, whichever the pointer is
 * nearer; level too within `reach` of the start's level on a long enough line; else on the price the magnet caught
 * (`magnetY`) when it is nearer than the level; else where the pointer is.
 */
export function snapEnd(o: {
  start: { x: number; y: number };
  pointer: { x: number; y: number };
  straight: boolean;
  reach: number;
  magnetY: number | null;
}): "level" | "vertical" | "magnet" | "free" {
  const dx = Math.abs(o.pointer.x - o.start.x);
  const dy = Math.abs(o.pointer.y - o.start.y);
  if (o.straight) return dx >= dy ? "level" : "vertical";
  const nearLevel = dy <= o.reach && dx > o.reach * 2;
  if (nearLevel && (o.magnetY === null || dy <= Math.abs(o.pointer.y - o.magnetY))) return "level";
  return o.magnetY === null ? "free" : "magnet";
}

/**
 * The level a point catches from the trader's other drawings (a level, a box's top, bottom or middle, a Fibonacci level),
 * given their places on screen: the nearest within `reach` pixels, if any.
 */
export function levelSnap(levels: readonly { y: number; price: number }[], y: number, reach: number): { y: number; price: number } | null {
  let best: { y: number; price: number } | null = null;
  for (const level of levels) {
    const distance = Math.abs(level.y - y);
    if (distance <= reach && (!best || distance < Math.abs(best.y - y))) best = level;
  }
  return best;
}

/**
 * The candle price a box's top or bottom catches as it is dragged: the nearest high, low, open or close on screen of the
 * candles from `from` to `to` (the ones the box spans), within `reach` pixels of the pointer's height. Only height
 * counts, so a side catches the wick it lines up with wherever along the box the pointer is.
 */
export function sideSnap(o: { bars: readonly Bar[]; from: number; to: number; y: number; yOf: (price: number) => number | null; reach: number }): CandlePoint | null {
  let best: { point: CandlePoint; distance: number } | null = null;
  const first = Math.max(0, Math.min(o.from, o.to));
  const last = Math.min(o.bars.length - 1, Math.max(o.from, o.to));
  for (let i = first; i <= last; i++) {
    for (const part of CANDLE_PARTS) {
      const py = o.yOf(o.bars[i][part]);
      if (py === null) continue;
      const distance = Math.abs(py - o.y);
      if (distance <= o.reach && (!best || distance < best.distance)) best = { point: { index: i, part, price: o.bars[i][part] }, distance };
    }
  }
  return best?.point ?? null;
}

// ── Fair value gaps ──

export interface Gap {
  /** The middle candle of the three */
  index: number;
  dir: "bull" | "bear";
  top: number;
  bottom: number;
}

/** The gap the three candles round `middle` leave, if they leave one: candle 1's wick and candle 3's not overlapping */
export function gapAt(bars: readonly Bar[], middle: number): Gap | null {
  const one = bars[middle - 1];
  const three = bars[middle + 1];
  if (!one || !three) return null;
  if (one.high < three.low) return { index: middle, dir: "bull", top: three.low, bottom: one.high };
  if (one.low > three.high) return { index: middle, dir: "bear", top: one.low, bottom: three.high };
  return null;
}

/**
 * The fair value gap a click on the chart means: of the gaps whose middle candle is within `reach` candles of the one
 * clicked, the one whose prices hold the pointer's, else the nearest in price, a tie to the candle nearer the click.
 */
export function findGap(bars: readonly Bar[], index: number, price: number, reach = 3): Gap | null {
  let best: { gap: Gap; score: number } | null = null;
  for (let i = index - reach; i <= index + reach; i++) {
    const gap = gapAt(bars, i);
    if (!gap) continue;
    const off = price > gap.top ? price - gap.top : price < gap.bottom ? gap.bottom - price : 0;
    // Inside the gap wins outright; then price distance in the gap's own heights; then candles away
    const score = (off === 0 ? 0 : 1000 + off / Math.max(gap.top - gap.bottom, 1e-9)) + Math.abs(i - index) * 0.01;
    if (!best || score < best.score) best = { gap, score };
  }
  return best?.gap ?? null;
}

/** The two points of a box marking a gap: from candle 1 at the gap's near edge to candle 3 at its far edge */
export function gapBox(bars: readonly Bar[], gap: Gap, barSeconds: number): { a: Point; b: Point } {
  const one = bars[gap.index - 1];
  const three = bars[gap.index + 1];
  const bull = gap.dir === "bull";
  return {
    a: { time: one.time, price: bull ? gap.bottom : gap.top, span: barSeconds, on: bull ? "high" : "low" },
    b: { time: three.time, price: bull ? gap.top : gap.bottom, span: barSeconds, on: bull ? "low" : "high" },
  };
}

/**
 * When a gap marked by a box was filled: the first candle after the box's right side to trade through all of it (a low
 * at or under a bullish gap's bottom, a high at or over a bearish gap's top). Null while it is still open.
 */
export function gapFilledAt(bars: readonly Bar[], box: Pick<Rectangle, "a" | "b" | "fvg">): number | null {
  if (!box.fvg) return null;
  const top = Math.max(box.a.price, box.b.price);
  const bottom = Math.min(box.a.price, box.b.price);
  const after = Math.max(box.a.time, box.b.time);
  for (let i = firstAtOrAfter(bars, after + 1); i < bars.length; i++) {
    if (box.fvg === "bull" ? bars[i].low <= bottom : bars[i].high >= top) return bars[i].time;
  }
  return null;
}

/**
 * When a draw on liquidity was reached: the first candle after the one it was marked on to trade to its price, from the
 * side it sat on (above that candle's close, a high reaching it; below, a low). Null while it stands, and for a level
 * that is not a draw or has no candle to start from
 */
export function drawReachedAt(bars: readonly Bar[], line: Pick<HorizontalLine, "price" | "from" | "draw">): number | null {
  if (!line.draw || !line.from) return null;
  const marked = firstAtOrAfter(bars, line.from.time);
  if (marked >= bars.length) return null;
  // The candle it was marked on holds its time; one marked past the last candle starts from the last
  const at = bars[marked].time > line.from.time && marked > 0 ? marked - 1 : marked;
  const above = line.price >= bars[at].close;
  for (let i = at + 1; i < bars.length; i++) if (above ? bars[i].high >= line.price : bars[i].low <= line.price) return bars[i].time;
  return null;
}

// ── Measuring ──

/** A span of time as a trader reads it: "45m", "2h 5m", "3d 4h" */
export function formatSpan(seconds: number): string {
  const minutes = Math.round(Math.abs(seconds) / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "");

/**
 * What the price range tool measures between two points, in two lines: the move in points, percent and ticks, with
 * what it is worth on one contract; then its length in bars and time.
 */
export function rangeStats(a: Point, b: Point, info: SymbolInfo, bars: readonly Bar[], barSeconds: number): [string, string] {
  const change = b.price - a.price;
  const ticks = Math.round(change / info.tickSize);
  const percent = a.price === 0 ? 0 : (change / a.price) * 100;
  const dollars = Math.abs(pnlForMove(info, "long", a.price, b.price, 1));
  const move = `${signed(change)}${formatPrice(Math.abs(change), info)} (${signed(percent)}${Math.abs(percent).toFixed(2)}%) · ${signed(ticks)}${Math.abs(ticks)} ticks · $${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / contract`;
  const from = timeToLogical(bars, barSeconds, a.time);
  const to = timeToLogical(bars, barSeconds, b.time);
  const count = from === null || to === null ? 0 : Math.round(Math.abs(to - from));
  return [move, `${count} bar${count === 1 ? "" : "s"} · ${formatSpan(b.time - a.time)}`];
}

/** What a box says while it is drawn or reshaped: its top and bottom, its height, and how many bars it spans */
export function boxStats(a: Point, b: Point, info: SymbolInfo, bars: readonly Bar[], barSeconds: number): string[] {
  const top = Math.max(a.price, b.price);
  const bottom = Math.min(a.price, b.price);
  const ticks = Math.round((top - bottom) / info.tickSize);
  const from = timeToLogical(bars, barSeconds, a.time);
  const to = timeToLogical(bars, barSeconds, b.time);
  const count = from === null || to === null ? 0 : Math.round(Math.abs(to - from));
  return [`${formatPrice(top, info)} – ${formatPrice(bottom, info)}`, `${formatPrice(top - bottom, info)} · ${ticks}t · ${count} bar${count === 1 ? "" : "s"}`];
}

/** What a trend line says while it is drawn or dragged: its move, and its length */
export function lineStats(a: Point, b: Point, info: SymbolInfo, bars: readonly Bar[], barSeconds: number, snap: "level" | "vertical" | null): string {
  if (snap === "level") return `Level ${formatPrice(a.price, info)}`;
  if (snap === "vertical") return "Vertical";
  const change = b.price - a.price;
  const ticks = Math.round(change / info.tickSize);
  const from = timeToLogical(bars, barSeconds, a.time);
  const to = timeToLogical(bars, barSeconds, b.time);
  const count = from === null || to === null ? 0 : Math.round(Math.abs(to - from));
  return `${signed(change)}${formatPrice(Math.abs(change), info)} · ${signed(ticks)}${Math.abs(ticks)}t · ${count} bar${count === 1 ? "" : "s"}`;
}

// ── On screen ──

/**
 * The part of a drawing grabbed: a point, a rectangle's other corners (c at a's time and b's price, d the reverse), one
 * of a rectangle's sides (moving it alone), the whole
 */
export type Part = "a" | "b" | "c" | "d" | "to" | "left" | "right" | "top" | "bottom" | "body";
export type Side = "left" | "right" | "top" | "bottom";
export const isSide = (part: Part): part is Side => part === "left" || part === "right" || part === "top" || part === "bottom";

export interface Handle {
  part: Part;
  x: number;
  y: number;
}

export type Segment = [number, number, number, number];

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A drawing placed on screen: what can be grabbed, and where */
export interface Shape {
  id: string;
  /** Lines that grab the whole drawing */
  segments: Segment[];
  handles: Handle[];
  /** A selected box's sides, each grabbed to move that side alone */
  sides?: { part: Side; segment: Segment }[];
  /** An area that grabs the whole drawing once it is selected (a rectangle's inside), or always (a text's words) */
  area?: Box;
  areaAlways?: boolean;
  locked?: boolean;
}

export interface ScreenMap {
  x(time: number): number | null;
  y(price: number): number | null;
  width: number;
  height: number;
  /** Pixel width of words, for a text's box */
  measure(text: string, px: number, bold: boolean, mono?: boolean): number;
  /** When a gap's box was filled (null while open), for a box running right until filled */
  filledAt?(box: Rectangle): number | null;
  /** When a draw on liquidity was reached (null while it stands) */
  reachedAt?(line: HorizontalLine): number | null;
}

/** Where a line through (x1, y1) and (x2, y2) leaves the pane going from the first point through the second */
function toEdge(x1: number, y1: number, x2: number, y2: number, width: number, height: number): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return [x2, y2];
  let t = Infinity;
  if (dx > 0) t = Math.min(t, (width - x1) / dx);
  if (dx < 0) t = Math.min(t, -x1 / dx);
  if (dy > 0) t = Math.min(t, (height - y1) / dy);
  if (dy < 0) t = Math.min(t, -y1 / dy);
  if (!Number.isFinite(t) || t < 1) return [x2, y2];
  return [x1 + dx * t, y1 + dy * t];
}

/** A trend line's drawn segment, carried to the pane's edge as its extension asks */
export function extendSegment(ax: number, ay: number, bx: number, by: number, extend: "none" | "right" | "both", width: number, height: number): Segment {
  if (extend === "none") return [ax, ay, bx, by];
  const end = toEdge(ax, ay, bx, by, width, height);
  if (extend === "right") return [ax, ay, end[0], end[1]];
  const start = toEdge(bx, by, ax, ay, width, height);
  return [start[0], start[1], end[0], end[1]];
}

/** The padding round a text's words, and the gap between its lines */
export const TEXT_PAD = 6;
export const TEXT_LINE = 1.35;

/** The box a text's words take round its point: to its right and centred on it unless placed otherwise (`pos`) */
export function textBox(note: Pick<Note, "text" | "size" | "bold" | "pos" | "mono">, x: number, y: number, measure: ScreenMap["measure"]): Box {
  const px = TEXT_PX[note.size] ?? TEXT_PX.m;
  const lines = (note.text || " ").split("\n");
  const width = Math.max(...lines.map((line) => measure(line || " ", px, note.bold, note.mono))) + TEXT_PAD * 2;
  const height = lines.length * px * TEXT_LINE + TEXT_PAD * 2;
  const pos = posOf(note);
  const left = pos.h === "right" ? x : pos.h === "center" ? x - width / 2 : x - width;
  const top = pos.v === "bottom" ? y : pos.v === "middle" ? y - height / 2 : y - height;
  return { left, top, right: left + width, bottom: top + height };
}

/** Where a box's right side is drawn: its own, the chart's right edge, or the candle that filled the gap */
export function boxRight(box: Rectangle, ownRight: number, map: Pick<ScreenMap, "x" | "width" | "filledAt">): number {
  const extend = box.extend ?? "none";
  if (extend === "none") return ownRight;
  if (extend === "fill") {
    const filled = map.filledAt?.(box);
    if (filled != null) {
      const x = map.x(filled);
      if (x !== null) return Math.max(ownRight, x);
    }
  }
  return Math.max(ownRight, map.width);
}

/** A drawing on screen; null when it cannot be placed (no bars yet, a price off the scale) */
export function shapeOf(drawing: Drawing, map: ScreenMap): Shape | null {
  const base = { id: drawing.id, locked: drawing.locked };
  const xy = (p: Point): [number, number] | null => {
    const x = map.x(p.time);
    const y = map.y(p.price);
    return x === null || y === null ? null : [x, y];
  };
  switch (drawing.kind) {
    case "hline": {
      const y = map.y(drawing.price);
      if (y === null) return null;
      const from = drawing.from ? map.x(drawing.from.time) : 0;
      if (from === null) return null;
      const left = Math.max(0, from);
      return { ...base, segments: [[left, y, map.width, y]], handles: drawing.from ? [{ part: "a", x: from, y }] : [] };
    }
    case "vline": {
      const x = map.x(drawing.time);
      if (x === null) return null;
      return { ...base, segments: [[x, 0, x, map.height]], handles: [] };
    }
    case "text": {
      const at = xy(drawing.at);
      if (!at) return null;
      const area = textBox(drawing, at[0], at[1], map.measure);
      const to = drawing.to ? xy(drawing.to) : null;
      return { ...base, segments: to ? [[at[0], at[1], to[0], to[1]]] : [], handles: to ? [{ part: "to", x: to[0], y: to[1] }] : [], area, areaAlways: true };
    }
    default: {
      const a = xy(drawing.a);
      const b = xy(drawing.b);
      if (!a || !b) return null;
      const handles: Handle[] = [
        { part: "a", x: a[0], y: a[1] },
        { part: "b", x: b[0], y: b[1] },
      ];
      if (drawing.kind === "trend") {
        return { ...base, segments: [extendSegment(a[0], a[1], b[0], b[1], drawing.extend, map.width, map.height)], handles };
      }
      if (drawing.kind === "arrow") return { ...base, segments: [[a[0], a[1], b[0], b[1]]], handles };
      const left = Math.min(a[0], b[0]);
      const right = Math.max(a[0], b[0]);
      const top = Math.min(a[1], b[1]);
      const bottom = Math.max(a[1], b[1]);
      if (drawing.kind === "fib") {
        const end = drawing.extend ? map.width : right;
        const levels: Segment[] = [];
        for (const level of drawing.levels) {
          if (!level.on) continue;
          const y = map.y(fibPrice(drawing, level.value));
          if (y !== null) levels.push([left, y, end, y]);
        }
        return { ...base, segments: [[a[0], a[1], b[0], b[1]], ...levels], handles };
      }
      // A rectangle and a price range: its edges always, its inside once selected; four corners
      handles.push({ part: "c", x: a[0], y: b[1] }, { part: "d", x: b[0], y: a[1] });
      if (drawing.kind === "half") {
        // Its middle line alone until selected, so a range over the candles never stops a press meant for them; then
        // its corners, sides and inside as any box
        const midY = map.y(halfLevels(drawing).mid);
        if (midY === null) return null;
        const end = drawing.extend ? Math.max(right, map.width) : right;
        if (end !== right) for (const h of handles) if (h.x === right) h.x = end;
        const edges: Segment[] = [
          [left, top, end, top],
          [left, bottom, end, bottom],
          [left, top, left, bottom],
          [end, top, end, bottom],
        ];
        return {
          ...base,
          segments: [[left, midY, end, midY]],
          handles: [...handles, { part: "left", x: left, y: (top + bottom) / 2 }, { part: "right", x: end, y: (top + bottom) / 2 }, { part: "top", x: (left + end) / 2, y: top }, { part: "bottom", x: (left + end) / 2, y: bottom }],
          sides: [
            { part: "top", segment: edges[0] },
            { part: "bottom", segment: edges[1] },
            { part: "left", segment: edges[2] },
            { part: "right", segment: edges[3] },
          ],
          area: { left, top, right: end, bottom },
        };
      }
      if (drawing.kind === "range") {
        return {
          ...base,
          segments: [
            [left, top, right, top],
            [left, bottom, right, bottom],
            [left, top, left, bottom],
            [right, top, right, bottom],
          ],
          handles,
          area: { left, top, right, bottom },
        };
      }
      // A box running right is grabbed where it is drawn: its right corners sit on its right side as drawn
      const drawnRight = boxRight(drawing, right, map);
      if (drawnRight !== right) for (const h of handles) if (h.x === right) h.x = drawnRight;
      const mid = (top + bottom) / 2;
      const centre = (left + drawnRight) / 2;
      const edges: Segment[] = [
        [left, top, drawnRight, top],
        [left, bottom, drawnRight, bottom],
        [left, top, left, bottom],
        [drawnRight, top, drawnRight, bottom],
      ];
      return {
        ...base,
        segments: edges,
        handles: [
          ...handles,
          { part: "left", x: left, y: mid },
          { part: "right", x: drawnRight, y: mid },
          { part: "top", x: centre, y: top },
          { part: "bottom", x: centre, y: bottom },
        ],
        sides: [
          { part: "top", segment: edges[0] },
          { part: "bottom", segment: edges[1] },
          { part: "left", segment: edges[2] },
          { part: "right", segment: edges[3] },
        ],
        area: { left, top, right: drawnRight, bottom },
      };
    }
  }
}

export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const inside = (box: Box, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/**
 * What is under the pointer: the selected drawing's handles first, then the nearest line or edge of any drawing, then
 * words, then the selected drawing's inside. Shapes later in the list are drawn on top and win a tie.
 */
export function hitTest(shapes: readonly Shape[], x: number, y: number, reach: number, selected: string | null): { id: string; part: Part } | null {
  const chosen = selected ? shapes.find((s) => s.id === selected) : undefined;
  if (chosen) {
    let best: { part: Part; distance: number } | null = null;
    for (const h of chosen.handles) {
      const distance = Math.hypot(h.x - x, h.y - y);
      if (distance <= reach + 2 && (!best || distance < best.distance)) best = { part: h.part, distance };
    }
    if (best) return { id: chosen.id, part: best.part };
    // A selected box's sides move one side each, the way a box is made wider or taller
    let side: { part: Part; distance: number } | null = null;
    for (const { part, segment } of chosen.sides ?? []) {
      const distance = distanceToSegment(x, y, ...segment);
      if (distance <= reach && (!side || distance < side.distance)) side = { part, distance };
    }
    if (side) return { id: chosen.id, part: side.part };
  }
  let best: { id: string; distance: number } | null = null;
  for (let i = shapes.length - 1; i >= 0; i--) {
    for (const [ax, ay, bx, by] of shapes[i].segments) {
      const distance = distanceToSegment(x, y, ax, ay, bx, by);
      if (distance <= reach && (!best || distance < best.distance)) best = { id: shapes[i].id, distance };
    }
  }
  if (best) return { id: best.id, part: "body" };
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.area && s.areaAlways && inside(s.area, x, y)) return { id: s.id, part: "body" };
  }
  if (chosen?.area && inside(chosen.area, x, y)) return { id: chosen.id, part: "body" };
  return null;
}

// ── Reshaping ──

const shift = (p: Point, dt: number, dp: number): Point => ({ time: p.time + dt, price: p.price + dp });

/**
 * A drawing dragged by one of its parts from `from` to `to`: a point follows the pointer (keeping what it caught when
 * `to` caught a candle), a rectangle's other corners move one edge each way, and the whole moves every point by the
 * same time and price (no longer on a candle's price).
 */
export function dragDrawing(original: Drawing, part: Part, from: Point, to: Point): Drawing {
  const dt = to.time - from.time;
  const dp = to.price - from.price;
  if (part === "body") {
    switch (original.kind) {
      case "hline":
        return { ...original, price: original.price + dp, ...(original.from && { from: shift(original.from, dt, 0) }) };
      case "vline":
        return { ...original, time: original.time + dt };
      case "text":
        return { ...original, at: shift(original.at, dt, dp) };
      default:
        return { ...original, a: shift(original.a, dt, dp), b: shift(original.b, dt, dp) };
    }
  }
  switch (original.kind) {
    case "hline":
      return part === "a" && original.from ? { ...original, price: to.price, from: { time: to.time, price: to.price } } : original;
    case "vline":
      return original;
    case "text":
      return part === "to" ? { ...original, to } : original;
    default: {
      // Moving a box's right side, or a corner on it, sets where it ends: it no longer runs right
      const rightIs = original.a.time > original.b.time ? "a" : "b";
      const unrun = <T extends Drawing>(d: T, moved: "a" | "b" | null): T =>
        moved !== rightIs
          ? d
          : d.kind === "rect" && d.extend && d.extend !== "none"
            ? { ...d, extend: "none" }
            : d.kind === "half" && d.extend
              ? { ...d, extend: undefined }
              : d;
      if (part === "a") return unrun({ ...original, a: to }, "a");
      if (part === "b") return unrun({ ...original, b: to }, "b");
      // c sits at a's time and b's price; d at b's time and a's price
      if (part === "c") return unrun({ ...original, a: { ...original.a, time: to.time, on: undefined }, b: { ...original.b, price: to.price, on: undefined } }, "a");
      if (part === "d") return unrun({ ...original, a: { ...original.a, price: to.price, on: undefined }, b: { ...original.b, time: to.time, on: undefined } }, "b");
      if (isSide(part)) {
        // One side alone: the point on that side takes the pointer's time (left, right) or price (top, bottom)
        const horizontal = part === "left" || part === "right";
        const key: "a" | "b" = horizontal
          ? (part === "left") === original.a.time <= original.b.time
            ? "a"
            : "b"
          : (part === "top") === original.a.price >= original.b.price
            ? "a"
            : "b";
        const p = original[key];
        const moved: Point = horizontal ? { time: to.time, price: p.price, span: to.span ?? p.span } : { time: p.time, price: to.price, span: p.span };
        return unrun({ ...original, [key]: moved }, horizontal ? key : null);
      }
      return original;
    }
  }
}

/** A copy a little later and lower, for duplicating */
export function offsetCopy(drawing: Drawing, dt: number, dp: number, id: string, created: number): Drawing {
  const copy = dragDrawing({ ...drawing, id, created }, "body", { time: 0, price: 0 }, { time: dt, price: dp });
  return { ...copy, locked: false };
}
