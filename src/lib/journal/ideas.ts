import { historyOf, ideaOf, type BacktestRun } from "../backtest/run";
import { tradeDay } from "../market/time";
import { netPnl } from "./stats";
import type { Mistake } from "./mistakes";
import type { JournalTrade } from "./store";
import type { SinkTrade } from "./sink";
import { linkLegs } from "./link";
import { oneTradeR } from "../risksync/ideaR";
import { legStops } from "../risksync/sizing";
import { journalName } from "../risksync/accountNames";
import { backtestPictures, paperPictures } from "./tradePictures";

// The journal reads every trade once, in R where it has a stop to measure against: paper trades closed on the Trade
// page and trades taken in backtests. The trader answers one question a trade, "Kept the plan?", and writes a note if
// they like. A loss taken by the plan is not a mistake, so only a broken plan is shown in red.

export type IdeaSource = "live" | "paper" | "backtest";

export interface Idea {
  id: string;
  source: IdeaSource;
  /** Where it was traded: "Paper", or the backtest run's firm and market */
  where: string;
  symbol: string;
  side: "long" | "short";
  contracts: number;
  /** Unix seconds */
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  /** Dollars, after fees where they are known */
  pnl: number;
  /** In R of the stop it went in with; null without one */
  r: number | null;
  /** Its trade date (the session from 18:00 ET), YYYY-MM-DD */
  date: string;
  /** A part of another trade (a part closed, or half at 1R): that trade's id */
  partOf?: string;
  /** What its chart pictures are kept under (tradePictures.ts) */
  pictures: string;
  /** The stop and target it went in with, where they are known: what a share card draws its risk and reward to */
  stop?: number;
  target?: number;
  /** The target it went in with where `target` is a later one; null where it was moved and the first was not kept. Absent, `target` is the first */
  firstTarget?: number | null;
  /**
   * Where its candles come from (replayHistory.ts), and whether those prices are the simulator's. Absent for a paper
   * trade, which is read from the feed as it is now.
   */
  history?: "feed" | "kept" | "any";
  /** Taken on the simulator's prices, for certain (a backtest run that says so) */
  simulated?: true;
  /** A live Risk-Sync idea's accounts, leg by leg, copier followers included (11 Dec 2026) */
  parts?: IdeaPart[];
  /** A broker trade outside Risk-Sync: its account's key */
  account?: string;
  /**
   * A Risk-Sync idea's legs, each as a trade of its own (15 Dec 2026, asked for: a share card and video of L1 or L2
   * alone): one account's, in at the leg's own fill and out at its own exit, against the leg's own stop.
   */
  legs?: IdeaLeg[];
  /** A trade read for one account: the idea and leg it was part of, if any */
  partOfIdea?: { id: string; label: string };
}

/** One leg of a Risk-Sync idea as a trade by itself: its lead account's contracts and dollars */
export interface IdeaLeg {
  slot: number;
  /** Unix seconds */
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  /** The leg's own stop (in equal division the next leg's entry) and the idea's target, where known */
  stop?: number;
  target?: number;
  contracts: number;
  pnl: number;
  /** In R of its own stop */
  r: number | null;
}

/** One account's part in a live Risk-Sync idea */
export interface IdeaPart {
  slot: number;
  /** "leg": placed by Risk-Sync; "copy": a copier follower's copy of that leg */
  role: "leg" | "copy";
  /** The account's key in the journal (`topstepx:<name>`, `tradovate:<name>`) and its short name */
  account: string;
  name: string;
  contracts: number | null;
  entry: number | null;
  exit: number | null;
  /** Dollars, after fees where the account's round trip was read */
  pnl: number;
  /** Dollars it planned to risk: its one R */
  risk: number;
}

/** A real account in the journal, for the account picker */
export interface LiveAccountRef {
  key: string;
  name: string;
}

/** What the trader said about a trade, by its id */
export interface IdeaNote {
  kept?: boolean;
  note?: string;
  /** What slipped, on a trade that broke the plan */
  slipped?: Mistake[];
  /** The trader's own name for the setup */
  setup?: string;
}

/** The trade date of a moment, as YYYY-MM-DD: the 18:00 ET open belongs to the next day */
export const tradeDate = (unixSeconds: number): string => new Date(tradeDay(unixSeconds) * 86_400_000).toISOString().slice(0, 10);

export function ideasFromJournal(trades: readonly JournalTrade[]): Idea[] {
  return trades.filter((t) => t.source === "paper" || t.source === "manual").map((t) => {
    const risk = t.stop === undefined ? 0 : Math.abs(t.entryPrice - t.stop);
    const r = risk > 0 ? ((t.side === "long" ? 1 : -1) * (t.exitPrice - t.entryPrice)) / risk : null;
    return {
      id: t.id,
      source: "paper",
      where: "Paper",
      symbol: t.symbol,
      side: t.side,
      contracts: t.qty,
      entryTime: Math.floor(t.entryTime / 1000),
      exitTime: Math.floor(t.exitTime / 1000),
      entry: t.entryPrice,
      exit: t.exitPrice,
      pnl: netPnl(t),
      r,
      date: tradeDate(Math.floor(t.entryTime / 1000)),
      pictures: paperPictures(t.symbol, t.entryTime),
      ...(t.stop === undefined ? {} : { stop: t.stop }),
      ...(t.target === undefined ? {} : { target: t.target }),
    };
  });
}

/**
 * A Risk-Sync trade as one idea (11 Dec 2026: the journal never showed them): in at leg 1's fill, out at the deepest
 * filled leg's exit, in R against its stop as armed, its dollars every leg's on every account.
 */
export function ideaFromSink(t: SinkTrade): Idea | null {
  if (t.wide || t.side === null || t.entryTime === null) return null;
  const filled = t.legs.filter((l) => l.triggered && l.entry != null);
  const lead = filled.find((l) => l.slot === 1) ?? filled[0];
  if (!lead) return null;
  const deepest = [...filled].filter((l) => l.exit != null).sort((a, b) => b.slot - a.slot)[0];
  const exit = deepest?.exit ?? lead.entry!;
  const stop = t.firstStop ?? t.stop;
  const accounts = new Set(t.legs.map((l) => l.account).filter(Boolean)).size;
  const legs = legsFromSink(t);
  const first = t.firstTarget ?? (t.moves?.some((m) => m.target !== undefined) ? null : t.target);
  return {
    ...(legs.length ? { legs } : {}),
    id: t.id,
    source: t.paper ? "paper" : "live",
    where: `Risk-Sync · ${accounts} account${accounts === 1 ? "" : "s"}`,
    symbol: t.symbol,
    side: t.side,
    contracts: lead.contracts ?? 0,
    entryTime: Math.floor(t.entryTime / 1000),
    exitTime: Math.floor((t.exitTime ?? t.entryTime) / 1000),
    entry: lead.entry!,
    exit,
    pnl: t.legs.reduce((sum, l) => sum + (l.triggered ? l.pnl : 0), 0),
    r: stop === undefined ? null : oneTradeR(t.side, lead.entry!, exit, stop),
    date: t.date,
    pictures: t.id,
    ...(stop === undefined ? {} : { stop }),
    ...(t.target == null ? {} : { target: t.target }),
    ...(t.target == null || first === t.target ? {} : { firstTarget: first ?? null }),
  };
}

/**
 * Each filled leg of a Risk-Sync trade as a trade of its own, its lead account's: none for a trade with no legs past
 * the first (every account in one trade), nor for a leg whose fill time was never kept
 */
export function legsFromSink(t: SinkTrade): IdeaLeg[] {
  if (t.side === null || t.entryTime === null || !t.legs.some((l) => l.slot > 1)) return [];
  const side = t.side;
  return [1, 2, 3].flatMap((slot): IdeaLeg[] => {
    const leg = t.legs.find((l) => l.slot === slot && l.triggered && l.entry != null && l.exit != null);
    const at = leg ? (leg.entryTime ?? (slot === 1 ? t.entryTime : null)) : null;
    if (!leg || at == null) return [];
    const plan = legPlan(t, slot);
    return [
      {
        slot,
        entryTime: Math.floor(at / 1000),
        exitTime: Math.floor((leg.exitTime ?? t.exitTime ?? at) / 1000),
        entry: leg.entry!,
        exit: leg.exit!,
        ...plan,
        contracts: leg.contracts ?? 0,
        pnl: leg.pnl,
        r: plan.stop === undefined ? null : oneTradeR(side, leg.entry!, leg.exit!, plan.stop),
      },
    ];
  });
}

const platformOf = (source: string | undefined): string => (source === "tradovate" ? "Tradovate" : "TopstepX");
const accountKey = (source: string | undefined, name: string): string => `${source === "tradovate" ? "tradovate" : "topstepx"}:${name}`;
const isBroker = (t: JournalTrade): boolean => t.source === "topstepx" || t.source === "tradovate";

/** How far a copier follower's fill may sit from the leg it copied */
const COPY_WITHIN_MS = 60_000;

interface LiveBook {
  ideas: SinkTrade[];
  /** Round trips that are a Risk-Sync leg: the idea and the leg's slot */
  legOf: Map<string, { idea: SinkTrade; slot: number }>;
  /** Round trips that copied a Risk-Sync leg on another account */
  copyOf: Map<string, { idea: SinkTrade; slot: number }>;
}

/** Joins each round trip to the Risk-Sync leg it was, or the leg it copied (a copier follower's, on another account) */
function liveBook(sink: readonly SinkTrade[], trades: readonly JournalTrade[]): LiveBook {
  const ideas = sink.filter((t) => !t.paper && t.origin === "engine" && !t.wide);
  const { joined } = linkLegs(ideas, [...trades]);
  const legOf = new Map<string, { idea: SinkTrade; slot: number }>();
  for (const [id, { idea, index }] of joined) legOf.set(id, { idea, slot: idea.legs[index].slot });
  const copyOf = new Map<string, { idea: SinkTrade; slot: number }>();
  for (const t of trades) {
    if (!isBroker(t) || legOf.has(t.id)) continue;
    let best: { idea: SinkTrade; slot: number; gap: number } | null = null;
    for (const idea of ideas) {
      if (idea.symbol !== t.symbol || idea.side !== t.side) continue;
      // Not an account the idea traded itself
      if (idea.legs.some((l) => l.account === t.account)) continue;
      for (const leg of idea.legs) {
        if (!leg.triggered) continue;
        const at = leg.entryTime ?? (leg.slot === 1 ? idea.entryTime : null);
        if (at == null) continue;
        const gap = Math.abs(t.entryTime - at);
        if (gap <= COPY_WITHIN_MS && (!best || gap < best.gap)) best = { idea, slot: leg.slot, gap };
      }
    }
    if (best) copyOf.set(t.id, { idea: best.idea, slot: best.slot });
  }
  return { ideas, legOf, copyOf };
}

/** Every account's part in an idea, by leg: its own legs (as their round trips read them, else as the engine kept them) and copies */
function partsOf(idea: SinkTrade, book: LiveBook, trades: readonly JournalTrade[]): IdeaPart[] {
  const parts: IdeaPart[] = [];
  for (const leg of idea.legs) {
    if (!leg.triggered || !leg.account) continue;
    const trip = trades.find((t) => book.legOf.get(t.id)?.idea === idea && book.legOf.get(t.id)?.slot === leg.slot && t.account === leg.account);
    const source = leg.venue === "tradovate" ? "tradovate" : "topstepx";
    parts.push({
      slot: leg.slot,
      role: "leg",
      account: accountKey(source, leg.account),
      name: journalName(leg.account, platformOf(source)),
      contracts: trip?.qty ?? leg.contracts ?? null,
      entry: trip?.entryPrice ?? leg.entry ?? null,
      exit: trip?.exitPrice ?? leg.exit ?? null,
      pnl: trip ? netPnl(trip) : leg.pnl,
      risk: leg.risk ?? idea.riskPerEntry,
    });
  }
  for (const t of trades) {
    const copy = book.copyOf.get(t.id);
    if (copy?.idea !== idea) continue;
    parts.push({
      slot: copy.slot,
      role: "copy",
      account: accountKey(t.source, t.account ?? ""),
      name: journalName(t.account ?? "", platformOf(t.source)),
      contracts: t.qty,
      entry: t.entryPrice,
      exit: t.exitPrice,
      pnl: netPnl(t),
      risk: idea.legs.find((l) => l.slot === copy.slot)?.risk ?? idea.riskPerEntry,
    });
  }
  return parts.sort((x, y) => x.slot - y.slot || Number(x.role === "copy") - Number(y.role === "copy"));
}

/**
 * The trader's real-account trades (11 Dec 2026): each Risk-Sync idea once, in R as one trade, its dollars and its
 * accounts every leg's and every copy's; and every round trip that was neither a leg nor a copy, in its account's dollars.
 */
export function ideasFromLive(sink: readonly SinkTrade[], trades: readonly JournalTrade[]): Idea[] {
  const book = liveBook(sink, trades);
  const ideas: Idea[] = [];
  for (const t of book.ideas) {
    const idea = ideaFromSink(t);
    if (!idea) continue;
    const parts = partsOf(t, book, trades);
    const accounts = new Set(parts.map((p) => p.account)).size;
    ideas.push({
      ...idea,
      parts,
      ...(parts.length ? { pnl: Math.round(parts.reduce((sum, p) => sum + p.pnl, 0) * 100) / 100, where: `Risk-Sync · ${accounts} account${accounts === 1 ? "" : "s"}` } : {}),
    });
  }
  for (const t of trades) {
    if (!isBroker(t) || book.legOf.has(t.id) || book.copyOf.has(t.id)) continue;
    ideas.push(tripIdea(t));
  }
  return ideas;
}

function tripIdea(t: JournalTrade): Idea {
  const risk = t.stop === undefined ? 0 : Math.abs(t.entryPrice - t.stop);
  return {
    id: t.id,
    source: "live",
    where: journalName(t.account ?? "", platformOf(t.source)),
    account: accountKey(t.source, t.account ?? ""),
    symbol: t.symbol,
    side: t.side,
    contracts: t.qty,
    entryTime: Math.floor(t.entryTime / 1000),
    exitTime: Math.floor(t.exitTime / 1000),
    entry: t.entryPrice,
    exit: t.exitPrice,
    pnl: netPnl(t),
    // In R of the stop its bracket went in with, where the account's order history gave one
    r: risk > 0 ? ((t.side === "long" ? 1 : -1) * (t.exitPrice - t.entryPrice)) / risk : null,
    date: tradeDate(Math.floor(t.entryTime / 1000)),
    pictures: t.id,
    ...(t.stop === undefined ? {} : { stop: t.stop }),
    ...(t.target === undefined ? {} : { target: t.target }),
  };
}

/**
 * The stop and target a Risk-Sync leg went in with: its own stop in its style (in equal division the next leg's entry),
 * the idea's target. For a round trip whose account gave no order history (a Tradovate copy, 14 Dec 2026)
 */
export function legPlan(idea: SinkTrade, slot: number): { stop?: number; target?: number } {
  const stop = idea.firstStop ?? idea.stop;
  const target = idea.target ?? undefined;
  if (stop === undefined) return target === undefined ? {} : { target };
  const entries = [1, 2, 3].map((n) => {
    const leg = idea.legs.find((l) => l.slot === n);
    return leg?.planned ?? leg?.entry ?? stop;
  });
  const used = idea.legs.filter((l) => l.planned != null || l.entry != null).map((l) => l.slot);
  const own = legStops(entries, stop, used.length ? used : [slot], idea.style)[slot - 1];
  return { stop: own, ...(target === undefined ? {} : { target }) };
}

/** A trade with no stop of its own given its leg's, its R counted against it */
function withLegPlan(trade: Idea, idea: SinkTrade, slot: number): Idea {
  if (trade.stop !== undefined) return trade;
  const plan = legPlan(idea, slot);
  if (plan.stop === undefined) return { ...trade, ...plan };
  const risk = Math.abs(trade.entry - plan.stop);
  const r = risk > 0 ? ((trade.side === "long" ? 1 : -1) * (trade.exit - trade.entry)) / risk : trade.r;
  return { ...trade, stop: plan.stop, ...(plan.target === undefined || trade.target !== undefined ? {} : { target: plan.target }), r };
}

/** Every real account that has a trade in the journal, by name */
export function liveAccountsOf(sink: readonly SinkTrade[], trades: readonly JournalTrade[]): LiveAccountRef[] {
  const found = new Map<string, string>();
  for (const t of trades) if (isBroker(t) && t.account) found.set(accountKey(t.source, t.account), journalName(t.account, platformOf(t.source)));
  for (const idea of sink) {
    if (idea.paper || idea.origin !== "engine") continue;
    for (const leg of idea.legs) {
      if (!leg.account || !leg.triggered) continue;
      const source = leg.venue === "tradovate" ? "tradovate" : "topstepx";
      if (!found.has(accountKey(source, leg.account))) found.set(accountKey(source, leg.account), journalName(leg.account, platformOf(source)));
    }
  }
  return [...found.entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * One account's trades, in its own dollars: its round trips, each saying the Risk-Sync idea and leg it was (or copied),
 * and the legs the engine kept that its round trips have not been read for yet.
 */
export function accountIdeas(sink: readonly SinkTrade[], trades: readonly JournalTrade[], account: string): Idea[] {
  const book = liveBook(sink, trades);
  const label = (idea: SinkTrade, slot: number, copy: boolean) => `${copy ? "copy of " : ""}L${slot} of the ${idea.symbol} ${idea.side} idea`;
  const ideas: Idea[] = [];
  const covered = new Set<string>();
  for (const t of trades) {
    if (!isBroker(t) || accountKey(t.source, t.account ?? "") !== account) continue;
    const leg = book.legOf.get(t.id);
    const copy = book.copyOf.get(t.id);
    const of = leg ?? copy;
    if (leg) covered.add(`${leg.idea.id}|${leg.slot}`);
    const trip = of ? withLegPlan(tripIdea(t), of.idea, of.slot) : tripIdea(t);
    ideas.push({ ...trip, ...(of ? { partOfIdea: { id: of.idea.id, label: label(of.idea, of.slot, !leg) } } : {}) });
  }
  for (const idea of book.ideas) {
    for (const leg of idea.legs) {
      if (!leg.triggered || !leg.account || leg.entry == null || covered.has(`${idea.id}|${leg.slot}`)) continue;
      const source = leg.venue === "tradovate" ? "tradovate" : "topstepx";
      if (accountKey(source, leg.account) !== account) continue;
      const at = leg.entryTime ?? idea.entryTime ?? 0;
      ideas.push(withLegPlan({
        id: `${idea.id}|L${leg.slot}`,
        source: "live",
        where: journalName(leg.account, platformOf(source)),
        symbol: leg.symbol ?? idea.symbol,
        side: idea.side ?? "long",
        contracts: leg.contracts ?? 0,
        entryTime: Math.floor(at / 1000),
        exitTime: Math.floor((leg.exitTime ?? idea.exitTime ?? at) / 1000),
        entry: leg.entry,
        exit: leg.exit ?? leg.entry,
        pnl: leg.pnl,
        r: null,
        date: idea.date,
        pictures: idea.id,
        partOfIdea: { id: idea.id, label: label(idea, leg.slot, false) },
      }, idea, leg.slot));
    }
  }
  return ideas;
}

/** What the trader tagged each trade with as a backtest day ended, as the journal's own answer: clean or A+ kept the plan */
export function notesFromRuns(runs: readonly BacktestRun[]): Record<string, IdeaNote> {
  const notes: Record<string, IdeaNote> = {};
  for (const run of runs)
    for (const morning of run.mornings)
      for (const t of morning.results ?? [])
        if (!t.partOf && (t.tag || t.note)) notes[t.id] = { ...(t.tag ? { kept: t.tag !== "mistake" } : {}), ...(t.note ? { note: t.note } : {}) };
  return notes;
}

export function ideasFromRuns(runs: readonly BacktestRun[], nameOf: (run: BacktestRun) => string): Idea[] {
  return runs.flatMap((run) =>
    run.mornings.flatMap((morning) =>
      (morning.results ?? []).map((t): Idea => {
        // A Risk-Sync idea as one trade, its dollars every leg's (ideaOf)
        const order = morning.orders.find((o) => o.id === (t.partOf ?? t.id));
        const idea = ideaOf(t, morning.orders.find((o) => o.id === t.id));
        // A target pinned in R is counted from the fill, as the trade was played
        const target = order ? (order.targetR ? t.fill + (t.side === "long" ? 1 : -1) * order.targetR * Math.abs(t.fill - order.stop) : order.target) : undefined;
        // Each leg as a trade of its own, where the run kept its times (runs played from 15 Dec 2026)
        const legs = (t.legs ?? []).flatMap((l): IdeaLeg[] =>
          l.fillTime === undefined || l.exitTime === undefined
            ? []
            : [
                {
                  slot: l.slot,
                  entryTime: l.fillTime,
                  exitTime: l.exitTime,
                  entry: l.fill,
                  exit: l.exit,
                  ...(l.stop === undefined ? {} : { stop: l.stop }),
                  ...(target === undefined ? {} : { target }),
                  contracts: l.contracts,
                  pnl: l.pnl,
                  r: l.stop === undefined ? l.r : oneTradeR(t.side, l.fill, l.exit, l.stop),
                },
              ],
        );
        return {
          ...(legs.length ? { legs } : {}),
          id: t.id,
          source: "backtest",
          where: nameOf(run),
          symbol: t.symbol ?? run.symbol,
          side: t.side,
          contracts: t.contracts,
          entryTime: t.fillTime,
          exitTime: t.exitTime,
          entry: t.fill,
          exit: idea.exit,
          pnl: idea.pnl,
          r: idea.r,
          date: morning.date,
          ...(t.partOf ? { partOf: t.partOf } : {}),
          pictures: backtestPictures(t.partOf ?? t.id),
          ...(order ? { stop: order.stop, target } : {}),
          history: historyOf(run),
          ...(run.prices === "simulated" ? { simulated: true as const } : {}),
        };
      }),
    ),
  );
}

export type Outcome = "win" | "loss" | "flat";

/** Won, lost or about level: by R where there is one (within 0.05R is level), else by dollars */
export function outcomeOf(idea: Pick<Idea, "r" | "pnl">): Outcome {
  const value = idea.r ?? idea.pnl;
  const level = idea.r === null ? 0 : 0.05;
  return value > level ? "win" : value < -level ? "loss" : "flat";
}

/** The Monday of a trade date's week, YYYY-MM-DD */
export function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

export interface Tally {
  count: number;
  /** R of those with one */
  r: number;
  /** Trades with no R, whose dollars stand in */
  withoutR: number;
  /** Their dollars */
  pnlWithoutR: number;
  pnl: number;
  /** Answered "Kept the plan?", and of those, yes */
  answered: number;
  kept: number;
  /** Answered no */
  broken: number;
}

/**
 * A tally read in dollars (15 Dec 2026: R and dollars are both needed):
 * every trade counted by its dollars, as one with no stop is, so the screens that write a tally write dollars
 */
export const inDollars = (t: Tally): Tally => ({ ...t, r: 0, withoutR: t.count, pnlWithoutR: t.pnl });

export function tally(ideas: readonly Idea[], notes: Readonly<Record<string, IdeaNote>>): Tally {
  const out: Tally = { count: 0, r: 0, withoutR: 0, pnlWithoutR: 0, pnl: 0, answered: 0, kept: 0, broken: 0 };
  for (const idea of ideas) {
    out.count += 1;
    out.pnl += idea.pnl;
    if (idea.r === null) {
      out.withoutR += 1;
      out.pnlWithoutR += idea.pnl;
    } else out.r += idea.r;
    const kept = notes[idea.id]?.kept;
    if (kept !== undefined) {
      out.answered += 1;
      if (kept) out.kept += 1;
      else out.broken += 1;
    }
  }
  out.r = Math.round(out.r * 100) / 100;
  out.pnl = Math.round(out.pnl * 100) / 100;
  out.pnlWithoutR = Math.round(out.pnlWithoutR * 100) / 100;
  return out;
}

export interface CalendarDay {
  date: string;
  /** Within the month shown */
  inMonth: boolean;
  tally: Tally;
}

/** A month's weekdays, Monday first, as whole weeks: each day's trades tallied */
export function monthDays(ideas: readonly Idea[], notes: Readonly<Record<string, IdeaNote>>, year: number, month: number): CalendarDay[][] {
  const byDate = new Map<string, Idea[]>();
  for (const idea of ideas) byDate.set(idea.date, [...(byDate.get(idea.date) ?? []), idea]);
  const first = new Date(Date.UTC(year, month, 1));
  const last = new Date(Date.UTC(year, month + 1, 0));
  const start = new Date(`${weekStart(first.toISOString().slice(0, 10))}T00:00:00Z`);
  const weeks: CalendarDay[][] = [];
  for (let monday = start; monday <= last; monday = new Date(monday.getTime() + 7 * 86_400_000)) {
    const week: CalendarDay[] = [];
    for (let i = 0; i < 5; i++) {
      const day = new Date(monday.getTime() + i * 86_400_000);
      const date = day.toISOString().slice(0, 10);
      week.push({ date, inMonth: day.getUTCMonth() === month, tally: tally(byDate.get(date) ?? [], notes) });
    }
    weeks.push(week);
  }
  return weeks;
}

/** "+1.50R", "−1.00R" */
export const rText = (r: number): string => `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(2)}R`;
