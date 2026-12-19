import { barOpenUtc, tradeDay } from "../market/time";
import type { Bar } from "../market/types";
import { sessionMinute, type Fact } from "./facts";
import type { Idea } from "./ideas";

// What if (17 Dec 2026): the trader's own trades played again on the real minutes after each went in, to ask what another
// target, fewer trades or a break after a loss would have made. Each is played as a plain plan: in at the price it got,
// the stop where it was first put, left alone until the stop, the target or the day's close. A minute that reaches both
// counts as the stop, so the answer never flatters.

export const TARGETS = [1, 1.5, 2, 3] as const;
export type Target = (typeof TARGETS)[number];

export interface Aims {
  /** The plan it was played with, so a trade read again with another stop is played again */
  plan: string;
  /** What each target would have made, in R */
  r: Record<string, number>;
  /** The furthest it went the trade's way before the stop, in R */
  run: number;
}

export const planKey = (idea: Idea): string => `${idea.entryTime}|${idea.side}|${idea.entry}|${idea.stop ?? ""}`;

/** The close of a moment's trading day, 17:00 New York */
export const dayClose = (at: number): number => barOpenUtc(tradeDay(at) * 86_400, "1D") + 23 * 3600;

const round = (value: number) => Math.round(value * 100) / 100;

/** Whether the candles are this trade's: one at its entry, near its price (simulated and real prices never match) */
export function candlesFit(idea: Idea, minutes: readonly Bar[]): boolean {
  const at = minutes.find((b) => b.time > idea.entryTime - 60 && b.time <= idea.entryTime + 300);
  if (!at) return false;
  const room = Math.max(at.high - at.low, idea.stop === undefined ? 0 : Math.abs(idea.entry - idea.stop) / 2, at.close * 0.0005);
  return idea.entry >= at.low - room && idea.entry <= at.high + room;
}

/** A trade played to each target; null with no stop, no candles of its day, or a day not over yet */
export function playAims(idea: Idea, minutes: readonly Bar[]): Aims | null {
  const risk = idea.stop === undefined ? 0 : Math.abs(idea.entry - idea.stop);
  if (!(risk > 0) || !candlesFit(idea, minutes)) return null;
  const way = idea.side === "long" ? 1 : -1;
  const close = dayClose(idea.entryTime);
  const left = new Set<number>(TARGETS);
  const r: Record<string, number> = {};
  let run = 0;
  let last: Bar | null = null;
  for (const bar of minutes) {
    if (bar.time <= idea.entryTime - 60) continue;
    if (bar.time >= close) break;
    last = bar;
    const at = (price: number) => (way * (price - idea.entry)) / risk;
    // The minute it went in may have traded anywhere before the fill, so only where that minute closed is known after it
    const entered = bar.time <= idea.entryTime;
    const worst = entered ? at(bar.close) : at(way > 0 ? bar.low : bar.high);
    const best = entered ? at(bar.close) : at(way > 0 ? bar.high : bar.low);
    if (worst <= -1) {
      for (const target of left) r[target] = -1;
      left.clear();
      break;
    }
    run = Math.max(run, best);
    for (const target of left)
      if (best >= target) {
        r[target] = target;
        left.delete(target);
      }
    // Played on past the last target for how far it ran, until its stop or the close
  }
  if (last === null) return null;
  if (left.size) {
    // Nothing decided it by the last candle held: the close's price if that is the day's last, else too soon to say
    if (last.time < close - 15 * 60 && minutes[minutes.length - 1].time < close) return null;
    for (const target of left) r[target] = round((way * (last.close - idea.entry)) / risk);
  }
  return { plan: planKey(idea), r, run: round(run) };
}

export interface Change {
  /** Every trade's target, in R; null leaves each as it was traded */
  target: Target | null;
  /** No trades from this minute of the day on (New York) */
  last: number | null;
  /** Trades a day at most */
  max: number | null;
  /** Minutes to wait after a loss */
  rest: number | null;
}

export const NO_CHANGE: Change = { target: null, last: null, max: null, rest: null };

export interface Line {
  trades: number;
  total: number;
  /** The deepest fall from a high of the running total */
  fall: number;
  wins: number;
}

export interface WhatIf {
  /** One a trade, oldest first, the same trades in both */
  dates: string[];
  was: number[];
  now: number[];
  asTraded: Line;
  changed: Line;
  /** Trades it could not ask about: no stop to measure by, or no candles kept for their day */
  noStop: number;
  noCandles: number;
  /** Trades the change would have kept the trader out of */
  skipped: number;
  /** Whether the newest third of the trades says the same way as all of them; null with too few to say */
  newest: boolean | null;
}

function lineOf(values: readonly (number | null)[]): Line {
  let total = 0;
  let high = 0;
  let fall = 0;
  let trades = 0;
  let wins = 0;
  for (const value of values) {
    if (value === null) continue;
    trades++;
    total += value;
    if (value > 0.05) wins++;
    high = Math.max(high, total);
    fall = Math.max(fall, high - total);
  }
  return { trades, total, fall, wins };
}

/** Fewer trades than this in the newest third say nothing either way */
const NEWEST_MIN = 8;

export function whatIf(facts: readonly Fact[], change: Change, aims: Readonly<Record<string, Aims>>): WhatIf {
  const withStop = facts.filter((f) => f.idea.r !== null);
  const known = (f: Fact) => {
    const played = aims[f.idea.id];
    return played && played.plan === planKey(f.idea) ? played : null;
  };
  const asked = change.target === null ? withStop : withStop.filter((f) => known(f) !== null);
  const out = (f: Fact) =>
    (change.last !== null && sessionMinute(f.minute) >= sessionMinute(change.last)) ||
    (change.max !== null && f.nth > change.max) ||
    (change.rest !== null && f.sinceLoss !== null && f.sinceLoss < change.rest);
  const was = asked.map((f) => f.idea.r!);
  const now = asked.map((f) => (out(f) ? null : change.target === null ? f.idea.r! : known(f)!.r[change.target]));
  const gap = now.map((v, i) => (v ?? 0) - was[i]);
  const total = gap.reduce((s, v) => s + v, 0);
  const third = gap.slice(Math.floor((gap.length * 2) / 3));
  const recent = third.reduce((s, v) => s + v, 0);
  return {
    dates: asked.map((f) => f.idea.date),
    was,
    now: now.map((v) => v ?? 0),
    asTraded: lineOf(was),
    changed: lineOf(now),
    noStop: facts.length - withStop.length,
    noCandles: withStop.length - asked.length,
    skipped: now.filter((v) => v === null).length,
    newest: third.length < NEWEST_MIN || Math.abs(total) < 0.005 ? null : Math.sign(recent) === Math.sign(total),
  };
}
