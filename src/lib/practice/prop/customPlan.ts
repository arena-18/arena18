import type { PropPlan, Stage, Trail } from "./rules";

// A plan the trader types in, for a firm this app has not read (10 Dec 2026, asked for so the backtest works whatever
// firm they trade). It asks only what most futures prop plans are made of and builds a `PropPlan` the same engine runs
// (account.ts), so a run on it passes, fails and is paid as any built-in plan. What it cannot say (payout caps that
// change by payout number, a daily limit that grows with profit, lots that scale with the balance) is left out and
// named in the plan's notes. The numbers a new plan starts with are a common 50K plan's shape, not any firm's.

export interface CustomPlanInput {
  id: string;
  firm: string;
  /** What the trader calls the plan ("50K") */
  name: string;
  /** The account's size, its starting balance */
  size: number;
  /** Profit to pass the evaluation; null for an account funded straight away */
  target: number | null;
  /** The maximum loss: dollars under the high mark (or the start) */
  maxLoss: number;
  trail: Trail;
  /** Where the floor stops rising, as profit above the start (0 the starting balance); null: never */
  lockAt: number | null;
  /** A day's loss limit and what reaching it does; null without */
  dailyLoss: number | null;
  dailyBreach: "fail" | "stop";
  /** To pass, the best day at most this percent of the profit; null without */
  consistency: number | null;
  /** Days traded before the evaluation can pass */
  minDays: number;
  /** Minis allowed at once (micros 10 to a mini) */
  lots: number;
  /** Winning days before a payout, and the least a winning day makes */
  winningDays: number;
  winningDay: number;
  /** Profit above the start the balance must have before a payout */
  buffer: number;
  /** The least and the most one payout takes; no most when null */
  minPayout: number;
  maxPayout: number | null;
  /** For a payout, the best day at most this percent of the profit since the last; null without */
  payoutConsistency: number | null;
  /** The trader's percent of a payout */
  split: number;
  /** Commission and fees a round turn, for micros and for minis */
  feeMicro: number;
  feeMini: number;
  /** Put away: no longer offered for new runs, still read by the runs and accounts on it */
  hidden?: boolean;
}

const MICROS = ["MES", "MNQ", "MYM", "M2K", "MCL", "MGC"];
const MINIS = ["ES", "NQ", "YM", "RTY", "CL", "GC", "SI", "RB", "HO"];

export const CUSTOM_PREFIX = "custom-";

/** A new plan to fill in: the shape of a common 50K evaluation, every number the trader's to change */
export function blankCustomPlan(id: string): CustomPlanInput {
  return {
    id: `${CUSTOM_PREFIX}${id}`,
    firm: "",
    name: "50K",
    size: 50_000,
    target: 3_000,
    maxLoss: 2_000,
    trail: "eod",
    lockAt: 0,
    dailyLoss: null,
    dailyBreach: "stop",
    consistency: null,
    minDays: 1,
    lots: 5,
    winningDays: 5,
    winningDay: 150,
    buffer: 0,
    minPayout: 250,
    maxPayout: null,
    payoutConsistency: null,
    split: 90,
    feeMicro: 1.2,
    feeMini: 4,
  };
}

const whole = (value: number) => Number.isFinite(value) && value >= 0;

/** What is wrong with a plan as typed, in the trader's words; none when it can be run */
export function checkCustomPlan(input: CustomPlanInput): string[] {
  const problems: string[] = [];
  if (!input.firm.trim()) problems.push("Name the firm.");
  if (!(input.size > 0)) problems.push("The account size must be above $0.");
  if (input.target !== null && !(input.target > 0)) problems.push("The profit target must be above $0, or switch the evaluation off.");
  if (!(input.maxLoss > 0)) problems.push("The maximum loss must be above $0.");
  else if (input.maxLoss >= input.size) problems.push("The maximum loss must be smaller than the account.");
  if (input.lockAt !== null && !whole(input.lockAt)) problems.push("Where the floor locks cannot be under the starting balance.");
  if (input.dailyLoss !== null && !(input.dailyLoss > 0)) problems.push("The daily loss limit must be above $0, or switch it off.");
  if (input.consistency !== null && !(input.consistency > 0 && input.consistency <= 100)) problems.push("The consistency rule is a percent from 1 to 100.");
  if (input.payoutConsistency !== null && !(input.payoutConsistency > 0 && input.payoutConsistency <= 100)) problems.push("The payout consistency rule is a percent from 1 to 100.");
  if (!whole(input.minDays) || !whole(input.winningDays) || !whole(input.winningDay) || !whole(input.buffer)) problems.push("Days, winning days and the buffer cannot be negative.");
  if (!(input.lots >= 1)) problems.push("The contract limit must be at least 1 mini.");
  if (!(input.minPayout > 0)) problems.push("The smallest payout must be above $0.");
  if (input.maxPayout !== null && input.maxPayout < input.minPayout) problems.push("The largest payout cannot be under the smallest.");
  if (!(input.split > 0 && input.split <= 100)) problems.push("Your split is a percent from 1 to 100.");
  if (!whole(input.feeMicro) || !whole(input.feeMini)) problems.push("Fees cannot be negative.");
  return problems;
}

/** The plan the engine runs: the evaluation and the funded account on the same floor, limit and contracts */
export function buildCustomPlan(input: CustomPlanInput): PropPlan {
  const stage = (target: number | null): Stage => ({
    start: input.size,
    target,
    drawdown: { amount: input.maxLoss, trail: input.trail, lockAt: input.trail === "static" ? null : input.lockAt },
    dailyLoss: input.dailyLoss === null ? null : { amount: input.dailyLoss, breach: input.dailyBreach },
    consistency: target === null || input.consistency === null ? null : input.consistency / 100,
    minDays: target === null ? 0 : input.minDays,
    lots: [{ below: null, lots: input.lots }],
    scaleBy: "balance",
  });
  const commissions: Record<string, number> = {};
  for (const symbol of MICROS) commissions[symbol] = input.feeMicro;
  for (const symbol of MINIS) commissions[symbol] = input.feeMini;
  return {
    id: input.id,
    firm: input.firm.trim() || "Your firm",
    name: input.name.trim() || "Your plan",
    custom: true,
    checked: "",
    sources: [],
    evaluation: input.target === null ? null : stage(input.target),
    funded: stage(null),
    payout: {
      minDays: 0,
      winningDays: input.winningDays,
      winningDay: input.winningDay,
      minProfit: input.buffer,
      cycleProfit: null,
      share: 1,
      caps: input.maxPayout === null ? null : [input.maxPayout],
      keep: input.buffer,
      min: input.minPayout,
      consistency: input.payoutConsistency === null ? null : [input.payoutConsistency / 100],
      split: input.split / 100,
      floorAfter: "same",
      count: null,
    },
    commissions,
    notes: [
      "Your own plan: the rules are as you typed them, read from no firm's page.",
      "The funded account keeps the evaluation's maximum loss, daily limit and contracts, and a payout leaves the buffer in the account.",
      "Not modelled: contract limits that scale with profit, payout caps that change by payout number, a daily limit that grows, and any rule about news or hours.",
      "A growing run takes this firm to allow 5 funded accounts.",
    ],
  };
}
