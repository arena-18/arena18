import { targetAtR } from "../trading/positionPlan";
import { levelsAt, type ExitReason, type PracticeOrder } from "./simulate";

// Practice trades paid past their target (24 Oct 2026). Until then `simulate` paid a target reached in the minute a leg
// went in at the better of the target and that minute's open, though the open came before the fill: a buy limit filled
// in a minute that opened above its 1R target was paid the open (the trader's 1R win recorded as 2R). Such records are
// found here and made again from their order on the kept minutes, only where the replay agrees on all but the exit price.

interface Leg {
  slot: number;
  fill: number | null;
  exit: number | null;
  r: number | null;
}

interface Record {
  exitReason: ExitReason | null;
  exitTime: number | null;
  legs: Leg[];
}

/** A trade out at its target with a leg's exit past it: paid more than the target could give */
export function overpaid(order: PracticeOrder, trade: Record, tickSize: number): boolean {
  if (trade.exitReason !== "target") return false;
  const lead = trade.legs.find((l) => l.slot === 1);
  if (!lead || lead.fill === null) return false;
  const at = trade.exitTime ?? order.at;
  const moved = (order.moves ?? []).some((m) => m.target !== undefined && m.at <= at);
  // A target pinned at R stands at its place from leg 1's fill against the stop then, as simulate sets it
  const target = order.targetR && !moved ? targetAtR(lead.fill, levelsAt(order, order.at).stop, order.targetR, tickSize) : levelsAt(order, at).target;
  const way = order.side === "long" ? 1 : -1;
  return trade.legs.some((l) => l.exit !== null && (l.exit - target) * way > tickSize / 2);
}

/**
 * The record made again (`fresh`) taken in place of the old only where it agrees on everything but where the trade went
 * out: out at its target in the same minute, each leg filled at the same price. Null when it does not, so a session
 * played under rules changed since is left as it was
 */
export function rescored<T extends Record & { r: number; pnl?: number; uncertain: boolean }>(old: T, fresh: (Record & { r: number; pnl?: number; uncertain: boolean }) | null): T | null {
  if (!fresh || fresh.exitReason !== "target" || fresh.exitTime !== old.exitTime) return null;
  if (fresh.legs.length !== old.legs.length || fresh.legs.some((l, i) => l.slot !== old.legs[i].slot || l.fill !== old.legs[i].fill)) return null;
  return { ...old, r: fresh.r, ...(fresh.pnl !== undefined ? { pnl: fresh.pnl } : {}), uncertain: fresh.uncertain, legs: fresh.legs };
}
