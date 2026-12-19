import type { LineStyles } from "./lineStyle";
import type { FlowBubble } from "../market/orderflow";
import type { FlowView } from "../market/orderflowBook";
import type { SymbolInfo } from "../market/symbols";
import type { Bar, Timeframe } from "../market/types";

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

interface InputBase {
  key: string;
  label: string;
  /** Settings with the same group are listed together under this heading */
  group?: string;
  /** Extra explanation shown under the field */
  hint?: string;
  /** A colour setting for these plotted lines (by id): set in the settings' Style section, beside the line, not here */
  lines?: string[];
}

/** The value a colour setting holds when it should follow the chart theme's text colour. */
export const AUTO_COLOR = "auto";

export type InputSpec =
  | (InputBase & { type: "number"; min?: number; max?: number; step?: number })
  /** `allowAuto` lets the value be AUTO_COLOR, so it stays readable in light and dark mode */
  | (InputBase & { type: "color"; allowAuto?: boolean })
  /** Clock time in New York, "HH:MM" */
  | (InputBase & { type: "time" })
  | (InputBase & { type: "boolean" })
  | (InputBase & { type: "text"; placeholder?: string; multiline?: boolean })
  | (InputBase & { type: "select"; options: { value: string; label: string }[] });

/** A plotted series, one value per chart bar (null leaves a gap). Pine: plot() */
export interface PlotLine {
  id: string;
  title: string;
  color: string;
  width?: 1 | 2 | 3 | 4;
  dashed?: boolean;
  values: (number | null)[];
  /** Bar indexes where the line restarts instead of joining the previous bar */
  breaks?: number[];
  /** Drawn as columns from zero (volume, a MACD histogram) rather than a line */
  style?: "line" | "histogram";
  /** Each bar's own colour, where it has one (a histogram's up and down columns) */
  colors?: (string | null)[];
  /** Decimal places its values are shown with; the market's own when absent */
  precision?: number;
}

/** A level across an indicator's own pane (RSI's 70 and 30) */
export interface Guide {
  price: number;
  color: string;
  dashed?: boolean;
}

// Drawings are positioned by bar index rather than time so they can extend
// past the last bar into the empty space on the right, as Pine's line.new()
// and box.new() do with bar_index.

export interface LineDrawing {
  kind: "line";
  /** One of GXV's SMT lines on the main chart, which the chart shows or hides as one (10 Oct 2026) */
  smt?: boolean;
  /**
   * A PSP glow (14 Oct 2026): painted as a soft light along the candle that fades out past its high and low
   * (src/components/chart/glow.ts), at this strength (1 on a light background), `width` across its bright middle
   */
  glow?: number;
  /**
   * A swept level lit (2 Nov 2026, the 6-9's swept high or low, "G · Ignite", picked of three prototypes):
   * painted as a line of embers, and when it was swept on the latest bar a fire runs along it once from the sweep and
   * dies down (src/components/chart/ignite.ts). `key` names the sweep, so the fire runs once however often it is drawn
   */
  ignite?: { key: string; fresh: boolean };
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width?: number;
  dash?: number[];
  /** Continue to the right edge of the chart */
  extendRight?: boolean;
  /** Drawn the chart's full height at x1, as Pine's line with extend.both between two prices at one time (Boom°'s vertical lines) */
  vertical?: boolean;
  label?: string;
  labelColor?: string;
  /** Which side of the line the label sits on. Default "above". */
  labelSide?: "above" | "below";
  /** "after" puts the label to the right of the line's end, level with it */
  labelAt?: "end" | "after";
  /** The label in small italic sans, as AFYZ writes times on his slides, not the chart's monospace */
  labelItalic?: boolean;
  /**
   * Keep the label at the right edge of the view while that edge is inside
   * this line, so scrolling back labels the day being looked at. Hidden when
   * the view's edge is elsewhere, unless `labelWhenPast` keeps it at the end.
   */
  labelFollowsView?: boolean;
  labelWhenPast?: boolean;
  /** The label as a filled tag in its colour, for a level that has to be seen (25 Oct 2026, the overnight's) */
  labelFill?: boolean;
  /** Its price tagged on the price scale in the label's colour (the same); the name stays on the line's own label */
  axisTag?: boolean;
  /**
   * With extendRight, drawn only from this share of the chart's width (from its left edge) to the right edge, held to the
   * screen: a level kept in the strip by the price scale, off the candles (26 Oct 2026, the session profiles' levels over
   * Volume Profile · Right). Where the line starts further right, from there
   */
  pinnedFrom?: number;
}

export interface BoxDrawing {
  kind: "box";
  x1: number;
  x2: number;
  top: number;
  bottom: number;
  fill?: string;
  border?: string;
  borderWidth?: number;
  dash?: number[];
  /** Corners rounded as the slide style's candles are (slideCandles.ts `cornerRadius`) */
  rounded?: boolean;
  /** Drawn behind the candles, as TradingView draws a volume profile's rows (this app's, 24 Oct 2026) */
  behind?: boolean;
  /**
   * Held to the screen rather than the candles (25 Oct 2026, a volume profile's rows at the chart's left edge wherever it is
   * scrolled): from and to as shares of the chart's width from its left edge; x1 and x2 are not read. Behind boxes only
   */
  pinned?: {
    from: number;
    to: number;
    /** Drawn as a bar this many pixels tall at the row's middle, so rows read as thin lines with gaps (26 Oct 2026) */
    thick?: number;
  };
}

export interface LabelDrawing {
  kind: "label";
  /** An SMT line's label (see LineDrawing.smt) */
  smt?: boolean;
  /** A level's name (PDL, EQL, RH, IDH), which the chart's "Level names" switch takes off with every line's own label */
  name?: boolean;
  x: number;
  y: number;
  /** "\n" starts a new line */
  text: string;
  color: string;
  align?: "left" | "center" | "right";
  baseline?: "top" | "middle" | "bottom";
  /** Font size in pixels. Default 11. */
  size?: number;
  /** Default true */
  bold?: boolean;
  /** Extra vertical shift in pixels, e.g. to stack a second label on the first */
  dy?: number;
  /** Extra horizontal shift in pixels, e.g. a gap past the end of the line it names */
  dx?: number;
  /**
   * Centred on its price by its capitals' height rather than the em box's middle (which leaves capitals a pixel or two
   * low), so a name beside a line reads exactly level with it (5 Nov 2026, as the drawings' words "after" a line are)
   */
  capCentre?: boolean;
  /** Shown when the pointer is over the label (or a finger taps it): a title, then sentences (this app's) */
  hint?: string[];
  /** The hover's short card (16 Oct 2026: the hover was a ton of text); `hint` stays as every reason, behind Shift */
  brief?: HintBrief;
  /** A circle of this colour round a one-line label (this app's: a ✓ at a key level) */
  ring?: string;
  /** The ring dashed (a ✓ at a compared market's key level rather than this market's) */
  ringDashed?: boolean;
  /** The ring a circle of dots, as AFYZ marks a precision swing point on his slides (Model mode, 23 Oct 2026) */
  ringDots?: boolean;
  /** A panel of this colour behind the text, so it reads over candles (this app's: the session candles' labels) */
  backdrop?: string;
  /** A click opens this setup (a slide key: GXV's ✓ and ○, 9 Oct 2026) */
  setup?: string;
}

/**
 * A chip heading a span of bars (this app's, 8 Oct 2026: GXV's pane labels, which were plain text): a title, a line
 * beside it, a bar along its foot filling as `progress` runs, lit when pointed at, and when it names a timeframe a
 * button that puts the chart on it
 */
export interface TagDrawing {
  kind: "tag";
  /** The span it heads, as bar indexes; it sits centred over it and at least as wide */
  x1: number;
  x2: number;
  /** The price it sits above (`above`) or below */
  y: number;
  above: boolean;
  /** Pixels clear of that price */
  gap?: number;
  title: string;
  sub?: string;
  /** 0 to 1 */
  progress?: number;
  /** The title's colour, the line's, the chip's own, and the bar's and the lit edge's */
  color: string;
  muted: string;
  background: string;
  accent: string;
  /** A click puts the chart on this timeframe */
  timeframe?: string;
  /** Shown when pointed at, as a label's */
  hint?: string[];
}

/**
 * Which part of an indicator a drawing belongs to, so the chart can hide that part alone while the indicator still reads
 * (21 Oct 2026, the chart's layers): GXV's panes, their gaps, PSP glow and ✓ and ○; "sweep" for its sweeps on the main
 * chart, which are drawn in a pane's turn but stay with the chart when the panes are hidden; "volumeBars" for the volume
 * profiles' rows held at the right (26 Oct 2026), shown and hidden at once by V while their levels stay
 */
export type DrawingPart = "pane" | "paneGap" | "psp" | "tick" | "sweep" | "volumeBars";

/**
 * What a drawing is, for the slide candle style (25 Nov 2026, src/components/chart/slideCandles.ts `slideScene`): an HTF
 * candle's body or wick (`up` its way), or a fair value gap's box, middle line or name, restyled to the slide's look
 */
export type DrawingRole = "candle" | "wick" | "gap" | "gapMid" | "gapLabel";

export type Drawing = (LineDrawing | BoxDrawing | LabelDrawing | TagDrawing) & {
  part?: DrawingPart;
  role?: DrawingRole;
  /** An up candle (role "candle" or "wick") */
  up?: boolean;
  /** Painted this strong, 0 to 1: its indicator's opacity (`IndicatorInstance.opacity`), set by the chart */
  alpha?: number;
  /** A volume bar's profile, for V to show one at a time (`ChartAppearance.volumeShow`) */
  column?: VolumeColumn;
};

/** The volume profiles held at the right: last week's, today's (Volume Profile · Right's own), the overnight's, the previous day's */
export type VolumeColumn = "week" | "today" | "overnight" | "pd";

/** A GXV pane's candles as placed on the chart (bar indexes, prices), for the chart to find the candle under the pointer */
export interface PaneCandles {
  tf: string;
  candles: { start: number; close: number; left: number; right: number; high: number; low: number }[];
}

export interface TableCell {
  text: string;
  color?: string;
  background?: string;
  bold?: boolean;
  /** Draws a rule of this colour along the bottom of the cell */
  underline?: string;
}

/** A small grid pinned to a corner of the chart. Pine: table.new() */
export interface TableOutput {
  position: "top-right" | "top-left" | "bottom-right" | "bottom-left" | "top-center" | "bottom-center";
  rows: TableCell[][];
  /** "none" draws the text alone, with no panel behind it */
  background?: string;
  border?: string;
  /** How text sits in each cell. Default "left". */
  align?: "left" | "center";
  /** Font size in pixels. Default 11. */
  size?: number;
  /**
   * A table that folds out of the way (this app's, 22 Oct 2026): a click on its first row folds it to `rows`, a line or
   * two saying the most, and a click on that opens it again; the chart keeps which are folded by `key`
   */
  fold?: { key: string; rows: TableCell[][] };
}

/** Something an indicator found that the chart may call out as it happens (GXV's SMTs) */
export interface IndicatorEvent {
  /** The same each time it is found, so a chart can tell a new one */
  id: string;
  /**
   * "cic": a crack in correlation GXV's panes mark, two-stage (✓) or one-stage continuing (○); "ss": a 2H-12H candle
   * with no mark whose low or high had, on 1H, 30m or 15m, a two-stage crack or a one-stage one with a strength switch;
   * "alert": one of an indicator's own alerts (Boom°'s), called out on the chart as TradingView would send it
   */
  kind: "smt" | "cic" | "ss" | "sync" | "alert";
  /** For an "alert": the name its callout is badged with (Boom°'s when absent) */
  badge?: string;
  /** For a "cic": the pane, the stage, and the lower pane it was found on when not its own */
  tf?: string;
  stage?: 1 | 2;
  found?: string;
  /** 1 bullish (at the lows), -1 bearish (at the highs) */
  dir: 1 | -1;
  /** "15m SMT with ES at the lows" */
  text: string;
  /** When it formed: the open of the bar of its second swing (unix seconds) */
  at: number;
  /** A "cic" ✓ at a key level: which ("the 1H gap 6,710.25-6,712.50 (02:00)") */
  level?: string;
  /** That key level is a compared market's ("NQ: ..."), not this one's */
  levelPaired?: boolean;
  /** A "cic" ✓: the candle the lecture trades it on, or a gap after a failure swing with no strength switch */
  play?: "C2" | "C3" | "gap" | "cont";
  /** A "cic" ✓: how the strength switched ("none" for no switch yet) */
  switch?: "psp" | "smt" | "none";
  /** A "cic" ✓ at a failure swing: the market that held did so by a hair */
  failure?: boolean;
  /** A "cic" ✓ Garrett would call likely fake: the market that swept has not reversed, or one that held has a wickless candle */
  fake?: "lagging" | "wickless";
  /** A "cic" ✓ whose market that swept is moving away harder than one that held (true), or not yet (false) */
  away?: boolean;
  /** A "cic" ✓ by Garrett's will-it-break filter: its SMT likely breaks (a retracement), holds (a reversal) or neither */
  brk?: "breaks" | "holds" | "mixed";
  /** Which market Garrett would trade, and which way */
  trade?: { market: string; dir: 1 | -1 };
  /** Jay's range read: the markets that held at or short of EQ of their own ranges (spaced), close to the swing (failure), or between */
  jay?: "spaced" | "between" | "failure";
  /** A "cic" ✓ under standing ✓ the same way on higher timeframes: their names ("4H", "1D") */
  stack?: string[];
  /** A "cic" mark during its continuation (C3 or C4): held C2's half, came into the gap, its type, an SMT fill, the ideal sequence */
  cont?: {
    held: boolean;
    gap: boolean;
    type: 1 | 2 | null;
    fill: boolean;
    ideal: boolean;
    crack?: "both" | "fill" | "smt" | "psp" | "none" | null;
    /** The forming candle's range so far, and the half its gap sits in (XYJ's premium and discount, 14 Oct 2026) */
    range?: { high: number; low: number };
    zone?: "discount" | "premium";
  };
  /** A "cic" ○ continuing a plain C2 (no ✓), drawn grey */
  plain?: boolean;
  /** A "cic" ✓ lingering at its level */
  linger?: boolean;
  /** An "ss": what each lower timeframe read, a two-stage ("2s") or a strength switch ("ss", and how it switched) */
  ss?: { tf: string; kind: "2s" | "ss"; switch?: "psp" | "smt" }[];
  /**
   * A "sync" (src/lib/gxt/sync.ts): asset synchronization at an SMT, `dir` the way the markets are expected to expand;
   * the SMT's side (1 at the lows), who took the level and who held, who has broken it since
   */
  sync?: {
    kind: "ftm" | "break" | "middle";
    side: 1 | -1;
    leaders: string[];
    holders: string[];
    broke: string[];
    middle?: string;
    lagging?: string;
    decoupled: boolean;
    trigger?: boolean;
  };
}

/** A ✓ or ○ the crack radar found on a timeframe GXV shows no pane for (this app's) */
export interface RadarMark {
  dir: 1 | -1;
  stage: 1 | 2;
  /** The lower pane a ✓ was found on, when not its own */
  found: string;
  /** Against GXV's bias, so shown faded */
  against: boolean;
  /** The candle's open (unix seconds), and its place among those kept, newest 0 */
  at: number;
  candle: number;
  color: string;
  /** A title, then sentences, as on a pane's mark */
  hint: string[];
  /** A ✓ at a key level: which (a compared market's named first, "NQ: ...") */
  level?: string;
  /** That level is a compared market's, not this one's */
  levelPaired?: boolean;
  /** A ✓: the candle the lecture trades it on, or a gap */
  play?: "C2" | "C3" | "gap" | "cont";
  /** A ✓: how the strength switched ("none" for no switch yet) */
  switch?: "psp" | "smt" | "none";
  /** A ✓ at a failure swing */
  failure?: boolean;
  /** Garrett's likely fake: not reversing, or a wickless candle on a market that held */
  fake?: "lagging" | "wickless";
  /** The market that swept moving away harder than one that held */
  away?: boolean;
  /** Garrett's will-it-break filter */
  brk?: "breaks" | "holds" | "mixed";
  /** Which market Garrett would trade, and which way */
  trade?: { market: string; dir: 1 | -1 };
  /** Jay's range read: the markets that held at or short of EQ of their own ranges (spaced), close to the swing (failure), or between */
  jay?: "spaced" | "between" | "failure";
  /** A ✓ under standing ✓ the same way on higher timeframes */
  stack?: string[];
  /** A ✓'s stops: past the swing (the true invalidation), past C3's wick so far while in C3, past the pullback in the gap (IRL); a ○'s, the last */
  stops?: { kind: "swing" | "wick" | "irl"; price: number }[];
  /** During its continuation (C3 or C4): C2's midpoint, the gap and each market's gap at the same candles, and what they did */
  cont?: CrackCont;
  /** A ○ continuing a plain C2 (no ✓), drawn grey */
  plain?: boolean;
  /** A ✓ lingering at its level */
  linger?: boolean;
  /** Not a mark: a candle with none, read on the lower timeframes ("15m SS, 30m 2S"; the Lathyrus one pager) */
  ss?: string;
  /** Not a mark: asset synchronization at an SMT on this candle, and the way it expects the markets to go */
  sync?: { kind: "ftm" | "break" | "middle"; dir: 1 | -1 };
  /** The setup view (9 Oct 2026): the stages on the slide's candles (1 the first crack, 2 the confirming one), the variant as the lectures name it */
  stages?: { candle: number; n: 1 | 2; text: string }[];
  variant?: string;
  /** Its key level: the price (a gap's top and bottom), when it formed, in words, and whether it was a compared market's (then in that market's prices) */
  keyLevel?: { top: number; bottom: number; at: number; text: string; paired: boolean };
}

/** A ✓'s continuation as the deck shows it (src/lib/gxt/continuation.ts) */
export interface CrackCont {
  phase: "C3" | "C4";
  eq: number;
  held: boolean;
  deep: boolean;
  gap: { tf: string; top: number; bottom: number; text: string } | null;
  touched: boolean;
  type: 1 | 2 | null;
  fill: { into: string[]; held: string[] } | null;
  /** The crack in the gap: at it (an SMT fill), in it (an SMT or a PSP), both, none yet, or null before price came into it */
  crack: "both" | "fill" | "smt" | "psp" | "none" | null;
  ideal: boolean;
  gaps: Record<string, { top: number; bottom: number }>;
  /** The forming candle's range so far and the half the gap sits in (XYJ's premium and discount, 14 Oct 2026) */
  range?: { high: number; low: number };
  zone?: "discount" | "premium" | null;
}

/** One timeframe the radar watches; not ready while the chart has too little history for it */
export interface RadarTimeframe {
  tf: string;
  label: string;
  ready: boolean;
  marks: RadarMark[];
}

/** A candle on a crack deck slide */
export interface DeckCandle {
  /** Open time, unix seconds */
  ot: number;
  o: number;
  h: number;
  l: number;
  c: number;
  closed: boolean;
}

/**
 * One live ✓ or ○ on a GXV timeframe, a pane's or the radar's, with the candles that show it on each market (this
 * app's crack deck, 5 Oct 2026): the last few candles, oldest first, and each compared market's over the same periods
 */
export interface CrackSlide {
  /** Market, timeframe, candle, side and stage */
  key: string;
  market: string;
  tf: string;
  label: string;
  /** The timeframe whose candles are shown: a lower pane's for a ✓ found there */
  shownTf: string;
  source: "pane" | "radar";
  mark: RadarMark;
  /** The mark's candle among `candles`, and the candle its SMT was against: the one before, or the swing further back */
  at: number;
  before: number;
  candles: DeckCandle[];
  /** Each compared market's candles at the same opens (an inverse one upside down, as GXV compares it) */
  pairs: { name: string; inverse: boolean; candles: (DeckCandle | null)[] }[];
  /** The stages on the candles: "SMT", "PSP" */
  tags: { candle: number; text: string }[];
  /** The mark's candle's low (a bullish one) or high: it stands until price trades through */
  level: number;
  /** When the mark's candle closes (unix seconds) */
  closesAt: number;
  /** The market's last price */
  last: number;
  /** GXV's bias then: 1, -1 or 0 */
  bias: number;
}

/**
 * A price level an indicator stands behind, as data (10 Oct 2026, the chart views): the clean view draws only the
 * nearest of every source's levels, merged and ranked by one picker (src/lib/gxt/levelPicker.ts), and keeps the rest
 * as tags on the price scale. Only today's: the levels in force now
 */
export interface ChartLevel {
  price: number;
  /** How the chart names it: "PDH", "6-9 high", "GEX call wall" */
  name: string;
  /** 1 strongest (the 18:00 open, yesterday's high and low) to 4 (the outer projections, minor strikes) */
  rank: 1 | 2 | 3 | 4;
  /** The bar it starts from */
  from: number;
  color?: string;
}

/** Order flow bubbles (26 Oct 2026), painted by the chart's flow layer: only those on screen, sized at paint time */
export interface BubbleOutput {
  list: FlowBubble[];
  /** The volume drawn at the largest size */
  full: number;
  buy: string;
  sell: string;
  mixed: string;
  /** The share bought (or sold) at which a bubble takes that side's colour */
  share: number;
  /** The largest bubble's radius in pixels, held to the candles' spacing */
  maxRadius: number;
  /** Its volume written in a bubble large enough */
  numbers: boolean;
}

/** A candle's own colours (Delta candles, 26 Oct 2026), by its time */
export interface CandleColor {
  time: number;
  body: string;
  border: string;
  wick: string;
}

export interface IndicatorOutput {
  /** Levels across its own pane (`IndicatorDefinition.pane` "own") */
  guides?: Guide[];
  /** Order flow bubbles */
  bubbles?: BubbleOutput;
  /** Candles drawn in their own colours */
  candleColors?: CandleColor[];
  /** GXV's panes' candles where they are drawn (this app's, for drilling into a candle) */
  panes?: PaneCandles[];
  lines?: PlotLine[];
  drawings?: Drawing[];
  /** Today's levels, for the chart views' level picker */
  levels?: ChartLevel[];
  tables?: TableOutput[];
  /** What it found, for the chart to call out when one is new */
  events?: IndicatorEvent[];
  /** Empty bars the indicator needs to the right of price for its drawings */
  rightPadding?: number;
  /** GXV's crack radar (this app's) */
  radar?: RadarTimeframe[];
  /** GXV's live cracks with their candles, for the crack deck (this app's) */
  deck?: CrackSlide[];
  /** Every ✓ and ○ GXV drew, with its candles, for the setup view (this app's, 9 Oct 2026) */
  setups?: CrackSlide[];
}

export interface ChartPalette {
  text: string;
  muted: string;
  background: string;
  candleUpBody: string;
  candleUpBorder: string;
  candleDownBody: string;
  candleDownBorder: string;
}

export interface IndicatorContext {
  bars: Bar[];
  timeframe: Timeframe;
  symbol: SymbolInfo;
  palette: ChartPalette;
  /** Whatever the definition's `loadData` resolved to; undefined until it has */
  data?: unknown;
  /** Bars of other symbols the definition asked for in `relatedSymbols`, same timeframe */
  related?: Record<string, Bar[]>;
  /**
   * This market's bars on the shorter timeframe the definition asked for in `lowerTimeframe` (this app's, 24 Oct 2026: a
   * volume profile reads finer bars than the chart's, as TradingView's do), once loaded. Live, so in a replay it runs
   * past `now`: whatever reads it stops there
   */
  lower?: { timeframe: Timeframe; bars: readonly Bar[] };
  /**
   * This market's bars on the other timeframes the definition asked for in `alsoReads` (3 Dec 2026, the relevant swings'
   * daily candles and their bodies' 15m), by timeframe, once loaded; the chart's own where it asked for the chart's.
   * In a replay, those opening by its moment: the newest can run past it, so whatever reads them leaves it out
   */
  also?: Partial<Record<Timeframe, readonly Bar[]>>;
  /**
   * The moment the chart shows (unix seconds) while it replays the past;
   * undefined when live, where the clock says what time it is. Anything
   * counting time (a candle's time left) counts from this.
   */
  now?: number;
  /**
   * A practice drill is asking for a read this indicator would give away, so
   * it holds that back until the call is made (GXV: its bias, which also
   * filters what it draws, and its C1-C3 labels and C3 colouring).
   */
  quiz?: { bias?: boolean; formations?: boolean; cracks?: boolean };
  /** A blind practice session: anything written on the chart names the weekday, never the date */
  blind?: boolean;
  /** A timeframe the trader is looking at from GXV's crack radar, shown as a pane beside the others (this app's) */
  peek?: string;
  /**
   * A background run for another market (the deck's group markets, the Scan; 8 Oct 2026, after the chart froze in a live
   * trade): only what those read is worked out (GXV skips the lower timeframes' reads and asset synchronization)
   */
  lean?: boolean;
  /**
   * No higher-timeframe panels past the price on this chart (10 Nov 2026): the workspace's triad panel shows them for
   * every market, or the chart is not the one worked on. The indicator still reads everything
   */
  noPanes?: boolean;
  /** The trader's gaps switched off (G, 9 Oct 2026): GXV leaves out its pane gaps and continuation bands */
  hideGaps?: boolean;
  /** The market's recorded order flow up to the chart's moment, for a definition with `orderflow` (26 Oct 2026) */
  flow?: FlowView;
}

export interface IndicatorDefinition {
  id: string;
  name: string;
  description: string;
  inputs: InputSpec[];
  defaults: Params;
  /** Short text shown after the name in the chart legend, e.g. "21" */
  summary?(params: Params): string;
  /** Fetches data the indicator needs from outside the chart (Pine: a pasted or embedded data block) */
  loadData?(symbol: SymbolInfo): Promise<unknown>;
  /** Other symbols whose bars the indicator compares against (Pine: request.security) */
  relatedSymbols?(symbol: SymbolInfo, params: Params): string[];
  /**
   * The timeframe the `relatedSymbols` are read on, given the chart's (10 Dec 2026, 7h°: on a 4H chart its pairs' 1H
   * bars, as Pine's request.security_lower_tf); the chart's when absent
   */
  relatedTimeframe?(chart: Timeframe, params: Params): Timeframe;
  /** A shorter timeframe of this market it reads too, given the chart's (Pine: request.security_lower_tf); null for none */
  lowerTimeframe?(chart: Timeframe, params: Params): Timeframe | null;
  /** Other timeframes of this market it reads too (`IndicatorContext.also`), held while it is on */
  alsoReads?(chart: Timeframe, params: Params): Timeframe[];
  /** Reads the market's recorded order flow (`IndicatorContext.flow`): the chart holds it while the indicator is on */
  orderflow?: boolean;
  /** Drawn in a pane of its own under the price (RSI, MACD, volume), its lines on their own scale */
  pane?: "own";
  /** Listed under this heading when adding one: the standards everyone knows, or the community's ports */
  kind?: "standard" | "community";
  compute(ctx: IndicatorContext, params: Params): IndicatorOutput;
}

/** Resolves a colour setting, mapping AUTO_COLOR to the theme's text colour. */
export function resolveColor(value: ParamValue | undefined, palette: ChartPalette): string {
  return value === undefined || value === AUTO_COLOR ? palette.text : String(value);
}

/** Adds transparency to a #rrggbb colour; other formats are returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return color;
  const n = parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * A colour made fainter by `k` (0 to 1): a hex colour, with or without its own alpha, or an rgb() / rgba() one; anything
 * else (a name, a gradient) as it was
 */
export function fadeColor(color: string, k: number): string {
  if (k >= 1) return color;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const n = parseInt(h.slice(0, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${+(a * k).toFixed(3)})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(color);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${+((rgb[4] === undefined ? 1 : Number(rgb[4])) * k).toFixed(3)})`;
  return color;
}

/** One indicator placed on a chart. */
export interface IndicatorInstance {
  instanceId: string;
  definitionId: string;
  params: Params;
  visible: boolean;
  /** How strong the whole indicator is drawn, 0.1 to 1 (26 Oct 2026, asked for as a fade for each indicator); 1 when absent */
  opacity?: number;
  /** Its plotted lines' colours, thickness, dashes or hidden, by line id (lineStyle.ts); as the indicator draws them when absent */
  lines?: LineStyles;
}

/**
 * A hover's short card (this app's, 16 Oct 2026, asked for as "s-tier and clear" after the ✓ hover had grown to a dozen
 * sentences): what it is, what to do now, how it cracked in a line, a few labelled facts, and warnings. The sentences
 * (`LabelDrawing.hint`) stay behind Shift.
 */
export interface HintBrief {
  /** "✓", "○" or "SMT" */
  mark: string;
  /** The mark's colour on the chart */
  color?: string;
  /** "1H 10:00" */
  title: string;
  /** The way it points, when it points one */
  side?: "long" | "short";
  /** What to do now, when it says something */
  verdict?: { text: string; tone: "go" | "wait" | "off" };
  /** How it formed, in a line */
  sub?: string;
  rows: { label: string; value: string; tone?: "good" | "warn" | "muted" }[];
  /** Short warnings */
  flags?: string[];
  /** The last line, in place of the setup view's hint (the order flow radar's: what it was compared with) */
  footer?: string;
}
