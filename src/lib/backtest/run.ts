import { firstAtOrAfter } from "../market/replay";
import { getSymbol, pnlForMove, type SymbolInfo } from "../market/symbols";
import type { Bar } from "../market/types";
import { riskInStage, runAccount, runPolicy, type AccountRun, type PayoutPolicy, type StageName, type StageRisk } from "../practice/prop/account";
import { accountDays, type AccountDay } from "../practice/prop/day";
import { accountLegs } from "../practice/practiceIdea";
import { propPlan, takesLucidAddOn, withLucidAddOn } from "../practice/prop/firms";
import type { PropPlan } from "../practice/prop/rules";
import { sessionOn, sessionPreset, type PracticeSession, type SessionId } from "../practice/sessions";
import type { Layout, Link, Pane } from "../market/workspace";
import { withTrails } from "./manage";
import { simulate, type PracticeOrder, type PracticeOutcome } from "../practice/simulate";
import { oneTradeR, practiceIdeaR } from "../risksync/ideaR";
import { evenPlacement, THIRDS, type Limits, type Placement, type RiskStyle } from "../risksync/sizing";

// A backtest run: one simulated prop account traded through past New York sessions in order, by its firm's rules.
// Each morning's trades are played out on the 1-minute candles; the day they make goes through the firm's rules
// (practice/prop/account.ts), which say when it passes, fails or pays out. Pure, so it is tested without a page.

/** The one account a run trades, as the engine names accounts; in a Risk-Sync run leg 1's */
export const RUN_ACCOUNT = "sim";

/** A Risk-Sync run's account in leg `slot` (5 Dec 2026): leg 1 keeps RUN_ACCOUNT, so a run's own trades read as before */
export const legKey = (slot: number): string => (slot === 1 ? RUN_ACCOUNT : `${RUN_ACCOUNT}${slot}`);

/** One leg of a Risk-Sync run: its prop account, a firm's plan, and where it starts */
export interface RunLeg {
  planId: string;
  start: StageName;
  /**
   * Other accounts on the leg copying its trades (14 Dec 2026, a user copy trading a funded and an evaluation on leg 1):
   * each its own firm's rules, sized at its own stage's risk, as the evaluations a growing run buys
   */
  copies?: { planId: string; start: StageName }[];
}

/** One leg's part of a finished trade: its account's contracts, fill and exit, and what it made */
export interface LegResult {
  slot: 1 | 2 | 3;
  contracts: number;
  fill: number;
  exit: number;
  pnl: number;
  /** In R of the dollars its account planned to risk */
  r: number;
  /** When it filled and went out (unix seconds) and the stop it went in on: kept from 15 Dec 2026, for a share card of one leg */
  fillTime?: number;
  exitTime?: number;
  stop?: number;
}

/** A finished backtest trade as the journal reads it */
export interface BacktestTradeResult {
  id: string;
  side: "long" | "short";
  contracts: number;
  /** Unix seconds */
  fillTime: number;
  exitTime: number;
  fill: number;
  /** Where it went out; a Risk-Sync idea's where its deepest leg went out (5 Dec 2026; leg 1's before) */
  exit: number;
  /** Dollars before the firm's commissions, which are counted on the day; a Risk-Sync idea's leg 1's (every leg's: `ideaOf`) */
  pnl: number;
  /**
   * In R of the stop it went in with. A Risk-Sync idea's is the idea as one trade (ideaR.ts): leg 1's fill to where the
   * idea ended, against its first stop. Until 5 Dec 2026 it was leg 1's own R, which in equal division called a won idea
   * whose leg 1 was stopped at leg 2's entry a loss; `ideaOf` reads those again from their legs.
   */
  r: number | null;
  reason: "stop" | "target" | "flat" | "end" | null;
  /** Split off this trade (a part closed, or half at 1R): one trade with it in the stats */
  partOf?: string;
  /** Its market, where it is not the run's own (5 Dec 2026: a run can trade any market on its charts) */
  symbol?: string;
  /** A Risk-Sync run's legs that went in, leg 1 first; the trade's own figures above are leg 1's */
  legs?: LegResult[];
  /** The trader's word on it after the day: how it was taken, and a note */
  tag?: TradeTag;
  note?: string;
}

/** How a trade was taken, as the trader tags it: by the plan at its best, by the plan, or a mistake (whatever it made) */
export type TradeTag = "aplus" | "clean" | "mistake";

export interface BacktestMorning {
  /** The session's trade date, YYYY-MM-DD */
  date: string;
  /** The session it was traded on (kept since 12 Dec 2026, when a run's session could change between days) */
  session?: SessionId;
  orders: PracticeOrder[];
  /** The account's day, worked out once the morning ended; null when nothing was traded */
  day: AccountDay | null;
  /** A Risk-Sync run's every account's day, by legKey (leg 1's is `day` too) */
  days?: Record<string, AccountDay>;
  /** Each trade that went in, as it ended; absent for mornings ended before results were kept */
  results?: BacktestTradeResult[];
}

export interface BacktestRun {
  id: string;
  symbol: string;
  /** Leg 1's plan in a Risk-Sync run */
  planId: string;
  /** Where the account starts: the evaluation, or already funded (leg 1's in a Risk-Sync run) */
  start: StageName;
  /**
   * Risk-Sync (5 Dec 2026, a user with Risk-Sync on asked to use it in backtests): two or three legs, each its own prop
   * account at its own firm and plan, passing, failing and paid by that firm's rules; leg 1 is `planId` and `start`. Each
   * trade goes in as a Risk-Sync idea, legs 2 and 3 resting between leg 1's fill and the stop. One account when absent.
   */
  legs?: RunLeg[];
  /** A Risk-Sync run's style: building when absent */
  style?: RiskStyle;
  /** Dollars a trade risks at its stop: a funded account's, and an evaluation's unless `evalRisk` says otherwise */
  risk: number;
  /** An evaluation's risk a trade, where it differs from the funded one (3 Dec 2026: more risk on an evaluation) */
  evalRisk?: number;
  /**
   * Each pass and each payout buys another evaluation for its leg at `evalCost`, trading as that leg's first account; one
   * account when absent. A pass buys unless `onPass` is false (12 Dec 2026: a pass to a funded account
   * buys a new evaluation for that leg by itself; it was a switch, off until ticked, so runs from before buy on
   * their passes too, their days read again)
   */
  growth?: { evalCost: number; onPass?: boolean } | null;
  /** After a payout, keep this many full losses (the funded risk) above the floor; the most at once when absent or 0 */
  cushion?: number;
  /**
   * Its LucidFlex accounts have Lucid's 50% consistency add-on (17 Dec 2026, the trader): every LucidFlex evaluation of
   * the run, bought ones included, passes with its best day up to 50% of the profit, not 40%; its days are read again
   */
  lucidAddOn?: boolean;
  /**
   * Dollars past the risk a trade may take to come closest to it, as live trading sizes (17 Dec 2026: the
   * $50 buffer in backtests too, as trades were coming out under their risk); DEFAULT_RUN_BUFFER when absent,
   * so runs from before take it on their next trades. Trades already taken keep their contracts.
   */
  buffer?: number;
  createdAt: number;
  /** The trade date the run started from; mornings follow it in order */
  startDate: string;
  mornings: BacktestMorning[];
  /** The morning being traded now: its date, the replay's moment and its trades, and the furthest it has been played to */
  /** `session`: the session this day is on, where the run's was changed after the day had trades (the run's when absent) */
  current: { date: string; at: number; orders: PracticeOrder[]; furthest?: number; session?: SessionId } | null;
  /**
   * Honest mode (3 Dec 2026, the trader's choice of free rewind with this as a run's option): the date hidden while a
   * morning plays, and no going back more than a candle before the furthest moment seen
   */
  honest?: boolean;
  /**
   * The session each day trades (3 Dec 2026): New York, its morning or afternoon, London, Asia or the whole day; New
   * York when absent. Changed during a run too (12 Dec 2026, switchSession): the days already played keep theirs.
   */
  session?: SessionId;
  /** The charts it is traded on, as the Trade page's workspace keeps them; one chart of its market when absent */
  workspace?: { panes: Pane[]; layout: Layout; active: number; link: Link };
  /**
   * Its prices (3 Dec 2026, Stage 4): the simulator's; the minutes this computer keeps (real, from ProjectX or bought
   * from Databento) while the feed is simulated; or the real market from either, the live feed's 60 days and the kept
   * years behind them. A run never mixes simulated and real days. Runs from before read the feed's alone.
   */
  prices?: RunPrices;
}

export type RunPrices = "simulated" | "kept" | "real";

/** How a run grows, as the rules engine takes it: a pass buys an evaluation unless that was turned off */
export function growthOf(run: Pick<BacktestRun, "growth">): { evalCost: number; onPass: boolean } | null {
  return run.growth ? { evalCost: run.growth.evalCost, onPass: run.growth.onPass !== false } : null;
}

/** Where a run's minutes come from (replayHistory.ts) */
export function historyOf(run: Pick<BacktestRun, "prices">): "feed" | "kept" | "any" {
  return run.prices === "kept" ? "kept" : run.prices === "real" ? "any" : "feed";
}

/** The session a run trades */
export const sessionIdOf = (run: Pick<BacktestRun, "session">): SessionId => run.session ?? "ny";

/** A run's session on a trade date */
export function runSession(run: Pick<BacktestRun, "session">, date: string, id: SessionId = sessionIdOf(run)): PracticeSession | null {
  return sessionOn(Date.parse(`${date}T00:00:00Z`) / 86_400_000, sessionPreset(id));
}

/** The session the day being traded is on: its own where the run's changed after it had trades, else the run's */
export const currentSessionId = (run: Pick<BacktestRun, "session" | "current">): SessionId => run.current?.session ?? sessionIdOf(run);

/** The day being traded, as its session's times; null between days */
export function currentSession(run: Pick<BacktestRun, "session" | "current">): PracticeSession | null {
  if (!run.current) return null;
  return sessionOn(Date.parse(`${run.current.date}T00:00:00Z`) / 86_400_000, sessionPreset(currentSessionId(run)));
}

/**
 * The run on another session (12 Dec 2026: for trading any part of the day, Asia or
 * London). The days still to play are on it. The day being traded moves to it at once ("now") when that takes nothing
 * back: the new session of that date is over by `now`, every trade taken today lies inside it, and the moment shown
 * (`at`, the replay's) does too, or nothing was traded and the day can start again at its start (in Honest mode only
 * when that start is not before the furthest moment seen, `furthest`). Otherwise the day keeps its session and the
 * change is from the next day ("next").
 */
export function switchSession<R extends Pick<BacktestRun, "session" | "current" | "honest">>(
  run: R,
  id: SessionId,
  live: { now: number; at: number; furthest: number },
): { run: R; when: "now" | "next" | "same" } {
  const was = sessionIdOf(run);
  const { session: _dropped, ...rest } = run;
  const next = (id === "ny" ? rest : { ...rest, session: id }) as R;
  const current = run.current;
  if (!current) return { run: next, when: id === was ? "same" : "next" };
  const today = currentSessionId(run);
  if (id === today) {
    // Back on the session the day is on: nothing of the day changes
    const { session: _own, ...day } = current;
    return { run: { ...next, current: day }, when: id === was ? "same" : "now" };
  }
  const to = sessionOn(Date.parse(`${current.date}T00:00:00Z`) / 86_400_000, sessionPreset(id));
  const inside = (t: number) => !!to && t >= to.start && t <= to.end;
  const { session: _own, ...day } = current;
  if (to && to.end <= live.now && current.orders.every((o) => inside(o.at))) {
    if (inside(live.at)) return { run: { ...next, current: { ...day, at: live.at, furthest: Math.max(live.furthest, live.at) } }, when: "now" };
    if (!current.orders.length && (!run.honest || to.start >= live.furthest)) {
      const { furthest: _seen, ...fresh } = day;
      return { run: { ...next, current: { ...fresh, at: to.start } }, when: "now" };
    }
  }
  return { run: { ...next, current: { ...day, session: today } }, when: "next" };
}

/** "Morning" for New York's sessions, "Session" for the others, as the run's days are named */
export const dayWord = (run: Pick<BacktestRun, "session">): string => (sessionIdOf(run).startsWith("ny") ? "Morning" : "Session");

export function planOf(run: Pick<BacktestRun, "planId" | "lucidAddOn">): PropPlan {
  const plan = rulesOf(run)(run.planId);
  if (!plan) throw new Error(`Unknown plan ${run.planId}`);
  return plan;
}

/** Each plan's rules as the run's accounts trade them: with Lucid's 50% add-on where the run has it */
export function rulesOf(run: Pick<BacktestRun, "lucidAddOn">): (planId: string) => PropPlan | null {
  return (planId) => {
    const plan = propPlan(planId);
    return plan ? withLucidAddOn(plan, run.lucidAddOn === true) : null;
  };
}

/** Whether a run holds a LucidFlex account, which can have Lucid's consistency add-on */
export function hasLucidFlex(run: Pick<BacktestRun, "planId" | "legs">): boolean {
  const ids = [run.planId, ...(run.legs ?? []).flatMap((l) => [l.planId, ...(l.copies ?? []).map((c) => c.planId)])];
  return ids.some((id) => takesLucidAddOn({ id }));
}

/** The buffer a run's trades are sized with when it sets none, the live order card's */
export const DEFAULT_RUN_BUFFER = 50;

/** Dollars past the risk a run's trades may take */
export const bufferOf = (run: Pick<BacktestRun, "buffer">): number => Math.max(0, run.buffer ?? DEFAULT_RUN_BUFFER);

/** A run's risk by stage */
export const stageRiskOf = (run: Pick<BacktestRun, "risk" | "evalRisk">): StageRisk => ({ evaluation: run.evalRisk ?? run.risk, funded: run.risk });

/** The risk a trade is sized at for an account in `stage` */
export const riskNow = (run: Pick<BacktestRun, "risk" | "evalRisk">, stage: StageName | "done"): number => riskInStage(stageRiskOf(run), stage);

/** How the run takes payouts and counts copied days, for the firm's rules */
export function policyOf(run: Pick<BacktestRun, "risk" | "evalRisk" | "cushion">, cushion = run.cushion ?? 0): PayoutPolicy | null {
  const staged = run.evalRisk !== undefined && run.evalRisk !== run.risk ? stageRiskOf(run) : null;
  return runPolicy(cushion, [], run.risk, staged);
}

/** A run with Risk-Sync legs */
export const isRiskSync = (run: Pick<BacktestRun, "legs">): boolean => (run.legs?.length ?? 0) > 1;

/** Copy trading with no Risk-Sync: one account's trades copied to others */
export const isCopyRun = (run: Pick<BacktestRun, "legs">): boolean => !isRiskSync(run) && runCopies(run).length > 0;

/** A copy trading run's firms, the leading account's first: "Topstep, Lucid ×2" */
export function copyFirms(run: Pick<BacktestRun, "legs" | "planId">): string {
  const firms = [run.planId, ...runCopies(run).map((c) => c.planId)].map((id) => propPlan(id)?.firm ?? id);
  return [...new Set(firms)].map((f) => (firms.filter((x) => x === f).length > 1 ? `${f} ×${firms.filter((x) => x === f).length}` : f)).join(", ");
}

/** Each account of a run, one a leg: a run with no legs is one account in leg 1 */
export function runLegs(run: Pick<BacktestRun, "legs" | "planId" | "start">): { slot: 1 | 2 | 3; key: string; planId: string; start: StageName }[] {
  const legs = isRiskSync(run) ? run.legs!.slice(0, 3) : [{ planId: run.planId, start: run.start }];
  return legs.map((leg, i) => ({ slot: (i + 1) as 1 | 2 | 3, key: legKey(i + 1), planId: leg.planId, start: leg.start }));
}

/**
 * The copy accounts of a run's legs, each with the key of the leg's account it trades as. A run with one leg and copies
 * is plain copy trading (15 Dec 2026): one trade, taken by the first account and copied to the rest, no Risk-Sync.
 */
export function runCopies(run: Pick<BacktestRun, "legs">): { slot: 1 | 2 | 3; key: string; planId: string; start: StageName; copyOf: string }[] {
  if (!run.legs?.length) return [];
  return run.legs.slice(0, isRiskSync(run) ? 3 : 1).flatMap((leg, i) =>
    (leg.copies ?? []).map((c, n) => ({ slot: (i + 1) as 1 | 2 | 3, key: `${legKey(i + 1)}~c${n + 1}`, planId: c.planId, start: c.start, copyOf: legKey(i + 1) })),
  );
}

/** Where legs 2 and 3 rest between leg 1's fill and the stop: halves on two legs, thirds on three */
export const placementOf = (run: Pick<BacktestRun, "legs">): Placement => (isRiskSync(run) && run.legs!.length === 2 ? evenPlacement(2) : THIRDS);

/** An account's day on a morning */
export function dayOfAccount(morning: Pick<BacktestMorning, "day" | "days">, key: string): AccountDay | null {
  return morning.days?.[key] ?? (key === RUN_ACCOUNT ? morning.day : null);
}

/** Where each account stands after the mornings finished, leg 1 first: its firm's rules run over its days */
export function standings(run: BacktestRun): { slot: 1 | 2 | 3; key: string; plan: PropPlan; report: AccountRun }[] {
  const rules = rulesOf(run);
  return runLegs(run).map((leg) => {
    const plan = rules(leg.planId);
    if (!plan) throw new Error(`Unknown plan ${leg.planId}`);
    const report = runAccount(
      plan,
      leg.start,
      run.mornings.map((m) => ({ date: m.date, day: dayOfAccount(m, leg.key) })),
      policyOf(run),
    );
    return { slot: leg.slot, key: leg.key, plan, report };
  });
}

/** Where the account stands after the mornings finished: the firm's rules run over each day (leg 1's in a Risk-Sync run) */
export function standing(run: BacktestRun): AccountRun {
  return runAccount(
    planOf(run),
    run.start,
    run.mornings.map((m) => ({ date: m.date, day: m.day })),
    policyOf(run),
  );
}

/** A session to start a run from: one with at least `room` sessions after it where it can, else the earliest */
export function startSession(sessions: readonly PracticeSession[], random: number, room = 15): PracticeSession | null {
  if (!sessions.length) return null;
  const pool = sessions.length > room ? sessions.slice(0, sessions.length - room) : sessions.slice(0, 1);
  return pool[Math.min(pool.length - 1, Math.floor(random * pool.length))];
}

/** The run's next morning: the start date's session, then each one after the last morning played */
export function nextSession(sessions: readonly PracticeSession[], run: Pick<BacktestRun, "startDate" | "mornings">): PracticeSession | null {
  const last = run.mornings[run.mornings.length - 1]?.date;
  return sessions.find((s) => (last ? s.date > last : s.date >= run.startDate)) ?? null;
}

/** A session not played yet in the run, picked at random (`random` in [0, 1)); null when every one has been */
export function randomSession(sessions: readonly PracticeSession[], run: Pick<BacktestRun, "mornings">, random: number): PracticeSession | null {
  const played = new Set(run.mornings.map((m) => m.date));
  const left = sessions.filter((s) => !played.has(s.date));
  return left.length ? left[Math.min(left.length - 1, Math.floor(random * left.length))] : null;
}

/** The first session on or after a date not played yet in the run */
export function sessionFrom(sessions: readonly PracticeSession[], run: Pick<BacktestRun, "mornings">, date: string): PracticeSession | null {
  const played = new Set(run.mornings.map((m) => m.date));
  return sessions.find((s) => s.date >= date && !played.has(s.date)) ?? null;
}

/** One account a trade goes in on: its leg, contracts as placed, and the risk and contracts it may take */
export interface OrderAccount {
  slot: 1 | 2 | 3;
  account: string;
  name: string;
  contracts: number;
  risk: number;
  max: number | null;
}

/**
 * A trade taken in a run: one account, one leg, its contracts sized to the run's risk at the box's stop; or with
 * `accounts`, a Risk-Sync idea, each leg's account sized at its own risk and cap (legs 2 and 3 again at their fill)
 */
export function runOrder(input: {
  id: string;
  symbol: string;
  side: "long" | "short";
  entry: PracticeOrder["entry"];
  /** The replay's price when taken, where a market entry is drawn until it fills */
  price: number;
  stop: number;
  target: number;
  targetR: number | null;
  /** The minute it works from */
  at: number;
  contracts: number;
  risk: number;
  /** Dollars past each account's risk legs 2 and 3 may take when sized at leg 1's fill; none when absent */
  buffer?: number;
  planName: string;
  accounts?: OrderAccount[];
  placement?: Placement;
  style?: RiskStyle;
}): PracticeOrder {
  const { entry } = input;
  const legs = input.accounts && input.accounts.length > 0 ? input.accounts : null;
  const limits: Limits = legs ? { accounts: Object.fromEntries(legs.map((a) => [a.account, { risk: a.risk, ...(a.max !== null ? { maxContracts: a.max } : {}) }])) } : {};
  return {
    id: input.id,
    symbol: input.symbol,
    side: input.side,
    entry,
    stop: input.stop,
    target: input.target,
    placement: input.placement ?? THIRDS,
    ...(legs && input.style && input.style !== "building" ? { style: input.style } : {}),
    ...(input.targetR ? { targetR: input.targetR } : {}),
    at: input.at,
    riskSync: {
      riskPerAccount: input.risk,
      buffer: Math.max(0, input.buffer ?? 0),
      limits,
      leaderType: entry.kind,
      entry: entry.kind === "market" ? input.price : entry.price,
      accounts: legs
        ? legs.map((a) => ({ slot: a.slot, account: a.account, name: a.name, role: "primary" as const, contracts: a.contracts }))
        : [{ slot: 1, account: RUN_ACCOUNT, name: input.planName, role: "primary", contracts: input.contracts }],
    },
  };
}

/** A day's 1-minute bars by market: a run trades the markets on its charts, each on its own minutes */
export type MinutesBy = ReadonlyMap<string, readonly Bar[]>;

const byMarket = (minutes: readonly Bar[] | MinutesBy, symbol: string): MinutesBy => (minutes instanceof Map ? minutes : new Map([[symbol, minutes as readonly Bar[]]]));

/** Each trade as it stands at `at`, played on its own market's minutes; trades of a market whose minutes are not in are left out */
export function outcomesByMarket(orders: readonly PracticeOrder[], minutesBy: MinutesBy, at: number, end: number): Map<string, PracticeOutcome> {
  const out = new Map<string, PracticeOutcome>();
  for (const [symbol, minutes] of minutesBy) {
    const mine = orders.filter((o) => o.symbol === symbol);
    if (mine.length) for (const [id, outcome] of outcomesAt(mine, minutes, at, end, getSymbol(symbol))) out.set(id, outcome);
  }
  return out;
}

/** Each trade as it stands at `at`; a trade still on at the session's end is closed there */
export function outcomesAt(orders: readonly PracticeOrder[], minutes: readonly Bar[], at: number, end: number, info: SymbolInfo): Map<string, PracticeOutcome> {
  return new Map(orders.map((o) => [o.id, simulate(withTrails(o, minutes, at, info.tickSize, end), minutes, at, info.tickSize, end, end)]));
}

/**
 * The account's day from a morning's trades, played to `at` (the session's end once it is over). Only the minutes
 * before `at` are read: a trade still open is measured to the last of them, never to candles not yet replayed.
 */
export function dayOf(orders: readonly PracticeOrder[], minutes: readonly Bar[] | MinutesBy, at: number, end: number, symbol: string): AccountDay | null {
  return daysOf(orders, minutes, at, end, symbol)[RUN_ACCOUNT] ?? null;
}

/** Every account's day from a morning's trades, by account (a Risk-Sync run's legs each its own), played as dayOf */
export function daysOf(orders: readonly PracticeOrder[], minutes: readonly Bar[] | MinutesBy, at: number, end: number, symbol: string): Record<string, AccountDay> {
  if (!orders.length) return {};
  // Whole minutes: inside a minute (15-second steps) the minute under way is not read
  const upTo = Math.min(Math.floor(at / 60) * 60, end);
  const seen = new Map([...byMarket(minutes, symbol)].map(([market, bars]) => [market, bars.slice(0, firstAtOrAfter(bars as Bar[], upTo))]));
  const outcomes = outcomesByMarket(orders, seen, at, end);
  return accountDays(orders, outcomes, seen, getSymbol);
}

/** The trades of a morning that went in, as they ended at the session's end */
export function tradeResults(orders: readonly PracticeOrder[], minutes: readonly Bar[] | MinutesBy, end: number, symbol: string): BacktestTradeResult[] {
  const outcomes = outcomesByMarket(orders, byMarket(minutes, symbol), end, end);
  return orders.flatMap((order): BacktestTradeResult[] => {
    const info = getSymbol(order.symbol);
    const outcome = outcomes.get(order.id);
    const lead = outcome?.legs[0];
    if (!outcome || !lead || lead.fill === null || lead.fillTime === null || lead.exit === null || lead.exitTime === null) return [];
    const contracts = order.riskSync?.accounts[0]?.contracts ?? 0;
    const sync = (order.riskSync?.accounts.length ?? 0) > 1;
    const legs = sync
      ? accountLegs(order, outcome, info).flatMap((leg): LegResult[] => {
          if (leg.exit === null) return [];
          const pnl = Math.round(pnlForMove(info, order.side, leg.fill, leg.exit, leg.contracts) * 100) / 100;
          const stop = outcome.legs[leg.slot - 1]?.stopAtFill ?? null;
          return [
            {
              slot: leg.slot as 1 | 2 | 3,
              contracts: leg.contracts,
              fill: leg.fill,
              exit: leg.exit,
              pnl,
              r: leg.risk > 0 ? Math.round((pnl / leg.risk) * 1000) / 1000 : 0,
              fillTime: leg.fillTime,
              ...(leg.exitTime === null ? {} : { exitTime: leg.exitTime }),
              ...(stop === null ? {} : { stop }),
            },
          ];
        })
      : [];
    return [
      {
        id: order.id,
        side: order.side,
        contracts,
        fillTime: lead.fillTime,
        exitTime: sync ? (outcome.exitTime ?? lead.exitTime) : lead.exitTime,
        fill: lead.fill,
        exit: sync ? (deepestExit(legs) ?? lead.exit) : lead.exit,
        pnl: Math.round(pnlForMove(info, order.side, lead.fill, lead.exit, contracts) * 100) / 100,
        r: rounded(sync ? practiceIdeaR(outcome, order) : lead.r),
        reason: outcome.exitReason,
        ...(order.partOf ? { partOf: order.partOf.id } : {}),
        ...(order.symbol !== symbol ? { symbol: order.symbol } : {}),
        ...(legs.length ? { legs } : {}),
      },
    ];
  });
}

const rounded = (r: number | null) => (r === null ? null : Math.round(r * 1000) / 1000);

/** Where a Risk-Sync idea's deepest leg in went out */
function deepestExit(legs: readonly LegResult[]): number | null {
  const deepest = [...legs].sort((a, b) => b.slot - a.slot)[0];
  return deepest ? deepest.exit : null;
}

/**
 * A trade as the screens count it (5 Dec 2026, a user: show a Risk-Sync idea as a whole, its legs on demand): a
 * Risk-Sync idea as one trade, in at leg 1's fill and out where its deepest leg went out, in R of its first stop, with
 * every leg's dollars; any other trade as saved. Results saved before carry leg 1's own R, so the idea's is read from
 * their legs and the order's stop.
 */
export function ideaOf(t: BacktestTradeResult, order: Pick<PracticeOrder, "stop"> | undefined): { r: number | null; exit: number; pnl: number } {
  if (!t.legs?.length) return { r: t.r, exit: t.exit, pnl: t.pnl };
  const lead = t.legs.find((l) => l.slot === 1) ?? t.legs[0];
  const exit = deepestExit(t.legs) ?? t.exit;
  const r = order ? rounded(oneTradeR(t.side, lead.fill, exit, order.stop)) : t.r;
  return { r, exit, pnl: Math.round(t.legs.reduce((s, l) => s + l.pnl, 0) * 100) / 100 };
}

/** "Passed", "Failed: max loss", "Payout $1,500" for a morning's events */
export function eventWords(run: AccountRun, morning: number): string[] {
  const step = run.steps[morning];
  if (!step) return [];
  return step.events.flatMap((e) => {
    if (e.kind === "passed") return ["Passed the evaluation"];
    if (e.kind === "failed") return [`Failed: ${e.rule}`];
    if (e.kind === "stopped") return ["Stopped for the day: daily loss limit"];
    if (e.kind === "payout") return [`Payout ${Math.round(e.toTrader).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} to you`];
    return ["Account finished"];
  });
}
