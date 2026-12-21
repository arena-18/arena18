"use client";

import { createContext, useContext } from "react";
import type { Fact } from "@/lib/journal/facts";
import type { Idea, IdeaNote, IdeaSource } from "@/lib/journal/ideas";
import type { RuleSeed } from "@/lib/journal/rules";
import type { HistorySource } from "@/lib/market/replayHistory";

export type JournalTab = "today" | "calendar" | "edge" | "stats" | "whatif";

/** Trades to play back one after another (Replay.tsx), oldest first; `week` its Monday when they are a week's */
export interface Watching {
  ids: readonly string[];
  title: string;
  week?: string;
}

/** What every journal view reads: the trades of the source and account picked, and the actions they share */
export interface JournalValue {
  source: IdeaSource;
  /** Every trade, oldest first */
  all: Fact[];
  /** Those whose result may show: all but the day's still to look back on */
  seen: Fact[];
  hidden: ReadonlySet<string>;
  notes: Readonly<Record<string, IdeaNote>>;
  money: boolean;
  today: string;
  setups: string[];
  /** Where a trade's candles come from, and whether those are the simulator's */
  historyOf(idea: Idea): HistorySource;
  simulated(idea: Idea): boolean;
  /** Opens a trade, with the list it was picked from to step through */
  open(id: string, list?: readonly string[]): void;
  /** Plays trades back one after another; a week's ends on its review */
  watch(watching: Watching): void;
  playWeek(monday: string): void;
  makeRule(seed: RuleSeed): void;
  go(tab: JournalTab): void;
  /** Opens Edge on a search */
  ask(query: string): void;
  showDay(date: string): void;
  showWeek(monday: string): void;
}

export const JournalContext = createContext<JournalValue | null>(null);

export function useJournal(): JournalValue {
  const value = useContext(JournalContext);
  if (!value) throw new Error("useJournal needs the journal page");
  return value;
}
