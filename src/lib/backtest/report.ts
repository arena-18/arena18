import { etMinuteOfDay } from "../market/time";
import { businessReport, type BusinessReport } from "../practice/prop/business";
import { runAccount, CUSHION_CHOICES, type AccountRun, type StageName } from "../practice/prop/account";
import type { AccountDay } from "../practice/prop/day";
import { reportRun, type ReportedAccount, type RunMorning } from "../practice/prop/report";
import { coinFlip, wilsonRange, worstFall } from "../practice/prop/runStats";
import { newsNear, type NewsMoment } from "../news/news";
import { periodOf } from "../market/periods";
import { newsRow, NEWS_ROWS } from "../practice/newsRows";
import { weekdayOf } from "../practice/sessions";
import { propPlan } from "../practice/prop/firms";
import { dayOfAccount, growthOf, ideaOf, isRiskSync, planOf, policyOf, rulesOf, runCopies, runLegs, stageRiskOf, standing, type BacktestRun, type TradeTag } from "./run";

// A backtest run's results (3 Dec 2026, the trader chose "C": the trading, the prop business and six months ahead):
//   - its trades in numbers: won against a coin flip at the same R, R a trade, profit factor, the R curve, the worst drop
//     and longest losing run, cut by time of day, weekday, side and tag;
//   - the prop business: with growth each payout (and pass) buys another evaluation trading as the first account (the
//     prop engine's reportRun), what reached the trader against what the evaluations cost, every account's life, and the
//     run read again under each payout cushion;
//   - six months ahead: the run's days drawn again in random order for one funded account through the firm's rules,
//     at the edge as traded, half of it and none.

/** The run's days as the prop engine reads them: each account's (a Risk-Sync run's every leg), sized at its stage's risk when traded */
export function runMornings(run: BacktestRun): RunMorning[] {
  const legs = runLegs(run);
  return run.mornings.map((m, day) => ({
    day,
    date: m.date,
    accounts: Object.fromEntries(legs.flatMap((leg) => (dayOfAccount(m, leg.key) ? [[leg.key, dayOfAccount(m, leg.key)!]] : []))) as Record<string, AccountDay>,
  }));
}

/** "L2 · Lucid": a Risk-Sync run's account by its leg and firm */
export const legName = (slot: number, planId: string): string => `L${slot} · ${propPlan(planId)?.firm ?? planId}`;

/**
 * Every account of the run: the first (a Risk-Sync run's one a leg), and with growth those its payouts bought, each
 * trading as the account that bought it. Named in order, or in a Risk-Sync run by leg ("L2 · Lucid", "L2 · Lucid #2").
 */
export function runAccounts(run: BacktestRun, cushion = run.cushion ?? 0): ReportedAccount[] {
  const legs = runLegs(run);
  const sync = isRiskSync(run);
  const copies = runCopies(run);
  const accounts = reportRun(
    legs.flatMap((leg) => [
      { key: leg.key, name: sync ? legName(leg.slot, leg.planId) : "Account 1", plan: leg.planId, start: leg.start, slot: leg.slot },
      ...copies.filter((c) => c.slot === leg.slot).map((c) => ({ key: c.key, name: legName(c.slot, c.planId), plan: c.planId, start: c.start, slot: c.slot, copyOf: c.copyOf })),
    ]),
    runMornings(run),
    growthOf(run),
    policyOf(run, cushion),
    rulesOf(run),
  );
  if (!sync && !copies.length) return accounts.map((a, i) => ({ ...a, name: `Account ${i + 1}` }));
  if (!sync) {
    // Copy trading: each account by its firm, no leg named ("Topstep", "Lucid", "Lucid #2")
    const firms = new Map<string, number>();
    return accounts.map((a) => {
      const n = (firms.get(a.rules.firm) ?? 0) + 1;
      firms.set(a.rules.firm, n);
      return { ...a, name: `${a.rules.firm}${n > 1 ? ` #${n}` : ""}` };
    });
  }
  const count = new Map<number, number>();
  return accounts.map((a) => {
    const slot = a.slot ?? 1;
    const n = (count.get(slot) ?? 0) + 1;
    count.set(slot, n);
    return { ...a, name: `L${slot} · ${a.rules.firm}${n > 1 ? ` #${n}` : ""}` };
  });
}

/** The evaluations bought after morning `morning` (0 the first) by its passes and payouts: each trades from the next morning */
export function boughtAfter(run: BacktestRun, morning: number): ReportedAccount[] {
  return run.growth ? runAccounts(run).filter((a) => a.startDay === morning + 1) : [];
}

/** The accounts a growing run has bought so far, by leg: how many, and how many of them are funded now */
export function boughtByLeg(run: BacktestRun): Map<number, { bought: number; funded: number }> {
  const out = new Map<number, { bought: number; funded: number }>();
  if (!run.growth) return out;
  for (const a of runAccounts(run)) {
    if (a.startDay === 0) continue;
    const slot = a.slot ?? 1;
    const leg = out.get(slot) ?? { bought: 0, funded: 0 };
    leg.bought += 1;
    if (a.run.stage === "funded") leg.funded += 1;
    out.set(slot, leg);
  }
  return out;
}

/** One leg's trades in a Risk-Sync run: how often it went in, won, and what it made in R and dollars */
export interface LegStats {
  slot: number;
  /** Ideas it was part of (every idea plans every leg) and fills */
  ideas: number;
  fills: number;
  won: number;
  winRate: number | null;
  totalR: number;
  avgR: number | null;
  pnl: number;
  longestLosing: number;
}

/** Each leg of a Risk-Sync run's trades, in R of its account's risk (none for a run of one account) */
export function legStats(run: BacktestRun): LegStats[] {
  if (!isRiskSync(run)) return [];
  const ideas = run.mornings.flatMap((m) => (m.results ?? []).filter((t) => !t.partOf));
  return runLegs(run).map(({ slot }) => {
    const fills = ideas.flatMap((t) => (t.legs ?? []).filter((l) => l.slot === slot));
    const decided = fills.filter((l) => Math.abs(l.r) >= FLAT_R);
    const won = decided.filter((l) => l.r > 0).length;
    let streak = 0;
    let longest = 0;
    for (const l of fills) {
      streak = l.r <= -FLAT_R ? streak + 1 : l.r >= FLAT_R ? 0 : streak;
      longest = Math.max(longest, streak);
    }
    const totalR = fills.reduce((s, l) => s + l.r, 0);
    return {
      slot,
      ideas: ideas.length,
      fills: fills.length,
      won,
      winRate: decided.length ? won / decided.length : null,
      totalR: Math.round(totalR * 1000) / 1000,
      avgR: fills.length ? totalR / fills.length : null,
      pnl: Math.round(fills.reduce((s, l) => s + l.pnl, 0) * 100) / 100,
      longestLosing: longest,
    };
  });
}

export function runBusiness(run: BacktestRun): { accounts: ReportedAccount[]; business: BusinessReport } {
  const accounts = runAccounts(run);
  return { accounts, business: businessReport(accounts, runMornings(run), run.risk) };
}

/** The run read again under each payout cushion (full losses of the funded risk; 0 the most at once) */
export function cushionTable(run: BacktestRun): { losses: number; paid: number; spent: number; net: number; payouts: number; fundedTrips: number; fundedNow: number }[] {
  return CUSHION_CHOICES.map((losses) => {
    const b = businessReport(runAccounts(run, losses), runMornings(run), run.risk);
    return { losses, paid: b.paid, spent: b.spent, net: b.net, payouts: b.payouts, fundedTrips: b.fundedTrips, fundedNow: b.fundedNow };
  });
}

/** A trade as the stats read it: its parts (a half closed, half at 1R) joined into one */
export interface RunTrade {
  id: string;
  morning: number;
  date: string;
  side: "long" | "short";
  /** Unix seconds */
  fillTime: number;
  /** In R of its first stop, its parts weighed by their contracts */
  r: number;
  pnl: number;
  contracts: number;
  /** A random walk's chance of its target before its stop, as placed; null with no target */
  coin: number | null;
  tag?: TradeTag;
  note?: string;
}

export function runTrades(run: BacktestRun): RunTrade[] {
  const out: RunTrade[] = [];
  run.mornings.forEach((m, morning) => {
    const results = m.results ?? [];
    for (const t of results) {
      if (t.partOf) continue;
      const parts = [t, ...results.filter((p) => p.partOf === t.id)];
      const contracts = parts.reduce((n, p) => n + p.contracts, 0);
      const order = m.orders.find((o) => o.id === t.id);
      const idea = ideaOf(t, order);
      const r = t.legs?.length ? (idea.r ?? 0) : contracts ? parts.reduce((s, p) => s + (p.r ?? 0) * p.contracts, 0) / contracts : 0;
      out.push({
        id: t.id,
        morning,
        date: m.date,
        side: t.side,
        fillTime: t.fillTime,
        r,
        // A Risk-Sync idea's dollars are every leg's; its R the idea as one trade (ideaOf)
        pnl: t.legs?.length ? idea.pnl : Math.round(parts.reduce((s, p) => s + p.pnl, 0) * 100) / 100,
        contracts,
        coin: order ? coinFlip(t.fill, order.stop, order.target) : null,
        ...(t.tag ? { tag: t.tag } : {}),
        ...(t.note ? { note: t.note } : {}),
      });
    }
  });
  return out;
}

export interface TradeStats {
  trades: number;
  /** Won of those that won or lost (a trade within 0.05R of nothing is neither) */
  decided: number;
  won: number;
  winRate: number | null;
  /** A 90% range for the win rate */
  range: [number, number] | null;
  /** The coin flip's win rate at the trades' own R, on average */
  coin: number | null;
  totalR: number;
  avgR: number | null;
  pnl: number;
  profitFactor: number | null;
  /** In R, from the best before it */
  worstDrop: number;
  longestLosing: number;
  curve: number[];
}

const FLAT_R = 0.05;

export function tradeStats(trades: readonly RunTrade[]): TradeStats {
  const decided = trades.filter((t) => Math.abs(t.r) >= FLAT_R);
  const won = decided.filter((t) => t.r > 0).length;
  const coins = trades.flatMap((t) => (t.coin === null ? [] : [t.coin]));
  let run = 0;
  const curve = trades.map((t) => (run += t.r));
  let streak = 0;
  let longest = 0;
  for (const t of trades) {
    streak = t.r <= -FLAT_R ? streak + 1 : t.r >= FLAT_R ? 0 : streak;
    longest = Math.max(longest, streak);
  }
  const gains = trades.reduce((s, t) => s + Math.max(0, t.r), 0);
  const losses = trades.reduce((s, t) => s - Math.min(0, t.r), 0);
  return {
    trades: trades.length,
    decided: decided.length,
    won,
    winRate: decided.length ? won / decided.length : null,
    range: decided.length ? wilsonRange(won, decided.length) : null,
    coin: coins.length ? coins.reduce((s, c) => s + c, 0) / coins.length : null,
    totalR: run,
    avgR: trades.length ? run / trades.length : null,
    pnl: Math.round(trades.reduce((s, t) => s + t.pnl, 0) * 100) / 100,
    profitFactor: losses > 0 ? gains / losses : null,
    worstDrop: -worstFall(trades.map((t) => t.r)),
    longestLosing: longest,
    curve,
  };
}

export interface CutRow {
  name: string;
  trades: number;
  avgR: number;
  winRate: number | null;
}

const HALF_HOURS = ["Before 09:30", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00 on"];

/** How near a trade's entry was to US red news, by the calendar (newsRows.ts); "Not read" without one */
export function tradeNews(trade: Pick<RunTrade, "fillTime">, moments: readonly NewsMoment[] | null): string {
  if (!moments?.length) return "Not read";
  const day = periodOf(trade.fillTime, "D");
  return newsRow(newsNear(moments, trade.fillTime, day?.start ?? trade.fillTime));
}

/** The trades cut by time of day (New York half hours), weekday, side, tag and red news (with the calendar) */
export function tradeCuts(trades: readonly RunTrade[], news: readonly NewsMoment[] | null = null): Record<"time" | "weekday" | "side" | "tag" | "news", CutRow[]> {
  const row = (name: string, of: RunTrade[]): CutRow => {
    const s = tradeStats(of);
    return { name, trades: of.length, avgR: s.avgR ?? 0, winRate: s.winRate };
  };
  const by = (names: string[], key: (t: RunTrade) => string) =>
    names
      .map((n) =>
        row(
          n,
          trades.filter((t) => key(t) === n),
        ),
      )
      .filter((r) => r.trades > 0);
  const slot = (t: RunTrade) => {
    const minute = etMinuteOfDay(t.fillTime);
    if (minute < 570) return HALF_HOURS[0];
    if (minute >= 720) return HALF_HOURS[6];
    return HALF_HOURS[1 + Math.floor((minute - 570) / 30)];
  };
  const weekday = (t: RunTrade) => weekdayOf(Date.parse(`${t.date}T00:00:00Z`) / 86_400_000) ?? "";
  const TAGS: Record<TradeTag, string> = { aplus: "A+", clean: "Clean", mistake: "Mistake" };
  return {
    time: by(HALF_HOURS, slot),
    weekday: by(["Mon", "Tue", "Wed", "Thu", "Fri"], weekday),
    side: by(["Long", "Short"], (t) => (t.side === "long" ? "Long" : "Short")),
    tag: by(["A+", "Clean", "Mistake", "Not tagged"], (t) => (t.tag ? TAGS[t.tag] : "Not tagged")),
    news: by([...NEWS_ROWS, "Not read"], (t) => tradeNews(t, news)),
  };
}

/** Six months ahead, in trading days */
export const AHEAD_DAYS = 126;

export interface Outlook {
  /** By day ahead (0 to AHEAD_DAYS): paid to the trader so far at the 10th, 25th, 50th, 75th and 90th percentile */
  bands: [number, number, number, number, number][];
  paidMid: number;
  paidLow: number;
  paidHigh: number;
  /** Paths that paid anything */
  anyPaid: number;
  /** Paths where the funded account hit its floor at least once */
  tripped: number;
  paths: number;
  /** The run's days it drew from */
  sample: number;
}

/** Weekday dates after `from`, for the drawn days (the payout rules count winning days and weeks by date) */
function datesAfter(from: string, n: number): string[] {
  const out: string[] = [];
  let t = Date.parse(`${from}T12:00:00Z`);
  while (out.length < n) {
    t += 86_400_000;
    const d = new Date(t).getUTCDay();
    if (d >= 1 && d <= 5) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * One funded account on the plan, six months of the run's own days drawn again in random order (`paths` times, seeded),
 * through the firm's rules and the run's payout cushion. Each day is counted at the funded risk (a day traded in the
 * evaluation at its larger risk is scaled down). `cut` takes that share of the average traded day's edge off every
 * traded day (0 as traded, 0.5 half, 1 none). Null with fewer than 10 traded days to draw from.
 */
export function outlook(run: BacktestRun, cut: number, paths = 1000, seed = 7): Outlook | null {
  const plan = planOf(run);
  const lead = standing(run);
  const risk = stageRiskOf(run);
  const days: { day: AccountDay | null; at: number }[] = run.mornings.map((m, i) => ({ day: m.day, at: stageAt(lead, i) === "funded" ? risk.funded : risk.evaluation }));
  const traded = days.filter((d) => d.day && d.day.trades > 0);
  if (traded.length < 10) return null;
  // The edge in the funded account's dollars
  const edge = traded.reduce((s, d) => s + d.day!.pnl * (risk.funded / d.at), 0) / traded.length;
  const shift = (d: { day: AccountDay | null; at: number }) => {
    if (!d.day || d.day.trades === 0 || !cut) return d;
    const less = cut * edge * (d.at / risk.funded);
    return { at: d.at, day: { ...d.day, pnl: d.day.pnl - less, low: Math.min(0, d.day.low - less), high: Math.max(0, d.day.high - less) } };
  };
  const pool = days.map(shift);
  const dates = datesAfter(run.mornings[run.mornings.length - 1]?.date ?? run.startDate, AHEAD_DAYS);
  // Counted at the funded risk: the policy scales a day traded at `at`
  const policy = { ...(policyOf(run) ?? { cushion: 0 }), stageRisk: risk };
  let s = seed;
  const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const byDay: number[][] = Array.from({ length: AHEAD_DAYS + 1 }, () => []);
  const ends: number[] = [];
  let anyPaid = 0;
  let tripped = 0;
  for (let p = 0; p < paths; p++) {
    const drawn = dates.map((date) => {
      const d = pool[Math.floor(random() * pool.length)];
      return { date, day: d.day, at: d.at };
    });
    const result: AccountRun = runAccount(plan, "funded", drawn, policy);
    let paid = 0;
    let next = 0;
    byDay[0].push(0);
    for (let day = 1; day <= AHEAD_DAYS; day++) {
      while (next < result.payouts.length && result.payouts[next].day < day) paid += result.payouts[next++].toTrader;
      byDay[day].push(paid);
    }
    ends.push(paid);
    if (paid > 0) anyPaid += 1;
    if (result.steps.some((st) => st.stage === "funded" && st.events.some((e) => e.kind === "failed"))) tripped += 1;
  }
  const q = (list: number[], f: number) => list[Math.min(list.length - 1, Math.floor(f * list.length))];
  const bands = byDay.map((list) => {
    list.sort((a, b) => a - b);
    return [q(list, 0.1), q(list, 0.25), q(list, 0.5), q(list, 0.75), q(list, 0.9)] as [number, number, number, number, number];
  });
  ends.sort((a, b) => a - b);
  return {
    bands,
    paidMid: q(ends, 0.5),
    paidLow: q(ends, 0.25),
    paidHigh: q(ends, 0.75),
    anyPaid: anyPaid / paths,
    tripped: tripped / paths,
    paths,
    sample: traded.length,
  };
}

/** The stage the first account traded a morning in */
function stageAt(run: AccountRun, day: number): StageName {
  const before = run.steps[day - 1];
  if (!before) return run.steps[day]?.stage ?? "evaluation";
  return before.events.some((e) => e.kind === "passed") ? "funded" : before.events.some((e) => e.kind === "failed") ? "evaluation" : before.stage;
}
