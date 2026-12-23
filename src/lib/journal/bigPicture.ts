import type { Fact } from "./facts";
import { outcomeOf } from "./ideas";
import { EARLY, GOAL, losingRun, readModel, runKind, usualRun } from "./losingRuns";
import { draws } from "./passOdds";

// The bigger picture (23 Dec 2026): a run of four or five losses feels like the model breaking, and comes up in most
// stretches of a hundred trades that still end well up. Shown as an example hundred at the trader's own win rate, with its
// losing runs marked, since a picture of the whole answers a bad week better than a number. An example, never a forecast.

/** Losses in a row worth marking on the way */
export const RUN = 4;

export interface Hundred {
  /** Each trade won or not, in order */
  won: boolean[];
  /** The running result after each, in R */
  line: number[];
  /** Losing runs of RUN or more: the first loss's index and how many */
  runs: { from: number; length: number }[];
  /** The most losses in a row */
  most: number;
}

function read(won: boolean[], winR: number): Hundred {
  const line: number[] = [];
  const all: Hundred["runs"] = [];
  let total = 0;
  won.forEach((win, i) => {
    total += win ? winR : -1;
    line.push(total);
    if (win) return;
    if (i > 0 && !won[i - 1]) all[all.length - 1].length += 1;
    else all.push({ from: i, length: 1 });
  });
  return { won, line, runs: all.filter((r) => r.length >= RUN), most: Math.max(0, ...all.map((r) => r.length)) };
}

function shuffled(win: number, seed: number): boolean[] {
  const next = draws(seed);
  const wins = Math.round(win * GOAL);
  const won = Array.from({ length: GOAL }, (_, i) => i < wins);
  for (let i = GOAL - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [won[i], won[j]] = [won[j], won[i]];
  }
  return won;
}

/** The largest fall from a high, in R */
function fallOf(line: readonly number[]): number {
  let high = 0;
  let fall = 0;
  for (const v of line) {
    high = Math.max(high, v);
    fall = Math.max(fall, high - v);
  }
  return fall;
}

/**
 * A hundred trades at a win rate, wins of `winR` and losses of 1R, in a random order. The first (`nth` 0) is a usual one:
 * its longest losing run is the one to expect, and what came after it can be seen. Those after it are whatever order
 * comes up.
 */
export function exampleHundred(win: number, winR: number, nth = 0): Hundred {
  if (nth > 0) return read(shuffled(win, 5000 + nth), winR);
  const usual = usualRun(win, GOAL);
  const all = Array.from({ length: 400 }, (_, seed) => read(shuffled(win, seed + 1), winR));
  const near = Math.min(...all.map((one) => Math.abs(one.most - usual)));
  const like = all.filter((one) => Math.abs(one.most - usual) === near);
  const seenOut = like.filter((one) => one.runs.every((r) => r.from + r.length <= GOAL - 10));
  // Neither the kindest nor the worst of them: the middle one by how far it falls
  const byFall = (seenOut.length ? seenOut : like).sort((x, y) => fallOf(x.line) - fallOf(y.line));
  return byFall[Math.floor(byFall.length / 2)];
}

/** Losing runs, shortest first, in words: "4 and 6 losses in a row", or past three of them "5 losing runs of 4 to 7" */
export function runsText(lengths: readonly number[]): string {
  const last = lengths[lengths.length - 1];
  if (lengths.length > 3) return `${lengths.length} losing runs of ${lengths[0] === last ? last : `${lengths[0]} to ${last}`}`;
  return `${lengths.length < 2 ? last : `${lengths.slice(0, -1).join(", ")} and ${last}`} losses in a row`;
}

/** The counts on the way to a hundred: one win rate can be said at the first, and it narrows at the next */
export const MILESTONES = [EARLY, 50, GOAL] as const;
export const nextMilestone = (trades: number): number | null => MILESTONES.find((n) => trades < n) ?? null;

const DAY_MS = 86_400_000;
const isWeekday = (ms: number) => new Date(ms).getUTCDay() % 6 !== 0;
const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** The trade date a count is reached at the pace of the newest trades; null until there is a pace to read. Holidays are not known */
export function reachedBy(facts: readonly Fact[], count: number, today: string): string | null {
  const recent = facts.slice(-10);
  if (recent.length < 5 || facts.length >= count) return null;
  const until = dayMs(today);
  let days = 0;
  for (let ms = dayMs(recent[0].idea.date); ms <= until; ms += DAY_MS) if (isWeekday(ms)) days += 1;
  if (days < 3) return null;
  let left = Math.ceil((count - facts.length) / (recent.length / days));
  // Over two years off says nothing
  if (left > 520) return null;
  let at = until;
  while (left > 0) {
    at += DAY_MS;
    if (isWeekday(at)) left -= 1;
  }
  return new Date(at).toISOString().slice(0, 10);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** A date as roughly as it is known: "mid-January" */
export function aboutWhen(date: string): string {
  const day = Number(date.slice(8, 10));
  const month = MONTHS[Number(date.slice(5, 7)) - 1];
  return day <= 10 ? `early ${month}` : day <= 20 ? `mid-${month}` : `late ${month}`;
}

/**
 * The line the Trade page says in a losing run of two or more; null outside one. Only while the run is in the odds and
 * every loss in it was by the plan as far as the trader has said: a broken plan is not put down to luck.
 */
export function runReminder(facts: readonly Fact[]): string | null {
  const { now } = losingRun(facts);
  if (now < 2) return null;
  const model = readModel(facts);
  const win = model.plan ?? 0.5;
  const kind = runKind(now, win, model.wins + model.losses);
  if (kind === "rare") return null;
  const newest = [...facts].sort((a, b) => b.idea.exitTime - a.idea.exitTime);
  let losses = 0;
  for (const f of newest) {
    if (losses === now) break;
    if (f.kept === false) return null;
    if (outcomeOf(f.idea) === "loss") losses += 1;
  }
  return `${now} losses in a row ${kind === "usual" ? "is normal" : "is still in the odds"}. Same plan, next trade.`;
}
