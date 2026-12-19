import { tally, weekStart, type Idea, type IdeaNote, type LiveAccountRef, type Tally } from "./ideas";

// The journal's views over the same ideas (11 Dec 2026, the trader's pick of the prototypes: the calendar first with
// each account's day under it, and the weeks on a phone).

type Notes = Readonly<Record<string, IdeaNote>>;

const inMonth = (date: string, year: number, month: number) => Number(date.slice(0, 4)) === year && Number(date.slice(5, 7)) - 1 === month;

/** The day to show for a month: the one picked if it is in the month and traded, else the month's newest traded day */
export function dayToShow(ideas: readonly Idea[], year: number, month: number, picked: string | null): string | null {
  const dates = ideas.filter((i) => inMonth(i.date, year, month)).map((i) => i.date);
  if (picked && dates.includes(picked)) return picked;
  return dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null;
}

export interface AccountDays {
  key: string;
  name: string;
  /** Dollars by trade date; a date it did not trade is absent */
  byDate: Record<string, number>;
}

export interface AccountWeek {
  /** Monday to Friday */
  dates: string[];
  rows: { key: string; name: string; days: (number | null)[]; week: number | null; month: number }[];
  /** Every account together */
  days: (number | null)[];
  week: number | null;
  month: number;
}

const cents = (v: number) => Math.round(v * 100) / 100;

/** Each account's own dollars by day; `ofAccount` gives an account's own trades (accountIdeas) */
export function accountDays(accounts: readonly LiveAccountRef[], ofAccount: (key: string) => readonly Idea[]): AccountDays[] {
  return accounts.map(({ key, name }) => {
    const byDate: Record<string, number> = {};
    for (const t of ofAccount(key)) byDate[t.date] = cents((byDate[t.date] ?? 0) + t.pnl);
    return { key, name, byDate };
  });
}

/** One week of the accounts, with the month beside it. An account that traded in neither has no row */
export function accountWeek(accounts: readonly AccountDays[], monday: string, year: number, month: number): AccountWeek {
  const start = Date.parse(`${monday}T00:00:00Z`);
  const dates = [0, 1, 2, 3, 4].map((n) => new Date(start + n * 86_400_000).toISOString().slice(0, 10));
  const sum = (values: readonly (number | null)[]) => (values.every((v) => v === null) ? null : cents(values.reduce<number>((s, v) => s + (v ?? 0), 0)));
  const rows = accounts.flatMap((a) => {
    const days = dates.map((d) => a.byDate[d] ?? null);
    const inIt = Object.entries(a.byDate).filter(([d]) => inMonth(d, year, month));
    if (!inIt.length && days.every((v) => v === null)) return [];
    return [{ key: a.key, name: a.name, days, week: sum(days), month: cents(inIt.reduce((s, [, v]) => s + v, 0)) }];
  });
  return { dates, rows, days: dates.map((_, i) => sum(rows.map((r) => r.days[i]))), week: sum(rows.map((r) => r.week)), month: cents(rows.reduce((s, r) => s + r.month, 0)) };
}

export interface WeekGroup {
  /** Its Monday, YYYY-MM-DD */
  start: string;
  /** Newest first */
  ideas: Idea[];
  tally: Tally;
}

/** The ideas by week, newest week first */
export function weekGroups(ideas: readonly Idea[], notes: Notes): WeekGroup[] {
  const weeks = new Map<string, Idea[]>();
  for (const idea of ideas) {
    const start = weekStart(idea.date);
    weeks.set(start, [...(weeks.get(start) ?? []), idea]);
  }
  return [...weeks.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([start, list]) => {
      const sorted = [...list].sort((a, b) => b.entryTime - a.entryTime);
      return { start, ideas: sorted, tally: tally(sorted, notes) };
    });
}
