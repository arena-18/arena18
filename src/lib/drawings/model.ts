// What a chart drawing is: its kind, its points (a moment and a price each), and how it looks. Saved per market (MES and
// ES share theirs, as they trade at one price), so nothing here depends on the chart library.

/** A point on the chart: a moment (unix seconds; past the last candle too) and a price */
export interface Point {
  time: number;
  price: number;
  /**
   * The length of the candle it was placed on (seconds) and the price of that candle it caught, if it caught one. On a
   * finer chart the point moves to the bar inside that candle that made the price, so a line drawn between two 4H lows
   * lands on the 5m candles that made them (`pointOnChart`)
   */
  span?: number;
  on?: "high" | "low" | "open" | "close";
}

export type Dash = "solid" | "dashed" | "dotted";
export type Width = 1 | 2 | 3 | 4;
export const WIDTHS: Width[] = [1, 2, 3, 4];
export const DASHES: Dash[] = ["solid", "dashed", "dotted"];

/** The colours offered first; any other can be picked. "auto" is the theme's text colour, readable light or dark */
export const COLORS = ["auto", "#2962ff", "#089981", "#f23645", "#ff9800", "#9c27b0", "#787b86"] as const;
export type Color = string;

export interface Style {
  color: Color;
  width: Width;
  dash: Dash;
}

/**
 * The timeframes a drawing shows on, by bar length in seconds: `min` and `max` inclusive, either open. Absent, every
 * timeframe. "This and lower" keeps a 4H level off the 4H's higher timeframes and on the 5m, as most traders want
 */
export interface Shown {
  min?: number;
  max?: number;
}

/**
 * Where words sit. On a line: along it (left = its left end, centre, right = its right end) and above it, on it (the line
 * broken under them) or below it. In a box: one of nine places inside it (a box too short for them puts top words just
 * above it and bottom words just below). For a text: where the words sit round the point it was placed at.
 */
export interface Align {
  h: "left" | "center" | "right";
  v: "top" | "middle" | "bottom";
}
export const H_ALIGNS: Align["h"][] = ["left", "center", "right"];
export const V_ALIGNS: Align["v"][] = ["top", "middle", "bottom"];

interface Base {
  id: string;
  style: Style;
  /** Words on the line or box */
  label?: string;
  /** Where its words sit; absent, each kind's own place (`labelAlignOf`) */
  labelAlign?: Align;
  /** Its words' size; absent, small */
  labelSize?: TextSize;
  hidden?: boolean;
  /** Not moved or reshaped by a press (still selected by a click) */
  locked?: boolean;
  shown?: Shown;
  /** When it was drawn, ms: the drawings list sorts by it */
  created: number;
}

/** A line through two points: a segment, a ray past `b`, or a line both ways */
export interface TrendLine extends Base {
  kind: "trend";
  a: Point;
  b: Point;
  extend: "none" | "right" | "both";
}

export interface ArrowLine extends Base {
  kind: "arrow";
  a: Point;
  b: Point;
}

/** A level across the chart, or from `from` to the right edge (a horizontal ray) */
export interface HorizontalLine extends Base {
  kind: "hline";
  price: number;
  /** A horizontal ray starts here; absent, the line spans the whole chart */
  from?: Point;
  /**
   * A draw on liquidity (3 Dec 2026, as the private app this edition came from marks one): a ray from the candle it was marked on, named DOL,
   * faded and named "DOL reached" once a candle after that one trades to it (`drawReachedAt`)
   */
  draw?: boolean;
}

export interface VerticalLine extends Base {
  kind: "vline";
  time: number;
}

/** How far a box runs right: to its own right side, to the chart's right edge, or (a gap) until price fills it */
export type BoxExtend = "none" | "right" | "fill";

/** A rectangle corner to corner, shaded inside. A fair value gap is one too, marked with its direction */
export interface Rectangle extends Base {
  kind: "rect";
  a: Point;
  b: Point;
  /** Inside's opacity, 0 to 0.6 */
  fill: number;
  /** Its outline; absent, drawn */
  border?: boolean;
  /** Absent, its own right side */
  extend?: BoxExtend;
  /** A dashed line at its middle price (a gap's consequent encroachment) */
  mid?: boolean;
  /** A fair value gap, caught from three candles by the FVG tool */
  fvg?: "bull" | "bear";
}

/**
 * A halfway range (5 Dec 2026: a line at the halfway
 * point between two points, one of the halves shaded light grey): drawn point to point, a line at the
 * middle price in its colour and the half at its first point `a` shaded grey, or with `shade` "b" the other half
 */
export interface Halfway extends Base {
  kind: "half";
  a: Point;
  b: Point;
  /** The half shaded: the one at `a` when absent, or the one at `b` */
  shade?: "b";
  /** Carried on past its right side to the chart's right edge */
  extend?: boolean;
}

/** A halfway range's middle price, and the prices its shaded half runs between */
export function halfLevels(h: Pick<Halfway, "a" | "b" | "shade">): { mid: number; from: number; to: number } {
  const mid = (h.a.price + h.b.price) / 2;
  return { mid, from: h.shade === "b" ? h.b.price : h.a.price, to: mid };
}

export interface FibLevel {
  value: number;
  on: boolean;
}

/** Fibonacci retracement: from `a` (100%... read as the swing's start) to `b`, each level a line with its ratio and price */
export interface Fib extends Base {
  kind: "fib";
  a: Point;
  b: Point;
  levels: FibLevel[];
  /** The levels run on to the chart's right edge */
  extend: boolean;
}

/** A price and time range measured between two points: points, ticks, %, dollars a contract, bars and time */
export interface Range extends Base {
  kind: "range";
  a: Point;
  b: Point;
}

export type TextSize = "xs" | "s" | "m" | "l" | "xl";
export const TEXT_SIZES: TextSize[] = ["xs", "s", "m", "l", "xl"];
export const TEXT_PX: Record<TextSize, number> = { xs: 10, s: 11, m: 13, l: 17, xl: 22 };

/** Words placed on the chart; a callout also points at `to` */
export interface Note extends Base {
  kind: "text";
  at: Point;
  text: string;
  size: TextSize;
  bold: boolean;
  /** A callout's leader runs from the words to here */
  to?: Point;
  /** Where the words sit round their point; absent, to its right, centred on it */
  pos?: Align;
  /** How lines of more than one line line up; absent, toward the point */
  justify?: Align["h"];
  /** The panel behind the words; absent, shown */
  backdrop?: boolean;
  /** An outline round them */
  frame?: boolean;
  /** In the chart's monospaced font */
  mono?: boolean;
}

/** Where a text's words sit round their point */
export const posOf = (note: Pick<Note, "pos">): Align => note.pos ?? { h: "right", v: "middle" };

/** How a text's lines line up: as asked, else toward its point (words left of it line up on the right) */
export function justifyOf(note: Pick<Note, "pos" | "justify">): Align["h"] {
  if (note.justify) return note.justify;
  const h = posOf(note).h;
  return h === "left" ? "right" : h === "right" ? "left" : "center";
}

/** Where a drawing's words sit when not chosen: over a line's right end, in a box's top left */
export function labelAlignOf(d: Drawing): Align {
  if (d.labelAlign) return d.labelAlign;
  if (d.kind === "rect") return { h: "left", v: "top" };
  if (d.kind === "vline") return { h: "left", v: "top" };
  return { h: "right", v: "top" };
}

export type Drawing = TrendLine | ArrowLine | HorizontalLine | VerticalLine | Rectangle | Halfway | Fib | Range | Note;
export type DrawingKind = Drawing["kind"];

/** What the rail offers. Long and short are the position box the order card already has */
export type Tool =
  "cursor" | "trend" | "ray" | "extended" | "arrow" | "hline" | "hray" | "dol" | "vline" | "rect" | "fvg" | "half" | "fib" | "range" | "text" | "callout" | "long" | "short";

/** How many presses a tool's drawing takes: one point, or two (dragged, or click then click) */
export function pointsFor(tool: Tool): 0 | 1 | 2 {
  if (tool === "cursor" || tool === "long" || tool === "short") return 0;
  // The FVG tool catches a gap with one click, or draws one dragged corner to corner
  if (tool === "hline" || tool === "hray" || tool === "dol" || tool === "vline" || tool === "text") return 1;
  return 2;
}

/** The drawing kind a tool makes */
export function kindOf(tool: Tool): DrawingKind | null {
  switch (tool) {
    case "trend":
    case "ray":
    case "extended":
      return "trend";
    case "hline":
    case "hray":
    case "dol":
      return "hline";
    case "fvg":
      return "rect";
    case "arrow":
    case "vline":
    case "rect":
    case "half":
    case "fib":
    case "range":
      return tool;
    case "text":
    case "callout":
      return "text";
    default:
      return null;
  }
}

export const FIB_LEVELS: FibLevel[] = [
  { value: 0, on: true },
  { value: 0.236, on: true },
  { value: 0.382, on: true },
  { value: 0.5, on: true },
  { value: 0.618, on: true },
  { value: 0.786, on: true },
  { value: 1, on: true },
  { value: 1.272, on: false },
  { value: 1.618, on: false },
  { value: -0.272, on: false },
  { value: -0.618, on: false },
];

/** The price of a Fibonacci level: 0 at `b` (where the move ended), 1 at `a` (where it began), as TradingView reads it */
export function fibPrice(fib: Pick<Fib, "a" | "b">, value: number): number {
  return fib.b.price + (fib.a.price - fib.b.price) * value;
}

/** Each tool's look the first time; after that the last look given to that kind is used (`rememberStyle`) */
export const DEFAULT_STYLES: Record<DrawingKind, Style> = {
  trend: { color: "#2962ff", width: 2, dash: "solid" },
  arrow: { color: "#2962ff", width: 2, dash: "solid" },
  hline: { color: "#ff9800", width: 1, dash: "solid" },
  vline: { color: "#787b86", width: 1, dash: "dashed" },
  rect: { color: "#2962ff", width: 1, dash: "solid" },
  half: { color: "auto", width: 1, dash: "solid" },
  fib: { color: "#787b86", width: 1, dash: "solid" },
  range: { color: "#2962ff", width: 1, dash: "solid" },
  text: { color: "auto", width: 1, dash: "solid" },
};

export function newId(): string {
  return `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Whether a drawing shows on a chart whose bars are `seconds` long */
export function shownOn(drawing: Drawing, seconds: number): boolean {
  const s = drawing.shown;
  if (!s) return true;
  return (s.min === undefined || seconds >= s.min) && (s.max === undefined || seconds <= s.max);
}

export type ShownChoice = "all" | "lower" | "only" | "higher";

/** The visibility a choice gives, read from the timeframe the drawing is set on */
export function shownFor(choice: ShownChoice, seconds: number): Shown | undefined {
  if (choice === "lower") return { max: seconds };
  if (choice === "only") return { min: seconds, max: seconds };
  if (choice === "higher") return { min: seconds };
  return undefined;
}

/** Which choice a drawing's visibility is, read on the chart it is seen on */
export function shownChoice(drawing: Drawing, seconds: number): ShownChoice | "custom" {
  const s = drawing.shown;
  if (!s || (s.min === undefined && s.max === undefined)) return "all";
  if (s.min === undefined && s.max === seconds) return "lower";
  if (s.min === seconds && s.max === seconds) return "only";
  if (s.min === seconds && s.max === undefined) return "higher";
  return "custom";
}

/** A drawing's name for the list and the bar: what it is and, where it says more, its price or words */
export function drawingName(drawing: Drawing): string {
  switch (drawing.kind) {
    case "trend":
      return drawing.extend === "right" ? "Ray" : drawing.extend === "both" ? "Extended line" : "Trend line";
    case "arrow":
      return "Arrow";
    case "hline":
      return drawing.draw ? "Draw on liquidity" : drawing.from ? "Horizontal ray" : "Horizontal line";
    case "vline":
      return "Vertical line";
    case "rect":
      return drawing.fvg === "bull" ? "Bullish FVG" : drawing.fvg === "bear" ? "Bearish FVG" : "Rectangle";
    case "half":
      return "Halfway";
    case "fib":
      return "Fib retracement";
    case "range":
      return "Price range";
    case "text":
      return drawing.to ? "Callout" : "Text";
  }
}

/** Every point of a drawing, for moving it whole */
export function pointsOf(drawing: Drawing): Point[] {
  switch (drawing.kind) {
    case "hline":
      return drawing.from ? [drawing.from] : [];
    case "vline":
      return [];
    case "text":
      return drawing.to ? [drawing.at, drawing.to] : [drawing.at];
    default:
      return [drawing.a, drawing.b];
  }
}

/** A box's look besides its line: what the next box (or the next gap) starts with */
export interface BoxLook {
  fill: number;
  border: boolean;
  extend: BoxExtend;
  mid: boolean;
}

/** A gap's look: a box's, with a colour each way and whether it is named */
export interface GapLook extends BoxLook {
  bull: string;
  bear: string;
  named: boolean;
}

export const DEFAULT_BOX: BoxLook = { fill: 0.12, border: true, extend: "none", mid: false };
/** Gaps start borderless, shaded, running right until filled, as most traders mark them */
export const DEFAULT_GAP: GapLook = { fill: 0.18, border: false, extend: "fill", mid: false, bull: "#089981", bear: "#f23645", named: true };

/** A text's look besides its colour: what the next text starts with */
export interface TextLook {
  size: TextSize;
  bold: boolean;
  pos?: Align;
  justify?: Align["h"];
  backdrop?: boolean;
  frame?: boolean;
  mono?: boolean;
}
export const DEFAULT_TEXT: TextLook = { size: "m", bold: false };

/** A box's look as drawn */
export const boxLookOf = (r: Rectangle): BoxLook => ({ fill: r.fill, border: r.border !== false, extend: r.extend ?? "none", mid: !!r.mid });
