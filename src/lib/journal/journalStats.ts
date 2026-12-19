import { etMinuteOfDay } from "../market/time";
import { outcomeOf, type Idea, type IdeaNote } from "./ideas";

// The journal's Stats (4 Dec 2026): the trader's trades as numbers, in R where they went in with a stop. Trades with no
// stop count in the dollars and the trade count, not in anything read in R. A trade split in parts (a part closed, or
// half at 1R) is one trade here, its parts' R and dollars added up.

export interface StatLine {
  trades: number;
  /** Of the trades with an R */
  withR: number;
  wins: number;
  losses: number;
  /** Wins over wins and losses, 0-1; null with none decided */
  winRate: number | null;
  /** R a trade, of the trades with an R; null with none */
  avgR: number | null;
  totalR: number;
  pnl: number;
}

export interface JournalStats {
  all: StatLine;
  /** Average winning and losing trade, in R */
  avgWinR: number | null;
  avgLossR: number | null;
  /** Gross R won over gross R lost; null with no losses */
  profitFactor: number | null;
  bestR: number | null;
  worstR: number | null;
  /** The most losses in a row, by exit time */
  worstStreak: number;
  /** Running R after each trade with one, oldest first */
  curve: { time: number; r: number }[];
  /** Kept the plan, broke it, not answered */
  plan: { kept: StatLine; broken: StatLine; unanswered: StatLine };
  byTime: Row[];
  byWeekday: Row[];
  bySymbol: Row[];
  bySide: Row[];
}

export interface Row {
  key: string;
  label: string;
  line: StatLine;
}

/** A trade with its parts put together: one R, one result */
export function wholeTrades(ideas: readonly Idea[]): Idea[] {
  const byParent = new Map<string, Idea>();
  const out: Idea[] = [];
  for (const idea of [...ideas].sort((a, b) => a.entryTime - b.entryTime || a.exitTime - b.exitTime)) {
    // Its parts and itself under one key, whichever came out first (a part closed early ends before the rest)
    const key = idea.partOf ?? idea.id;
    const kept = byParent.get(key);
    if (!kept) {
      const whole = { ...idea, id: key };
      byParent.set(key, whole);
      out.push(whole);
      continue;
    }
    kept.pnl = Math.round((kept.pnl + idea.pnl) * 100) / 100;
    kept.r = kept.r === null || idea.r === null ? (kept.r ?? idea.r) : Math.round((kept.r + idea.r) * 1000) / 1000;
    kept.exitTime = Math.max(kept.exitTime, idea.exitTime);
    kept.contracts += idea.contracts;
  }
  return out;
}

/**
 * `money` reads every figure named for R in dollars instead (15 Dec 2026, the journal's R | $ switch on Stats too): each
 * trade's dollars in place of its R, so no trade is left out for having no stop. Won and lost stay as the trade reads.
 */
export function statLine(ideas: readonly Idea[], money = false): StatLine {
  let withR = 0;
  let wins = 0;
  let losses = 0;
  let totalR = 0;
  let pnl = 0;
  for (const idea of ideas) {
    pnl += idea.pnl;
    const outcome = outcomeOf(idea);
    if (outcome === "win") wins += 1;
    else if (outcome === "loss") losses += 1;
    const value = money ? idea.pnl : idea.r;
    if (value !== null) {
      withR += 1;
      totalR += value;
    }
  }
  return {
    trades: ideas.length,
    withR,
    wins,
    losses,
    winRate: wins + losses ? wins / (wins + losses) : null,
    avgR: withR ? round(totalR / withR) : null,
    totalR: round(totalR),
    pnl: Math.round(pnl * 100) / 100,
  };
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Half hours of the New York day, "09:30" */
export function halfHourOf(unixSeconds: number): string {
  const minute = etMinuteOfDay(unixSeconds);
  const start = minute - (minute % 30);
  return `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function rows(ideas: readonly Idea[], money: boolean, keyOf: (idea: Idea) => string, order: (a: string, b: string) => number, label: (key: string) => string = (k) => k): Row[] {
  const groups = new Map<string, Idea[]>();
  for (const idea of ideas) {
    const key = keyOf(idea);
    groups.set(key, [...(groups.get(key) ?? []), idea]);
  }
  return [...groups.entries()].sort(([a], [b]) => order(a, b)).map(([key, list]) => ({ key, label: label(key), line: statLine(list, money) }));
}

export function journalStats(ideas: readonly Idea[], notes: Readonly<Record<string, IdeaNote>>, money = false): JournalStats {
  const trades = wholeTrades(ideas);
  const all = statLine(trades, money);
  const valueOf = (t: Idea) => (money ? t.pnl : t.r);
  const valued = trades.filter((t) => valueOf(t) !== null);
  const rs = valued.map((t) => valueOf(t) as number);
  const won = valued.filter((t) => outcomeOf(t) === "win").map((t) => valueOf(t) as number);
  const lost = valued.filter((t) => outcomeOf(t) === "loss").map((t) => valueOf(t) as number);
  const gross = (list: number[]) => list.reduce((sum, r) => sum + r, 0);

  let streak = 0;
  let worstStreak = 0;
  let running = 0;
  const curve: JournalStats["curve"] = [];
  for (const trade of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    const outcome = outcomeOf(trade);
    streak = outcome === "loss" ? streak + 1 : outcome === "win" ? 0 : streak;
    worstStreak = Math.max(worstStreak, streak);
    const value = valueOf(trade);
    if (value !== null) {
      running += value;
      curve.push({ time: trade.exitTime, r: round(running) });
    }
  }

  // A split trade answers "Kept the plan?" as the trade it was split from
  const kept = (trade: Idea) => notes[trade.id]?.kept;
  return {
    all,
    avgWinR: won.length ? round(gross(won) / won.length) : null,
    avgLossR: lost.length ? round(gross(lost) / lost.length) : null,
    profitFactor: lost.length ? round(gross(won) / Math.abs(gross(lost))) : null,
    bestR: rs.length ? Math.max(...rs) : null,
    worstR: rs.length ? Math.min(...rs) : null,
    worstStreak,
    curve,
    plan: {
      kept: statLine(trades.filter((t) => kept(t) === true), money),
      broken: statLine(trades.filter((t) => kept(t) === false), money),
      unanswered: statLine(trades.filter((t) => kept(t) === undefined), money),
    },
    byTime: rows(
      trades,
      money,
      (t) => halfHourOf(t.entryTime),
      (a, b) => sessionOrder(a) - sessionOrder(b),
    ),
    byWeekday: rows(
      trades,
      money,
      (t) => String(new Date(`${t.date}T00:00:00Z`).getUTCDay()),
      (a, b) => Number(a) - Number(b),
      (k) => WEEKDAYS[Number(k)],
    ),
    bySymbol: rows(
      trades,
      money,
      (t) => t.symbol,
      (a, b) => a.localeCompare(b),
    ),
    bySide: rows(
      trades,
      money,
      (t) => t.side,
      (a, b) => a.localeCompare(b),
      (k) => (k === "long" ? "Long" : "Short"),
    ),
  };
}

/** The trading day's order: from the 18:00 open, so the evening comes before the morning */
function sessionOrder(clock: string): number {
  const minute = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  return (minute - 18 * 60 + 1440) % 1440;
}

/** The trades in a range ending at the newest: the last 30 days, this month, or all */
export type StatsRange = "30d" | "month" | "all";

export function inRange(ideas: readonly Idea[], range: StatsRange, today: string): Idea[] {
  if (range === "all") return [...ideas];
  if (range === "month") return ideas.filter((i) => i.date.slice(0, 7) === today.slice(0, 7));
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  return ideas.filter((i) => i.date >= from && i.date <= today);
}
