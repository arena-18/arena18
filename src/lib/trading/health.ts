import { tradeDay } from "../market/time";
import { propPlan } from "../practice/prop/firms";
import type { PropPlan, Stage } from "../practice/prop/rules";
import type { LiveAccount } from "./live";

// The Health page (asked for 2 Oct 2026): how much each real account can
// still take, in full Risk-Sync losses, and what that says about the system.
// Every account risks about the same per trade, so "$640 above the floor"
// reads as "3 more full losses": one scale for every account, and the
// weakest one sets the limit for all.
//
// The floor is the firm's maximum loss level. This app does not see it, so it
// is worked out from the account's plan (prop/firms.ts) and its closed trades
// in the journal: end-of-day balances read back from today's balance, the
// highest of them less the plan's drawdown, stopping at its lock. That misses
// trades older than the journal holds, payouts taken (which can lock the
// floor), and intraday trailing (read here as end of day), so it is an
// estimate; the trader can type the figure the firm's dashboard shows, which
// always wins.

export interface HealthSetup {
  /** The firm plan (`PROP_PLANS`) */
  plan: string;
  stage: "evaluation" | "funded";
  /** The floor as the firm's dashboard shows it, typed in; null to estimate it */
  floor: number | null;
  /**
   * The balance the firm's dashboard says the account passes at (or reaches a payout at), typed in (15 Dec 2026): with a
   * consistency rule it sits above the plain target, by the account's best day, which this app cannot see. Never read
   * below the plan's own goal. Absent or null, the plan's goal
   */
  passAt?: number | null;
  /** The evaluation's consistency share where the account's differs from the plan's (Lucid's 50% add-on), 0-1 */
  consistency?: number | null;
}

/** The balance an account's goal sits at: the plan's own, or the firm's typed figure when that is higher */
export function goalBalance(plain: number, setup: Pick<HealthSetup, "passAt"> | null | undefined): number {
  const typed = setup?.passAt;
  return typeof typed === "number" && Number.isFinite(typed) && typed > plain ? typed : plain;
}

/** A closed trade in the account, from the journal */
export interface HealthTrade {
  /** Dollars, before fees */
  pnl: number;
  fees?: number;
  /** Unix milliseconds */
  exitTime: number;
}

export type HealthTone = "ok" | "low" | "critical" | "unknown";

export interface AccountHealth {
  key: string;
  name: string;
  platform: string;
  balance: number | null;
  plan: PropPlan | null;
  stage: "evaluation" | "funded";
  floor: number | null;
  floorFrom: "typed" | "estimated" | null;
  /** Balance above the floor */
  room: number | null;
  /** What one full loss costs this account: its Risk-Sync risk and the buffer */
  perLoss: number;
  /** Full losses it can take before the floor */
  lives: number | null;
  /** Where the bar ends: the target for an evaluation, the least balance for a payout when funded */
  goal: { at: number; label: string } | null;
  /** Today's closed P&L, net of fees where known */
  today: number;
  /** The plan's daily loss limit, and what is left of it today */
  dayLimit: number | null;
  dayLeft: number | null;
  /** Funded: winning days in the trades the journal holds, of those a payout needs */
  winningDays: { have: number; need: number } | null;
  tone: HealthTone;
  /** "Eval · $1,840 to pass" */
  line: string;
}

const whole = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;

/** Losses left at or under this are low, at or under 1 critical */
export const LOW_LIVES = 3;

/**
 * A first guess at an account's plan from its name: TopstepX Express accounts are funded, a "DLL" in the name has the
 * daily loss limit; a Lucid account named LFF is a LucidFlex funded one and LFE its evaluation (13 Oct 2026, from the
 * trader's account names; a guess the setup corrects)
 */
export function guessSetup(account: Pick<LiveAccount, "venue" | "name">): HealthSetup | null {
  if (account.venue === "tradovate") {
    if (/^LFF/i.test(account.name)) return { plan: "lucid-50k-flex", stage: "funded", floor: null };
    if (/^LFE/i.test(account.name)) return { plan: "lucid-50k-flex", stage: "evaluation", floor: null };
    // Tradeify's account names (19 Oct 2026): "FTDFYSLX…" a funded Select Flex, "TDFYG…" a Growth evaluation
    if (/^FTDFYSLX/i.test(account.name)) return { plan: "tradeify-50k-select-flex", stage: "funded", floor: null };
    if (/^TDFYG/i.test(account.name)) return { plan: "tradeify-50k-growth", stage: "evaluation", floor: null };
    return null;
  }
  if (account.venue !== "topstepx") return null;
  const dll = /DLL/i.test(account.name);
  return { plan: `topstep-50k-standard${dll ? "-dll" : ""}`, stage: /^EXPRESS/i.test(account.name) ? "funded" : "evaluation", floor: null };
}

/** The stage's floor from its end-of-day balances: the highest less the drawdown, stopping at the lock */
export function estimateFloor(stage: Stage, balance: number, trades: readonly HealthTrade[], now: number): number {
  const dd = stage.drawdown;
  if (dd.trail === "static") return stage.start - dd.amount;
  const today = tradeDay(now / 1000);
  const byDay = new Map<number, number>();
  for (const t of trades) {
    const day = tradeDay(t.exitTime / 1000);
    byDay.set(day, (byDay.get(day) ?? 0) + t.pnl - (t.fees ?? 0));
  }
  // Each finished day's closing balance: today's less everything made since
  let after = byDay.get(today) ?? 0;
  let high = stage.start;
  for (const day of [...byDay.keys()].filter((d) => d < today).sort((a, b) => b - a)) {
    high = Math.max(high, balance - after);
    after += byDay.get(day)!;
  }
  // The day before the earliest trade the journal holds closed here too
  high = Math.max(high, balance - after);
  const lock = dd.lockAt === null ? Infinity : stage.start + dd.lockAt;
  return Math.min(lock, high - dd.amount);
}

function dayLimitOf(stage: Stage, balance: number): number | null {
  const rule = stage.dailyLoss;
  if (!rule) return null;
  const raised = rule.raised && rule.raised.amount !== undefined && balance - stage.start >= rule.raised.profit ? rule.raised.amount : null;
  return Math.max(rule.amount, raised ?? 0);
}

export function accountHealth(input: {
  account: LiveAccount;
  setup: HealthSetup | null;
  trades: readonly HealthTrade[];
  perLoss: number;
  now: number;
}): AccountHealth {
  const { account, setup, trades, perLoss, now } = input;
  const plan = setup ? propPlan(setup.plan) : null;
  const stageName = setup?.stage ?? "evaluation";
  const stage = plan ? (stageName === "evaluation" ? plan.evaluation ?? plan.funded : plan.funded) : null;
  const balance = account.balance;
  const today = tradeDay(now / 1000);
  const todayNet = Math.round(trades.filter((t) => tradeDay(t.exitTime / 1000) === today).reduce((sum, t) => sum + t.pnl - (t.fees ?? 0), 0) * 100) / 100;
  const base = { key: account.key, name: account.name, platform: account.platform, balance, plan, stage: stageName, perLoss, today: todayNet };
  if (!plan || !stage || balance === null) {
    return {
      ...base,
      floor: null,
      floorFrom: null,
      room: null,
      lives: null,
      goal: null,
      dayLimit: null,
      dayLeft: null,
      winningDays: null,
      tone: "unknown",
      line: balance === null ? "No balance read" : "Pick its plan to see its runway",
    };
  }
  const typed = setup?.floor ?? null;
  const floor = typed ?? estimateFloor(stage, balance, trades, now);
  const room = Math.round((balance - floor) * 100) / 100;
  const lives = room <= 0 ? 0 : Math.floor(room / Math.max(1, perLoss));
  const dayLimit = dayLimitOf(stage, balance);
  const dayLeft = dayLimit === null ? null : Math.max(0, dayLimit + Math.min(0, todayNet));
  const funded = stage === plan.funded;
  const payout = plan.payout;
  const goal = funded
    ? { at: goalBalance(stage.start + Math.max(payout.minProfit, payout.keep + payout.min), setup), label: "a payout" }
    : stage.target !== null
      ? { at: goalBalance(stage.start + stage.target, setup), label: "pass" }
      : null;
  let winningDays: AccountHealth["winningDays"] = null;
  if (funded && payout.winningDays > 0) {
    const byDay = new Map<number, number>();
    for (const t of trades) byDay.set(tradeDay(t.exitTime / 1000), (byDay.get(tradeDay(t.exitTime / 1000)) ?? 0) + t.pnl - (t.fees ?? 0));
    winningDays = { have: [...byDay.values()].filter((v) => v >= payout.winningDay).length, need: payout.winningDays };
  }
  const tone: HealthTone = lives <= 1 ? "critical" : lives <= LOW_LIVES || (dayLeft !== null && dayLeft < perLoss) ? "low" : "ok";
  const stageLabel = funded ? "Funded" : "Eval";
  const toGoal = goal ? goal.at - balance : null;
  const progress =
    room <= 0
      ? "at or below its floor"
      : toGoal === null
        ? `${whole(room)} above the floor`
        : toGoal <= 0
          ? funded
            ? winningDays && winningDays.have < winningDays.need
              ? `${winningDays.have} of ${winningDays.need} winning days for a payout`
              : "payout ready"
            : "target reached"
          : `${whole(toGoal)} to ${goal!.label}`;
  return {
    ...base,
    floor,
    floorFrom: typed !== null ? "typed" : "estimated",
    room,
    lives,
    goal,
    dayLimit,
    dayLeft,
    winningDays,
    tone,
    line: `${stageLabel} · ${progress}`,
  };
}

export interface SystemHealth {
  tone: HealthTone;
  /** One sentence for the top of the page */
  headline: string;
  detail: string;
  /** The fewest full losses any Risk-Sync account can take, and which */
  runway: number | null;
  weakest: { name: string; leg: number | null } | null;
  /** Today's closed P&L across the Risk-Sync accounts */
  today: number;
  /** The most of a daily loss limit used today, 0-1 */
  limitUsed: number | null;
}

/** The system as a whole, from its accounts by leg (1-3), or null outside Risk-Sync */
export function systemHealth(accounts: readonly { health: AccountHealth; leg: number | null }[]): SystemHealth {
  const inSync = accounts.filter((a) => a.leg !== null);
  const known = inSync.filter((a) => a.health.lives !== null);
  const weakest = [...known].sort((a, b) => a.health.lives! - b.health.lives! || (a.leg ?? 9) - (b.leg ?? 9))[0] ?? null;
  const runway = weakest ? weakest.health.lives : null;
  const today = Math.round(inSync.reduce((sum, a) => sum + a.health.today, 0) * 100) / 100;
  const used = inSync.flatMap((a) => (a.health.dayLimit ? [Math.max(0, -a.health.today) / a.health.dayLimit] : []));
  const limitUsed = used.length ? Math.max(...used) : null;
  // Its leg is named only when the accounts are on more than one (every account on leg 1 has none to tell apart)
  const weakLeg = weakest && new Set(inSync.map((a) => a.leg)).size > 1 ? weakest.leg : null;
  const name = weakest ? `${weakLeg ? `L${weakLeg} · ` : ""}${weakest.health.name}` : "";
  const unknown = inSync.length - known.length;
  const losses = (n: number) => `${n} full loss${n === 1 ? "" : "es"}`;
  let tone: HealthTone;
  let headline: string;
  let detail: string;
  if (!inSync.length) {
    [tone, headline, detail] = ["unknown", "No Risk-Sync accounts", "Set up your legs on the chart's Risk-Sync tab to see the system's health."];
  } else if (runway === null) {
    [tone, headline, detail] = ["unknown", "Pick each account's plan", "Each account's plan gives its floor, and so how many losses it can take."];
  } else if (runway <= 1) {
    [tone, headline, detail] = ["critical", "At risk", `${name} can take ${runway === 0 ? "no more losses" : losses(1)} before its floor: a trade now could end it.`];
  } else if (runway <= LOW_LIVES) {
    [tone, headline, detail] = ["low", "Steady, one weak link", `The system can take ${losses(runway)} before an account fails: ${name} is the limit.`];
  } else {
    [tone, headline, detail] = ["ok", "Healthy", `Every account can take ${losses(runway)} or more before its floor.`];
  }
  if (unknown > 0 && runway !== null) detail += ` ${unknown} account${unknown === 1 ? " has" : "s have"} no plan picked, so ${unknown === 1 ? "it is" : "they are"} not counted.`;
  return { tone, headline, detail, runway, weakest: weakest ? { name: weakest.health.name, leg: weakLeg } : null, today, limitUsed };
}

/** The menu's Health dot, and why it is on */
export interface HealthDot {
  level: "danger" | "warn";
  why: string;
}

/**
 * The menu's dot is for what needs the trader now (5 Oct 2026; a low runway
 * lit it amber before, which read as an order problem with every account
 * flat): red for a position with no stop or an account at its last loss,
 * amber for an order with nothing behind it. A thin runway is the Health
 * page's to say, not the dot's.
 */
export function healthDot(system: Pick<SystemHealth, "tone" | "detail">, orders: { check: number; danger: number }): HealthDot | null {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (orders.danger > 0) return { level: "danger", why: `${plural(orders.danger, "position has", "positions have")} no stop` };
  if (system.tone === "critical") return { level: "danger", why: system.detail };
  if (orders.check > 0) return { level: "warn", why: `${plural(orders.check, "order has", "orders have")} nothing behind it and could open a position with no stop` };
  return null;
}
