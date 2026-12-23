import { wilsonRange } from "../practice/prop/runStats";
import type { Fact } from "./facts";
import { outcomeOf } from "./ideas";

// Losing runs and the count to a hundred (22 Dec 2026). A model is judged on a hundred trades, not ten, and most traders
// give up in a losing run their own win rate makes all but certain. This file says how long a run to expect, whether the
// one just had is in the odds, and how much a journal with few trades may say: a win rate off nine trades is a range,
// so it is planned for at its low end until there are enough. Trades are taken as independent of each other, so real
// runs can come out a little longer.

/** Trades a model is judged on */
export const GOAL = 100;
/** Fewer decided trades than this say too little for one win rate: the low end of its range is planned for */
export const EARLY = 20;
/** Fewer than this and even a range says nothing: one loss would plan for a win rate near zero */
export const FIRST_FEW = 5;
/** A run with less chance than this over the trades it came in is worth a look */
const RARE = 0.05;

/**
 * The chance of at least one run of `length` losses or more somewhere in `trades` trades, worked out exactly by
 * following the run a trade at a time. (The usual shortcut, one try for every place a run could start, counts runs that
 * overlap as separate and overstates long ones: 54% for eight in a row at a 45% win rate, where it is 31%.)
 */
export function runOdds(win: number, length: number, trades: number): number {
  if (length <= 0) return 1;
  if (length > trades) return 0;
  const lose = 1 - win;
  /** The chance of standing at a run of i losses, no run of `length` seen yet */
  let at = new Array<number>(length).fill(0);
  at[0] = 1;
  let seen = 0;
  for (let t = 0; t < trades; t++) {
    const next = new Array<number>(length).fill(0);
    for (let i = 0; i < length; i++) {
      next[0] += at[i] * win;
      if (i < length - 1) next[i + 1] = at[i] * lose;
    }
    seen += at[length - 1] * lose;
    at = next;
  }
  return Math.min(1, seen);
}

/** The run to expect: the longest that comes up in at least half of all stretches of `trades` trades */
export function usualRun(win: number, trades: number): number {
  let length = 0;
  while (length < trades && runOdds(win, length + 1, trades) >= 0.5) length += 1;
  return length;
}

const byExit = (facts: readonly Fact[]): Fact[] => [...facts].sort((a, b) => a.idea.exitTime - b.idea.exitTime);

/** The losses in a row up to the last of these trades (one out about level neither ends a run nor adds to it), and the most */
export function losingRun(facts: readonly Fact[]): { now: number; most: number } {
  let now = 0;
  let most = 0;
  for (const fact of byExit(facts)) {
    const outcome = outcomeOf(fact.idea);
    now = outcome === "loss" ? now + 1 : outcome === "win" ? 0 : now;
    most = Math.max(most, now);
  }
  return { now, most };
}

export type Stage = "early" | "counting" | "judged";

export interface ModelRead {
  /** Every trade of the model */
  trades: number;
  wins: number;
  losses: number;
  /** Answered "Did you keep your plan?", and yes */
  asked: number;
  kept: number;
  /** Of the trades won or lost; null with none */
  rate: number | null;
  /** Where the real win rate likely sits, nine times in ten; null with none */
  range: [number, number] | null;
  /** The win rate planned for: the range's low end while early, then the rate itself; null under the first few */
  plan: number | null;
  /** The win rate its own average win and loss need to come out level; null without both */
  needs: number | null;
  /** Its average win in R; null without one */
  avgWin: number | null;
  stage: Stage;
  /** With a hundred trades: the whole range over what it needs, under it, or across it. Null before */
  verdict: "works" | "loses" | "unclear" | null;
}

/** What a model's trades may say so far */
export function readModel(facts: readonly Fact[]): ModelRead {
  const won = facts.filter((f) => outcomeOf(f.idea) === "win");
  const lost = facts.filter((f) => outcomeOf(f.idea) === "loss");
  const decided = won.length + lost.length;
  const asked = facts.filter((f) => f.kept !== undefined);
  const rate = decided ? won.length / decided : null;
  const range = decided ? wilsonRange(won.length, decided) : null;
  const stage: Stage = facts.length >= GOAL ? "judged" : decided < EARLY ? "early" : "counting";
  const mean = (list: readonly Fact[]) => {
    const rs = list.flatMap((f) => f.idea.r ?? []);
    return rs.length ? Math.abs(rs.reduce((s, r) => s + r, 0) / rs.length) : null;
  };
  const win = mean(won);
  const loss = mean(lost);
  const needs = win !== null && loss !== null && win + loss > 0 ? loss / (win + loss) : null;
  return {
    trades: facts.length,
    wins: won.length,
    losses: lost.length,
    asked: asked.length,
    kept: asked.filter((f) => f.kept).length,
    rate,
    range,
    plan: rate === null || decided < FIRST_FEW ? null : decided < EARLY ? range![0] : rate,
    needs,
    avgWin: win,
    stage,
    verdict: stage !== "judged" || !range || needs === null ? null : range[0] > needs ? "works" : range[1] < needs ? "loses" : "unclear",
  };
}

export type RunKind = "usual" | "long" | "rare";

/**
 * Whether a run of losses is in the odds: no longer than the one to expect in a hundred trades, longer but still likely
 * enough over the trades it came in, or rare enough that something may have changed.
 */
export function runKind(run: number, win: number, trades: number): RunKind {
  if (run <= usualRun(win, GOAL)) return "usual";
  return runOdds(win, run, Math.max(run, trades)) >= RARE ? "long" : "rare";
}

/** A chance as it is said: "31 in 100", "almost always", "almost never" */
export function chanceText(chance: number): string {
  const n = Math.round(chance * 100);
  return n >= 99 ? "almost always" : n < 1 ? "almost never" : `${n} ${n === 1 ? "time" : "times"} in 100`;
}

/** What a losing run says right after a loss taken by the plan; `trades` is how many the model had by then */
export function runText(run: number, win: number, trades: number): string {
  const usual = usualRun(win, GOAL);
  const said = run === 1 ? "One loss." : `${run} in a row.`;
  const kind = runKind(run, win, trades);
  if (kind === "usual") return usual > run ? `${said} Normal: expect a run of about ${usual} somewhere in ${GOAL} trades.` : `${said} Normal: that is about the run to expect in ${GOAL} trades.`;
  if (kind === "long") return `${said} Longer than most, and still in the odds.`;
  return `${said} That is rare for this win rate. Worth a look at what changed.`;
}

// ── When the trader stops ──

/** Moments of each kind before a habit is said rather than counted */
export const HABIT = 10;

export interface Habit {
  /** Moments with the day this side of level and nothing on: stopped there, or took another trade */
  stopped: number;
  wentOn: number;
  /** The trades taken with the day that way, oldest first */
  taken: Fact[];
}

export interface StopHabits {
  green: Habit;
  red: Habit;
  /** Both have happened often enough to say something */
  ready: boolean;
}

/** A day's result so far, in R where every trade has one, else in dollars; near level counts as neither */
function side(trades: readonly Fact[]): "green" | "red" | null {
  const inR = trades.every((f) => f.idea.r !== null);
  const total = trades.reduce((s, f) => s + (inR ? f.idea.r! : f.idea.pnl), 0);
  const level = inR ? 0.05 : 0;
  return total > level ? "green" : total < -level ? "red" : null;
}

/**
 * What the trader does with the day green and with it red. `today` is not over, so its last trade is not yet a stop.
 */
export function stopHabits(facts: readonly Fact[], today: string | null): StopHabits {
  const green: Habit = { stopped: 0, wentOn: 0, taken: [] };
  const red: Habit = { stopped: 0, wentOn: 0, taken: [] };
  const days = new Map<string, Fact[]>();
  for (const fact of facts) {
    // Two backtests can trade the same past morning
    const key = fact.idea.source === "backtest" ? `${fact.idea.where}|${fact.idea.date}` : fact.idea.date;
    const day = days.get(key);
    if (day) day.push(fact);
    else days.set(key, [fact]);
  }
  for (const day of days.values()) {
    for (const fact of day) {
      const { entryTime, exitTime, date } = fact.idea;
      const before = day.filter((f) => f !== fact && f.idea.exitTime <= entryTime);
      const then = before.length ? side(before) : null;
      if (then) (then === "green" ? green : red).taken.push(fact);
      // The moment it closed, if nothing else was on; of trades closing together, the last listed
      if (day.some((f) => f !== fact && f.idea.entryTime < exitTime && f.idea.exitTime > exitTime)) continue;
      if (day.some((f, i) => f.idea.exitTime === exitTime && i > day.indexOf(fact))) continue;
      const now = side(day.filter((f) => f.idea.exitTime <= exitTime));
      if (!now) continue;
      const habit = now === "green" ? green : red;
      if (day.some((f) => f !== fact && f.idea.entryTime >= exitTime)) habit.wentOn += 1;
      else if (date !== today) habit.stopped += 1;
    }
  }
  const seen = (h: Habit) => h.stopped + h.wentOn;
  return { green, red, ready: seen(green) >= HABIT && seen(red) >= HABIT };
}
