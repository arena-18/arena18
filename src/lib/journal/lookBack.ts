import type { Fact } from "./facts";
import { weekStart, type IdeaNote } from "./ideas";

// The look back (17 Dec 2026): after the day's trades, one question each before the result shows, so the result cannot
// answer it. What waits to be looked back on, what was written a while ago, and how many days the journal holds.

/** How far back an unmarked trade is still worth asking about */
const CATCH_UP_DAYS = 14;

const daysApart = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface LookBack {
  /** The day looked back on: today if it has trades, else the newest day that does */
  date: string | null;
  /** That day's trades, oldest first */
  day: Fact[];
  /** Those not answered yet, whose result stays hidden */
  waiting: Fact[];
  /** Unmarked trades of the days before, newest first */
  older: Fact[];
}

/** `letGo`: the trade date up to which the trader chose not to look back. `later`: a day put off, its results shown */
export function lookBack(facts: readonly Fact[], today: string, letGo: string | null, later: string | null = null): LookBack {
  const past = facts.filter((f) => f.idea.date <= today);
  const date = past.length ? past.reduce((newest, f) => (f.idea.date > newest ? f.idea.date : newest), past[0].idea.date) : null;
  const open = (f: Fact) => f.kept === undefined && !(letGo !== null && f.idea.date <= letGo);
  const day = past.filter((f) => f.idea.date === date);
  // Only a fresh day is asked about at once; a journal opened after a month away starts with nothing hidden
  const fresh = date !== null && daysApart(date, today) <= 4;
  return {
    date,
    day,
    waiting: fresh && date !== later ? day.filter(open) : [],
    older: past
      .filter((f) => open(f) && daysApart(f.idea.date, today) <= CATCH_UP_DAYS && !(fresh && f.idea.date === date))
      .reverse(),
  };
}

/** The days with a trade looked back on: a count that only grows, with no streak to lose */
export const daysKept = (facts: readonly Fact[]): number => new Set(facts.filter((f) => f.kept !== undefined || f.note).map((f) => f.idea.date)).size;

/** Something the trader wrote about a month or more ago, the one nearest to a month, a longer note before a short one */
export function wroteThis(facts: readonly Fact[], today: string): Fact | null {
  const written = facts.filter((f) => f.note.length >= 20 && daysApart(f.idea.date, today) >= 28);
  if (!written.length) return null;
  // A different one each day, the same one all day
  const pick = written.slice(-12);
  return pick[daysApart("2026-01-01", today) % pick.length] ?? pick[0];
}

export interface WeekDay {
  date: string;
  trades: Fact[];
}

/** Monday to Friday of the week holding `today` */
export function weekDaysOf(facts: readonly Fact[], today: string): WeekDay[] {
  const monday = Date.parse(`${weekStart(today)}T00:00:00Z`);
  return [0, 1, 2, 3, 4].map((n) => {
    const date = new Date(monday + n * 86_400_000).toISOString().slice(0, 10);
    return { date, trades: facts.filter((f) => f.idea.date === date) };
  });
}

/** What a kept or broken plan and its result say together */
export function verdict(kept: boolean, outcome: "win" | "loss" | "flat"): string {
  if (outcome === "win") return kept ? "By the plan, and it paid." : "A lucky win. It still broke the plan.";
  if (outcome === "loss") return kept ? "A good loss. The plan did its job." : "This is the kind to learn from.";
  return kept ? "By the plan, out about even." : "Out about even, but not by the plan.";
}

/** The next weekday after a trade date: where one thing for tomorrow is written */
export function nextTradeDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() % 6 === 0);
  return d.toISOString().slice(0, 10);
}

export type Notes = Readonly<Record<string, IdeaNote>>;
