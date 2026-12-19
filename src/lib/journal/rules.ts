import { etMinuteOfDay } from "../market/time";
import { sessionMinute, weekdayOf, type Fact } from "./facts";
import { outcomeOf, tradeDate, type Idea } from "./ideas";
import { formatMinute } from "./ruleText";

// The trader's own rules (17 Dec 2026): written from what the journal shows, read against the trades already taken, and
// checked on the Trade page before a new trade goes in. A rule only ever holds a new trade: an exit, a stop, a target and
// an add to a trade already on are never touched by one.

export type RuleSeed =
  | { kind: "last"; value: number }
  | { kind: "max"; value: number }
  | { kind: "cool"; value: number }
  | { kind: "losses"; value: number }
  | { kind: "market"; value: string }
  | { kind: "weekday"; value: number };

export type Rule = RuleSeed & {
  id: string;
  /** Holds the order until the trader says to go on; otherwise it only says so */
  stop: boolean;
  /** The trade date it was made */
  since: string;
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const COUNT = ["no", "one", "two", "three", "four", "five", "six"];
const word = (n: number) => COUNT[n] ?? String(n);
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

export function ruleName(rule: RuleSeed): string {
  switch (rule.kind) {
    case "last":
      return `Nothing after ${formatMinute(rule.value)}`;
    case "max":
      return `${capital(word(rule.value))} trade${rule.value === 1 ? "" : "s"} a day at most`;
    case "cool":
      return `Wait ${rule.value} minutes after a loss`;
    case "losses":
      return `Done for the day after ${rule.value === 1 ? "a loss" : `${word(rule.value)} losses`}`;
    case "market":
      return `No ${rule.value}`;
    case "weekday":
      return `No trading on ${WEEKDAYS[rule.value]}s`;
  }
}

/** Whether a trade already taken went against the rule */
export function breaks(rule: RuleSeed, fact: Fact): boolean {
  switch (rule.kind) {
    case "last":
      return sessionMinute(fact.minute) >= sessionMinute(rule.value);
    case "max":
      return fact.nth > rule.value;
    case "cool":
      return fact.sinceLoss !== null && fact.sinceLoss < rule.value;
    case "losses":
      return fact.lossesBefore >= rule.value;
    case "market":
      return fact.idea.symbol === rule.value;
    case "weekday":
      return fact.weekday === rule.value;
  }
}

export interface Now {
  /** Unix seconds */
  at: number;
  symbol: string;
  /** The day's trades on the account or accounts traded, closed ones */
  closed: readonly Idea[];
  /** Trades still on */
  open: number;
}

const ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh"];

/** Why a new trade now would go against the rule; null when it would not */
export function ruleNow(rule: RuleSeed, now: Now): string | null {
  const date = tradeDate(now.at);
  const today = now.closed.filter((i) => i.date === date);
  const lost = today.filter((i) => outcomeOf(i) === "loss");
  switch (rule.kind) {
    case "last": {
      const minute = etMinuteOfDay(now.at);
      return sessionMinute(minute) >= sessionMinute(rule.value) ? `It is ${formatMinute(minute)}.` : null;
    }
    case "max": {
      const taken = today.length + now.open;
      return taken >= rule.value ? `This would be your ${ORDINAL[taken] ?? `${taken + 1}th`} today.` : null;
    }
    case "cool": {
      const last = lost.length ? Math.max(...lost.map((i) => i.exitTime)) : null;
      if (last === null) return null;
      const ago = Math.floor((now.at - last) / 60);
      return ago < rule.value ? `Your last loss was ${ago < 1 ? "just now" : `${ago} minute${ago === 1 ? "" : "s"} ago`}.` : null;
    }
    case "losses":
      return lost.length >= rule.value ? `You have ${lost.length === 1 ? "a loss" : `${word(lost.length)} losses`} today.` : null;
    case "market":
      return now.symbol === rule.value ? `This is ${rule.value}.` : null;
    case "weekday":
      return weekdayOf(date) === rule.value ? `It is ${WEEKDAYS[rule.value]}.` : null;
  }
}

export interface Broken {
  rule: Rule;
  why: string;
}

/** The rules a new trade now would go against, those that hold the order first */
export const brokenNow = (rules: readonly Rule[], now: Now): Broken[] =>
  rules
    .flatMap((rule) => {
      const why = ruleNow(rule, now);
      return why ? [{ rule, why }] : [];
    })
    .sort((a, b) => Number(b.rule.stop) - Number(a.rule.stop));

/** Whether two rules say the same thing */
export const sameRule = (a: RuleSeed, b: RuleSeed): boolean => a.kind === b.kind && a.value === b.value;

export interface RuleDay {
  date: string;
  kept: boolean;
}

/** The newest `count` days traded, oldest first, and whether each kept the rule */
export function ruleDays(rule: RuleSeed, facts: readonly Fact[], count = 20): RuleDay[] {
  const days = new Map<string, boolean>();
  for (const fact of facts) days.set(fact.idea.date, (days.get(fact.idea.date) ?? true) && !breaks(rule, fact));
  return [...days.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-count)
    .map(([date, kept]) => ({ date, kept }));
}
