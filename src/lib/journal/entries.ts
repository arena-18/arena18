import { edgeScore, MIN_TRADES, type ScoreInput } from "./edgeScore";
import type { Grade } from "../risksync/types";
import { linkLegs, type LegLink } from "./link";
import type { Mistake } from "./mistakes";
import { asLegs, sinkPnl, type SinkTrade } from "./sink";
import { netPnl } from "./stats";
import type { JournalTrade } from "./store";

// What the journal page shows, in two views that never count the same money
// twice (this split was chosen on 29 Sep 2026):
//
// - Legs: the Risk-Sync method. One entry per idea, imported or placed by the
//   app, its legs as plain L1, L2 and L3, each at the planned risk per entry,
//   so results read in R. It carries on unchanged when an account is swapped
//   for another (an eval passed or failed).
// - Accounts: the money. Every trade in each real account, from the brokers'
//   fills (TopstepX, Tradovate), the paper accounts and trades entered by
//   hand. A leg of one of the app's own Risk-Sync trades is joined to its
//   round trip, so it shows which leg it was. Imported legs are not here:
//   they were logged by slot, not by account. A trade outside Risk-Sync has
//   no planned risk recorded, so its R is measured against a risk per trade
//   the trader sets (OTHER_RISK, $200 unless changed; chosen on
//   29 Sep 2026), and those trades get an Edge Score of their own.
//
// Which trades are Risk-Sync: a leg this app placed is known exactly. Legs
// placed before (through the old copier) are only known from the trader's
// Risk-Sync journal: a broker trade in the symbol and direction of an idea
// the journal logged that day is taken as one of its legs. That only decides
// which score it counts in; its dollars stay the account's own. The trader
// can say otherwise on any trade (JournalTrade.riskSync).
//
// Real trading and paper trading are separate sections, each with both views.

export type Section = "live" | "paper";
export type View = "legs" | "accounts";
export type Platform = "TopstepX" | "Tradovate" | "Paper" | "By hand";

interface EntryBase {
  id: string;
  paper: boolean;
  /** Trade date, YYYY-MM-DD in New York */
  date: string;
  /** For ordering: when it was entered, or midday of its date when the time was not logged */
  time: number;
  timeKnown: boolean;
  symbol: string;
  side: "long" | "short" | null;
  /** Dollars: at the planned risk in the Legs view; what the account made, after fees where known, in the Accounts view */
  pnl: number;
  /** In R, where there is a planned risk to measure by */
  r: number | null;
  rating: number | null;
  setup: string;
  tags: string[];
  /** Trading session it was entered in, when known */
  session: string | null;
  /** How good the setup looked (Risk-Sync ideas), when graded */
  grade: Grade | null;
  /** GXV's bias at entry (Risk-Sync ideas), when kept or worked out from the history */
  bias: -1 | 0 | 1 | null;
  /** Mistakes tagged on it */
  mistakes: Mistake[];
}

/** A Risk-Sync idea in the Legs view */
export interface IdeaEntry extends EntryBase {
  kind: "idea";
  /** The trade as recorded, with each account for the app's own trades */
  trade: SinkTrade;
  /** The trade as legs: one per slot, at the planned risk per entry */
  legs: SinkTrade;
  /** Its legs' round trips in their accounts (the app's own trades only) */
  fills: LegLink[];
  /** How many legs filled: 1 (leg 1 only) to 3 */
  depth: number;
}

/** A trade in one account, in the Accounts view */
export interface AccountEntry extends EntryBase {
  kind: "trade";
  account: string;
  platform: Platform;
  /**
   * The journal's own record of it (a broker round trip, a paper trade, a
   * trade entered by hand). Null for a Risk-Sync leg known only from the
   * app's Risk-Sync record: a paper account's, or a real one whose fills have
   * not synced yet.
   */
  trade: JournalTrade | null;
  /** The Risk-Sync leg it was, for the app's own trades */
  leg: { idea: SinkTrade; index: number } | null;
  /**
   * Whether it was part of Risk-Sync: "leg" when the app placed it (see
   * `leg`); "journal" when the trader's journal logged an idea in its symbol
   * and direction that day; "marked" when the trader said so; null when not.
   */
  riskSync: "leg" | "journal" | "marked" | null;
  /** The idea it belongs to, when known */
  ideaId: string | null;
  qty: number | null;
  entryPrice: number | null;
  exitPrice: number | null;
}

export type Entry = IdeaEntry | AccountEntry;

const DAY = 86_400_000;

const nyParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function ny(ms: number): { date: string; minutes: number } {
  const parts = Object.fromEntries(nyParts.formatToParts(ms).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** New York noon on a date, as unix ms. Close enough for ordering days. */
const noonOf = (date: string) => Date.parse(`${date}T16:00:00Z`);

export const SESSIONS = ["Asia", "London", "Pre-market", "NY AM", "NY lunch", "NY PM"] as const;

/** The session a New York time of day falls in */
export function sessionOf(ms: number): string {
  const { minutes } = ny(ms);
  if (minutes >= 18 * 60 || minutes < 2 * 60) return "Asia";
  if (minutes < 8 * 60) return "London";
  if (minutes < 9 * 60 + 30) return "Pre-market";
  if (minutes < 12 * 60) return "NY AM";
  if (minutes < 13 * 60 + 30) return "NY lunch";
  return "NY PM";
}

/** An imported journal names sessions its own way */
function sessionName(name: string | undefined): string | null {
  if (!name) return null;
  const known: Record<string, string> = { "new york am": "NY AM", "new york pm": "NY PM", "new york lunch": "NY lunch", london: "London", asia: "Asia" };
  return known[name.trim().toLowerCase()] ?? name;
}

const newestFirst = <T extends EntryBase>(entries: T[]) => entries.sort((a, b) => b.date.localeCompare(a.date) || b.time - a.time);
const inSection = (paper: boolean) => ({
  singles: (t: JournalTrade) => (t.source === "paper") === paper,
  sink: (t: SinkTrade) => t.paper === paper,
});

/** The Legs view: every Risk-Sync idea in the section, newest first */
export function buildIdeas(singles: JournalTrade[], sink: SinkTrade[], section: Section): IdeaEntry[] {
  const paper = section === "paper";
  // The account kept at the invalidation is the idea's second trade, not another idea (29 Oct 2026)
  const mine = sink.filter(inSection(paper).sink).filter((t) => !t.wide);
  const links = linkLegs(mine, singles.filter(inSection(paper).singles));
  return newestFirst(
    mine.map((trade) => {
      const legs = asLegs(trade);
      const pnl = sinkPnl(legs);
      return {
        kind: "idea" as const,
        id: trade.id,
        paper,
        date: trade.date,
        time: trade.entryTime ?? noonOf(trade.date),
        timeKnown: trade.entryTime !== null,
        symbol: trade.symbol,
        side: trade.side,
        pnl,
        r: trade.riskPerEntry > 0 ? pnl / trade.riskPerEntry : null,
        rating: trade.rating,
        setup: trade.setup,
        tags: trade.tags,
        session: trade.entryTime !== null ? sessionOf(trade.entryTime) : sessionName(trade.session),
        grade: trade.grade ?? null,
        bias: trade.bias ?? null,
        mistakes: trade.mistakes ?? [],
        trade,
        legs,
        fills: links.legs.get(trade.id) ?? [],
        depth: legs.legs.filter((l) => l.triggered).length,
      };
    }),
  );
}

const PLATFORM: Record<JournalTrade["source"], Platform> = { topstepx: "TopstepX", tradovate: "Tradovate", paper: "Paper", manual: "By hand" };
const VENUE: Record<string, Platform> = { topstepx: "TopstepX", tradovate: "Tradovate", paper: "Paper" };

/** Dollars one R stands for on trades outside Risk-Sync, unless the trader sets another */
export const OTHER_RISK = 200;

/** The Accounts view: every trade in each account in the section, newest first */
export function buildAccounts(singles: JournalTrade[], sink: SinkTrade[], section: Section, otherRisk = OTHER_RISK): AccountEntry[] {
  const paper = section === "paper";
  const mine = singles.filter(inSection(paper).singles);
  const ideas = sink.filter(inSection(paper).sink);
  const links = linkLegs(ideas, mine);
  const entries: AccountEntry[] = [];
  // The ideas logged each day, to tell legs placed before the app ran Risk-Sync
  const ideasOn = new Map<string, SinkTrade[]>();
  for (const idea of ideas) {
    // Under its market and any mini its legs went in as (option C)
    for (const symbol of new Set([idea.symbol, ...idea.legs.flatMap((l) => (l.symbol ? [l.symbol] : []))])) {
      ideasOn.set(`${idea.date}|${symbol}`, [...(ideasOn.get(`${idea.date}|${symbol}`) ?? []), idea]);
    }
  }

  for (const trade of mine) {
    const leg = links.joined.get(trade.id) ?? null;
    const date = ny(trade.entryTime).date;
    const sameDay = (ideasOn.get(`${date}|${trade.symbol}`) ?? []).find((i) => i.side === null || i.side === trade.side) ?? null;
    const riskSync: AccountEntry["riskSync"] = leg
      ? "leg"
      : trade.riskSync === true
        ? "marked"
        : trade.riskSync === false
          ? null
          : sameDay
            ? "journal"
            : null;
    // A leg by the risk planned for it; a trade outside Risk-Sync by the trader's risk per trade;
    // a leg placed outside the app has no known risk
    const risk = leg ? (leg.idea.legs[leg.index].risk ?? leg.idea.riskPerEntry) : riskSync ? 0 : otherRisk;
    const pnl = netPnl(trade);
    entries.push({
      kind: "trade",
      id: trade.id,
      paper,
      date,
      time: trade.entryTime,
      timeKnown: true,
      symbol: trade.symbol,
      side: trade.side,
      pnl,
      r: risk > 0 ? pnl / risk : null,
      rating: trade.rating,
      setup: trade.setup,
      tags: trade.tags,
      session: sessionOf(trade.entryTime),
      grade: null,
      bias: null,
      mistakes: trade.mistakes ?? [],
      account: trade.account ?? (trade.source === "paper" ? "Paper account" : "Added by hand"),
      platform: PLATFORM[trade.source],
      trade,
      leg,
      riskSync,
      ideaId: leg?.idea.id ?? (riskSync ? (sameDay?.id ?? null) : null),
      qty: trade.qty,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
    });
  }

  // The app's own legs with no round trip here: paper accounts, or real fills not synced yet
  for (const idea of ideas) {
    if (idea.origin !== "engine") continue;
    const joined = new Set((links.legs.get(idea.id) ?? []).map((l) => l.leg));
    idea.legs.forEach((leg, index) => {
      if (!leg.triggered || joined.has(index)) return;
      const risk = leg.risk ?? idea.riskPerEntry;
      const time = idea.entryTime ?? noonOf(idea.date);
      entries.push({
        kind: "trade",
        id: `${idea.id}:${index}`,
        paper,
        date: idea.date,
        time,
        timeKnown: idea.entryTime !== null,
        symbol: idea.symbol,
        side: idea.side,
        pnl: leg.pnl,
        r: risk > 0 ? leg.pnl / risk : null,
        rating: idea.rating,
        setup: idea.setup,
        tags: idea.tags,
        session: idea.entryTime !== null ? sessionOf(idea.entryTime) : null,
        grade: idea.grade ?? null,
        bias: idea.bias ?? null,
        mistakes: [],
        account: leg.account ?? "Account not known",
        platform: (leg.venue && VENUE[leg.venue]) || (paper ? "Paper" : "TopstepX"),
        trade: null,
        leg: { idea, index },
        riskSync: "leg",
        ideaId: idea.id,
        qty: leg.contracts ?? null,
        entryPrice: leg.entry ?? null,
        exitPrice: leg.exit ?? null,
      });
    });
  }
  return newestFirst(entries);
}

// ── Accounts ──

export interface AccountSummary {
  name: string;
  platform: Platform;
  /** What kind of account, when its name says (TopstepX names do) */
  stage: string | null;
  trades: number;
  pnl: number;
  wins: number;
  losses: number;
  winRate: number | null;
  /** Deepest fall from a high, in dollars (a positive number) */
  maxDrawdown: number;
  bestDay: number | null;
  first: number;
  last: number;
  /** Risk-Sync legs it traded, by slot: [L1, L2, L3] */
  legs: [number, number, number];
  /** Running P&L after each trade, oldest first */
  curve: number[];
}

/** The account type from a TopstepX account's name ("50KTC-…", "EXPRESS-…", "PRAC-…") */
export function stageOf(name: string, platform: Platform): string | null {
  if (platform !== "TopstepX") return null;
  const combine = /^(\d+)KTC\b/i.exec(name);
  if (combine) return `${combine[1]}K Combine`;
  if (/^EXPRESS\b/i.test(name)) return "Express Funded";
  if (/^PRAC\b/i.test(name)) return "Practice";
  return null;
}

/** An account with no trades yet, such as one just funded after an evaluation */
export function emptySummary(name: string, platform: Platform, since: number): AccountSummary {
  return {
    name,
    platform,
    stage: stageOf(name, platform),
    trades: 0,
    pnl: 0,
    wins: 0,
    losses: 0,
    winRate: null,
    maxDrawdown: 0,
    bestDay: null,
    first: since,
    last: since,
    legs: [0, 0, 0],
    curve: [],
  };
}

/** Each account's results, the most recently traded first */
export function summarizeAccounts(entries: AccountEntry[]): AccountSummary[] {
  const byAccount = new Map<string, AccountEntry[]>();
  for (const e of entries) byAccount.set(e.account, [...(byAccount.get(e.account) ?? []), e]);
  const summaries: AccountSummary[] = [];
  for (const [name, list] of byAccount) {
    const ordered = [...list].sort((a, b) => a.time - b.time);
    let equity = 0;
    let peak = 0;
    let maxDrawdown = 0;
    const curve = ordered.map((e) => {
      equity = Math.round((equity + e.pnl) * 100) / 100;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, peak - equity);
      return equity;
    });
    const wins = list.filter((e) => e.pnl > 0).length;
    const losses = list.filter((e) => e.pnl < 0).length;
    const days = [...dailyResults(list).values()].map((d) => d.pnl);
    const legs: [number, number, number] = [0, 0, 0];
    for (const e of list) if (e.leg) legs[e.leg.idea.legs[e.leg.index].slot - 1] += 1;
    summaries.push({
      name,
      platform: list[0].platform,
      stage: stageOf(name, list[0].platform),
      trades: list.length,
      pnl: curve[curve.length - 1] ?? 0,
      wins,
      losses,
      winRate: wins + losses ? wins / (wins + losses) : null,
      maxDrawdown: Math.round(maxDrawdown * 100) / 100,
      bestDay: days.length ? Math.max(...days) : null,
      first: ordered[0].time,
      last: ordered[ordered.length - 1].time,
      legs,
      curve,
    });
  }
  return summaries.sort((a, b) => b.last - a.last);
}

// ── Time ranges ──

export type Range = "all" | "month" | "30d" | "90d" | "year";

export const RANGES: { key: Range; label: string }[] = [
  { key: "all", label: "All time" },
  { key: "year", label: "This year" },
  { key: "90d", label: "90 days" },
  { key: "30d", label: "30 days" },
  { key: "month", label: "This month" },
];

export function inRange<T extends EntryBase>(entries: T[], range: Range, now = Date.now()): T[] {
  if (range === "all") return entries;
  const today = ny(now).date;
  const from =
    range === "month"
      ? `${today.slice(0, 7)}-01`
      : range === "year"
        ? `${today.slice(0, 4)}-01-01`
        : ny(now - (range === "30d" ? 29 : 89) * DAY).date;
  return entries.filter((e) => e.date >= from);
}

// ── Scores and days ──

/** Entries oldest first, as the Edge Score reads them */
export function scoreInputs(entries: EntryBase[]): ScoreInput[] {
  return [...entries]
    .sort((a, b) => a.date.localeCompare(b.date) || a.time - b.time)
    .map((e) => ({ pnl: e.pnl, r: e.r ?? 0, day: e.date, rating: e.rating }));
}

/**
 * The Edge Score after each trade, over the trades before it (the last
 * `window` of them), from the tenth trade on. Shows whether the trading is
 * getting better.
 */
export function scoreTrend(inputs: ScoreInput[], window = 30): number[] {
  const scores: number[] = [];
  for (let i = MIN_TRADES; i <= inputs.length; i++) {
    const score = edgeScore(inputs.slice(Math.max(0, i - window), i)).score;
    if (score !== null) scores.push(score);
  }
  return scores;
}

export interface Day {
  date: string;
  pnl: number;
  /** R across the day's trades that have one */
  r: number;
  trades: number;
  wins: number;
  losses: number;
}

/** Results by trade date */
export function dailyResults(entries: EntryBase[]): Map<string, Day> {
  const days = new Map<string, Day>();
  for (const e of entries) {
    const day = days.get(e.date) ?? { date: e.date, pnl: 0, r: 0, trades: 0, wins: 0, losses: 0 };
    day.pnl = Math.round((day.pnl + e.pnl) * 100) / 100;
    day.r = Math.round((day.r + (e.r ?? 0)) * 100) / 100;
    day.trades += 1;
    if (e.pnl > 0) day.wins += 1;
    if (e.pnl < 0) day.losses += 1;
    days.set(e.date, day);
  }
  return days;
}

/** Green or red days in a row up to the latest day traded, and the longest of each */
export function dayStreaks(entries: EntryBase[]): { current: number; best: number; worst: number } {
  const days = [...dailyResults(entries).values()].filter((d) => d.pnl !== 0).sort((a, b) => a.date.localeCompare(b.date));
  let run = 0;
  let best = 0;
  let worst = 0;
  for (const d of days) {
    run = d.pnl > 0 ? (run > 0 ? run + 1 : 1) : run < 0 ? run - 1 : -1;
    best = Math.max(best, run);
    worst = Math.min(worst, run);
  }
  return { current: run, best, worst: -worst };
}

// ── Breakdowns ──

export type Dimension = "depth" | "leg" | "account" | "symbol" | "weekday" | "session" | "setup" | "side" | "grade";

export const DIMENSIONS: Record<View, { key: Dimension; label: string }[]> = {
  legs: [
    { key: "depth", label: "Legs filled" },
    { key: "grade", label: "Grade" },
    { key: "symbol", label: "Symbol" },
    { key: "weekday", label: "Weekday" },
    { key: "session", label: "Session" },
    { key: "setup", label: "Setup & tags" },
    { key: "side", label: "Direction" },
  ],
  // By account went with the Money view's rework (15 Oct 2026): each account has its own row there
  accounts: [
    { key: "leg", label: "Risk-Sync leg" },
    { key: "symbol", label: "Symbol" },
    { key: "weekday", label: "Weekday" },
    { key: "session", label: "Session" },
    { key: "setup", label: "Setup & tags" },
    { key: "side", label: "Direction" },
  ],
};

export interface Row {
  label: string;
  trades: number;
  pnl: number;
  /** R across the row's trades that have one */
  r: number;
  wins: number;
  losses: number;
  winRate: number | null;
  /** Average R, where the trades have one */
  avgR: number | null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DEPTHS = ["No legs filled", "Leg 1 only", "Legs 1 and 2", "All three legs"];
const LEGS = ["L1", "L2", "L3", "Risk-Sync, leg not known", "Not Risk-Sync"];

function labelsOf(e: Entry, by: Dimension): string[] {
  switch (by) {
    case "symbol":
      return [e.symbol];
    case "side":
      return [e.side === "long" ? "Long" : e.side === "short" ? "Short" : "Not logged"];
    case "weekday":
      return [WEEKDAYS[new Date(`${e.date}T12:00:00Z`).getUTCDay()]];
    case "session":
      return [e.session ?? "Time not logged"];
    case "depth":
      return [e.kind === "idea" ? DEPTHS[e.depth] : "Not an idea"];
    case "leg":
      if (e.kind !== "trade" || !e.riskSync) return ["Not Risk-Sync"];
      return [e.leg ? `L${e.leg.idea.legs[e.leg.index].slot}` : "Risk-Sync, leg not known"];
    case "account":
      return [e.kind === "trade" ? e.account : "Legs"];
    case "setup": {
      const labels = [...(e.setup ? [e.setup] : []), ...e.tags];
      return labels.length ? labels : ["No setup or tags"];
    }
    case "grade":
      return [e.grade ? `${e.grade} setup` : "Not graded"];
  }
}

export function breakdown(entries: Entry[], by: Dimension): Row[] {
  const rows = new Map<string, Row & { rCount: number }>();
  for (const e of entries) {
    for (const label of labelsOf(e, by)) {
      const row = rows.get(label) ?? { label, trades: 0, pnl: 0, r: 0, wins: 0, losses: 0, winRate: null, avgR: null, rCount: 0 };
      row.trades += 1;
      row.pnl = Math.round((row.pnl + e.pnl) * 100) / 100;
      if (e.pnl > 0) row.wins += 1;
      if (e.pnl < 0) row.losses += 1;
      if (e.r !== null) {
        row.r = Math.round((row.r + e.r) * 100) / 100;
        row.rCount += 1;
      }
      rows.set(label, row);
    }
  }
  const result: Row[] = [...rows.values()].map(({ rCount, ...row }) => ({
    ...row,
    winRate: row.wins + row.losses ? row.wins / (row.wins + row.losses) : null,
    avgR: rCount ? row.r / rCount : null,
  }));
  // Rows with a natural order keep it; labels outside it go just before the last
  const inOrder = (order: string[]) => {
    const rank = (label: string) => (order.includes(label) ? order.indexOf(label) : order.length - 1.5);
    return result.sort((a, b) => rank(a.label) - rank(b.label));
  };
  if (by === "weekday") return inOrder(WEEKDAYS);
  if (by === "session") return inOrder([...SESSIONS, "Time not logged"]);
  if (by === "depth") return inOrder([...DEPTHS.slice(1), DEPTHS[0]]);
  if (by === "leg") return inOrder(LEGS);
  if (by === "grade") return inOrder(["A setup", "B setup", "C setup", "Not graded"]);
  return result.sort((a, b) => b.pnl - a.pnl);
}

/** Trades outside Risk-Sync, which the Accounts view scores on their own */
export const outsideRiskSync = (entries: AccountEntry[]) => entries.filter((e) => e.riskSync === null);
