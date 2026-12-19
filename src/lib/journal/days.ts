"use client";

import { createPersistentStore } from "../persistentStore";
import type { Mood } from "../risksync/types";
import type { Entry } from "./entries";
import type { Mistake } from "./mistakes";

// The trading day on its own page: a plan written before the open (the bias,
// the levels that matter, what to focus on) and a recap after (what the day's
// trades came to, filled in from the journal, and how the trader says it
// went). Kept by trade date on this computer, like the rest of the journal.

export type Bias = "long" | "short" | "neutral";

export interface DayNote {
  bias?: Bias;
  /** The levels that matter today, as the trader writes them */
  levels?: string;
  /** What to focus on, or the rules for today */
  focus?: string;
  /** How it went, in the trader's words */
  recap?: string;
  /** How well the plan was followed, 1 to 5 */
  rating?: number | null;
}

export const dayNotes = createPersistentStore<Record<string, DayNote>>("sinktrades.journal.days.v1", {});

export function setDayNote(date: string, change: Partial<DayNote>): void {
  dayNotes.set((all) => {
    const next: DayNote = { ...all[date], ...change };
    for (const key of Object.keys(next) as (keyof DayNote)[]) if (next[key] === undefined || next[key] === "" || next[key] === null) delete next[key];
    const rest = { ...all };
    if (Object.keys(next).length) rest[date] = next;
    else delete rest[date];
    return rest;
  });
}

/** Today's trade date in New York (the session that opens at 18:00 belongs to the next day) */
export function todayTradeDate(now = Date.now()): string {
  const ny = new Date(now + 6 * 3_600_000); // 18:00 ET rolls to the next trade date
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(ny);
}

export interface DaySummary {
  trades: number;
  wins: number;
  losses: number;
  /** Dollars, and R where the trades have one */
  pnl: number;
  r: number | null;
  moods: Mood[];
  mistakes: Mistake[];
  /** Trades taken in the day's bias, of those with a direction; null without a bias */
  withBias: { taken: number; of: number } | null;
}

/** What a day's trades came to, from the journal's entries (ideas or account trades) */
export function daySummary(entries: Entry[], date: string, bias?: Bias): DaySummary {
  const day = entries.filter((e) => e.date === date);
  const rs = day.map((e) => e.r).filter((r): r is number => r !== null);
  const moods = new Set<Mood>();
  const mistakes = new Set<Mistake>();
  for (const e of day) {
    for (const m of e.mistakes) mistakes.add(m);
    if (e.kind === "idea") for (const t of e.trade.thoughts ?? []) if (t.mood) moods.add(t.mood);
  }
  const sided = day.filter((e) => e.side !== null);
  return {
    trades: day.length,
    wins: day.filter((e) => e.pnl > 0).length,
    losses: day.filter((e) => e.pnl < 0).length,
    pnl: Math.round(day.reduce((sum, e) => sum + e.pnl, 0) * 100) / 100,
    r: rs.length ? rs.reduce((sum, r) => sum + r, 0) : null,
    moods: [...moods],
    mistakes: [...mistakes],
    withBias: bias && bias !== "neutral" ? { taken: sided.filter((e) => e.side === bias).length, of: sided.length } : null,
  };
}
