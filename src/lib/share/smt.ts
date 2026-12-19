import { PRESET_GROUPS } from "../market/marketGroup";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import type { Anchor, Mark } from "./card";

// Checking a card for SMTs against other markets (8 Dec 2026, asked for as a clean way to check the other assets while
// marking a card up). An SMT here is two swing highs (or lows) on the card where one market went past its earlier
// swing and another did not, over the same candles. The studio's Compare panel finds them on the card's own timeframe
// and reads any line the trader draws between two highs or lows the same way. The swing's strength, the reach between
// swings and the candle either side allowed on the other market are this app's choices.

/** Bars either side a swing high must stand above */
export const SMT_STRENGTH = 2;
/** The most candles between the two swings */
export const SMT_REACH = 60;
/** Candles either side of a swing the other market's own high or low may fall on */
export const SMT_SLACK = 1;

/**
 * The index markets' pairs (8 Dec 2026, the trader: the triad is MES, MNQ and MYM, and M2K pairs only with MYM). The
 * Dow is checked against its triad and the Russell too, as the trader reads it in the main app.
 */
const INDEX_PAIRS: Record<string, string[]> = {
  MES: ["MNQ", "MYM"],
  MNQ: ["MES", "MYM"],
  MYM: ["MES", "MNQ", "M2K"],
  M2K: ["MYM"],
  ES: ["NQ", "YM"],
  NQ: ["ES", "YM"],
  YM: ["ES", "NQ", "RTY"],
  RTY: ["YM"],
};

/** The markets a market is checked against: the index markets by their pairs, others by the rest of their group, three at most */
export function compareMarkets(symbol: string): string[] {
  const pairs = INDEX_PAIRS[symbol];
  if (pairs) return pairs;
  const group = PRESET_GROUPS.find((g) => g.symbols.includes(symbol));
  return group ? group.symbols.filter((s) => s !== symbol).slice(0, 3) : [];
}

export type SmtSide = "high" | "low";

export interface Swing {
  index: number;
  price: number;
}

const priceOf = (bar: Bar, side: SmtSide) => (side === "high" ? bar.high : bar.low);
/** Whether `a` is further out than `b` on a side: higher for highs, lower for lows */
const beyond = (side: SmtSide, a: number, b: number) => (side === "high" ? a > b : a < b);

/** The swing highs or lows among the bars: further out than `strength` bars either side (the last of equals) */
export function swings(bars: readonly Bar[], side: SmtSide, strength = SMT_STRENGTH): Swing[] {
  const out: Swing[] = [];
  for (let i = strength; i < bars.length - strength; i++) {
    const p = priceOf(bars[i], side);
    let stands = true;
    for (let k = 1; k <= strength && stands; k++) {
      // At or past the bars before it, and past the bars after it
      if (beyond(side, priceOf(bars[i - k], side), p) || !beyond(side, p, priceOf(bars[i + k], side))) stands = false;
    }
    if (stands) out.push({ index: i, price: p });
  }
  return out;
}

/** A market's own high or low around a moment: the furthest out of the candles within the slack of it */
export function extremeNear(bars: readonly Bar[], time: number, timeframe: Timeframe, side: SmtSide, slack = SMT_SLACK): { time: number; price: number } | null {
  const span = timeframeSeconds(timeframe);
  let best: { time: number; price: number } | null = null;
  for (const bar of bars) {
    if (bar.time < time - slack * span) continue;
    if (bar.time > time + slack * span) break;
    const p = priceOf(bar, side);
    if (!best || beyond(side, p, best.price)) best = { time: bar.time, price: p };
  }
  return best;
}

export interface OtherMarket {
  symbol: string;
  bars: readonly Bar[];
}

/** What one other market did over the same two swings */
export interface SmtRow {
  symbol: string;
  /** Went past its own earlier swing */
  took: boolean;
  a: Anchor;
  b: Anchor;
}

/** Each other market over the candles of two swings; a market with no candles there is left out */
function rowsAt(side: SmtSide, timeA: number, timeB: number, timeframe: Timeframe, others: readonly OtherMarket[]): SmtRow[] {
  const half = Math.floor(timeframeSeconds(timeframe) / 2);
  const rows: SmtRow[] = [];
  for (const other of others) {
    const a = extremeNear(other.bars, timeA, timeframe, side);
    const b = extremeNear(other.bars, timeB, timeframe, side);
    if (!a || !b || a.time >= b.time) continue;
    rows.push({ symbol: other.symbol, took: beyond(side, b.price, a.price), a: { t: a.time + half, p: a.price }, b: { t: b.time + half, p: b.price } });
  }
  return rows;
}

export interface SmtFind {
  id: string;
  side: SmtSide;
  /** This market's two swings, at the middle of their candles */
  a: Anchor;
  b: Anchor;
  /** This market went past its earlier swing */
  took: boolean;
  /** The markets that did the other thing, which is the SMT, and those that did the same */
  against: SmtRow[];
  same: SmtRow[];
}

/** No candle between two swings reaches the line joining them: the earlier swing still stood when the later was made */
function standing(bars: readonly Bar[], side: SmtSide, a: Swing, b: Swing): boolean {
  for (let k = a.index + 1; k < b.index; k++) {
    const line = a.price + ((b.price - a.price) * (k - a.index)) / (b.index - a.index);
    if (beyond(side, priceOf(bars[k], side), line)) return false;
  }
  return true;
}

/**
 * The SMTs on a card: for each swing, the nearest earlier swing of its side still standing where another market did
 * the other thing over the same candles. Oldest first.
 */
export function findSmts(bars: readonly Bar[], timeframe: Timeframe, others: readonly OtherMarket[], reach = SMT_REACH): SmtFind[] {
  const half = Math.floor(timeframeSeconds(timeframe) / 2);
  const out: SmtFind[] = [];
  if (!others.length) return out;
  for (const side of ["high", "low"] as const) {
    const list = swings(bars, side);
    for (let j = 1; j < list.length; j++) {
      const b = list[j];
      for (let i = j - 1; i >= 0; i--) {
        const a = list[i];
        if (b.index - a.index > reach) break;
        if (a.price === b.price || !standing(bars, side, a, b)) continue;
        const took = beyond(side, b.price, a.price);
        const rows = rowsAt(side, bars[a.index].time, bars[b.index].time, timeframe, others);
        const against = rows.filter((r) => r.took !== took);
        if (!against.length) continue;
        out.push({
          id: `${side}:${bars[a.index].time}:${bars[b.index].time}`,
          side,
          a: { t: bars[a.index].time + half, p: a.price },
          b: { t: bars[b.index].time + half, p: b.price },
          took,
          against,
          same: rows.filter((r) => r.took === took),
        });
        break;
      }
    }
  }
  return out.sort((x, y) => x.b.t - y.b.t);
}

/** The candle holding a moment: the last to open at or before it */
function candleAt(bars: readonly Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export interface LineRead {
  side: SmtSide;
  /** This market's high (low) at the line's later end is past the one at its earlier end */
  took: boolean;
  rows: SmtRow[];
  /** Some other market did the other thing */
  smt: boolean;
}

/**
 * A line the trader drew, read as an SMT check: the highs (or lows, whichever its ends sit nearer) of the two candles
 * it joins, on this market and each other. Null when both ends are on one candle.
 */
export function readLine(line: { a: Anchor; b: Anchor }, bars: readonly Bar[], timeframe: Timeframe, others: readonly OtherMarket[]): LineRead | null {
  if (bars.length < 2) return null;
  const [first, second] = line.a.t <= line.b.t ? [line.a, line.b] : [line.b, line.a];
  const ia = candleAt(bars, first.t);
  const ib = candleAt(bars, second.t);
  if (ia === ib) return null;
  const toHighs = Math.abs(first.p - bars[ia].high) + Math.abs(second.p - bars[ib].high);
  const toLows = Math.abs(first.p - bars[ia].low) + Math.abs(second.p - bars[ib].low);
  const side: SmtSide = toHighs <= toLows ? "high" : "low";
  const took = beyond(side, priceOf(bars[ib], side), priceOf(bars[ia], side));
  const rows = rowsAt(side, bars[ia].time, bars[ib].time, timeframe, others);
  return { side, took, rows, smt: rows.some((r) => r.took !== took) };
}

/** Which way a candle closed: 1 up, -1 down, 0 where it closed on its open */
export const closeWay = (bar: Pick<Bar, "open" | "close">): 1 | -1 | 0 => (bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0);

/**
 * For each of this market's candles, the other markets that closed the other way on the candle of the same time (a
 * candle that closed on its open, on either market, parts from nothing). Empty where every market closed the same way.
 */
export function closeSplits(bars: readonly Bar[], others: readonly OtherMarket[]): string[][] {
  const maps = others.map((o) => ({ symbol: o.symbol, at: new Map(o.bars.map((b) => [b.time, b])) }));
  return bars.map((bar) => {
    const way = closeWay(bar);
    if (way === 0) return [];
    return maps.filter((m) => {
      const other = m.at.get(bar.time);
      return !!other && closeWay(other) === -way;
    }).map((m) => m.symbol);
  });
}

export interface PspFind {
  id: string;
  /** The candle's opening time and its place among the card's candles */
  time: number;
  index: number;
  side: SmtSide;
  /** This market closed up on it */
  up: boolean;
  high: number;
  low: number;
  /** The markets that closed the other way */
  against: string[];
}

/**
 * Precision swing points on a card: a swing high or low of this market whose candle the markets closed opposite ways
 * on. Oldest first. A candle that is both a swing high and a swing low is listed once, at its high.
 */
export function findPsps(bars: readonly Bar[], others: readonly OtherMarket[]): PspFind[] {
  if (!others.length) return [];
  const splits = closeSplits(bars, others);
  const out = new Map<number, PspFind>();
  for (const side of ["high", "low"] as const) {
    for (const swing of swings(bars, side)) {
      const against = splits[swing.index];
      if (!against.length || out.has(swing.index)) continue;
      const bar = bars[swing.index];
      out.set(swing.index, { id: `psp:${bar.time}`, time: bar.time, index: swing.index, side, up: closeWay(bar) === 1, high: bar.high, low: bar.low, against });
    }
  }
  return [...out.values()].sort((a, b) => a.time - b.time);
}

/** "MNQ closed up, MES and MYM closed down" */
export function pspWords(symbol: string, up: boolean, against: readonly string[]): string {
  return `${symbol} closed ${up ? "up" : "down"}, ${list(against)} closed ${up ? "down" : "up"}`;
}

const list = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** "MNQ made a higher high, MES and MYM did not" */
export function smtWords(symbol: string, side: SmtSide, took: boolean, against: readonly string[]): string {
  const moved = side === "high" ? "a higher high" : "a lower low";
  return took ? `${symbol} made ${moved}, ${list(against)} did not` : `${list(against)} made ${moved}, ${symbol} did not`;
}

/** What one market did, in two words: "higher high", "lower high", "lower low", "higher low" */
export const moveWords = (side: SmtSide, took: boolean): string => (side === "high" ? (took ? "higher high" : "lower high") : took ? "lower low" : "higher low");

/**
 * A PSP marked on a candle: an amber box from its high to its low across the candle, named with the markets that
 * closed the other way when they are known (the SMT check open), else "PSP" for the trader to name
 */
export function pspBox(id: string, bar: Pick<Bar, "time" | "high" | "low">, timeframe: Timeframe, against: readonly string[] = []): Mark {
  return { id, type: "zone", a: { t: bar.time, p: bar.high }, b: { t: bar.time + timeframeSeconds(timeframe) - 1, p: bar.low }, tone: "amber", label: against.length ? `PSP · ${against.join(" · ")}` : "PSP" };
}
