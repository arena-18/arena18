import { weekStart, type Idea } from "./ideas";

// The week card (11 Dec 2026, the trader's pick "Paper" of the prototypes):
// a week of the journal for everyone, one leg or one account, in R where each trade has one, else dollars.

export type WeekScope = { kind: "all" } | { kind: "leg"; slot: number } | { kind: "account"; account: string };

export interface ScopeChoice {
  scope: WeekScope;
  key: string;
  /** The chip: "All accounts", "L1", an account's name */
  label: string;
  /** The accounts in it, by name */
  names: string[];
}

export interface WeekEntry {
  id: string;
  date: string;
  symbol: string;
  side: "long" | "short";
  usd: number;
  /** Its dollars over what its accounts planned to risk; null where that is not known */
  r: number | null;
}

export interface WeekDay {
  date: string;
  entries: WeekEntry[];
  usd: number;
  r: number;
}

export interface WeekSummary {
  monday: string;
  entries: WeekEntry[];
  /** Monday to Friday */
  days: WeekDay[];
  usd: number;
  r: number;
  /** Every trade has an R, so the card can be in R */
  hasR: boolean;
  won: number;
  green: number;
  red: number;
  traded: number;
}

/** Below this an idea or a day is break even */
export const FLAT_R = 0.1;

export const scopeKey = (s: WeekScope) => (s.kind === "all" ? "all" : s.kind === "leg" ? `leg:${s.slot}` : `acct:${s.account}`);

const round = (v: number) => Math.round(v * 100) / 100;

export function weekDates(monday: string): string[] {
  const start = Date.parse(`${monday}T00:00:00Z`);
  return [0, 1, 2, 3, 4].map((i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
}

export function shiftWeek(monday: string, weeks: number): string {
  return new Date(Date.parse(`${monday}T00:00:00Z`) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);
}

const inWeek = (ideas: readonly Idea[], monday: string) => ideas.filter((i) => weekStart(i.date) === monday);

/** Who a week's card can cover: everyone, each leg used, each account that traded */
export function weekScopes(ideas: readonly Idea[], monday: string): ScopeChoice[] {
  const week = inWeek(ideas, monday);
  const accounts = new Map<string, string>();
  const slots = new Map<number, Map<string, string>>();
  for (const idea of week) {
    for (const p of idea.parts ?? []) {
      accounts.set(p.account, p.name);
      if (!slots.has(p.slot)) slots.set(p.slot, new Map());
      slots.get(p.slot)!.set(p.account, p.name);
    }
    if (!idea.parts?.length && idea.account) accounts.set(idea.account, idea.where);
  }
  const out: ScopeChoice[] = [{ scope: { kind: "all" }, key: "all", label: "All accounts", names: [...accounts.values()] }];
  for (const [slot, names] of [...slots.entries()].sort((a, b) => a[0] - b[0]))
    out.push({ scope: { kind: "leg", slot }, key: `leg:${slot}`, label: `L${slot}`, names: [...names.values()] });
  for (const [account, name] of accounts) out.push({ scope: { kind: "account", account }, key: `acct:${account}`, label: name, names: [name] });
  return out;
}

/** An idea as a scope took it, or null when none of the scope's accounts was in it */
function entryOf(idea: Idea, scope: WeekScope): WeekEntry | null {
  const base = { id: idea.id, date: idea.date, symbol: idea.symbol, side: idea.side };
  if (scope.kind === "all") return { ...base, usd: idea.pnl, r: idea.r };
  const parts = (idea.parts ?? []).filter((p) => (scope.kind === "leg" ? p.slot === scope.slot : p.account === scope.account));
  if (parts.length) {
    const usd = round(parts.reduce((s, p) => s + p.pnl, 0));
    const risk = parts.reduce((s, p) => s + p.risk, 0);
    return { ...base, usd, r: risk > 0 ? round(usd / risk) : null };
  }
  if (scope.kind === "account" && !idea.parts?.length && idea.account === scope.account) return { ...base, usd: idea.pnl, r: idea.r };
  return null;
}

export function weekSummary(ideas: readonly Idea[], monday: string, scope: WeekScope): WeekSummary {
  const entries = [...inWeek(ideas, monday)]
    .sort((a, b) => a.entryTime - b.entryTime)
    .map((i) => entryOf(i, scope))
    .filter((e): e is WeekEntry => e !== null);
  const hasR = entries.length > 0 && entries.every((e) => e.r !== null);
  const days = weekDates(monday).map((date) => {
    const here = entries.filter((e) => e.date === date);
    return { date, entries: here, usd: round(here.reduce((s, e) => s + e.usd, 0)), r: round(here.reduce((s, e) => s + (e.r ?? 0), 0)) };
  });
  const traded = days.filter((d) => d.entries.length);
  const value = (x: { r: number; usd: number }) => (hasR ? x.r : x.usd);
  const flat = hasR ? FLAT_R : 0;
  return {
    monday,
    entries,
    days,
    usd: round(entries.reduce((s, e) => s + e.usd, 0)),
    r: round(entries.reduce((s, e) => s + (e.r ?? 0), 0)),
    hasR,
    won: entries.filter((e) => value({ r: e.r ?? 0, usd: e.usd }) > flat).length,
    green: traded.filter((d) => value(d) > flat).length,
    red: traded.filter((d) => value(d) < -flat).length,
    traded: traded.length,
  };
}

/** The running total at the start of the week and after each weekday */
export function weekCurve(summary: WeekSummary, unit: "r" | "usd"): number[] {
  let run = 0;
  return [0, ...summary.days.map((d) => round((run += unit === "r" ? d.r : d.usd)))];
}
