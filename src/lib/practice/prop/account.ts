import { brakeScale, type BrakeStep } from "../../trading/roomBrake";
import type { AccountDay } from "./day";
import { commissionOf, lotsAt, nth, type PropPlan, type Stage } from "./rules";

// One prop account through a run's mornings, by its firm's rules: an
// evaluation to pass, then the funded account and its payouts. A failed
// account starts a new evaluation the next morning (a reset), as a trader
// would buy one. Checked once a day from each account's practice day:
//
// - The maximum loss floor is checked against the day's lowest equity (open
//   trades included), so a trade that dipped through it fails the account
//   even if it came back. The floor then moves with the end-of-day balance,
//   or for an intraday trailing drawdown with the day's highest equity. Which
//   of the day's high and low came first is not kept, so an intraday trail
//   is checked against the morning's floor and raised after (this app's
//   reading, kinder than the firm when the high came first).
// - A daily loss limit is checked against the day's lowest equity too: the
//   day is counted at the limit (closed there), and the account fails or only
//   stops for the day, as the plan says. A limit raised at a profit level
//   applies from the day after it is reached.
// - Payouts are taken as soon as allowed: the most the plan allows, or under a cushion (`PayoutPolicy`, 25 Oct 2026, the
//   trader: every funded account a run tripped had just paid out, leaving it 2 to 6 losses above the floor) the most that
//   still leaves the cushion above the floor after it, waiting while that is under the plan's least.
// - A room brake (`PayoutPolicy.brake`, 25 Oct 2026, trading/roomBrake.ts): a funded account starting a morning with under
//   so many full losses of room has that morning counted at its share (P&L, its low and high, and the fees), as if it had
//   traded that share of its contracts; contracts are not rounded.

export type StageName = "evaluation" | "funded";

export type PropEvent =
  | { kind: "passed" }
  | { kind: "failed"; rule: "max loss" | "daily loss"; at: number | null }
  | { kind: "stopped"; at: number | null }
  | { kind: "payout"; amount: number; toTrader: number }
  | { kind: "done" };

export interface AccountStep {
  /** The run's morning, 0 the first */
  day: number;
  date: string;
  /** 1 for the first evaluation, one more for each reset */
  attempt: number;
  stage: StageName;
  traded: boolean;
  /** The day as counted: closed P&L, or less where a limit closed it early */
  pnl: number;
  r: number;
  /** End of day: the balance, the maximum loss floor and the target, as balances */
  balance: number;
  floor: number;
  target: number | null;
  events: PropEvent[];
  /** The share of its risk the room brake counted it at this morning, when under 1 */
  braked?: number;
}

export interface Payout {
  day: number;
  date: string;
  amount: number;
  toTrader: number;
}

export interface AccountRun {
  steps: AccountStep[];
  /** Where it stands after the last morning */
  stage: StageName | "done";
  attempt: number;
  balance: number;
  floor: number;
  target: number | null;
  /** Profit above the stage's start */
  profit: number;
  /** Mini lots allowed now */
  lots: number;
  /** The daily loss limit for the next morning, dollars; null without one */
  dailyLimit: number | null;
  daysTraded: number;
  winningDays: number;
  /** Profit made since the last payout of this stage (all of it before any) */
  cycle: number;
  /** Payouts taken in this stage, for the rules that change by payout */
  payoutsTaken: number;
  /** The best day's share of the profit, for consistency */
  bestShare: number | null;
  payouts: Payout[];
  failures: number;
  /** The evaluation was passed on this morning (the last pass) */
  passedOn: number | null;
}

interface State {
  stage: StageName;
  rules: Stage;
  attempt: number;
  profit: number;
  /** The high mark the floor trails, as profit */
  high: number;
  /** The floor, as profit (negative below the start) */
  floor: number;
  daysTraded: number;
  winningDays: number;
  /** Each traded day's P&L since the stage started or the last payout */
  dayPnls: number[];
  /** The profit just after the last payout (0 before any), for new profit since */
  cycleStart: number;
  /** The best end-of-day profit reached, for lots that keep a tier once reached */
  best: number;
  payoutsTaken: number;
  done: boolean;
}

function fresh(plan: PropPlan, stage: StageName, attempt: number): State {
  const rules = stage === "evaluation" && plan.evaluation ? plan.evaluation : plan.funded;
  return {
    stage: rules === plan.funded ? "funded" : "evaluation",
    rules,
    attempt,
    profit: 0,
    high: 0,
    floor: -rules.drawdown.amount,
    daysTraded: 0,
    winningDays: 0,
    dayPnls: [],
    cycleStart: 0,
    best: 0,
    payoutsTaken: 0,
    done: false,
  };
}

/** The floor after the high mark moved: it trails by the drawdown, never falls, and stops at its lock */
function trailed(state: State): number {
  const { amount, trail, lockAt } = state.rules.drawdown;
  if (trail === "static") return state.floor;
  const raised = Math.max(state.floor, state.high - amount);
  return lockAt === null ? raised : Math.max(state.floor, Math.min(raised, lockAt));
}

/** The best day's share of the profit made over these days; null without profit */
export function bestShare(dayPnls: readonly number[]): number | null {
  const total = dayPnls.reduce((sum, p) => sum + p, 0);
  if (total <= 0) return null;
  return Math.max(0, ...dayPnls) / total;
}

/**
 * Where a consistency rule puts an evaluation's pass above its target: its best day of this attempt, the share allowed,
 * and the balance at which that day is within it (with no bigger day on the way). Null when the rule asks no more than
 * the target, or the account is not in an evaluation with one.
 */
export interface ConsistencyWait {
  bestDay: number;
  /** The best day's share of the profit now; null without profit */
  share: number | null;
  limit: number;
  /** The balance the pass needs, above the target */
  passAt: number;
  /** The balance has reached the target, and only consistency holds the pass */
  atTarget: boolean;
}

export function consistencyWait(plan: PropPlan, run: AccountRun): ConsistencyWait | null {
  const rules = plan.evaluation;
  if (run.stage !== "evaluation" || !rules || rules.consistency === null || rules.target === null || !(rules.consistency > 0)) return null;
  const days = run.steps.filter((s) => s.stage === "evaluation" && s.attempt === run.attempt && s.traded);
  const bestDay = Math.max(0, ...days.map((s) => s.pnl));
  const needed = bestDay / rules.consistency;
  if (needed <= rules.target + 0.005) return null;
  return {
    bestDay,
    share: run.bestShare,
    limit: rules.consistency,
    passAt: Math.round((rules.start + needed) * 100) / 100,
    atTarget: run.profit >= rules.target,
  };
}

/** What a funded account could take as a payout now, or null when not yet allowed */
export function payoutNow(
  plan: PropPlan,
  state: Pick<State, "stage" | "profit" | "daysTraded" | "winningDays" | "dayPnls" | "cycleStart" | "payoutsTaken">,
): number | null {
  if (state.stage !== "funded") return null;
  const rules = plan.payout;
  const index = state.payoutsTaken;
  if (state.daysTraded < rules.minDays || state.winningDays < rules.winningDays) return null;
  if (state.profit < rules.minProfit) return null;
  if (rules.cycleProfit !== null && state.profit - state.cycleStart < nth(rules.cycleProfit, index)) return null;
  if (rules.consistency !== null) {
    const share = bestShare(state.dayPnls);
    if (share === null || share > nth(rules.consistency, index)) return null;
  }
  const above = state.profit - rules.keep;
  if (above <= 0) return null;
  const cap = rules.caps === null ? Infinity : nth(rules.caps, index);
  const amount = Math.floor(Math.min(cap, above * rules.share) * 100) / 100;
  return amount >= rules.min ? amount : null;
}

/**
 * How a run treats its funded accounts: payouts taken as the most the plan allows (no cushion) or the most that leaves
 * `cushion` dollars above the floor, and a room brake counting a morning at a share when the room is under so many full
 * losses (`loss` dollars each)
 */
export interface PayoutPolicy {
  cushion: number;
  brake?: { loss: number; steps: readonly BrakeStep[] };
  /** Each stage's risk an account (20 Nov 2026), for a day traded at another (`at`): a bought evaluation copying a funded account */
  stageRisk?: StageRisk;
}

/**
 * A run's risk by stage (20 Nov 2026: evaluations at $400, funded accounts at $200): an account's own morning
 * is sized at its stage's risk; a day it copies from another account (a growing run's bought evaluation) is counted at the
 * share of its own stage's risk over the risk that day was traded at
 */
export interface StageRisk {
  evaluation: number;
  funded: number;
}

/** The risk an account trades at in a stage (a finished account as funded) */
export const riskInStage = (risk: StageRisk, stage: StageName | "done"): number => (stage === "evaluation" ? risk.evaluation : risk.funded);

/**
 * The payout rule (25 Oct 2026): after each payout leave this many full losses (risk and buffer) above the floor, taking
 * the most that allows, and wait while that is under the firm's least. On one long prop run's 109 trades
 * played six months ahead (a study of 4,000 runs, each firm's 50K funded plan by leg), 6 to 8 losses
 * paid more than taking the most at once on every leg and firm (L1 about $16,000 against $13,100-15,000) and hit the
 * floor 0-3% of the time on legs 1 and 2 against 19-77%; at half the edge 8 losses held the floor to 3% (L1) and 15-17%
 * (L2) against 19-81%. Leg 3, with few payouts, changed little. 8 rather than 6: it costs about 2% of the payouts at the
 * full edge and gives the most room if the edge fades.
 */
export const RECOMMENDED_CUSHION = 8;
/** The cushions a run can take, in full losses; 0 is the most as soon as allowed */
export const CUSHION_CHOICES = [0, 4, 6, 8, 10, 12] as const;

/** A run's payout policy from its cushion in full losses and a full loss in dollars; null for the most as soon as allowed */
export const cushionPolicy = (losses: number, loss: number): PayoutPolicy | null => (losses > 0 && loss > 0 ? { cushion: losses * loss } : null);

/** A run's policy from its cushion in full losses and its room brake's steps, `loss` dollars a full loss; null with neither */
export function runPolicy(cushionLosses: number, brake: readonly BrakeStep[], loss: number, stageRisk?: StageRisk | null): PayoutPolicy | null {
  if (!(loss > 0)) return stageRisk ? { cushion: 0, stageRisk } : null;
  const cushion = cushionLosses > 0 ? cushionLosses * loss : 0;
  if (!cushion && !brake.length && !stageRisk) return null;
  return { cushion, ...(brake.length ? { brake: { loss, steps: brake } } : {}), ...(stageRisk ? { stageRisk } : {}) };
}

/**
 * A payout under a cushion: the plan's most (`max`), held to what leaves `cushion` above the floor as it will be after the
 * payout (at its lock, for a plan that locks it then); null when that is under the plan's least, so the account waits
 */
export function cushioned(plan: PropPlan, state: Pick<State, "profit" | "floor">, max: number, cushion: number): number | null {
  if (!(cushion > 0)) return max;
  const lock = plan.funded.drawdown.lockAt;
  const floorAfter = plan.payout.floorAfter === "lock" && lock !== null ? Math.max(state.floor, lock) : state.floor;
  const amount = Math.floor(Math.min(max, state.profit - floorAfter - cushion) * 100) / 100;
  return amount >= plan.payout.min ? amount : null;
}

/**
 * What a funded account's next payout waits on (17 Dec 2026: a backtest's table showed funded accounts above their floor
 * with nothing paid and no reason): each firm rule still short, in the order the firm checks them, then the firm's least
 * and the run's cushion. `amount` is what it would take with every firm rule met, if that leaves the cushion. Null unless
 * funded or finished.
 */
export interface PayoutWait {
  /** Every rule still short, each a short line ("3 of 5 winning days") and a sentence */
  waits: { rule: "days" | "winning" | "profit" | "cycle" | "consistency" | "minimum" | "cushion" | "done"; text: string; detail: string }[];
  /** The payout now with every firm rule met, under the cushion; null while the least or the cushion holds it */
  amount: number | null;
}

export function payoutWait(plan: PropPlan, run: AccountRun, cushion: number): PayoutWait | null {
  if (run.stage === "done") {
    return { waits: [{ rule: "done", text: "Payouts done", detail: `${plan.firm} allows ${plan.payout.count} payouts on this plan; all were taken.` }], amount: null };
  }
  if (run.stage !== "funded") return null;
  const rules = plan.payout;
  const index = run.payoutsTaken;
  const money = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const since = index > 0 ? "since the last payout" : "since funded";
  const waits: PayoutWait["waits"] = [];
  if (run.daysTraded < rules.minDays)
    waits.push({ rule: "days", text: `${run.daysTraded} of ${rules.minDays} days`, detail: `${plan.firm} needs ${rules.minDays} days traded ${since}; it has ${run.daysTraded}.` });
  if (run.winningDays < rules.winningDays)
    waits.push({
      rule: "winning",
      text: `${run.winningDays} of ${rules.winningDays} winning days`,
      detail: `${plan.firm} needs ${rules.winningDays} days of at least ${money(rules.winningDay)} ${since}; it has ${run.winningDays}.`,
    });
  if (run.profit < rules.minProfit)
    waits.push({ rule: "profit", text: `profit ${money(run.profit)} of ${money(rules.minProfit)}`, detail: `${plan.firm} pays only once the profit reaches ${money(rules.minProfit)}.` });
  const cycleNeeds = rules.cycleProfit === null ? null : nth(rules.cycleProfit, index);
  if (cycleNeeds !== null && cycleNeeds > 0 && run.cycle < cycleNeeds)
    waits.push({
      rule: "cycle",
      text: cycleNeeds <= 1 ? `cycle ${money(run.cycle)}, not up` : `cycle ${money(run.cycle)} of ${money(cycleNeeds)}`,
      detail: `${plan.firm} needs the account up${cycleNeeds <= 1 ? "" : ` ${money(cycleNeeds)}`} ${since}; it is at ${money(run.cycle)}.`,
    });
  if (rules.consistency !== null) {
    const limit = nth(rules.consistency, index);
    if (run.bestShare === null || run.bestShare > limit)
      waits.push({
        rule: "consistency",
        text: `best day ${run.bestShare === null ? "—" : pct(run.bestShare)}, over ${pct(limit)}`,
        detail: `${plan.firm} pays only when the best day ${since} is at most ${pct(limit)} of the profit.`,
      });
  }
  // The amount as if the rules above were met: the firm's share and cap, its least, then the run's cushion
  const above = run.profit - rules.keep;
  const cap = rules.caps === null ? Infinity : nth(rules.caps, index);
  const max = above > 0 ? Math.floor(Math.min(cap, above * rules.share) * 100) / 100 : 0;
  let amount: number | null = null;
  if (max < rules.min) {
    const needs = rules.keep + rules.min / Math.max(0.01, rules.share);
    waits.push({
      rule: "minimum",
      text: `${money(Math.max(0, needs - run.profit))} short of the ${money(rules.min)} least`,
      detail: `${plan.firm} pays at least ${money(rules.min)}, at ${pct(rules.share)} of the profit, so the profit must reach ${money(needs)}; it is ${money(run.profit)}.`,
    });
  } else {
    const floor = run.floor - plan.funded.start;
    const held = cushioned(plan, { profit: run.profit, floor }, max, cushion);
    if (held === null) {
      const lock = plan.funded.drawdown.lockAt;
      const floorAfter = rules.floorAfter === "lock" && lock !== null ? Math.max(floor, lock) : floor;
      const needs = plan.funded.start + floorAfter + cushion + rules.min;
      waits.push({
        rule: "cushion",
        text: `${money(Math.max(0, needs - run.balance))} short of the cushion`,
        detail: `The run keeps ${money(cushion)} above the floor (${money(plan.funded.start + floorAfter)} after a payout) and ${plan.firm} pays at least ${money(rules.min)}, so the balance must reach ${money(needs)}; it is ${money(run.balance)}.`,
      });
    } else amount = held;
  }
  return { waits, amount };
}

/** The daily loss limit in force on a day starting at this profit, after this best end-of-day profit */
function dailyLimit(stage: Stage, profit: number, best: number): Stage["dailyLoss"] {
  const dll = stage.dailyLoss;
  const raised = dll?.raised;
  if (!dll || !raised || best < raised.profit) return dll;
  const amount = Math.max(dll.amount, raised.amount ?? 0, raised.share !== undefined ? raised.share * best : 0);
  return { ...dll, amount };
}

/** One account through the run's mornings in order; a morning it did not trade is `null` */
export function runAccount(
  plan: PropPlan,
  start: StageName,
  days: readonly { date: string; day: AccountDay | null; at?: number }[],
  policy: PayoutPolicy | null = null,
): AccountRun {
  let state = fresh(plan, start, 1);
  let next: (() => State) | null = null;
  const steps: AccountStep[] = [];
  const payouts: Payout[] = [];
  let failures = 0;
  let passedOn: number | null = null;

  days.forEach(({ date, day, at }, index) => {
    if (next) {
      state = next();
      next = null;
    }
    const events: PropEvent[] = [];
    const rules = state.rules;
    const traded = Boolean(day && day.trades > 0) && !state.done;
    let counted = 0;
    // The room brake: a funded account near its floor counted at a share of the morning
    const share =
      traded && policy?.brake && state.stage === "funded" ? brakeScale(policy.brake.steps, (state.profit - state.floor) / Math.max(1, policy.brake.loss)) : 1;
    // A day copied from an account at another stage's risk, counted at this stage's (its contracts not rounded)
    const staged = traded && policy?.stageRisk && at && at > 0 ? riskInStage(policy.stageRisk, state.stage) / at : 1;
    const dollars = share * staged;
    if (traded && day) {
      // Net of the firm's commissions, as the firms count every limit
      const fees = commissionOf(plan, day.turns ?? {}) * dollars;
      counted = day.pnl * dollars - fees;
      const low = day.low * dollars - fees;
      const dll = dailyLimit(rules, state.profit, state.best);
      if (state.profit + low <= state.floor) {
        // Through the floor during the day: closed there, and the account is over
        counted = state.floor - state.profit;
        events.push({ kind: "failed", rule: "max loss", at: day.lowAt });
      } else if (dll && low <= -dll.amount) {
        if (dll.breach === "fail" || (dll.breach === "fail-under-start" && state.profit - dll.amount < 0)) {
          counted = -dll.amount;
          events.push({ kind: "failed", rule: "daily loss", at: day.lowAt });
        } else {
          counted = -dll.amount;
          events.push({ kind: "stopped", at: day.lowAt });
        }
      }
      if (rules.drawdown.trail === "intraday") state.high = Math.max(state.high, state.profit + day.high * dollars - fees);
      state.profit += counted;
      if (rules.drawdown.trail === "eod") state.high = Math.max(state.high, state.profit);
      state.floor = trailed(state);
      state.best = Math.max(state.best, state.profit);
      state.daysTraded += 1;
      state.dayPnls.push(counted);
      if (counted >= plan.payout.winningDay) state.winningDays += 1;

      const failed = events.some((e) => e.kind === "failed");
      if (failed) {
        failures += 1;
        const attempt = state.attempt + 1;
        // A failed funded account goes back to a new evaluation, as one would be bought
        next = () => fresh(plan, "evaluation", attempt);
      } else if (state.stage === "evaluation" && rules.target !== null && state.profit >= rules.target && state.daysTraded >= rules.minDays) {
        const share = bestShare(state.dayPnls);
        if (rules.consistency === null || (share !== null && share <= rules.consistency)) {
          events.push({ kind: "passed" });
          passedOn = index;
          const attempt = state.attempt;
          next = () => fresh(plan, "funded", attempt);
        }
      } else if (state.stage === "funded") {
        const max = payoutNow(plan, state);
        const amount = max === null ? null : cushioned(plan, state, max, policy?.cushion ?? 0);
        if (amount !== null) {
          const toTrader = Math.round(amount * plan.payout.split * 100) / 100;
          events.push({ kind: "payout", amount, toTrader });
          payouts.push({ day: index, date, amount, toTrader });
          state.profit -= amount;
          state.cycleStart = state.profit;
          state.payoutsTaken += 1;
          state.daysTraded = 0;
          state.winningDays = 0;
          state.dayPnls = [];
          const lock = rules.drawdown.lockAt;
          if (plan.payout.floorAfter === "lock" && lock !== null) state.floor = Math.max(state.floor, lock);
          if (plan.payout.count !== null && payouts.length >= plan.payout.count) {
            state.done = true;
            events.push({ kind: "done" });
          }
        }
      }
    }
    steps.push({
      day: index,
      date,
      attempt: state.attempt,
      stage: state.stage,
      traded,
      pnl: Math.round(counted * 100) / 100,
      r: traded && day ? day.r * share : 0,
      balance: Math.round((rules.start + state.profit) * 100) / 100,
      floor: Math.round((rules.start + state.floor) * 100) / 100,
      target: rules.target === null ? null : rules.start + rules.target,
      events,
      ...(share < 1 ? { braked: share } : {}),
    });
  });

  if (next) state = (next as () => State)();
  return {
    steps,
    stage: state.done ? "done" : state.stage,
    attempt: state.attempt,
    balance: Math.round((state.rules.start + state.profit) * 100) / 100,
    floor: Math.round((state.rules.start + state.floor) * 100) / 100,
    target: state.rules.target === null ? null : state.rules.start + state.rules.target,
    profit: Math.round(state.profit * 100) / 100,
    lots: lotsAt(state.rules, state.rules.scaleBy === "best" ? state.best : state.profit),
    dailyLimit: dailyLimit(state.rules, state.profit, state.best)?.amount ?? null,
    daysTraded: state.daysTraded,
    winningDays: state.winningDays,
    cycle: Math.round((state.profit - state.cycleStart) * 100) / 100,
    payoutsTaken: state.payoutsTaken,
    bestShare: bestShare(state.dayPnls),
    payouts,
    failures,
    passedOn,
  };
}
