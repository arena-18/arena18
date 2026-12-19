import type { PracticeOrder } from "./simulate";

// Rewinding a replay past trades (3 Dec 2026, the trader chose free rewind): a trade taken after the moment gone back
// to is taken back, and so are a kept trade's stop and target moves, its trail, a part closed off it and its close made
// after it, so the replay plays on from there as if they had not happened yet.

const contracts = (o: PracticeOrder) => o.riskSync?.accounts[0]?.contracts ?? 0;

/** The trades as they stood at `at`: those taken at or before it, with only what was done to them by then */
export function rewindOrders(orders: readonly PracticeOrder[], at: number): PracticeOrder[] {
  // A part split off after `at` goes back into the trade it came from
  const back = new Map<string, number>();
  for (const o of orders) if (o.partOf && o.partOf.at > at) back.set(o.partOf.id, (back.get(o.partOf.id) ?? 0) + contracts(o));
  return orders.flatMap((o) => {
    if (o.at > at || (o.partOf && o.partOf.at > at)) return [];
    const next: PracticeOrder = { ...o };
    const moves = o.moves?.filter((m) => m.at <= at);
    if (o.moves) {
      if (moves?.length) next.moves = moves;
      else delete next.moves;
    }
    const trails = o.trails?.filter((t) => t.at <= at);
    if (o.trails) {
      if (trails?.length) next.trails = trails;
      else delete next.trails;
    }
    if (o.flattenedAt !== undefined && o.flattenedAt > at) delete next.flattenedAt;
    const given = back.get(o.id);
    if (given && next.riskSync) {
      next.riskSync = { ...next.riskSync, accounts: next.riskSync.accounts.map((a, i) => (i === 0 ? { ...a, contracts: a.contracts + given } : a)) };
    }
    return [next];
  });
}

/** How many trades going back to `at` would take back, and whether it would undo anything done to the others */
export function rewindCost(orders: readonly PracticeOrder[], at: number): { trades: number; changes: number } {
  let trades = 0;
  let changes = 0;
  for (const o of orders) {
    if (o.partOf && o.partOf.at > at) changes += o.at > at ? 0 : 1;
    else if (o.at > at) trades += 1;
    else
      changes +=
        (o.moves?.filter((m) => m.at > at).length ?? 0) + (o.trails?.filter((t) => t.at > at).length ?? 0) + (o.flattenedAt !== undefined && o.flattenedAt > at ? 1 : 0);
  }
  return { trades, changes };
}
