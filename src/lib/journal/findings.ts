import { formatMinute } from "./ruleText";
import { sessionMinute, valueOf, type Fact } from "./facts";
import type { RuleSeed } from "./rules";

// What the trader's own trades say (17 Dec 2026): each part of the day, market, side, weekday and setup set against all
// the other trades. A difference is only as good as the number of trades behind it, so every finding says how sure it
// is, and "clear" asks for a difference well past luck that the newest third of the trades agrees with.

const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);
const mean = (values: readonly number[]) => (values.length ? sum(values) / values.length : 0);
const variance = (values: readonly number[]) => {
  const m = mean(values);
  return values.length > 1 ? sum(values.map((v) => (v - m) ** 2)) / (values.length - 1) : 0;
};

/** Fewer trades than this say nothing yet */
export const FEW = 12;
/** How many of the newest third must be in the group before they can agree or disagree */
const NEWEST_MIN = 4;

/** 0 too few trades, 1 no clear difference, 2 a lead to watch, 3 clear so far */
export type Sure = 0 | 1 | 2 | 3;
export const SURE_TEXT: Record<Sure, string> = { 0: "Too few trades yet", 1: "Could be luck", 2: "A lead to watch", 3: "Clear so far" };

export interface Versus {
  trades: number;
  /** Their results added up and on average, in the unit asked for */
  total: number;
  avg: number;
  /** Every other trade's average; null with no others */
  rest: number | null;
  sure: Sure;
}

/** A group of trades against all the others, in R or dollars; trades with no result in that unit are left out of both */
export function versus(facts: readonly Fact[], test: (fact: Fact) => boolean, money: boolean): Versus {
  const read = facts.flatMap((fact) => {
    const value = valueOf(fact, money);
    return value === null ? [] : [{ value, at: fact.idea.entryTime, in: test(fact) }];
  });
  read.sort((a, b) => a.at - b.at);
  const of = (list: typeof read, inside: boolean) => list.filter((x) => x.in === inside).map((x) => x.value);
  const a = of(read, true);
  const b = of(read, false);
  const gap = mean(a) - mean(b);
  const spread = a.length > 1 && b.length > 1 ? Math.sqrt(variance(a) / a.length + variance(b) / b.length) : 0;
  const z = spread > 0 ? Math.abs(gap) / spread : 0;
  const newest = read.slice(Math.floor((read.length * 2) / 3));
  const na = of(newest, true);
  const nb = of(newest, false);
  const held = na.length >= NEWEST_MIN && nb.length > 0 && Math.sign(mean(na) - mean(nb)) === Math.sign(gap);
  const sure: Sure = a.length < FEW || b.length < FEW ? 0 : z >= 2 && held ? 3 : z >= 1.1 ? 2 : 1;
  return { trades: a.length, total: sum(a), avg: mean(a), rest: b.length ? mean(b) : null, sure };
}

export interface Question {
  key: string;
  name: string;
  /** Its name in a list of trades, where "trades" goes without saying */
  short?: string;
  /** The same thing in the search box's words */
  ask: string;
  test(fact: Fact): boolean;
  /** The rule that would have kept the trader out of these, where there is one */
  rule?: RuleSeed;
}

const OPEN = sessionMinute(9 * 60 + 30);
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const between = (from: number, to: number) => (fact: Fact) => {
  const at = sessionMinute(fact.minute);
  return at >= sessionMinute(from) && at < (to === 1080 ? 1440 : sessionMinute(to));
};

/** What is asked of every journal: the same questions for everyone, plus the markets and setups they trade */
export function questionsFor(facts: readonly Fact[]): Question[] {
  const markets = [...new Set(facts.map((f) => f.idea.symbol))].sort();
  const setups = [...new Set(facts.flatMap((f) => (f.setup ? [f.setup] : [])))].sort();
  const late = (at: number): Question => ({ key: `late${at}`, name: `Trades after ${formatMinute(at)}`, short: `After ${formatMinute(at)}`, ask: `after ${formatMinute(at)}`, test: between(at, 1080), rule: { kind: "last", value: at } });
  return [
    { key: "early", name: "Trades before the 09:30 open", short: "Before the 09:30 open", ask: "before 9:30", test: (f) => sessionMinute(f.minute) < OPEN },
    { key: "first30", name: "Trades in the first half hour", short: "The first half hour", ask: "after 9:30 before 10:00", test: between(570, 600) },
    { key: "ten", name: "Trades between 10:00 and 11:00", short: "10:00 to 11:00", ask: "after 10:00 before 11:00", test: between(600, 660) },
    late(660),
    late(840),
    { key: "hot", name: "Trades within 20 minutes of a loss", short: "Within 20 minutes of a loss", ask: "after a loss", test: (f) => f.sinceLoss !== null && f.sinceLoss < 20, rule: { kind: "cool", value: 20 } },
    { key: "first", name: "First trades of the day", short: "First trade of the day", ask: "first trade", test: (f) => f.nth === 1 },
    { key: "third", name: "Third trades and later", short: "Third trade and later", ask: "third trade", test: (f) => f.nth >= 3, rule: { kind: "max", value: 2 } },
    { key: "long", name: "Longs", ask: "longs", test: (f) => f.idea.side === "long" },
    { key: "short", name: "Shorts", ask: "shorts", test: (f) => f.idea.side === "short" },
    ...(markets.length > 1
      ? markets.map((m): Question => ({ key: `m-${m}`, name: `${m} trades`, ask: m, test: (f) => f.idea.symbol === m, rule: { kind: "market", value: m } }))
      : []),
    ...(setups.length > 0 ? setups.map((s): Question => ({ key: `s-${s}`, name: `${s} trades`, ask: s.toLowerCase(), test: (f) => f.setup === s })) : []),
    ...[1, 2, 3, 4, 5].map((d): Question => ({ key: `d-${d}`, name: `${WEEKDAYS[d]}s`, ask: `${WEEKDAYS[d].toLowerCase()}s`, test: (f) => f.weekday === d, rule: { kind: "weekday", value: d } })),
  ];
}

export interface Finding extends Versus {
  question: Question;
}

export interface Findings {
  /** Groups that make money and beat the rest, best first */
  working: Finding[];
  /** Groups that lose money and trail the rest, costliest first */
  costing: Finding[];
  /** How many groups had enough trades to ask of */
  asked: number;
}

export function findingsOf(facts: readonly Fact[], money: boolean): Findings {
  const read = questionsFor(facts)
    .map((question): Finding => ({ question, ...versus(facts, question.test, money) }))
    .filter((f) => f.sure > 0);
  const order = (a: Finding, b: Finding) => b.sure - a.sure || Math.abs(b.total) - Math.abs(a.total);
  return {
    working: read.filter((f) => f.avg > 0 && f.avg > (f.rest ?? 0)).sort(order),
    costing: read.filter((f) => f.avg < 0 && f.avg < (f.rest ?? 0)).sort(order),
    asked: read.length,
  };
}
