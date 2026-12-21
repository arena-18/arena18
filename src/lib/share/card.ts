import { aggregateBars } from "../market/aggregate";
import { formatPrice, roundToTick, type SymbolInfo } from "../market/symbols";
import { barWallClock, formatClock } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";

// Share Studio (8 Dec 2026, a user asked for a share card editor to mark up a trade after it is done, and a video of
// the cards with the trade playing out). A card is a finished trade, a window of candles on one timeframe, and the
// marks drawn on it. Marks are kept by time and price, so they stay on their candles however the card is zoomed, shaped
// or animated. This file is the model and its maths; components/share paints it.

export type CardStyle = "clean" | "ink" | "slide";
export type CardFormat = "4x5" | "1x1" | "16x9" | "9x16";
export type Measure = "r" | "ticks" | "usd";

export const FORMATS: Record<CardFormat, { w: number; h: number; name: string }> = {
  "4x5": { w: 1080, h: 1350, name: "4:5" },
  "1x1": { w: 1080, h: 1080, name: "1:1" },
  "16x9": { w: 1920, h: 1080, name: "16:9" },
  "9x16": { w: 1080, h: 1920, name: "9:16" },
};

export interface CardTheme {
  bg: string;
  ink: string;
  muted: string;
  faint: string;
  chipBg: string;
  chipInk: string;
  upBody: string;
  upLine: string;
  dnBody: string;
  dnLine: string;
  /** The reward, a win; the risk, a loss. Blue and amber on the light cards, so they part without red and green */
  gain: string;
  loss: string;
  /** Candle bodies with rounded corners */
  round: boolean;
}

export const THEMES: Record<CardStyle, CardTheme> = {
  clean: { bg: "#ffffff", ink: "#111113", muted: "#70707a", faint: "#ececef", chipBg: "#111113", chipInk: "#ffffff", upBody: "#ffffff", upLine: "#111113", dnBody: "#111113", dnLine: "#111113", gain: "#1d4ed8", loss: "#b45309", round: false },
  ink: { bg: "#09090b", ink: "#f4f4f5", muted: "#a1a1aa", faint: "#1c1c20", chipBg: "#f4f4f5", chipInk: "#09090b", upBody: "#ececee", upLine: "#ececee", dnBody: "#09090b", dnLine: "#8b8b94", gain: "#34d399", loss: "#fb7185", round: false },
  slide: { bg: "#f1f1ef", ink: "#1f2024", muted: "#6c6d76", faint: "#dfdfdb", chipBg: "#1f2024", chipInk: "#f7f7f6", upBody: "#fbfbfa", upLine: "#26272b", dnBody: "#2c2e33", dnLine: "#26272b", gain: "#0f766e", loss: "#b91c1c", round: true },
};
export const STYLE_NAMES: Record<CardStyle, string> = { clean: "Clean", ink: "Ink", slide: "Slide" };

/** A mark's colour: the card's own ink or grey (which follow its style), or a fixed colour */
export type Tone = "ink" | "muted" | "blue" | "amber" | "red" | "green";
export const TONES: Tone[] = ["ink", "muted", "blue", "amber", "red", "green"];
const TONE_HEX: Record<Exclude<Tone, "ink" | "muted">, string> = { blue: "#3b82f6", amber: "#f59e0b", red: "#ef4444", green: "#22c55e" };
export const toneColor = (tone: Tone | undefined, theme: CardTheme): string => (!tone || tone === "ink" ? theme.ink : tone === "muted" ? theme.muted : TONE_HEX[tone]);

/** A point on the card: a moment (unix seconds, which may fall inside a candle) and a price */
export interface Anchor {
  t: number;
  p: number;
}

interface MarkBase {
  id: string;
  tone?: Tone;
  /** 1 thin, 2 medium (when absent), 3 bold */
  weight?: 1 | 2 | 3;
  dash?: boolean;
  label?: string;
  /** Shown on every card of the trade, placed by its time and price; changed only on the card it was drawn on */
  everywhere?: boolean;
}
export type Mark =
  | (MarkBase & {
      type: "line" | "arrow" | "zone" | "half" | "measure";
      a: Anchor;
      b: Anchor;
      /** A zone or a halfway carried on to the card's right edge; a line run on past its second end to it */
      extend?: boolean;
      /** A halfway shades the half at its first point; flipped, the other */
      flip?: boolean;
    })
  | (MarkBase & { type: "level"; a: Anchor })
  | (MarkBase & { type: "text"; a: Anchor })
  | (MarkBase & {
      type: "step";
      a: Anchor;
      n: number;
      /** Drawn under its point rather than over it */
      below?: boolean;
      /** What the replay says while it stops on this step */
      caption?: string;
    });
export type MarkType = Mark["type"];
export const MARK_NAMES: Record<MarkType, string> = { line: "Line", arrow: "Arrow", zone: "Zone", half: "Halfway", measure: "Measure", level: "Level", text: "Text", step: "Step" };
/** The kinds drawn from one point to another */
export const isSpan = (type: MarkType): type is "line" | "arrow" | "zone" | "half" | "measure" => type === "line" || type === "arrow" || type === "zone" || type === "half" || type === "measure";
/** The kinds that are a box: grabbed by any corner or edge */
export const isBox = (type: MarkType): type is "zone" | "half" => type === "zone" || type === "half";
/** Names a line or zone is given with one press */
export const QUICK_LABELS = ["SMT", "PSP", "CISD", "FVG", "Sweep", "BOS", "EQH", "EQL"];

/** The finished trade a card is made for */
export interface ShareTrade {
  id: string;
  symbol: string;
  side: "long" | "short";
  /** Unix seconds */
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  /** The stop it went in with, which the risk is drawn to and R is counted against; null when it had none */
  stop: number | null;
  target: number | null;
  contracts: number;
  /** Dollars */
  pnl: number;
  r: number | null;
}

export interface ShareCard {
  id: string;
  timeframe: Timeframe;
  /** The first and last candle shown, by their opening time (unix seconds) */
  from: number;
  to: number;
  title: string;
  sub: string;
  marks: Mark[];
  /**
   * A before card: its candles stop at the entry, the plan is drawn with no path, exit or result, and the room after
   * the entry is left empty. For a before and after pair, or a higher timeframe shown as it stood at the entry. The
   * replay plays it as any card before the trade's own.
   */
  before?: boolean;
  /**
   * What of the position tool this card shows: its risk and reward, its price tags, its path to the exit. A part not
   * set follows what was last chosen for new cards (the look's own switches)
   */
  parts?: Partial<CardParts>;
  /**
   * Another market's card (21 Dec 2026, a card saved from the chart while comparing markets): its candles are that
   * market's, it names it in its header, and nothing of the trade is drawn on it. Absent, the trade's own market
   */
  symbol?: string;
  /**
   * Its candles stop at this moment (unix seconds, a whole minute), the room after them left empty: a card saved from
   * the chart as it stood then. A card of the trade's market cut at the entry is a `before` card instead
   */
  until?: number;
}

/** The position tool's parts, which each card shows or hides by itself */
export interface CardParts {
  box: boolean;
  tags: boolean;
  path: boolean;
}

/**
 * The parts a card shows: its own choice, else the look's. `away` is a card off the trade's entry timeframe
 * (`showsTool` below), where every part is off until the card switches it on (21 Dec 2026, asked for: "the position
 * tool by default only show on the entry timeframe"; on a 4H card a trade of minutes is a sliver under its own tags)
 */
export const partsOf = (card: Pick<ShareCard, "parts">, look: Partial<CardParts>, away = false): CardParts => ({
  box: card.parts?.box ?? (!away && (look.box ?? true)),
  tags: card.parts?.tags ?? (!away && (look.tags ?? true)),
  path: card.parts?.path ?? (!away && (look.path ?? true)),
});

/**
 * A card's own choices after a switch is flipped. Only a choice that differs from what the card would show anyway is
 * kept, so switching a part on and off again on a higher timeframe leaves nothing behind to hide it on the entry one
 * when the same card is put back there.
 */
export function withParts(card: Pick<ShareCard, "parts">, change: Partial<CardParts>, look: Partial<CardParts>, away: boolean): Partial<CardParts> | undefined {
  const usual = partsOf({}, look, away);
  const next: Partial<CardParts> = { ...card.parts, ...change };
  for (const key of Object.keys(next) as (keyof CardParts)[]) if (next[key] === usual[key]) delete next[key];
  return Object.keys(next).length ? next : undefined;
}

/** What every card of every trade shares: how it looks and what it says */
export interface ShareLook {
  style: CardStyle;
  format: CardFormat;
  measure: Measure;
  handle: string;
  box: boolean;
  tags: boolean;
  path: boolean;
  date: boolean;
  /** The SMT check beside the card is open */
  compare?: boolean;
  /** The replay's own shape, style and length in seconds */
  video: { format: CardFormat; style: CardStyle; seconds: number };
}
export const DEFAULT_LOOK: ShareLook = { style: "clean", format: "4x5", measure: "r", handle: "", box: true, tags: true, path: true, date: true, video: { format: "9x16", style: "ink", seconds: 15 } };
export const VIDEO_SECONDS = [10, 15, 20, 30];

/** The timeframes a card can be drawn on */
export const CARD_TIMEFRAMES: Timeframe[] = ["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1D"];

const dir = (side: "long" | "short") => (side === "long" ? 1 : -1);

/** The trade's move in ticks, its way */
export function tradeTicks(trade: ShareTrade, info: SymbolInfo): number {
  return Math.round((dir(trade.side) * (trade.exit - trade.entry)) / info.tickSize);
}

/** "+2.00R", "+38 ticks", "+$400": the result in the measure asked for, in ticks where the trade has no R */
export function resultText(trade: ShareTrade, info: SymbolInfo, measure: Measure, share = 1): string {
  const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
  if (measure === "usd") return `${sign(trade.pnl)}$${Math.round(Math.abs(trade.pnl) * share).toLocaleString("en-US")}`;
  if (measure === "r" && trade.r !== null) return `${sign(trade.r)}${(Math.abs(trade.r) * share).toFixed(2)}R`;
  const ticks = tradeTicks(trade, info);
  return `${sign(ticks)}${Math.round(Math.abs(ticks) * share)} ticks`;
}

/** Won, lost or level, by R where it has one (within 0.05R is level), else by its ticks */
export function tradeOutcome(trade: ShareTrade, info: SymbolInfo): "win" | "loss" | "flat" {
  const v = trade.r ?? tradeTicks(trade, info);
  const level = trade.r === null ? 0 : 0.05;
  return v > level ? "win" : v < -level ? "loss" : "flat";
}

/** How it ended, in two words: at its target, at its stop, or closed by hand */
export function howItEnded(trade: ShareTrade, info: SymbolInfo): string {
  const near = (a: number, b: number | null) => b !== null && Math.abs(a - b) <= info.tickSize * 2;
  if (near(trade.exit, trade.target)) return "Target hit";
  if (near(trade.exit, trade.stop)) return "Stopped out";
  return tradeOutcome(trade, info) === "flat" ? "Closed level" : "Closed by hand";
}

/** "26 min", "3 h 10 min" */
export function heldText(trade: ShareTrade): string {
  const minutes = Math.max(1, Math.round((trade.exitTime - trade.entryTime) / 60));
  return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The timeframe a trade's entry card starts on: fine enough to show the entry, coarse enough to hold the whole trade */
export function entryTimeframe(trade: ShareTrade): Timeframe {
  const minutes = (trade.exitTime - trade.entryTime) / 60;
  return minutes <= 75 ? "1m" : minutes <= 300 ? "5m" : "15m";
}

/**
 * Whether a card on this timeframe shows the position tool unless told otherwise: the trade's entry timeframe, or a
 * finer one, where the trade is at least as wide. "Or finer" is this app's reading, as the entry timeframe is itself
 * worked out from how long the trade was held, not the chart it was taken on, which a trade does not keep.
 */
export const showsTool = (timeframe: Timeframe, trade: ShareTrade): boolean => timeframeSeconds(timeframe) <= timeframeSeconds(entryTimeframe(trade));

/** The window a card opens on: the trade with the run into it before and a little after, on that timeframe */
export function windowFor(trade: ShareTrade, timeframe: Timeframe): { from: number; to: number } {
  const span = timeframeSeconds(timeframe);
  const held = Math.max(1, Math.ceil((trade.exitTime - trade.entryTime) / span));
  const lead = Math.min(70, Math.max(28, Math.round(held * 1.1)));
  const tail = Math.min(14, Math.max(5, Math.round(held * 0.2)));
  return { from: trade.entryTime - lead * span, to: trade.exitTime + tail * span };
}

let seq = 0;
export const newId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

/** A fresh card for a trade on a timeframe */
export function newCard(trade: ShareTrade, timeframe: Timeframe, title = "", sub = ""): ShareCard {
  return { id: newId("c"), timeframe, ...windowFor(trade, timeframe), title, sub, marks: [] };
}

/**
 * Whether these minutes hold the trade: its entry inside the range of the minutes around its fill, give or take a few
 * ticks. A paper trade taken on simulated prices and read back from a live feed (or the other way round) does not, and
 * its cards would draw a trade floating off the candles.
 */
export function tradeFits(minutes: readonly Bar[], trade: Pick<ShareTrade, "entry" | "entryTime">, tick: number): boolean {
  const at = firstAtOrAfter(minutes, trade.entryTime - 120);
  const near = minutes.slice(at, at + 5).filter((b) => b.time <= trade.entryTime + 120);
  if (near.length === 0) return false;
  const lo = Math.min(...near.map((b) => b.low)) - tick * 8;
  const hi = Math.max(...near.map((b) => b.high)) + tick * 8;
  return trade.entry >= lo && trade.entry <= hi;
}

/** The cards a trade starts with: its entry card alone */
export function defaultCards(trade: ShareTrade): ShareCard[] {
  return [newCard(trade, entryTimeframe(trade), `${trade.symbol} ${trade.side}`, "")];
}

/**
 * The higher timeframes a story opens on, longest first, by the timeframe the trade's own card is on: each about four
 * to fifteen times the next, so every cut of the replay zooms into a stretch the eye can still find. This app's choice.
 */
export function storyTimeframes(own: Timeframe): Timeframe[] {
  const seconds = timeframeSeconds(own);
  if (seconds <= 120) return ["4h", "1h", "15m"];
  if (seconds <= 300) return ["1D", "4h", "30m"];
  if (seconds <= 1800) return ["1D", "4h"];
  return seconds < 86_400 ? ["1D"] : [];
}

/**
 * The cards as a story: the higher timeframes first, each zooming into the next, then any before card, the trade's own
 * card last. Cards already there are kept as they are (their marks and words with them); a story timeframe with no
 * card yet gets a fresh one.
 */
export function storyCards(trade: ShareTrade, cards: readonly ShareCard[]): ShareCard[] {
  const own = cards[cards.length - 1];
  const context = cards.slice(0, -1).filter((c) => !c.before);
  const befores = cards.slice(0, -1).filter((c) => c.before);
  // Another market's card on a timeframe is not the trade's own market on it
  const have = new Set(context.filter((c) => !c.symbol || c.symbol === trade.symbol).map((c) => c.timeframe));
  const fresh = storyTimeframes(own.timeframe)
    .filter((tf) => !have.has(tf) && timeframeSeconds(tf) > timeframeSeconds(own.timeframe))
    .map((tf) => newCard(trade, tf));
  // A stable sort: cards on one timeframe keep the order they were in
  const ordered = [...context, ...fresh].sort((a, b) => timeframeSeconds(b.timeframe) - timeframeSeconds(a.timeframe));
  return [...ordered, ...befores, own];
}

/**
 * A before card for the trade's own card: the same candles and timeframe, stopped at the entry, with the marks of the
 * own card that were already there by then (a mark reaching past the entry belongs to the after)
 */
export function beforeCard(trade: ShareTrade, own: ShareCard): ShareCard {
  const marks = own.marks
    .filter((m) => m.a.t <= trade.entryTime && (!("b" in m) || m.b.t <= trade.entryTime))
    .map((m) => ({ ...m, id: newId("m") }) as Mark);
  return { id: newId("c"), timeframe: own.timeframe, from: own.from, to: own.to, title: "Before", sub: "", marks, before: true };
}

/** The card's candles: the timeframe's bars built from the minutes, from its first candle to its last */
export function cardBars(minutes: readonly Bar[], card: Pick<ShareCard, "timeframe" | "from" | "to">): Bar[] {
  const lo = firstAtOrAfter(minutes, card.from);
  const span = timeframeSeconds(card.timeframe);
  const hi = firstAtOrAfter(minutes, card.to + span);
  const slice = minutes.slice(lo, hi);
  return card.timeframe === "1m" ? slice : aggregateBars(slice, card.timeframe).filter((b) => b.time >= card.from && b.time <= card.to);
}

/**
 * A card's candles and the empty room after them. A before card's stop at the entry: the minutes that had closed by
 * then, and the entry's own minute as far as the fill (from its open to the entry's price, since nothing finer than a
 * minute is kept), so its last candle stands as it stood when the trade went in. The room is the candles the whole
 * window would have held after that.
 */
export function cardCandles(minutes: readonly Bar[], card: Pick<ShareCard, "timeframe" | "from" | "to" | "before" | "until">, trade: Pick<ShareTrade, "entry" | "entryTime">): { bars: Bar[]; room: number } {
  const whole = cardBars(minutes, card);
  // Stopped at a moment: the minutes closed by then, whatever the trade was doing (another market's card, or one from
  // before the entry)
  if (card.until !== undefined && !card.before) {
    const bars = cardBars(minutes.slice(0, firstAtOrAfter(minutes, card.until)), card);
    return { bars, room: Math.max(0, whole.length - bars.length) };
  }
  if (!card.before) return { bars: whole, room: 0 };
  const at = firstAtOrAfter(minutes, trade.entryTime + 1) - 1;
  const closed = minutes.slice(0, Math.max(0, at));
  const forming = minutes[at];
  const cut =
    forming && forming.time + 60 > trade.entryTime
      ? [...closed, { time: forming.time, open: forming.open, high: Math.max(forming.open, trade.entry), low: Math.min(forming.open, trade.entry), close: trade.entry, volume: 0 }]
      : minutes.slice(0, at + 1);
  const bars = cardBars(cut, card);
  return { bars, room: Math.max(0, whole.length - bars.length) };
}

/**
 * The candle the trade went in on as it stood at the fill (14 Dec 2026: the replay drew it whole before the entry, so it
 * printed moves the trade had not seen yet): built from the minutes closed before the fill and the fill's own minute
 * from its open to the entry's price. Null when the minutes do not reach it.
 */
export function fillCandle(minutes: readonly Bar[], card: Pick<ShareCard, "timeframe" | "from" | "to">, trade: Pick<ShareTrade, "entry" | "entryTime">): Bar | null {
  const { bars } = cardCandles(minutes, { ...card, before: true }, trade);
  const last = bars[bars.length - 1];
  return last && last.time <= trade.entryTime && last.time + timeframeSeconds(card.timeframe) > trade.entryTime ? last : null;
}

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

/**
 * A moment as a place among the candles: the index of the candle holding it plus how far into that candle it is, so
 * hours the market is shut take no room. Before the first candle or after the last it runs on at the timeframe's pace.
 */
export function indexAt(bars: readonly Bar[], timeframe: Timeframe, t: number): number {
  if (bars.length === 0) return 0;
  const span = timeframeSeconds(timeframe);
  if (t < bars[0].time) return (t - bars[0].time) / span;
  const i = firstAtOrAfter(bars, t + 1) - 1;
  return i + Math.min(0.999, (t - bars[i].time) / span) + (i === bars.length - 1 ? Math.max(0, (t - bars[i].time) / span - 0.999) : 0);
}

/** The moment at a place among the candles: `indexAt` backwards */
export function timeAt(bars: readonly Bar[], timeframe: Timeframe, index: number): number {
  if (bars.length === 0) return 0;
  const span = timeframeSeconds(timeframe);
  if (index < 0) return Math.round(bars[0].time + index * span);
  const i = Math.min(bars.length - 1, Math.floor(index));
  return Math.round(bars[i].time + (index - i) * span);
}

/** A mark as the painter draws it: its ends as places among the card's candles */
export type ViewMark = Mark & { i1: number; p1: number; i2: number; p2: number };

export interface ViewTrade {
  side: "long" | "short";
  entry: number;
  exit: number;
  stop: number | null;
  target: number | null;
  /** Where it went in and came out, among the card's candles (the middle of each candle is its index) */
  entryIdx: number;
  exitIdx: number;
  outcome: "win" | "loss" | "flat";
  /** The line beside the result: "LONG · 26 MIN", and how it ended */
  meta: string;
  how: string;
  /** On a before card: the plan alone. Its box runs to the right edge, and nothing of the exit is drawn */
  plan?: boolean;
  /** The entry's candle as it stood at the fill, for the replay to build it to there first */
  atFill?: Bar;
}

/** A card ready to paint: its candles, its words, the trade placed on it and its marks */
export interface CardView {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  tf: string;
  title: string;
  sub: string;
  date: string;
  handle: string;
  bars: Bar[];
  trade: ViewTrade | null;
  /** The whole trade and its market, for the result's words and the tags' prices */
  source: ShareTrade;
  info: SymbolInfo;
  marks: ViewMark[];
  /** Marks of the trade's other cards that are shown on every card: drawn here, changed where they were drawn */
  carried: ViewMark[];
  /** What of the position tool this card shows */
  parts: CardParts;
  /** A before card, and the empty candle slots after its last candle */
  before: boolean;
  room: number;
  simulated: boolean;
  /** Another market's card: `symbol` and `info` are that market's, and the trade is not on it */
  other?: true;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 8 Dec · 09:47 ET" */
export function dateText(unixSeconds: number): string {
  const w = barWallClock(unixSeconds, "1m");
  // The wall clock's month counts from 0
  const weekday = WEEKDAYS[new Date(Date.UTC(w.year, w.month, w.day)).getUTCDay()];
  return `${weekday} ${w.day} ${MONTHS[w.month]} · ${formatClock(w)} ET`;
}

/** "1m", "15m", "1H", "4H", "D" as a card names its timeframe */
export const tfLabel = (timeframe: Timeframe): string => (timeframe === "1D" ? "D" : timeframe === "1W" ? "W" : timeframe.toUpperCase().replace("M", "m"));

/** The candle holding a moment: the last to open at or before it */
function candleOf(bars: readonly Bar[], t: number): number {
  return Math.max(0, Math.min(bars.length - 1, firstAtOrAfter(bars, t + 1) - 1));
}

/** What a before card says where the result goes: the reward planned for the risk, else the side */
export function planText(trade: ShareTrade): { text: string; meta: string } {
  const side = trade.side === "long" ? "LONG" : "SHORT";
  if (trade.stop === null || trade.target === null || trade.stop === trade.entry) return { text: side, meta: "THE PLAN" };
  return { text: `${(Math.abs(trade.target - trade.entry) / Math.abs(trade.entry - trade.stop)).toFixed(2)}R`, meta: `${side} · THE PLAN` };
}

/**
 * Puts a card together for the painter. `room` is the empty candle slots after the last candle (a before card's, from
 * `cardCandles`); `others` are the trade's other cards, whose marks shown on every card are placed on this one.
 */
export function cardView(card: ShareCard, bars: Bar[], trade: ShareTrade, info: SymbolInfo, look: Pick<ShareLook, "handle"> & Partial<CardParts>, simulated: boolean, room = 0, others: readonly ShareCard[] = [], atFill: Bar | null = null): CardView {
  const span = timeframeSeconds(card.timeframe);
  // Another market's card: `info` is that market's; the trade's prices mean nothing on it
  const other = card.symbol !== undefined && card.symbol !== trade.symbol;
  const before = !!card.before && !other;
  const inWindow = !other && bars.length > 0 && trade.entryTime <= bars[bars.length - 1].time + span && (before || trade.exitTime >= bars[0].time);
  const place = (a: Anchor) => indexAt(bars, card.timeframe, a.t);
  const placed = (m: Mark): ViewMark => {
    const i1 = place(m.a);
    const b = "b" in m ? m.b : m.a;
    return { ...m, i1, p1: m.a.p, i2: "b" in m ? place(m.b) : i1, p2: b.p };
  };
  // A carried mark is drawn only where it falls on this card: some of it within the candles' times and prices
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of bars) {
    lo = Math.min(lo, b.low);
    hi = Math.max(hi, b.high);
  }
  const slots = bars.length + room;
  const onCard = (m: ViewMark): boolean => {
    if (m.type === "step" || !bars.length) return false;
    const reaches = m.type === "level" || ("extend" in m && !!m.extend);
    const first = Math.min(m.i1, m.i2);
    const last = reaches ? Infinity : Math.max(m.i1, m.i2);
    if (last < 0 || first > slots) return false;
    return Math.max(m.p1, m.p2) >= lo && Math.min(m.p1, m.p2) <= hi;
  };
  const carried = others
    // Marks are prices: only those of cards on this card's own market are carried onto it
    .filter((c) => c.id !== card.id && (c.symbol ?? trade.symbol) === (card.symbol ?? trade.symbol))
    .flatMap((c) => c.marks.filter((m) => m.everywhere).map(placed))
    .filter(onCard)
    // A level from before the card's first candle starts at its left edge, where its name can be read
    .map((m) => (m.type === "level" && m.i1 < 0 ? { ...m, i1: 0, i2: 0 } : m));
  const plan = before ? planText(trade) : null;
  return {
    id: card.id,
    symbol: card.symbol ?? trade.symbol,
    timeframe: card.timeframe,
    tf: tfLabel(card.timeframe),
    title: card.title,
    sub: card.sub,
    date: dateText(trade.entryTime),
    handle: look.handle.trim(),
    bars,
    trade: inWindow
      ? {
          side: trade.side,
          entry: trade.entry,
          exit: before ? trade.entry : trade.exit,
          stop: trade.stop,
          target: trade.target,
          entryIdx: candleOf(bars, trade.entryTime),
          exitIdx: before ? Math.max(candleOf(bars, trade.entryTime), slots - 1) : candleOf(bars, trade.exitTime),
          outcome: before ? "flat" : tradeOutcome(trade, info),
          meta: plan ? plan.meta : `${trade.side === "long" ? "LONG" : "SHORT"} · ${heldText(trade).toUpperCase()}`,
          how: plan ? "Before the entry" : howItEnded(trade, info),
          ...(before ? { plan: true } : {}),
          ...(!before && atFill && bars[candleOf(bars, trade.entryTime)]?.time === atFill.time ? { atFill } : {}),
        }
      : null,
    source: trade,
    info,
    marks: card.marks.map(placed),
    carried,
    parts: partsOf(card, look, !showsTool(card.timeframe, trade)),
    before,
    room,
    simulated,
    ...(other ? { other: true as const } : {}),
  };
}

/**
 * A card put among a trade's cards where it plays: the trade's own card stays last, any before cards just ahead of it,
 * and the rest run from the longest timeframe to the shortest, a new card after those already on its timeframe.
 */
export function withCard(cards: readonly ShareCard[], card: ShareCard): ShareCard[] {
  const own = cards[cards.length - 1];
  const rest = cards.slice(0, -1);
  const context = rest.filter((c) => !c.before);
  const befores = rest.filter((c) => c.before);
  if (card.before) return [...context, ...befores, card, ...(own ? [own] : [])];
  const seconds = timeframeSeconds(card.timeframe);
  const at = context.findIndex((c) => timeframeSeconds(c.timeframe) < seconds);
  const placed = at < 0 ? [...context, card] : [...context.slice(0, at), card, ...context.slice(at)];
  return [...placed, ...befores, ...(own ? [own] : [])];
}

/** Where everything sits on a card of W by H pixels. Sizes scale from its shorter side, 1080 being 1 */
export interface CardGeometry {
  s: number;
  W: number;
  H: number;
  pad: number;
  /** The y the header starts at and the bottom margin: larger on a tall card, clear of the apps' own buttons */
  top: number;
  bottom: number;
  plot: { x: number; y: number; w: number; h: number };
  n: number;
  slot: number;
  lo: number;
  hi: number;
}

/**
 * `bare` is the editor's bench: the card's candles, trade and marks with no header or result, filling the canvas, at
 * the scale given (the bench is wide and short, so its sizes cannot come from its shorter side)
 */
export function cardGeometry(view: Pick<CardView, "bars" | "trade"> & { room?: number }, W: number, H: number, bare?: number, prices?: PriceRange | null): CardGeometry {
  const s = bare ?? Math.min(W, H) / 1080;
  const tall = !bare && H / W > 1.6;
  const pad = (bare ? 16 : 60) * s;
  const top = pad + (tall ? 120 * s : 0);
  const bottom = pad + (tall ? 230 * s : 0);
  const plotY = top + (bare ? 30 : 190) * s;
  const plot = { x: pad, y: plotY, w: W - pad * 2 - 190 * s, h: H - bottom - (bare ? 26 : 150) * s - plotY };
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of view.bars) {
    if (b.low < lo) lo = b.low;
    if (b.high > hi) hi = b.high;
  }
  const t = view.trade;
  for (const p of t ? [t.entry, t.exit, t.stop, t.target] : []) {
    if (p === null) continue;
    lo = Math.min(lo, p);
    hi = Math.max(hi, p);
  }
  if (!Number.isFinite(lo)) [lo, hi] = [0, 1];
  const span = hi - lo || 1;
  const n = Math.max(1, view.bars.length + (view.room ?? 0));
  // The bench's price scale set by hand (below) shows exactly the prices asked for
  if (prices && prices.hi > prices.lo) return { s, W, H, pad, top, bottom, plot, n, slot: plot.w / n, lo: prices.lo, hi: prices.hi };
  return { s, W, H, pad, top, bottom, plot, n, slot: plot.w / n, lo: lo - span * 0.07, hi: hi + span * 0.07 };
}

/**
 * The prices a market's pane shows in the editor's bench once its scale is set by hand (21 Dec 2026, asked for: the
 * candles could not be stretched taller while comparing markets, "it really needs to be like the real chart"). As on
 * the chart, a pane fits its candles until its price scale is dragged or its candles are moved up or down; from then it
 * keeps these prices, whatever candles come into view, until the scale is double-clicked. Never part of a card.
 */
export interface PriceRange {
  lo: number;
  hi: number;
}

/** The lowest low and highest high of some candles, or null with none */
export function fitRange(bars: readonly Pick<Bar, "high" | "low">[]): PriceRange | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of bars) {
    if (b.low < lo) lo = b.low;
    if (b.high > hi) hi = b.high;
  }
  return Number.isFinite(lo) ? { lo, hi: hi > lo ? hi : lo + 1 } : null;
}

/**
 * A price scale dragged from one y to another over a pane `height` tall: the chart library's own rule (lightweight-charts'
 * `scaleTo`), so the bench stretches as the chart does. Up shows fewer prices about the middle, so the candles grow
 * taller; down shows more. At most ten times taller in one drag, as the library.
 */
export function stretchedRange(start: PriceRange, height: number, fromY: number, toY: number): PriceRange {
  const give = Math.max(1, height - 1) * 0.2;
  const coeff = Math.max(0.1, (height - fromY + give) / (Math.max(0, height - toY) + give));
  const middle = (start.lo + start.hi) / 2;
  const half = ((start.hi - start.lo) / 2) * coeff;
  return { lo: middle - half, hi: middle + half };
}

/** A price range made `factor` times as wide about a price that keeps its place (the wheel, over a pane) */
export function scaledRange(range: PriceRange, about: number, factor: number): PriceRange {
  return { lo: about - (about - range.lo) * factor, hi: about + (range.hi - about) * factor };
}

/** A price range moved by a distance in price: the candles dragged up or down */
export const shiftedRange = (range: PriceRange, by: number): PriceRange => ({ lo: range.lo + by, hi: range.hi + by });

/** Round prices to name down a pane's price scale: about `about` of them, on 1, 2, 2.5 or 5 times a power of ten, on the tick */
export function priceTicks(range: PriceRange, tick: number, about = 4): number[] {
  const span = range.hi - range.lo;
  if (!(span > 0) || !(tick > 0)) return [];
  const rough = span / Math.max(1, about);
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * power).find((step) => step >= rough) ?? rough;
  const step = Math.max(tick, Math.round(nice / tick) * tick);
  const out: number[] = [];
  for (let price = Math.ceil(range.lo / step) * step; price <= range.hi + step * 1e-9 && out.length < 40; price += step) out.push(roundToTick(price, tick));
  return out;
}

/**
 * Where one of the bench's stacked panes (the other markets, under the card's own candles) sits on their canvas, and the
 * prices it shows: its candles' own fit, or its scale as set by hand
 */
export interface PaneBox {
  symbol: string;
  /** The pane's top and height, then its candles' part of it: `y` is the top price's and `h` runs to the bottom price's */
  top: number;
  each: number;
  y: number;
  h: number;
  range: PriceRange;
  /** Set by hand: it no longer fits its candles */
  byHand: boolean;
}

/** The panes of a canvas `H` tall at scale `s`: one a market, top to bottom. A market with no candles has none */
export function paneBoxes(H: number, s: number, others: readonly { symbol: string; bars: readonly Pick<Bar, "high" | "low">[] }[], ranges: Readonly<Record<string, PriceRange>> = {}): PaneBox[] {
  const each = H / Math.max(1, others.length);
  const out: PaneBox[] = [];
  others.forEach((other, k) => {
    const fit = fitRange(other.bars);
    if (!fit) return;
    const hand = ranges[other.symbol];
    const byHand = !!hand && hand.hi > hand.lo;
    out.push({ symbol: other.symbol, top: k * each, each, y: k * each + 34 * s, h: each - 62 * s, range: byHand ? hand : fit, byHand });
  });
  return out;
}

/** The y of a price in a pane */
export const paneY = (box: PaneBox, price: number): number => box.y + ((box.range.hi - price) / (box.range.hi - box.range.lo)) * box.h;

/**
 * How wide a candle's body is drawn: its share of the slot as the chart itself draws candles (21 Dec 2026, asked for:
 * zoomed in to check the other markets, bodies stopped growing at a fixed width, and the gaps between them grew until
 * the candles were hard to read against each other). The rule is the chart library's own, lightweight-charts'
 * `optimalCandlestickWidth`: the whole slot less a share that grows with the spacing to a fifth, so four fifths of the
 * slot once zoomed in. This app's part: never more than 86% of the slot, so small candles keep a gap on a picture.
 */
export function bodyWidth(g: Pick<CardGeometry, "slot" | "s">): number {
  const spacing = g.slot / g.s;
  const share = Math.min(0.86, 1 - (0.2 * Math.atan(Math.max(4, spacing) - 4)) / (Math.PI / 2));
  return Math.max(2, g.slot * share);
}

/** The x of a candle's middle */
export const xOf = (g: CardGeometry, index: number): number => g.plot.x + (index + 0.5) * g.slot;
/** The x of a place among the candles (`indexAt`): 0 is the first candle's left edge, its middle a half */
export const xAt = (g: CardGeometry, place: number): number => g.plot.x + place * g.slot;
export const yOf = (g: CardGeometry, price: number): number => g.plot.y + ((g.hi - price) / (g.hi - g.lo)) * g.plot.h;
export const indexOf = (g: CardGeometry, x: number): number => (x - g.plot.x) / g.slot - 0.5;
export const priceOf = (g: CardGeometry, y: number): number => g.hi - ((y - g.plot.y) / g.plot.h) * (g.hi - g.lo);

/**
 * A pointer as a point on the card: the candle under it and a price, caught on that candle's open, high, low or close
 * when one is within `reach` pixels (unless `free`), so a line's end sits exactly on a wick or a body's edge
 */
export function pointAt(view: Pick<CardView, "bars">, g: CardGeometry, x: number, y: number, timeframe: Timeframe, tick: number, free = false, reach = 26): { anchor: Anchor; index: number; caught: boolean } {
  const raw = Math.max(-0.5, Math.min(g.n - 0.5, indexOf(g, x)));
  const price = priceOf(g, y);
  const bar = view.bars[Math.max(0, Math.min(view.bars.length - 1, Math.round(raw)))];
  if (!free && bar) {
    let best: number | null = null;
    for (const c of [bar.open, bar.high, bar.low, bar.close]) {
      const d = Math.abs(yOf(g, c) - y);
      if (d <= reach * g.s && (best === null || d < Math.abs(yOf(g, best) - y))) best = c;
    }
    if (best !== null) {
      const index = Math.round(raw);
      // The middle of the candle: half a candle after its open
      return { anchor: { t: timeAt(view.bars, timeframe, index) + Math.floor(timeframeSeconds(timeframe) / 2), p: best }, index, caught: true };
    }
  }
  return { anchor: { t: timeAt(view.bars, timeframe, raw + 0.5), p: roundToTick(price, tick) }, index: raw, caught: false };
}

/**
 * What of a mark is grabbed: an end ("a", "b"), the whole of it, or for a box its other two corners ("ab" is the first
 * point's time at the second's price, "ba" the reverse) and its four edges (the first or second point's time or price
 * alone, so a zone's width is dragged without its height moving)
 */
export type MarkPart = "a" | "b" | "body" | "ab" | "ba" | "at" | "bt" | "ap" | "bp";
export interface MarkHit {
  id: string;
  part: MarkPart;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Where a line run on to the right edge ends: along its slope, or itself when it does not go rightwards */
export function rayEnd(ax: number, ay: number, bx: number, by: number, right: number): [number, number] {
  if (bx <= ax || bx >= right) return [bx, by];
  return [right, by + ((by - ay) * (right - bx)) / (bx - ax)];
}

/** The part of one mark under a point; `on` is the selected mark, whose ends, corners and sides can be grabbed */
function partAt(m: ViewMark, g: CardGeometry, x: number, y: number, on: boolean, reach: number): MarkPart | null {
  const right = g.plot.x + g.plot.w;
  const ax = xAt(g, m.i1);
  const ay = yOf(g, m.p1);
  const bx = xAt(g, m.i2);
  const by = yOf(g, m.p2);
  const near = (px: number, py: number) => Math.hypot(x - px, y - py) <= reach * 1.3;
  if (isBox(m.type)) {
    const carried = "extend" in m && !!m.extend;
    const x1 = Math.min(ax, bx);
    const x2 = carried ? right : Math.max(ax, bx);
    const y1 = Math.min(ay, by);
    const y2 = Math.max(ay, by);
    if (on) {
      // The nearest handle, a corner or the middle of a side, so a thin box's sides are not lost under its corners
      const my = (ay + by) / 2;
      const mx = (ax + bx) / 2;
      const handles: [MarkPart, number, number][] = [
        ["a", ax, ay],
        ["b", bx, by],
        ["ab", ax, by],
        ["ba", bx, ay],
        ["at", ax, my],
        ["ap", mx, ay],
        ["bp", mx, by],
      ];
      if (!carried) handles.push(["bt", bx, my]);
      let best: MarkPart | null = null;
      let bestD = reach * 1.3;
      for (const [part, hx, hy] of handles) {
        const d = Math.hypot(x - hx, y - hy);
        if (d < bestD) [best, bestD] = [part, d];
      }
      if (best) return best;
      // Then anywhere along a side
      const inY = y >= y1 - reach && y <= y2 + reach;
      const inX = x >= x1 - reach && x <= x2 + reach;
      if (inY && Math.abs(x - ax) <= reach * 0.8) return "at";
      if (inY && !carried && Math.abs(x - bx) <= reach * 0.8) return "bt";
      if (inX && Math.abs(y - ay) <= reach * 0.8) return "ap";
      if (inX && Math.abs(y - by) <= reach * 0.8) return "bp";
    }
    return x >= x1 - reach / 2 && x <= x2 + reach / 2 && y >= y1 - reach / 2 && y <= y2 + reach / 2 ? "body" : null;
  }
  if (m.type === "line" || m.type === "arrow") {
    if (on && near(ax, ay)) return "a";
    if (on && near(bx, by)) return "b";
    const [ex, ey] = m.type === "line" && m.extend ? rayEnd(ax, ay, bx, by, right) : [bx, by];
    return distToSegment(x, y, ax, ay, ex, ey) <= reach ? "body" : null;
  }
  if (m.type === "measure") {
    if (on && near(ax, ay)) return "a";
    if (on && near(bx, by)) return "b";
    // Its bracket, upright at its second point, and the guide to it from its first
    return distToSegment(x, y, bx, ay, bx, by) <= reach || distToSegment(x, y, ax, ay, bx, ay) <= reach ? "body" : null;
  }
  if (m.type === "level") return x >= ax - reach && x <= right && Math.abs(y - ay) <= reach ? (on && Math.abs(x - ax) <= reach * 1.3 ? "a" : "body") : null;
  if (m.type === "step") return Math.hypot(x - ax, y - (ay + (m.below ? 34 : -34) * g.s)) <= 24 * g.s ? "body" : null;
  const width = Math.max(60, (m.label ?? "Text").length * 13) * g.s;
  return x >= ax - 10 * g.s && x <= ax + width && Math.abs(y - ay) <= 22 * g.s ? "body" : null;
}

/**
 * The mark under a point. The selected mark's ends, corners and sides come first, so a line lying over a zone never
 * takes the press meant for the zone's side; then the topmost mark there, by its body. `reach` is how near counts, in
 * the card's pixels: the editor passes more when the card is shown small, so a handle is as easy to grab on screen.
 */
export function hitMark(marks: readonly ViewMark[], g: CardGeometry, x: number, y: number, selected: string | null, reach = 16 * g.s): MarkHit | null {
  const chosen = selected ? marks.find((m) => m.id === selected) : undefined;
  if (chosen) {
    const part = partAt(chosen, g, x, y, true, reach);
    if (part && part !== "body") return { id: chosen.id, part };
  }
  for (let k = marks.length - 1; k >= 0; k--) {
    const part = partAt(marks[k], g, x, y, false, reach);
    if (part) return { id: marks[k].id, part };
  }
  return null;
}

/** A mark with an end, corner or edge put somewhere, or the whole of it moved by a stretch of time and price */
export function moveMark(mark: Mark, part: MarkPart, to: Anchor, from: Anchor): Mark {
  if (part === "body") {
    const dt = to.t - from.t;
    const dp = to.p - from.p;
    const shifted = { ...mark, a: { t: mark.a.t + dt, p: mark.a.p + dp } };
    return "b" in mark ? ({ ...shifted, b: { t: mark.b.t + dt, p: mark.b.p + dp } } as Mark) : (shifted as Mark);
  }
  if (part === "a" || !("b" in mark)) return { ...mark, a: to } as Mark;
  if (part === "b") return { ...mark, b: to };
  // A box's other corners and its edges: each takes the time of one point and the price of the other, or one of the two
  const a = { t: part === "ab" || part === "at" ? to.t : mark.a.t, p: part === "ba" || part === "ap" ? to.p : mark.a.p };
  const b = { t: part === "ba" || part === "bt" ? to.t : mark.b.t, p: part === "ab" || part === "bp" ? to.p : mark.b.p };
  return { ...mark, a, b };
}

/**
 * A point held straight from another: level with it or upright from it, whichever the pointer is nearer, while Shift
 * is held; without Shift, level once it is within `reach` pixels of level, so a line across two equal highs is flat
 * without hunting for the pixel. `dx` and `dy` are the pointer's distance from the fixed point on the card.
 */
export function straightened(fixed: Anchor, to: Anchor, dx: number, dy: number, shift: boolean, reach: number): Anchor {
  if (shift) return Math.abs(dx) >= Math.abs(dy) ? { t: to.t, p: fixed.p } : { t: fixed.t, p: to.p };
  return Math.abs(dy) <= reach && Math.abs(dx) > reach * 2 ? { t: to.t, p: fixed.p } : to;
}

/** The middle price of a halfway mark, on the tick */
export const halfPrice = (mark: { a: Anchor; b: Anchor }, tick: number): number => roundToTick((mark.a.p + mark.b.p) / 2, tick);

/** What a measure says: the move in points and ticks, and in R of the trade's stop where it has one */
export function measureText(from: number, to: number, info: SymbolInfo, risk: number | null): string {
  const move = Math.abs(to - from);
  const ticks = Math.round(move / info.tickSize);
  return `${formatPrice(move, info)} pts · ${ticks} ${ticks === 1 ? "tick" : "ticks"}${risk && risk > 0 ? ` · ${(move / risk).toFixed(2)}R` : ""}`;
}

/** The next step's number on a card */
export const nextStep = (marks: readonly Mark[]): number => marks.reduce((n, m) => (m.type === "step" ? Math.max(n, m.n) : n), 0) + 1;

/** A window zoomed about a moment by a factor (under 1 is closer), kept to at least a dozen candles of its timeframe */
export function zoomWindow(card: Pick<ShareCard, "from" | "to" | "timeframe">, about: number, factor: number): { from: number; to: number } {
  const span = timeframeSeconds(card.timeframe);
  const from = Math.round((about - (about - card.from) * factor) / span) * span;
  const to = Math.round((about + (card.to - about) * factor) / span) * span;
  if (to - from < 12 * span || to - from > 400 * span) return { from: card.from, to: card.to };
  return { from, to };
}

/** A window moved by so many candles */
export function panWindow(card: Pick<ShareCard, "from" | "to" | "timeframe">, candles: number): { from: number; to: number } {
  const shift = Math.round(candles) * timeframeSeconds(card.timeframe);
  return { from: card.from + shift, to: card.to + shift };
}

/** The prices on the card's three tags, as it writes them */
export const tagText = (name: string, price: number, info: SymbolInfo): string => `${name}  ${formatPrice(price, info)}`;
