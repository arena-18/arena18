import type { TradeReplay } from "../journal/replay";
import type { PracticeOutcome } from "../practice/simulate";

// A Risk-Sync idea's result as one plain trade (25 Oct 2026: seeing a stopped idea as every leg's dollars
// across every account added up hurts more than the decision did, "the psychology would work better to just show the
// −1R"): in at leg 1's fill, out where the idea ended (the deepest filled leg's exit, or the price now while it runs), in R
// against its stop as armed, as the share cards' "The idea, as one trade" (`asOneTrade`) and a prop run's Stats count it.
// A stopped 1:1 idea is −1R whatever its legs and accounts, a won one +1R.

/** The R of a move from `fill` to `out`, against `stop` */
export function oneTradeR(side: "long" | "short", fill: number, out: number, stop: number): number | null {
  const risk = Math.abs(fill - stop);
  if (!(risk > 0)) return null;
  return ((side === "long" ? 1 : -1) * (out - fill)) / risk;
}

/** A finished (or replayed) live idea as one trade; null before leg 1 filled */
export function replayIdeaR(trade: Pick<TradeReplay, "side" | "stop" | "legs">): number | null {
  const lead = trade.legs.find((l) => l.slot === 1 && l.filled);
  if (!lead || trade.stop === null) return null;
  const deepest = trade.legs.filter((l) => l.filled && l.exit !== null).sort((a, b) => b.slot - a.slot)[0];
  if (!deepest || deepest.exit === null) return null;
  return oneTradeR(trade.side, lead.entry, deepest.exit, trade.stop);
}

/** A practice trade as one trade: out at the deepest filled leg's exit, or the last price while a leg is open */
export function practiceIdeaR(
  outcome: { legs: readonly { slot: number; fill: number | null; exit: number | null }[]; price: PracticeOutcome["price"] | null },
  order: { side: "long" | "short"; stop: number },
): number | null {
  const lead = outcome.legs.find((l) => l.slot === 1);
  if (!lead || lead.fill === null) return null;
  const filled = outcome.legs.filter((l) => l.fill !== null).sort((a, b) => b.slot - a.slot);
  const open = filled.some((l) => l.exit === null);
  const out = open ? outcome.price : filled[0].exit;
  if (out === null) return null;
  return oneTradeR(order.side, lead.fill, out, order.stop);
}

/**
 * A leg's own R at the target, against its own stop (12 Dec 2026, a trader asked for it on the position tool): in equal
 * division leg 1 is stopped at leg 2's entry, so a 1R box on two legs is 2R for leg 1 and 3R for leg 2. Null with no
 * distance to its stop.
 */
export function legR(entry: number, stop: number, target: number | null): number | null {
  const risk = Math.abs(entry - stop);
  return risk > 0 && target !== null ? Math.abs(target - entry) / risk : null;
}

/**
 * " · 2R" for a label, or nothing when the leg has no R (no target, or no distance to its stop). To a tenth: legs sit on
 * ticks, so thirds of a 1R box come out 2.99R, 4.03R and 4.98R, which reads as noise beside 3R, 4R and 5R
 */
export function legRTag(entry: number, stop: number, target: number | null): string {
  const r = legR(entry, stop, target);
  return r === null ? "" : ` · ${Number(r.toFixed(1))}R`;
}
