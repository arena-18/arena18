import { roundToTick } from "../market/symbols";
import { targetAtR } from "./positionPlan";

// Managing one open trade: its stop to break-even or a tick past, its target to 1R or 2R, break-even moved by itself
// once price has gone so far, and a loss limit for the day. Pure, so it is tested without a broker.

export type TradeSide = "long" | "short";

/** Break-even moved by itself once price is `at` R the trade's way, `ticks` past the fill */
export interface AutoBreakEven {
  at: 0.5 | 1;
  ticks: 0 | 1 | 2;
}

export const AUTO_BE_CHOICES: (AutoBreakEven | null)[] = [null, { at: 0.5, ticks: 0 }, { at: 1, ticks: 0 }, { at: 1, ticks: 1 }];

/** "Off", "at 1R", "at 1R +1t" */
export function autoBeName(rule: AutoBreakEven | null): string {
  if (!rule) return "Off";
  return `at ${rule.at}R${rule.ticks ? ` +${rule.ticks}t` : ""}`;
}

/** What is remembered about a trade placed from the box, by market */
export interface TradePlan {
  side: TradeSide;
  /** The stop it was placed with: 1R is measured to it, however the stop moves after */
  firstStop: number;
  /** The target it was placed with, kept for the journal */
  firstTarget?: number;
  autoBe: AutoBreakEven | null;
  /** Break-even moved, by hand or by itself: auto break-even does not move it again */
  beDone: boolean;
  placedAt: number;
  /** How the stop trails (scaling.ts); off when absent */
  trail?: "off" | "r" | "swing";
}

/** An open position as trade management sees it */
export interface OpenTrade {
  side: TradeSide;
  qty: number;
  /** The average fill */
  avg: number;
  /** The working stop and target, null where there is none */
  stop: number | null;
  target: number | null;
  /** From the trade's plan; null for a position placed some other way, which has no R */
  firstStop: number | null;
}

const dir = (side: TradeSide) => (side === "long" ? 1 : -1);

/** Where the trade stands in R at `price`; null without a first stop */
export function rAt(trade: OpenTrade, price: number): number | null {
  if (trade.firstStop === null) return null;
  const risk = Math.abs(trade.avg - trade.firstStop);
  return risk > 0 ? (dir(trade.side) * (price - trade.avg)) / risk : null;
}

/** The break-even stop: the average fill, `ticks` past it the trade's way */
export function breakEvenStop(trade: OpenTrade, tick: number, ticks = 0): number {
  // An average of several fills can sit between ticks: rounded toward the trade, so break-even never risks a tick
  const at = trade.side === "long" ? Math.ceil(trade.avg / tick - 1e-9) * tick : Math.floor(trade.avg / tick + 1e-9) * tick;
  return roundToTick(at + dir(trade.side) * ticks * tick, tick);
}

/** Why the stop cannot go to `level` now, or null when it can */
export function stopBlock(trade: OpenTrade, level: number, price: number | null): string | null {
  if (price === null) return "No price yet";
  const d = dir(trade.side);
  if (d * (price - level) <= 0) return `Price is ${trade.side === "long" ? "below" : "above"} that level`;
  if (trade.stop !== null && d * (trade.stop - level) >= 0) return "The stop is already there or past it";
  return null;
}

/** The target at `r` times the first stop's distance from the fill; null without a first stop */
export function targetAt(trade: OpenTrade, r: number, tick: number): number | null {
  return trade.firstStop === null ? null : targetAtR(trade.avg, trade.firstStop, r, tick);
}

/** Why the target cannot go to `level` now, or null when it can */
export function targetBlock(trade: OpenTrade, level: number | null, price: number | null): string | null {
  if (level === null) return "This trade has no 1R: it was not placed from the box";
  if (price === null) return "No price yet";
  if (dir(trade.side) * (level - price) <= 0) return "Price is already past it";
  if (trade.target !== null && trade.target === level) return "The target is already there";
  return null;
}

/** The stop auto break-even moves to now, or null when it is not due */
export function autoBreakEvenDue(trade: OpenTrade, plan: TradePlan, price: number, tick: number): number | null {
  if (!plan.autoBe || plan.beDone || trade.stop === null) return null;
  const r = rAt(trade, price);
  if (r === null || r < plan.autoBe.at) return null;
  const level = breakEvenStop(trade, tick, plan.autoBe.ticks);
  return stopBlock(trade, level, price) === null ? level : null;
}

// ── The loss limit for the day ──

/** The paper account's balance as the trading day began (18:00 ET) */
export interface DayStart {
  day: number;
  balance: number;
}

/** The day's start, kept until the trading day changes, then the balance as the new day begins */
export function dayStartFor(stored: DayStart | null, day: number, balance: number): DayStart {
  return stored && stored.day === day ? stored : { day, balance };
}

export const DEFAULT_LOSS_LIMIT = 450;

/** Why no new trade may be placed today, or null: the day's closed result at or past the limit */
export function lossLimitBlock(today: number, limit: number): string | null {
  if (!(limit > 0) || today > -limit) return null;
  const down = Math.round(-today).toLocaleString("en-US");
  return `Done for today: down $${down}, at your $${limit.toLocaleString("en-US")} loss limit. New trades open at 18:00 ET.`;
}
