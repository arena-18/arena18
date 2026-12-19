import type { LiveOrder } from "./live";

// A real position's stops and targets held to its size (16 Dec 2026, scaling out on real accounts). A broker leaves the
// stop and target that came with an entry at the entry's size once part of it is closed, so a stop for 4 over a position
// of 2 would turn the account the other way when hit. Pure, so every case is tested without a broker.

export interface ExitChange {
  orderId: string;
  price: number;
  /** Its size from now on; 0 takes it down */
  qty: number;
}

export interface ExitFit {
  changes: ExitChange[];
  /** Contracts no stop covers, and where the trade's stop is: one more stop order is needed there */
  missing: { qty: number; price: number } | null;
}

type Exit = LiveOrder & { price: number };

/** The position's own exits: working stops and limits on the closing side */
export function exitsOf(orders: readonly LiveOrder[], qty: number): { stops: Exit[]; targets: Exit[] } {
  const side = qty > 0 ? "sell" : "buy";
  const mine = orders.filter((o): o is Exit => !o.waiting && o.side === side && o.price !== null && o.qty > 0);
  return { stops: mine.filter((o) => o.type === "stop"), targets: mine.filter((o) => o.type === "limit") };
}

/**
 * `excess` contracts taken off a set of orders: off the largest first, each kept at one contract or more while it can be,
 * since taking one of a pair down can take the other (the stop) with it. Of equal sizes the one nearest the price goes
 * first, the part a split target has already banked.
 */
function shrink(orders: readonly Exit[], excess: number, nearest: (a: Exit, b: Exit) => number): ExitChange[] {
  const left = [...orders].sort(nearest).map((o) => ({ o, qty: o.qty }));
  while (excess > 0) {
    let at = left.reduce((best, x, i) => (x.qty > left[best].qty ? i : best), 0);
    if (left[at].qty <= 1) at = left.findIndex((x) => x.qty === 1);
    if (at < 0) break;
    left[at].qty -= 1;
    excess -= 1;
  }
  return left.filter((x) => x.qty !== x.o.qty).map((x) => ({ orderId: x.o.id, price: x.o.price, qty: x.qty }));
}

const total = (orders: readonly Exit[]) => orders.reduce((n, o) => n + o.qty, 0);

/**
 * What has to change so the stops cover exactly the position and the targets no more than it. `stopAt` is where its stop
 * was, for when every stop has gone; a position that never had a stop is left without one.
 */
export function fitExits(orders: readonly LiveOrder[], qty: number, stopAt: number | null = null): ExitFit {
  const size = Math.abs(qty);
  const d = Math.sign(qty);
  const { stops, targets } = exitsOf(orders, qty);
  const changes = [
    ...shrink(stops, total(stops) - size, (a, b) => d * (b.price - a.price)),
    ...shrink(targets, total(targets) - size, (a, b) => d * (a.price - b.price)),
  ];
  const short = size - total(stops);
  // The tightest stop there is, else where it was
  const at = stops.length ? stops.map((o) => o.price).sort((a, b) => d * (b - a))[0] : stopAt;
  return { changes, missing: short > 0 && at !== null ? { qty: short, price: at } : null };
}

/** Whether a stop or the targets are for more than the position holds */
export const oversized = (orders: readonly LiveOrder[], qty: number): boolean => {
  const { stops, targets } = exitsOf(orders, qty);
  return total(stops) > Math.abs(qty) || total(targets) > Math.abs(qty);
};
