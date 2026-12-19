// AMTrades' daily relevant swings: the daily highs and lows at the extremes of the market, shown on every chart as
// possible draws on liquidity, and the bias they give. First read from his video "Daily bias using highs and lows"
// (10 Oct 2026, pasted with four pictures); reworked 26 Oct 2026 from "How Two Lines Show Me the Direction of the Day"
// (youtube uAzCKL5uqf4), whose week of NQ and ES, 12-16 Oct 2026, is a test (tests/relevantSwings.test.ts).
// Ported from the private app this edition came from on 3 Dec 2026.
//
// A relevant swing is a daily high or low at the extreme of the current range: still standing, with nothing near it
// further out ("no overlapping daily lows to the left in close proximity"). As this app reads it:
//   - Candidates are the daily swing points (beyond the days either side) and yesterday's high and low, which count
//     whatever yesterday was: he names the previous day's high or low as relevant three times that week, and none of
//     them was a new extreme (until 26 Oct 2026 yesterday counted only when it was, which missed all three).
//   - Swing points alone keep out the small-wick candles of an old continuation leg, which he never counts: in a leg
//     each day's low is above the one before, so none is a swing point.
//   - Each candidate is relevant when the nearest candidate further out is more than SEPARATION of a usual day's range
//     away; the most extreme always is. The smallest gap he counted that week was 0.505 (NQ's 13 Oct low over its
//     28 Sep low); 0.45 leaves a margin, and keeps out ES's 9 Oct low (0.44), a small-wick candle he called not
//     relevant. Until 26 Oct 2026 it was 0.75, measured to the last swing kept, which dropped two he named.
//   - A look back of 30 daily candles.
//
// Reactions at a relevant swing, judged on the day's close: a day trading through a relevant low and closing back
// above it is a manipulation (bullish: trade away from it); a day closing through a relevant high is a breakout
// (bullish continuation); the same the other way. The bias holds until the opposing relevant swing (its draw) is
// reached, or a newer reaction turns it. With no reaction since, the market is a range: hands off until one side is
// engaged.
//
// Everything is read from one pass over the days (`ledgerOf`): the candidates standing as each day opened.

/** A daily candle by its trade date (days since 1970, as tradeDay counts them) */
export interface DayCandle {
  day: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface RelevantSwing {
  side: 1 | -1;
  price: number;
  /** The trade date it was set */
  day: number;
}

export type ReactionKind = "manipulation" | "breakout";

export interface Reaction {
  swing: RelevantSwing;
  kind: ReactionKind;
  /** The way it points */
  dir: 1 | -1;
  /** The day it happened */
  day: number;
}

export interface RelevantRead {
  highs: RelevantSwing[];
  lows: RelevantSwing[];
  /** Both sides as today opened, before today took any: the swings today's reactions are judged at */
  standing: RelevantSwing[];
  /** 1 bullish, -1 bearish, 0 a range (or the draw reached) */
  bias: -1 | 0 | 1;
  /** The reaction that set it */
  reaction: Reaction | null;
  /** Where the bias points: the nearest relevant swing its way */
  draw: RelevantSwing | null;
  /** A bias that ended when its draw was reached */
  reached: Reaction | null;
  /** The bias as today opened, before today reached anything */
  atOpen: { bias: -1 | 0 | 1; reaction: Reaction | null; draw: RelevantSwing | null };
  /** Today, so far: a relevant swing traded through, and which side of it price is now */
  today: { swing: RelevantSwing; back: boolean } | null;
  /** Relevant swings taken lately, kept on the chart as the context they leave */
  taken: TakenSwing[];
}

/**
 * A relevant swing a day traded through (22 Oct 2026, the trader: ES's 16 Oct high, swept by 21 Oct's candle, vanished
 * from the chart the moment it was taken, though that sweep set the next day's short)
 */
export interface TakenSwing {
  swing: RelevantSwing;
  /** The trade date that took it */
  day: number;
  /** How that day closed against it; null while the day taking it is still forming */
  kind: ReactionKind | null;
  /** Back on its side of the swing (a manipulation, or today so far) */
  back: boolean;
  /** The reaction that sets the bias now: kept until its draw is reached or a newer reaction turns it */
  holds: boolean;
}

/** How relevant swings are read */
export interface RelevantRules {
  /** Yesterday's high and low, with no day after them yet: always candidates, or only when beyond the day before's */
  yesterday: "always" | "beyond";
  /** The separation a relevant swing needs, in a usual day's range */
  separation: number;
  /** Measured to the nearest candidate further out, or to the last swing kept */
  against: "nearest" | "kept";
}

export const LOOKBACK_DAYS = 30;
export const SEPARATION = 0.45;
/** AMTrades' rules as read from his week of 12-16 Oct 2026 (26 Oct 2026) */
export const AM_RULES: RelevantRules = { yesterday: "always", separation: SEPARATION, against: "nearest" };
/** The rules read from his first video (10 to 26 Oct 2026) */
export const FIRST_RULES: RelevantRules = { yesterday: "beyond", separation: 0.75, against: "kept" };
const ADR_DAYS = 20;
/** Complete days back a taken relevant swing stays on the chart (the one setting the bias stays while it holds) */
export const TAKEN_DAYS = 5;

const SIDES = [1, -1] as const;
const extremeOf = (d: DayCandle, side: 1 | -1) => (side === 1 ? d.high : d.low);
/** Further out: higher for highs, lower for lows */
const beyond = (a: number, b: number, side: 1 | -1) => (side === 1 ? a > b : a < b);

interface Point {
  price: number;
  day: number;
}

/** The candidates standing as each day opened (index i: before days[i]; days.length: now), and a usual day's range then */
interface Ledger {
  days: readonly DayCandle[];
  rules: RelevantRules;
  candidates: Record<1 | -1, Point[][]>;
  usual: number[];
  memo: Map<string, RelevantSwing[]>;
}

function ledgerOf(days: readonly DayCandle[], lookback: number, rules: RelevantRules): Ledger {
  const candidates: Record<1 | -1, Point[][]> = { 1: [], [-1]: [] };
  const usual: number[] = [];
  const standing: Record<1 | -1, (Point & { index: number })[]> = { 1: [], [-1]: [] };
  let ranges = 0;
  for (let i = 0; i <= days.length; i++) {
    if (i > 0) ranges += days[i - 1].high - days[i - 1].low;
    if (i > ADR_DAYS) ranges -= days[i - 1 - ADR_DAYS].high - days[i - 1 - ADR_DAYS].low;
    usual.push(i ? ranges / Math.min(i, ADR_DAYS) : 0);
    for (const side of SIDES) {
      const at = (j: number) => extremeOf(days[j], side);
      if (i >= 1) {
        // Yesterday takes the swing points it traded through
        const y = at(i - 1);
        standing[side] = standing[side].filter((p) => !beyond(y, p.price, side));
      }
      if (i >= 2) {
        // Yesterday confirms the day before it as a swing point, or not
        const j = i - 2;
        if ((j === 0 || beyond(at(j), at(j - 1), side)) && beyond(at(j), at(i - 1), side)) standing[side].push({ price: at(j), day: days[j].day, index: j });
      }
      const list: Point[] = standing[side].filter((p) => p.index >= i - lookback);
      if (i >= 1) {
        const j = i - 1;
        if (rules.yesterday === "always" || j === 0 || beyond(at(j), at(j - 1), side)) list.push({ price: at(j), day: days[j].day });
      }
      candidates[side].push(list);
    }
  }
  return { days, rules, candidates, usual, memo: new Map() };
}

/** The relevant swings of one side as day `i` opened, with `today` (the forming day) taking out any it traded through */
function relevantAt(ledger: Ledger, i: number, side: 1 | -1, today: DayCandle | null = null): RelevantSwing[] {
  const key = today ? "" : `${i}:${side}`;
  const known = key ? ledger.memo.get(key) : undefined;
  if (known) return known;
  const { rules } = ledger;
  const deep = rules.separation * ledger.usual[i];
  const list = today ? ledger.candidates[side][i].filter((p) => !beyond(extremeOf(today, side), p.price, side)) : ledger.candidates[side][i];
  // From the extreme inwards: each kept only if it is clear of the one before it (or the last kept) by more than `deep`
  const ordered = [...list].sort((a, b) => (side === 1 ? b.price - a.price : a.price - b.price));
  const kept: RelevantSwing[] = [];
  let prev: number | null = null;
  for (const p of ordered) {
    const anchor = rules.against === "kept" ? (kept[kept.length - 1]?.price ?? null) : prev;
    if (anchor === null || Math.abs(p.price - anchor) > deep) kept.push({ side, price: p.price, day: p.day });
    prev = p.price;
  }
  if (key) ledger.memo.set(key, kept);
  return kept;
}

/**
 * The relevant swings of one side as of the end of `days` (complete days, oldest first), with `today` (the forming day,
 * or null) taking out any it has traded through
 */
export function relevantOf(days: readonly DayCandle[], side: 1 | -1, today: DayCandle | null = null, lookback = LOOKBACK_DAYS, rules = AM_RULES): RelevantSwing[] {
  if (days.length === 0) return [];
  return relevantAt(ledgerOf(days, lookback, rules), days.length, side, today);
}

/** How a day met the relevant swings standing before it: the strongest reaction, or null */
function reactionOn(day: DayCandle, highs: RelevantSwing[], lows: RelevantSwing[]): Reaction | null {
  const found: Reaction[] = [];
  for (const low of lows) {
    if (day.low >= low.price) continue;
    found.push(day.close > low.price ? { swing: low, kind: "manipulation", dir: 1, day: day.day } : { swing: low, kind: "breakout", dir: -1, day: day.day });
  }
  for (const high of highs) {
    if (day.high <= high.price) continue;
    found.push(day.close < high.price ? { swing: high, kind: "manipulation", dir: -1, day: day.day } : { swing: high, kind: "breakout", dir: 1, day: day.day });
  }
  if (!found.length) return null;
  // Both ways in one day: the way it closed
  const up = day.close >= (day.high + day.low) / 2 ? 1 : -1;
  const ways = found.filter((r) => r.dir === up);
  const pick = ways.length ? ways : found;
  // The furthest swing it reacted at is the one that matters
  return pick.sort((a, b) => Math.abs(b.swing.price - day.close) - Math.abs(a.swing.price - day.close))[0];
}

/** The nearest relevant high above price and low below it: the ones a day reaches first (the chart's "Nearest each side") */
export function nearestEachSide(swings: readonly RelevantSwing[], price: number): RelevantSwing[] {
  const above = swings.filter((s) => s.side === 1 && s.price >= price).sort((a, b) => a.price - b.price)[0];
  const below = swings.filter((s) => s.side === -1 && s.price <= price).sort((a, b) => b.price - a.price)[0];
  return [above, below].filter((s): s is RelevantSwing => !!s);
}

/** The nearest of `swings` beyond `price` the way `dir` points */
const nearestWay = (swings: RelevantSwing[], dir: 1 | -1, price: number) =>
  swings.filter((s) => (dir === 1 ? s.price > price : s.price < price)).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0] ?? null;

/** The relevant swings now and the bias they give, from complete daily candles (oldest first) and the forming day */
export function readRelevant(days: readonly DayCandle[], today: DayCandle | null, lookback = LOOKBACK_DAYS, rules = AM_RULES): RelevantRead {
  const ledger = ledgerOf(days, lookback, rules);
  const n = days.length;
  const both = (i: number) => ({ highs: relevantAt(ledger, i, 1), lows: relevantAt(ledger, i, -1) });
  // Each recent day read against the swings standing as it opened, oldest first: the newest reaction sets the bias, and
  // reaching its draw afterwards ends it
  let reaction: Reaction | null = null;
  let reached: Reaction | null = null;
  let draw: RelevantSwing | null = null;
  const reachedBy = (d: DayCandle) => reaction !== null && draw !== null && (reaction.dir === 1 ? d.high >= draw.price : d.low <= draw.price);
  for (let i = Math.max(1, n - lookback); i < n; i++) {
    const day = days[i];
    if (reachedBy(day)) {
      reached = reaction;
      reaction = null;
      draw = null;
    }
    const before = both(i);
    const seen = reactionOn(day, before.highs, before.lows);
    if (!seen) continue;
    reaction = seen;
    reached = null;
    // The draw: the nearest relevant swing its way standing after that day
    draw = nearestWay(relevantAt(ledger, i + 1, seen.dir), seen.dir, day.close);
  }
  const atOpen: RelevantRead["atOpen"] = {
    bias: reaction ? reaction.dir : 0,
    reaction,
    draw: reaction && n ? nearestWay(relevantAt(ledger, n, reaction.dir), reaction.dir, days[n - 1].close) : null,
  };
  // Today reaching the draw ends the bias too
  if (today && reachedBy(today)) {
    reached = reaction;
    reaction = null;
    draw = null;
  }
  const highs = n ? relevantAt(ledger, n, 1, today) : [];
  const lows = n ? relevantAt(ledger, n, -1, today) : [];
  // The draw now: the nearest standing relevant swing the bias's way
  if (reaction) draw = nearestWay(reaction.dir === 1 ? highs : lows, reaction.dir, today?.close ?? days[n - 1]?.close ?? 0);
  // Today so far: a relevant swing from before today traded through, the furthest from the close
  const opened = n ? both(n) : { highs: [], lows: [] };
  let todayRead: RelevantRead["today"] = null;
  if (today) {
    const hit = [...opened.lows.filter((l) => today.low < l.price), ...opened.highs.filter((h) => today.high > h.price)].sort(
      (a, b) => Math.abs(b.price - today.close) - Math.abs(a.price - today.close),
    )[0];
    if (hit) todayRead = { swing: hit, back: hit.side === -1 ? today.close > hit.price : today.close < hit.price };
  }
  return {
    highs,
    lows,
    standing: [...opened.highs, ...opened.lows],
    bias: reaction ? reaction.dir : 0,
    reaction,
    draw,
    reached,
    atOpen,
    today: todayRead,
    taken: takenFrom(ledger, today, reaction),
  };
}

/**
 * The relevant swings taken in the last `keep` complete days and today, each as relevant the day before it was taken,
 * with how that day closed against it; the swing of the reaction setting the bias (`reaction`) whenever it was taken
 */
function takenFrom(ledger: Ledger, today: DayCandle | null, reaction: Reaction | null, keep = TAKEN_DAYS): TakenSwing[] {
  const { days } = ledger;
  const out: TakenSwing[] = [];
  const holding = (swing: RelevantSwing, day: number) =>
    reaction !== null && reaction.day === day && reaction.swing.price === swing.price && reaction.swing.side === swing.side;
  const takenOn = (i: number, day: DayCandle, forming: boolean, onlyHolding = false) => {
    for (const side of SIDES) {
      for (const swing of relevantAt(ledger, i, side)) {
        if (!beyond(extremeOf(day, side), swing.price, side)) continue;
        const holds = !forming && holding(swing, day.day);
        if (onlyHolding && !holds) continue;
        const back = side === 1 ? day.close < swing.price : day.close > swing.price;
        out.push({ swing, day: day.day, kind: forming ? null : back ? "manipulation" : "breakout", back, holds });
      }
    }
  };
  const from = Math.max(1, days.length - keep);
  // The reaction setting the bias, when it is older than the days kept: its own swing alone
  const at = reaction ? days.findIndex((d) => d.day === reaction.day) : -1;
  if (at > 0 && at < from) takenOn(at, days[at], false, true);
  for (let i = from; i < days.length; i++) takenOn(i, days[i], false);
  if (today && days.length) takenOn(days.length, today, true);
  return out;
}

/**
 * Why each candidate is a relevant swing or not (29 Oct 2026, the trader asked to see the engine): every daily swing point
 * and yesterday's high and low it read now, from the extreme inwards on each side
 */
export interface SwingWhy {
  side: 1 | -1;
  price: number;
  day: number;
  relevant: boolean;
  /**
   * extreme: the furthest out in the look back, always relevant; clear: far enough from the one further out; close: too
   * near it; today: today has traded through it
   */
  why: "extreme" | "clear" | "close" | "today";
  /** For clear and close: the candidate it was measured against and the gap in a usual day's range */
  against: { price: number; day: number } | null;
  gap: number | null;
  /** Yesterday's high or low, a candidate whatever it was */
  yesterday: boolean;
}

export interface RelevantWhy {
  candidates: SwingWhy[];
  /** A usual day's range then, and the gap a relevant swing needs (in it) */
  usual: number;
  separation: number;
  lookback: number;
}

/** The candidates as the read stands now (complete days and the forming one), each with why it is relevant or not */
export function explainRelevant(days: readonly DayCandle[], today: DayCandle | null, lookback = LOOKBACK_DAYS, rules = AM_RULES): RelevantWhy {
  const n = days.length;
  const out: SwingWhy[] = [];
  if (!n) return { candidates: out, usual: 0, separation: rules.separation, lookback };
  const ledger = ledgerOf(days, lookback, rules);
  const usual = ledger.usual[n];
  const yesterday = days[n - 1].day;
  for (const side of SIDES) {
    const all = ledger.candidates[side][n];
    // Yesterday's own extreme can sit beside a swing point at the same price: one each
    const seen = new Set<string>();
    const list = all.filter((p) => {
      const key = `${p.price}:${p.day}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    for (const p of list) {
      if (today && beyond(extremeOf(today, side), p.price, side))
        out.push({ side, price: p.price, day: p.day, relevant: false, why: "today", against: null, gap: null, yesterday: p.day === yesterday });
    }
    const ordered = list.filter((p) => !(today && beyond(extremeOf(today, side), p.price, side))).sort((a, b) => (side === 1 ? b.price - a.price : a.price - b.price));
    let prev: Point | null = null;
    let kept: Point | null = null;
    for (const p of ordered) {
      const anchor = rules.against === "kept" ? kept : prev;
      const gap = anchor && usual > 0 ? Math.abs(p.price - anchor.price) / usual : null;
      const relevant = anchor === null || Math.abs(p.price - anchor.price) > rules.separation * usual;
      out.push({
        side,
        price: p.price,
        day: p.day,
        relevant,
        why: anchor === null ? "extreme" : relevant ? "clear" : "close",
        against: anchor ? { price: anchor.price, day: anchor.day } : null,
        gap,
        yesterday: p.day === yesterday,
      });
      if (relevant) kept = p;
      prev = p;
    }
  }
  return { candidates: out, usual, separation: rules.separation, lookback };
}

/** A candle as the bar book gives it: stamped at its open, unix seconds */
export interface BodyCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** The timeframes a relevant swing's body is read on, longest first, in seconds */
export const BODY_TFS = [
  { tf: "1h", seconds: 3600 },
  { tf: "30m", seconds: 1800 },
  { tf: "15m", seconds: 900 },
] as const;
export type BodyTf = (typeof BODY_TFS)[number]["tf"];
/** Which body the swing's line takes: "auto" steps down from 1H past a candle that is mostly wick */
export type BodyChoice = "auto" | BodyTf;
/** A candle whose wick past its body is more than this share of its range is mostly wick, and Auto steps down past it */
export const GIANT_WICK = 0.5;

export interface SwingBody {
  /** The body edge: the top of the body for a high, the bottom for a low */
  price: number;
  /** The candle's open */
  time: number;
  tf: BodyTf;
  /** Each timeframe read, longest first: its candle's wick past its body as a share of its range */
  read: { tf: BodyTf; price: number; wick: number }[];
}

/**
 * The body a relevant swing is targeted at (5 Nov 2026: the 1H body is the usual target for the
 * corresponding RL or RH, and another timeframe's, such as the 30m's, where the 1H body
 * is a giant wick). `quarters` are the 15m candles of the swing's trade day (others left out by the caller);
 * the 1H and 30m candles are built from them on the clock. On each timeframe, the first candle with the day's highest high
 * (lowest low) and its body edge on that side. Auto takes the 1H body unless that candle is mostly wick (`GIANT_WICK`),
 * then the 30m's, then the 15m's; a timeframe picked takes its own. This app's reading: "giant" is the trader's word,
 * the half is this app's. Null with no candle reaching the swing within half a tick (the 15m and daily candles disagree),
 * or a body edge at the swing itself (no wick, nothing to draw)
 */
export function swingBodyOf(swing: RelevantSwing, quarters: readonly BodyCandle[], tick: number, choice: BodyChoice = "auto"): SwingBody | null {
  const sorted = [...quarters].sort((a, b) => a.time - b.time);
  const read: SwingBody["read"] = [];
  let times: Record<string, number> = {};
  for (const { tf, seconds } of BODY_TFS) {
    // Build this timeframe's candles on the clock
    const built: BodyCandle[] = [];
    for (const q of sorted) {
      const open = Math.floor(q.time / seconds) * seconds;
      const last = built[built.length - 1];
      if (last && last.time === open) {
        last.high = Math.max(last.high, q.high);
        last.low = Math.min(last.low, q.low);
        last.close = q.close;
      } else built.push({ time: open, open: q.open, high: q.high, low: q.low, close: q.close });
    }
    let found: BodyCandle | null = null;
    for (const c of built) if (!found || (swing.side === 1 ? c.high > found.high : c.low < found.low)) found = c;
    if (!found) return null;
    const extreme = swing.side === 1 ? found.high : found.low;
    if (Math.abs(extreme - swing.price) > tick / 2) return null;
    const price = swing.side === 1 ? Math.max(found.open, found.close) : Math.min(found.open, found.close);
    const range = found.high - found.low;
    read.push({ tf, price, wick: range > 0 ? Math.abs(extreme - price) / range : 0 });
    times = { ...times, [tf]: found.time };
  }
  const pick = choice === "auto" ? (read.find((r) => r.wick <= GIANT_WICK) ?? read[read.length - 1]) : read.find((r) => r.tf === choice)!;
  if (Math.abs(pick.price - swing.price) < tick / 2) return null;
  return { price: pick.price, time: times[pick.tf], tf: pick.tf, read };
}
