import { etMinuteOfDay } from "../market/time";
import { outcomeOf, type Idea, type IdeaNote } from "./ideas";
import { wholeTrades } from "./journalStats";
import type { Mistake } from "./mistakes";

// What the journal knows about each trade beyond its prices (17 Dec 2026): what the trader said about it, when in the
// day it went in, which trade of the day it was and what came before it. The findings, the search, the rules and What if
// all read trades through this, so a question asked one way gives the same trades as the same question asked another.

export interface Fact {
  idea: Idea;
  kept?: boolean;
  slipped: readonly Mistake[];
  setup?: string;
  note: string;
  /** Minutes since midnight, New York */
  minute: number;
  /** 0 Sunday to 6 Saturday, of its trade date */
  weekday: number;
  /** Which trade of its day it was, from 1 */
  nth: number;
  /** Minutes since the day's last loss before it closed; null with none */
  sinceLoss: number | null;
  /** The day's losing trades already closed when it went in */
  lossesBefore: number;
  /** Where it came out, oldest first: one, or one a part where it was closed in parts */
  exits: { time: number; price: number }[];
}

/** Minutes since the 18:00 open, so an evening trade is early in its day rather than late */
export const sessionMinute = (minute: number): number => (minute - 1080 + 1440) % 1440;

export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

/** A day's trades belong together: a backtest's run apart, as two runs can trade the same past morning */
const dayKey = (idea: Idea) => (idea.source === "backtest" ? `${idea.where}|${idea.date}` : idea.date);

/** Every trade once, its parts put together, oldest first */
export function factsOf(ideas: readonly Idea[], notes: Readonly<Record<string, IdeaNote>>): Fact[] {
  const whole = wholeTrades(ideas);
  const exits = new Map<string, { time: number; price: number }[]>();
  for (const idea of ideas) exits.set(idea.partOf ?? idea.id, [...(exits.get(idea.partOf ?? idea.id) ?? []), { time: idea.exitTime, price: idea.exit }]);
  const days = new Map<string, Idea[]>();
  for (const idea of whole) {
    const key = dayKey(idea);
    const day = days.get(key);
    if (day) day.push(idea);
    else days.set(key, [idea]);
  }
  return whole.map((idea) => {
    const day = days.get(dayKey(idea))!;
    const note = notes[idea.id] ?? {};
    const lost = day.filter((other) => other !== idea && other.exitTime <= idea.entryTime && outcomeOf(other) === "loss");
    const last = lost.length ? Math.max(...lost.map((other) => other.exitTime)) : null;
    return {
      idea,
      ...(note.kept === undefined ? {} : { kept: note.kept }),
      slipped: note.slipped ?? [],
      ...(note.setup ? { setup: note.setup } : {}),
      note: note.note ?? "",
      minute: etMinuteOfDay(idea.entryTime),
      weekday: weekdayOf(idea.date),
      nth: day.indexOf(idea) + 1,
      sinceLoss: last === null ? null : (idea.entryTime - last) / 60,
      lossesBefore: lost.length,
      exits: (exits.get(idea.id) ?? [{ time: idea.exitTime, price: idea.exit }]).sort((a, b) => a.time - b.time),
    };
  });
}

/** A trade's result in the journal's unit; null in R for one with no stop to measure it by */
export const valueOf = (fact: Fact, money: boolean): number | null => (money ? fact.idea.pnl : fact.idea.r);

/** The setups the trader has named, most used first */
export function setupsOf(notes: Readonly<Record<string, IdeaNote>>): string[] {
  const count = new Map<string, number>();
  for (const note of Object.values(notes)) if (note.setup) count.set(note.setup, (count.get(note.setup) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}
