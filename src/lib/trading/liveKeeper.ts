import type { Bar, Timeframe } from "../market/types";
import type { LiveOrder, LiveState } from "./live";
import { autoBreakEvenDue, type AutoBreakEven, type OpenTrade, type TradeSide } from "./manageTrade";
import { oversized, exitsOf } from "./exitFit";
import { trailByR, trailBySwing, type TrailRule } from "./scaling";

// What the server does for a real account's trade between the trader's clicks (2 Dec 2026, trade management stage 3):
// break-even moved by itself, the stop trailed, and once the trade is over any of its stop or target still working
// cancelled, so a leftover can never open a position the other way. Stops must never depend on a browser being open,
// so this runs on the server; it only ever takes risk off. Pure, so it is tested without a broker.

/** A real account's trade as the server keeps it, by account and market */
export interface KeptPlan {
  account: string;
  symbol: string;
  side: TradeSide;
  /** The stop it went in with, which 1R is measured to; null for a position this app did not place */
  firstStop: number | null;
  autoBe: AutoBreakEven | null;
  beDone: boolean;
  trail: TrailRule;
  /** The chart's timeframe when placed, for the swing trail */
  timeframe: Timeframe;
  /** Unix milliseconds */
  placedAt: number;
  /** The position has been seen open */
  seenOpen: boolean;
  /** Ids of the stop and target orders seen working against the open position: cancelled if left once it is flat */
  exits: string[];
  /** Adds to it still resting: cancelled with what is left once it is flat, as they were only ever meant for this trade */
  adds?: string[];
  /**
   * An add just sent: once the position has reached `qty` its stop joins the trade's one stop, and its target the one it
   * was sent at, as TopstepX puts both at distances from the fill, a tick or two from where the rest of the trade's are
   */
  join?: { qty: number; target: number | null } | null;
  /** Its stop was cut to the position once, so it is kept the position's size from then on, up as well as down */
  cut?: boolean;
  /** The best price since the position was seen open, for the 1R trail */
  best: number | null;
  /** The last thing the keeper could not do, for the trade bar */
  problem?: string | null;
}

/** How long a plan whose entry is not seen yet is kept: a market order's fill can take a read or two to show */
export const ENTRY_GRACE_MS = 30_000;

export type KeeperAction =
  | { kind: "stop"; orderId: string; level: number; why: "be" | "trail" | "join" }
  /** Stops or targets for more than the position holds, cut to it (exitFit.ts); only on a fresh read */
  | { kind: "fit" }
  /** Only after a fresh read has confirmed the account flat */
  | { kind: "cancel"; orderIds: string[] };

export interface KeeperStep {
  /** The plan as it stands now; null once the trade is over */
  plan: KeptPlan | null;
  actions: KeeperAction[];
  /** The account looks flat after the trade was open: read it fresh before cancelling anything */
  confirmFlat?: boolean;
  /** The stop or targets look larger than the position: read it fresh before cutting them */
  confirmFit?: boolean;
}

/** A target this many ticks or fewer from where an add was sent is that add's, put a little off by its fill */
const JOIN_TICKS = 12;

const sign = (side: TradeSide) => (side === "long" ? 1 : -1);
const exitSide = (side: TradeSide) => (side === "long" ? "sell" : "buy");

function guards(plan: KeptPlan, orders: readonly LiveOrder[]): { stop: LiveOrder | null; target: LiveOrder | null } {
  const exits = orders.filter((o) => !o.waiting && o.side === exitSide(plan.side) && o.price !== null);
  const d = sign(plan.side);
  // The stop nearest the price protects; of several targets, the nearest is the one that fills first
  const stops = exits.filter((o) => o.type === "stop").sort((a, b) => d * (b.price! - a.price!));
  const targets = exits.filter((o) => o.type === "limit").sort((a, b) => d * (a.price! - b.price!));
  return { stop: stops[0] ?? null, target: targets[0] ?? null };
}

/**
 * One look at a kept trade: what it holds now, and what to do. `fresh` is true when `state` was read from the broker
 * itself rather than a pushed picture; only then is a flat account trusted enough to cancel what is left.
 */
export function keeperStep(
  plan: KeptPlan,
  state: Pick<LiveState, "position" | "orders">,
  price: number | null,
  tick: number,
  now: number,
  bars: readonly Bar[] | null = null,
  fresh = false,
): KeeperStep {
  const position = state.position;
  const d = sign(plan.side);

  if (position && Math.sign(position.qty) !== d) {
    // The account went the other way, by some other hand: not this trade any more, and nothing of it is touched
    return { plan: null, actions: [] };
  }

  if (!position) {
    if (plan.seenOpen) {
      const left = state.orders.filter((o) => plan.exits.includes(o.id) || plan.adds?.includes(o.id)).map((o) => o.id);
      if (!fresh) return { plan, actions: [], confirmFlat: true };
      return { plan: null, actions: left.length ? [{ kind: "cancel", orderIds: left }] : [] };
    }
    // Not filled yet: kept while its entry rests, or for a moment after a market order
    const resting = state.orders.some((o) => !o.waiting && o.side !== exitSide(plan.side));
    const waiting = state.orders.some((o) => o.waiting);
    if (resting || waiting || now - plan.placedAt < ENTRY_GRACE_MS) return { plan, actions: [] };
    return { plan: null, actions: [] };
  }

  const { stop, target } = guards(plan, state.orders);
  const seen = state.orders.filter((o) => !o.waiting && o.side === exitSide(plan.side) && (o.type === "stop" || o.type === "limit")).map((o) => o.id);
  const exits = [...new Set([...plan.exits, ...seen])];
  const best = price === null ? plan.best : plan.best === null || d * (price - plan.best) > 0 ? price : plan.best;
  const next: KeptPlan = { ...plan, seenOpen: true, exits, best };
  const { stops, targets } = exitsOf(state.orders, position.qty);
  const covered = stops.reduce((n, o) => n + o.qty, 0);
  // Contracts came off (by hand, or the first of two targets) and the broker left the stop at its old size; or the stop
  // was cut and more came in after. Not while its own entry is still filling, whose stop is for all of it
  const entering = state.orders.some((o) => !o.waiting && o.side !== exitSide(plan.side) && !plan.adds?.includes(o.id));
  if (!entering && (oversized(state.orders, position.qty) || (plan.cut && covered > 0 && covered < Math.abs(position.qty)))) {
    return fresh ? { plan: { ...next, cut: true }, actions: [{ kind: "fit" }] } : { plan: next, actions: [], confirmFit: true };
  }

  // An add in: every stop on the trade's one stop, the tightest
  if (plan.join && Math.abs(position.qty) >= plan.join.qty && stop) {
    const at = plan.join.target;
    const stray = [
      ...stops.filter((o) => Math.abs(o.price - stop.price!) >= tick / 2).map((o) => ({ orderId: o.id, level: stop.price! })),
      ...(at === null ? [] : targets.filter((o) => Math.abs(o.price - at) >= tick / 2 && Math.abs(o.price - at) <= JOIN_TICKS * tick + 1e-9).map((o) => ({ orderId: o.id, level: at }))),
    ];
    if (stray.length) return { plan: next, actions: stray.map((s) => ({ kind: "stop", ...s, why: "join" })) };
    // Once its own stop is there to be seen on the trade's
    if (covered >= Math.abs(position.qty)) next.join = null;
  }
  if (price === null || !stop) return { plan: next, actions: [] };

  /** Every stop the trade has goes to a level together: one left behind would let part of it ride */
  const every = (to: number, why: "be" | "trail"): KeeperAction[] =>
    stops.filter((o) => d * (to - o.price) > 0).map((o) => ({ kind: "stop", orderId: o.id, level: to, why }));

  const trade: OpenTrade = {
    side: plan.side,
    qty: Math.abs(position.qty),
    avg: position.avgPrice,
    stop: stop.price,
    target: target?.price ?? null,
    firstStop: plan.firstStop,
  };
  const asPlan = { side: plan.side, firstStop: plan.firstStop ?? NaN, autoBe: plan.autoBe, beDone: plan.beDone, placedAt: plan.placedAt };
  // Auto break-even first; then the trail, which only ever tightens the stop
  const be = plan.firstStop === null ? null : autoBreakEvenDue(trade, asPlan, price, tick);
  if (be !== null) return { plan: next, actions: every(be, "be") };
  let level: number | null = null;
  if (plan.trail === "r" && best !== null) level = trailByR(trade, best, price, tick);
  if (plan.trail === "swing" && bars) level = trailBySwing(trade, bars, Math.floor(plan.placedAt / 1000), price, tick);
  return { plan: next, actions: level === null ? [] : every(level, "trail") };
}

/** Whether a kept trade needs the market's price: break-even still to come, or a trail */
export function wantsPrice(plan: KeptPlan): boolean {
  return (plan.autoBe !== null && !plan.beDone && plan.firstStop !== null) || plan.trail !== "off";
}

/** A plan sent again by a page: break-even once done stays done, and what the server has seen is kept */
export function mergePlan(kept: KeptPlan | undefined, sent: KeptPlan): KeptPlan {
  if (!kept || kept.side !== sent.side) return sent;
  return {
    ...sent,
    beDone: kept.beDone || sent.beDone,
    seenOpen: kept.seenOpen,
    exits: kept.exits,
    best: kept.best,
    ...(kept.adds ? { adds: kept.adds } : {}),
    ...(kept.join ? { join: kept.join } : {}),
    ...(kept.cut ? { cut: true } : {}),
    placedAt: kept.placedAt,
    problem: kept.problem ?? null,
  };
}

/**
 * Whether moving a position's stop from `from` to `to` adds risk: further from the price than it was. A stop moved
 * nearer, to break-even or past it takes risk off and is never asked about.
 */
export function widensStop(side: TradeSide, from: number | null, to: number): boolean {
  if (from === null) return false;
  return sign(side) * (from - to) > 0;
}
