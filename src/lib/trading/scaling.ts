import type { Bar } from "../market/types";
import { pnlForMove, roundToTick, type SymbolInfo } from "../market/symbols";
import { stopBlock, targetAt, type OpenTrade, type TradeSide } from "./manageTrade";

// Adding to a trade and scaling out of it (2 Dec 2026, trade management stage 2): an add sized so the whole trade
// stays within the risk a trade, closing half, a split target that banks half at 1R and leaves a runner, and a stop
// that trails by R or behind the swings. Pure, so the Trade page and tests read the same.

const dir = (side: TradeSide) => (side === "long" ? 1 : -1);
const MAX_CONTRACTS = 100;
const whole = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export interface AddSize {
  /** Contracts the add can take; 0 when it cannot */
  qty: number;
  /** What the contracts already held lose at the stop (none once the stop is past their average) */
  heldRisk: number;
  /** What the add loses at the stop */
  addRisk: number;
  totalRisk: number;
  block: string | null;
}

/**
 * How many contracts an add at `entry` takes, so the whole trade, held and added, loses no more than `budget` at
 * `stop`, the one stop the trade keeps. A stop already past the held contracts' average risks nothing of them, but
 * the profit locked in is not spent on the add.
 */
export function addSize(info: SymbolInfo, trade: Pick<OpenTrade, "side" | "qty" | "avg">, entry: number, stop: number, budget: number): AddSize {
  const perContract = -pnlForMove(info, trade.side, entry, stop, 1);
  const heldRisk = Math.max(0, -pnlForMove(info, trade.side, trade.avg, stop, trade.qty));
  const none = (block: string): AddSize => ({ qty: 0, heldRisk, addRisk: 0, totalRisk: heldRisk, block });
  if (perContract <= 0) return none(`The stop must be ${trade.side === "long" ? "below" : "above"} the add's entry`);
  const room = budget - heldRisk;
  const qty = Math.min(MAX_CONTRACTS - trade.qty, Math.floor(room / perContract + 1e-9));
  if (qty < 1) {
    return none(
      heldRisk >= budget
        ? `The trade already risks ${whole(heldRisk)} of your ${whole(budget)}: tighten its stop to make room`
        : `One more contract risks ${whole(perContract)}, more than the ${whole(room)} left of your ${whole(budget)}`,
    );
  }
  const addRisk = Math.round(perContract * qty * 100) / 100;
  return { qty, heldRisk, addRisk, totalRisk: Math.round((heldRisk + addRisk) * 100) / 100, block: null };
}

/** Contracts "Close half" takes off: half, rounded down; null for one contract, which Flatten closes */
export function closeHalfQty(qty: number): number | null {
  return qty < 2 ? null : Math.floor(qty / 2);
}

export interface SplitTarget {
  /** Half (rounded up) at 1R */
  first: { qty: number; price: number };
  /** The rest: at the trade's target where it is past 1R, else 2R */
  runner: { qty: number; price: number };
}

/** Half the position banked at 1R and the rest left to run, or why not */
export function splitTarget(trade: OpenTrade, price: number | null, tick: number): SplitTarget | { block: string } {
  if (trade.qty < 2) return { block: "One contract cannot be split" };
  const oneR = targetAt(trade, 1, tick);
  if (oneR === null) return { block: "This trade has no 1R: it was not placed from the box" };
  if (price === null) return { block: "No price yet" };
  const d = dir(trade.side);
  if (d * (oneR - price) <= 0) return { block: "Price is already past 1R" };
  const far = trade.target !== null && d * (trade.target - oneR) > 0 ? trade.target : targetAt(trade, 2, tick)!;
  const first = Math.ceil(trade.qty / 2);
  return { first: { qty: first, price: oneR }, runner: { qty: trade.qty - first, price: far } };
}

export type TrailRule = "off" | "r" | "swing";

export const TRAIL_CHOICES: { rule: TrailRule; name: string; hint: string }[] = [
  { rule: "off", name: "Off", hint: "The stop stays where you put it" },
  { rule: "r", name: "1R behind", hint: "From +1R, the stop follows the best price 1R behind it" },
  { rule: "swing", name: "Swings", hint: "The stop moves under each new swing low (over each swing high for a short) on the chart's timeframe" },
];

/** A trailed stop is only moved when it gains at least this many ticks, so it is not resent on every tick */
export const TRAIL_STEP_TICKS = 2;

/** Rounded to the tick on the side that keeps it behind the price */
const behind = (side: TradeSide, level: number, tick: number) =>
  roundToTick(side === "long" ? Math.floor(level / tick + 1e-9) * tick : Math.ceil(level / tick - 1e-9) * tick, tick);

/** Whether `level` tightens the stop by a step, and can go there now */
function tightens(trade: OpenTrade, level: number, price: number, tick: number): boolean {
  if (trade.stop === null) return false;
  return dir(trade.side) * (level - trade.stop) >= TRAIL_STEP_TICKS * tick - 1e-9 && stopBlock(trade, level, price) === null;
}

/**
 * The stop trailing 1R behind `best`, the best price since the trade went in, once that has reached +1R (where the
 * stop comes to break-even). Null when it does not move now.
 */
export function trailByR(trade: OpenTrade, best: number, price: number, tick: number): number | null {
  if (trade.firstStop === null) return null;
  const risk = Math.abs(trade.avg - trade.firstStop);
  const d = dir(trade.side);
  if (risk <= 0 || d * (best - trade.avg) < risk - 1e-9) return null;
  const level = behind(trade.side, best - d * risk, tick);
  return tightens(trade, level, price, tick) ? level : null;
}

/** Bars either side a swing low (or high) is lower (higher) than */
export const SWING_STRENGTH = 2;

/**
 * The stop a tick under the newest swing low (over the newest swing high, short) of the closed bars since `since`
 * (unix seconds, the trade's entry), where that tightens it. A swing needs SWING_STRENGTH bars either side, so it is
 * known that many bars after it. Null when it does not move now.
 */
export function trailBySwing(trade: OpenTrade, bars: readonly Bar[], since: number, price: number, tick: number): number | null {
  const s = SWING_STRENGTH;
  const long = trade.side === "long";
  const value = (b: Bar) => (long ? b.low : b.high);
  const beyond = (a: number, b: number) => (long ? a < b : a > b);
  let first = bars.findIndex((b) => b.time >= since);
  if (first < 0) return null;
  first = Math.max(first, s);
  for (let i = bars.length - 1 - s; i >= first; i--) {
    const v = value(bars[i]);
    let swing = true;
    for (let k = 1; k <= s && swing; k++) {
      // Strictly past the bars before, at least as far as the bars after: of equal lows, the first is the swing
      if (!beyond(v, value(bars[i - k])) || beyond(value(bars[i + k]), v)) swing = false;
    }
    if (!swing) continue;
    const level = behind(trade.side, v - dir(trade.side) * tick, tick);
    return tightens(trade, level, price, tick) ? level : null;
  }
  return null;
}
