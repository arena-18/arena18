import type { OrderType, Side } from "../broker/types";
import { pnlForMove, roundToTick, type SymbolInfo } from "../market/symbols";

export type PlanSide = "long" | "short";
export type PlanHandle = "entry" | "stop" | "target";

/** A long or short position drawn on the chart, like TradingView's position tools. */
export interface PositionPlan {
  side: PlanSide;
  entry: number;
  stop: number;
  target: number;
}

export interface PlanStats {
  stopTicks: number;
  targetTicks: number;
  /** Dollars lost per contract if the stop is hit (positive) */
  riskPerContract: number;
  /** Dollars made per contract if the target is hit */
  rewardPerContract: number;
  risk: number;
  reward: number;
  /** Reward divided by risk, to two decimals */
  rr: number;
  /** Why the plan cannot be traded as drawn, if it cannot */
  problem: string | null;
}

const direction = (side: PlanSide) => (side === "long" ? 1 : -1);

/** A fresh plan at `entry`, with the stop `stopTicks` away and the target twice as far. */
export function newPlan(info: SymbolInfo, side: PlanSide, entry: number, stopTicks: number): PositionPlan {
  const tick = info.tickSize;
  const away = direction(side) * Math.max(1, Math.round(stopTicks)) * tick;
  const at = roundToTick(entry, tick);
  return {
    side,
    entry: at,
    stop: roundToTick(at - away, tick),
    target: roundToTick(at + 2 * away, tick),
  };
}

/**
 * Moves one level to `price`. The stop and target stay at least one tick on
 * their own side of the entry, and the entry stays between them.
 */
export function moveHandle(
  info: SymbolInfo,
  plan: PositionPlan,
  handle: PlanHandle,
  price: number,
): PositionPlan {
  const tick = info.tickSize;
  const at = roundToTick(price, tick);
  // Worked out as if long; mirroring prices through zero turns a short into one
  const flip = (value: number) => value * direction(plan.side);
  // Adding a tick of 0.1 or 0.01 leaves float dust, so results are re-rounded
  const snap = (value: number) => roundToTick(flip(value), tick);
  if (handle === "stop") {
    return { ...plan, stop: snap(Math.min(flip(at), flip(plan.entry) - tick)) };
  }
  if (handle === "target") {
    return { ...plan, target: snap(Math.max(flip(at), flip(plan.entry) + tick)) };
  }
  const low = flip(plan.stop) + tick;
  const high = flip(plan.target) - tick;
  if (low > high) return plan;
  return { ...plan, entry: snap(Math.min(high, Math.max(low, flip(at)))) };
}

/** Moves the whole plan up or down, keeping its shape. */
export function shiftPlan(info: SymbolInfo, plan: PositionPlan, delta: number): PositionPlan {
  const tick = info.tickSize;
  const by = roundToTick(delta, tick);
  return {
    ...plan,
    entry: roundToTick(plan.entry + by, tick),
    stop: roundToTick(plan.stop + by, tick),
    target: roundToTick(plan.target + by, tick),
  };
}

export function planStats(info: SymbolInfo, plan: PositionPlan, qty: number): PlanStats {
  const riskPerContract = -pnlForMove(info, plan.side, plan.entry, plan.stop, 1);
  const rewardPerContract = pnlForMove(info, plan.side, plan.entry, plan.target, 1);
  let problem: string | null = null;
  if (riskPerContract <= 0) {
    problem = plan.side === "long" ? "The stop must be below the entry." : "The stop must be above the entry.";
  } else if (rewardPerContract <= 0) {
    problem =
      plan.side === "long" ? "The target must be above the entry." : "The target must be below the entry.";
  } else if (qty < 1) {
    problem = "The risk is too small for one contract at this stop.";
  }
  const size = Math.max(0, qty);
  return {
    stopTicks: Math.round(Math.abs(plan.entry - plan.stop) / info.tickSize),
    targetTicks: Math.round(Math.abs(plan.target - plan.entry) / info.tickSize),
    riskPerContract,
    rewardPerContract,
    risk: Math.round(riskPerContract * size * 100) / 100,
    reward: Math.round(rewardPerContract * size * 100) / 100,
    rr: riskPerContract > 0 ? Math.round((rewardPerContract / riskPerContract) * 100) / 100 : 0,
    problem,
  };
}

/** Whole contracts that keep the loss at the stop within `riskDollars`. */
export function sizeForRisk(info: SymbolInfo, plan: PositionPlan, riskDollars: number): number {
  const perContract = -pnlForMove(info, plan.side, plan.entry, plan.stop, 1);
  if (!(perContract > 0) || !(riskDollars > 0)) return 0;
  // The small allowance stops 200 / 50 coming out as 3.9999999
  return Math.floor(riskDollars / perContract + 1e-9);
}

/**
 * The resting order that enters at the plan's price: a limit when the price
 * has to come back to it, a stop when it has to break through it.
 */
export function restingEntry(plan: PositionPlan, market: number): { side: Side; type: Exclude<OrderType, "market"> } {
  if (plan.side === "long") return { side: "buy", type: plan.entry <= market ? "limit" : "stop" };
  return { side: "sell", type: plan.entry >= market ? "limit" : "stop" };
}

/**
 * The target at `r` times the stop's distance from the entry, on the tick (12 Oct 2026: 1R is the usual target and could
 * not be found on a Risk-Sync box whose market entry moved with every tick)
 */
export function targetAtR(entry: number, stop: number, r: number, tick: number): number {
  return roundToTick(entry + r * (entry - stop), tick);
}

/** Pixels within which a dragged target catches 1R (or the R new boxes start at, or the one it is pinned at) */
export const R_CATCH_PX = 8;

/**
 * The R a box's target can be pinned at (28 Oct 2026: targets past 1R, after a study of payout structures
 * paid most at 1.5R of the full stop, 4.5R of leg 2's entry as the stop): quarter steps from 0.25R to 10R, as the arm
 * route takes up to 10
 */
export const clampTargetR = (r: number): number => Math.min(10, Math.max(0.25, Math.round(r * 4) / 4));
/** The R chips the boxes' target pickers offer; any other is typed */
export const TARGET_R_CHOICES = [1, 1.5, 2, 3] as const;
/** "1.5R" */
export const rName = (r: number): string => `${Number(r.toFixed(2))}R`;

/** The Rs a dragged target catches: 1R, the R new boxes start at and the box's own pin */
export const catchRs = (startR: number, pinned?: number): number[] => [...new Set([1, startR, ...(pinned ? [pinned] : [])])].sort((a, b) => a - b);

/**
 * A box whose target is pinned at R times its stop distance (`targetR`; 12 Oct 2026, 1R being the usual target): the target
 * worked out from the entry as it is now, which for a box taken at market follows the price until it is armed
 */
export function pinnedTarget<T extends { stop: number; target: number; targetR?: number }>(box: T, entryNow: number, tick: number): T {
  return box.targetR ? { ...box, target: targetAtR(entryNow, box.stop, box.targetR, tick) } : box;
}
