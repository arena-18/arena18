import { tradeDay } from "../market/time";
import type { Bar } from "../market/types";
import { cisdCore } from "./cisd";
import type { DayCandle, RelevantSwing } from "./relevantSwings";

// Today at a relevant swing (AMTrades' follow-up video to "daily bias using highs and lows", 18 Oct 2026; ported from
// the private app this edition came from on 3 Dec 2026): a failure to manipulate (through the swing, opposing candles back toward it, then
// straight back through: a continuation) or a manipulation (through it and a CISD back inside: a reversal).
//
// The cuts are this app's readings; the video gives no numbers: the failure to manipulate's pullback comes back to
// within FTM_NEAR of a usual day (20 days' average range) of the swing, or under it by at most FTM_DEEP, with an
// opposing candle, then a close through the swing and through the CISD level of that pullback within VSHAPE_FAST of its
// extreme.

/** The pullback comes back to within this share of a usual day of the swing... */
export const FTM_NEAR = 0.05;
/** ...and no further back inside than this */
export const FTM_DEEP = 0.25;
/** A failure to manipulate confirms within this many seconds of its pullback's extreme */
export const VSHAPE_FAST = 30 * 60;
const ADR_DAYS = 20;

/** A usual day's range: the average of the last ADR_DAYS complete days */
export function usualDay(days: readonly DayCandle[]): number {
  const recent = days.slice(-ADR_DAYS);
  return recent.length ? recent.reduce((sum, d) => sum + (d.high - d.low), 0) / recent.length : 0;
}

export interface SwingTest {
  swing: RelevantSwing;
  /** A failure to manipulate (continuing through) or a manipulation (back inside) */
  kind: "ftm" | "manip";
  /** The way it reads */
  dir: 1 | -1;
  /** The first trade through the swing, and the confirming bar's close (unix seconds) */
  engagedAt: number;
  at: number;
  /** From the pullback's (or the run's) extreme to the confirming close */
  minutes: number;
  /** That extreme's price: where the signature is wrong */
  extreme: number;
}

/**
 * Today's tests of the relevant swings on bars of 15 minutes or less, confirmed on closed bars before `end` (the forming
 * one): for each swing traded through today, the newest failure to manipulate or manipulation, newest first
 */
export function swingTests(bars: readonly Bar[], barSeconds: number, end: number, swings: readonly RelevantSwing[], usual: number): SwingTest[] {
  if (barSeconds > 900 || end < 3 || end >= bars.length || !usual) return [];
  const start = dayStart(bars, end);
  const out: SwingTest[] = [];
  for (const swing of swings) {
    const seen = testsAt(bars, barSeconds, start, end, swing, usual);
    if (seen.length) out.push(seen[seen.length - 1]);
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The first bar of the trade date of bar `end` */
export function dayStart(bars: readonly Bar[], end: number): number {
  const today = tradeDay(bars[end].time);
  let start = end;
  while (start > 0 && tradeDay(bars[start - 1].time) === today) start--;
  return start;
}

/** The tests at one level, in turn, oldest first: from the first trade through it at or after bar `from` */
export function testsAt(bars: readonly Bar[], barSeconds: number, from: number, end: number, swing: RelevantSwing, usual: number): SwingTest[] {
  const up = swing.side === 1;
  const beyond = (price: number) => (up ? price > swing.price : price < swing.price);
  const engage = bars.slice(from, end).findIndex((b) => beyond(up ? b.high : b.low));
  if (engage < 0) return [];
  const e = from + engage;
  const near = FTM_NEAR * usual;
  const deep = FTM_DEEP * usual;
  const dir: 1 | -1 = up ? 1 : -1;
  const test = (kind: SwingTest["kind"], k: number, at: number): SwingTest => ({
    swing,
    kind,
    dir: kind === "ftm" ? dir : (-dir as 1 | -1),
    engagedAt: bars[e].time,
    at: bars[k].time + barSeconds,
    minutes: Math.round((bars[k].time + barSeconds - bars[at].time) / 60),
    extreme: (kind === "ftm") === up ? bars[at].low : bars[at].high,
  });
  // A manipulation can fail (then a failure to manipulate), and a failure to manipulate can turn
  let found: SwingTest | null = null;
  const seen: SwingTest[] = [];
  // The run's extreme past the swing, and the pullback's since it (none until a bar after it)
  let run = e;
  let pull = -1;
  let opposing = false;
  for (let k = e + 1; k < end; k++) {
    const b = bars[k];
    if (found?.kind !== "manip" && !beyond(b.close)) {
      // Manipulation: a close back inside and through the CISD level of the run past the swing
      const level = cisdCore(bars, -dir as 1 | -1, run);
      if (level !== null && (up ? b.close < level : b.close > level)) seen.push((found = test("manip", k, run)));
    } else if (found?.kind !== "ftm" && pull >= 0 && opposing && beyond(b.close)) {
      // Failure to manipulate: the pullback came back to the swing with an opposing candle, then closed back through it
      const pb = bars[pull];
      const backTo = up ? pb.low <= swing.price + near && pb.low >= swing.price - deep : pb.high >= swing.price - near && pb.high <= swing.price + deep;
      const level = backTo ? cisdCore(bars, dir, pull) : null;
      if (level !== null && (up ? b.close > level : b.close < level) && b.time + barSeconds - pb.time <= VSHAPE_FAST) seen.push((found = test("ftm", k, pull)));
    }
    if (up ? b.high > bars[run].high : b.low < bars[run].low) {
      // A new extreme past the swing starts the pullback again
      run = k;
      pull = -1;
      opposing = false;
      continue;
    }
    if (pull < 0 || (up ? b.low < bars[pull].low : b.high > bars[pull].high)) pull = k;
    if (up ? b.close < b.open : b.close > b.open) opposing = true;
  }
  return seen;
}

/** Today's read at a relevant swing the day has traded through: the newest test at it, or watching */
export function engagedRead(swing: RelevantSwing, tests: readonly SwingTest[]): { label: string; test: SwingTest | null } {
  const test = tests.find((t) => t.swing.side === swing.side && t.swing.price === swing.price) ?? null;
  if (!test) return { label: "watching", test: null };
  return { label: `${test.kind === "ftm" ? "FTM" : "Manip"} ${test.dir === 1 ? "↑" : "↓"}`, test };
}
