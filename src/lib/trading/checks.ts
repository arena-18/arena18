import type { Bracket, Side } from "../broker/types";
import { roundToTick } from "../market/symbols";

// Order checks shared by the paper account and the server that sends real
// orders, so both refuse the same mistakes with the same words.

/**
 * Why an exact stop or target sits on the wrong side of the price it
 * protects, if it does. `reference` is the entry price, or the market price
 * for an entry that fills at market.
 */
export function bracketProblem(side: Side, reference: number, bracket: Bracket | undefined, what: string): string | null {
  if (!bracket) return null;
  const long = side === "buy";
  const { stopPrice, targetPrice } = bracket;
  if (stopPrice !== undefined) {
    if (!Number.isFinite(stopPrice) || stopPrice <= 0) return "Enter a stop price";
    if (long ? stopPrice >= reference : stopPrice <= reference) {
      return `The stop must be ${long ? "below" : "above"} ${what}`;
    }
  }
  if (targetPrice !== undefined) {
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) return "Enter a target price";
    if (long ? targetPrice <= reference : targetPrice >= reference) {
      return `The target must be ${long ? "above" : "below"} ${what}`;
    }
  }
  return null;
}

/** Exact bracket prices snapped to the tick, leaving tick distances alone. */
export function snapBracket(bracket: Bracket | undefined, tickSize: number): Bracket | undefined {
  if (!bracket) return undefined;
  const snapped: Bracket = { ...bracket };
  if (bracket.stopPrice !== undefined) snapped.stopPrice = roundToTick(bracket.stopPrice, tickSize);
  if (bracket.targetPrice !== undefined) snapped.targetPrice = roundToTick(bracket.targetPrice, tickSize);
  return snapped;
}

