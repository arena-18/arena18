import type { Day } from "@/lib/journal/entries";
import type { ReportedAccount } from "./report";
import type { StatIdea } from "./runStats";

// A prop run's calendar, one thing at a time (28 Nov 2026;
// as the journal's calendar in R, 25 Nov 2026). The ideas, each once as one trade in R (`oneR`: in at leg 1's fill, out
// where the trade ended, against its stop as armed), or one account in its own dollars; every account added up is the
// last choice.

const round = (n: number) => Math.round(n * 100) / 100;

/** The ideas by trade date, each as one trade in R; an idea with no order kept (no R as one trade) is left out */
export function ideaDays(ideas: readonly StatIdea[]): Map<string, Day> {
  const days = new Map<string, Day>();
  for (const idea of ideas) {
    if (idea.oneR === null) continue;
    const day = days.get(idea.date) ?? { date: idea.date, pnl: 0, r: 0, trades: 0, wins: 0, losses: 0 };
    day.r = round(day.r + idea.oneR);
    day.trades += 1;
    if (idea.oneR > 0) day.wins += 1;
    if (idea.oneR < 0) day.losses += 1;
    days.set(idea.date, day);
  }
  return days;
}

/** One account's mornings it traded, in its own dollars as the firm counts them (a braked morning at its share) */
export function accountDays(account: ReportedAccount, tradesOn: (day: number) => number): Map<string, Day> {
  const days = new Map<string, Day>();
  for (const step of account.run.steps) {
    if (!step.traded) continue;
    days.set(step.date, { date: step.date, pnl: round(step.pnl), r: round(step.r), trades: tradesOn(step.day), wins: step.pnl > 0 ? 1 : 0, losses: step.pnl < 0 ? 1 : 0 });
  }
  return days;
}

/** The run's ideas as the stat cards read them, in R: each idea once as one trade */
export interface IdeaSummary {
  /** R in all, and the running total after each morning given */
  total: number;
  curve: number[];
  ideas: number;
  won: number;
  /** Mornings with an idea, and those that ended up */
  traded: number;
  green: number;
  best: number | null;
  worst: number | null;
}

/** The ideas added up by morning, in the order of `days` (the run's mornings, from 0) */
export function ideaSummary(ideas: readonly StatIdea[], days: readonly number[]): IdeaSummary {
  const counted = ideas.filter((i) => i.oneR !== null);
  const byDay = new Map<number, number>();
  for (const i of counted) byDay.set(i.day, round((byDay.get(i.day) ?? 0) + i.oneR!));
  let sum = 0;
  const curve = days.map((d) => (sum = round(sum + (byDay.get(d) ?? 0))));
  const mornings = [...byDay.values()];
  return {
    total: round(counted.reduce((s, i) => s + i.oneR!, 0)),
    curve,
    ideas: counted.length,
    won: counted.filter((i) => i.oneR! > 0).length,
    traded: mornings.length,
    green: mornings.filter((r) => r > 0).length,
    best: mornings.length ? Math.max(...mornings) : null,
    worst: mornings.length ? Math.min(...mornings) : null,
  };
}
