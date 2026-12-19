import type { SymbolInfo } from "../market/symbols";
import { pointValue, sizeWithMinis, type Side } from "./sizing";

// Where leg 1's contracts change as its stop moves (29 Oct 2026: a stop lowered a little to get under a wick
// paid less at 1.5R). An account takes whole contracts within its risk and buffer, so a stop moved out past a step drops a
// contract and the trade risks less than planned: the same R, fewer dollars. While the stop is dragged the box says the
// contracts and catches the furthest stop that keeps them; the arm card says when the trade risks well under the plan.

export interface StopStep {
  /** The furthest stop from the entry that still takes `contracts` */
  price: number;
  /** In `symbol` */
  contracts: number;
  /** The contract it goes in as: the market's, or its mini */
  symbol: string;
  /** Dollars risked at this stop */
  risk: number;
}

export interface StepInput {
  market: SymbolInfo;
  /** The market's mini, when the group takes minis where they fit */
  mini: SymbolInfo | null;
  side: Side;
  entry: number;
  /** The stop leg 1 is sized against now */
  stop: number;
  /** The account's risk and the group's buffer */
  risk: number;
  buffer: number;
  /** Its contract cap in the market's own contracts, or null */
  cap: number | null;
}

/** How far out the steps are looked for: twice the stop's distance, at least this many ticks past it, at most this many */
const MIN_REACH_TICKS = 40;
const MAX_TICKS = 4000;

/** Each count's furthest stop, nearest the entry first, from a tick away to about twice the stop's distance */
export function stopSteps(input: StepInput): StopStep[] {
  const { market, mini, side, entry, stop, risk, buffer, cap } = input;
  const tick = market.tickSize;
  const pv = pointValue(market);
  const sign = side === "long" ? -1 : 1;
  const now = Math.round(Math.abs(entry - stop) / tick);
  if (!(now > 0) || !(risk > 0)) return [];
  const ratio = mini ? Math.round(pointValue(mini) / pv) : 1;
  const sized = (ticks: number) => {
    const s = sizeWithMinis(ticks * tick * pv, risk, buffer, cap, mini ? { symbol: mini.symbol, ratio } : null);
    return { ...s, units: s.contracts * (s.mini ? ratio : 1) };
  };
  const last = Math.min(Math.max(now * 2, now + MIN_REACH_TICKS), MAX_TICKS);
  const steps: StopStep[] = [];
  let here = sized(1);
  for (let ticks = 1; ticks <= last; ticks += 1) {
    const next = sized(ticks + 1);
    if (here.units > 0 && next.units < here.units) {
      steps.push({
        price: entry + sign * ticks * tick,
        contracts: here.contracts,
        symbol: here.mini ?? market.symbol,
        risk: Math.round(here.units * ticks * tick * pv * 100) / 100,
      });
    }
    here = next;
  }
  return steps;
}

/** The furthest stop that still takes what this one takes: the first step at or past it, or null past the steps */
export function stepHolding(steps: readonly StopStep[], entry: number, stop: number): StopStep | null {
  const far = Math.abs(entry - stop) - 1e-9;
  return steps.find((step) => Math.abs(entry - step.price) >= far) ?? null;
}

/** The nearest stop tighter than this one that takes more contracts, or null when none does within the steps */
export function stepTighter(steps: readonly StopStep[], entry: number, stop: number): StopStep | null {
  const far = Math.abs(entry - stop) - 1e-9;
  let best: StopStep | null = null;
  for (const step of steps) if (Math.abs(entry - step.price) < far) best = step;
  return best;
}

/** A trade risks well under the plan below this share of the account's risk */
export const UNDER_PLAN = 0.9;
