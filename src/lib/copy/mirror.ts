// Copy trading (5 Dec 2026, for the public edition: "traditional copy trading like Tradecopia", with full Risk-Sync a
// separate toggle). One leader account is watched on the server; every trade it takes, placed in this app or in the
// broker's own platform, is copied to the follower accounts, each at its own contract multiplier. These are the rules,
// kept pure so they can be tested; src/server/copy/ runs them.
//
// Two kinds of copying, each pass:
// - Orders. Each of the leader's resting limit and stop orders (its entries, and the stop and target a bracket attaches
//   once in) has a twin on each follower, sized so that when both fill the follower lands on its multiplied position.
//   A price moved on the leader is moved on the twin; a twin whose leader order is gone (filled or cancelled) is
//   cancelled.
// - The position. When the leader's position in a market changes from what was last copied, each follower is brought
//   to the leader's position times its multiplier with a market order, for what its own twins did not already fill.
//   This runs only after the cancels above are confirmed, so a twin filling late is never doubled.
//
// A follower is never brought into a trade the leader was already in when copying started. Its position is only set
// when the leader's changes, so a follower closed by hand stays closed until the leader's next change.

import type { Side } from "@/lib/broker/types";

export interface CopyOrder {
  id: string;
  side: Side;
  qty: number;
  type: "limit" | "stop" | "market" | "other";
  /** The limit price, or a stop's trigger */
  price: number | null;
}

/** One account in one market: its position (signed, long above 0) and working orders */
export interface CopyMarket {
  position: number;
  orders: CopyOrder[];
}

export interface Follower {
  key: string;
  /** Contracts for each of the leader's: 1 the same, 0.5 half, 2 double */
  ratio: number;
  /** The most contracts this account holds or orders in one market */
  max: number;
  on: boolean;
}

/** A follower's twin of a leader order */
export interface Link {
  symbol: string;
  leaderOrder: string;
  follower: string;
  order: string;
}

export type CopyAction =
  | { kind: "place"; follower: string; symbol: string; side: Side; qty: number; type: "limit" | "stop"; price: number; leaderOrder: string }
  | { kind: "modify"; follower: string; symbol: string; order: string; price: number; leaderOrder: string }
  | { kind: "cancel"; follower: string; symbol: string; order: string; leaderOrder: string; why: "gone" | "resize" }
  | { kind: "market"; follower: string; symbol: string; side: Side; qty: number; from: number; to: number };

export const MIN_RATIO = 0.1;
export const MAX_RATIO = 20;

/** The leader's contracts at a follower's multiplier: whole contracts, rounded, held to its max */
export function scaled(qty: number, ratio: number, max: number): number {
  const size = Math.round(Math.abs(qty) * ratio + 1e-9);
  return Math.min(Math.max(0, Math.floor(max)), size);
}

/** A signed position at a follower's multiplier */
export function scaledPosition(position: number, follower: Pick<Follower, "ratio" | "max">): number {
  return Math.sign(position) * scaled(position, follower.ratio, follower.max);
}

const signed = (side: Side, qty: number) => (side === "buy" ? qty : -qty);

/**
 * The contracts a follower's twin of a leader order holds: what takes the follower from where it is to the leader's
 * position after the order fills, at its multiplier, when that is the order's own way; else the order's own size at
 * the multiplier (an order that would turn the leader's position over). An exit is never more than the follower
 * holds, and nothing for a follower not in the trade.
 */
export function twinQty(order: Pick<CopyOrder, "side" | "qty">, leaderPosition: number, followerPosition: number, follower: Pick<Follower, "ratio" | "max">): number {
  const after = leaderPosition + signed(order.side, order.qty);
  const turns = Math.sign(after) !== 0 && Math.sign(leaderPosition) !== 0 && Math.sign(after) !== Math.sign(leaderPosition);
  const need = scaledPosition(after, follower) - followerPosition;
  const its = need !== 0 && Math.sign(need) === Math.sign(signed(order.side, 1));
  // An exit (a stop or target closing some or all of the leader's position) only for what the follower holds: copied
  // to a follower not in the trade it would open one
  const exit = !turns && leaderPosition !== 0 && Math.sign(signed(order.side, 1)) !== Math.sign(leaderPosition);
  if (exit) return its ? Math.min(Math.abs(need), Math.abs(followerPosition)) : 0;
  if (!turns && its) return Math.min(Math.abs(need), Math.floor(follower.max));
  return scaled(order.qty, follower.ratio, follower.max);
}

const copyable = (order: CopyOrder): order is CopyOrder & { type: "limit" | "stop"; price: number } =>
  (order.type === "limit" || order.type === "stop") && order.price !== null && order.qty > 0;

/**
 * The orders to send for one market: twins placed, moved, cancelled and replaced. `followers` holds each follower's
 * market as read now; `links` every twin known in this market.
 */
export function orderActions(symbol: string, leader: CopyMarket, followers: { follower: Follower; market: CopyMarket }[], links: Link[]): CopyAction[] {
  const actions: CopyAction[] = [];
  const working = new Map(leader.orders.filter(copyable).map((o) => [o.id, o]));
  for (const { follower, market } of followers) {
    if (!follower.on) continue;
    const own = new Map(market.orders.map((o) => [o.id, o]));
    const mine = links.filter((l) => l.symbol === symbol && l.follower === follower.key);
    // Twins whose leader order has gone: cancelled while still working
    for (const link of mine) {
      if (working.has(link.leaderOrder)) continue;
      if (own.has(link.order)) actions.push({ kind: "cancel", follower: follower.key, symbol, order: link.order, leaderOrder: link.leaderOrder, why: "gone" });
    }
    for (const order of working.values()) {
      const qty = twinQty(order, leader.position, market.position, follower);
      const link = mine.find((l) => l.leaderOrder === order.id);
      const twin = link ? own.get(link.order) : undefined;
      if (link && !twin) continue; // Its twin filled or was cancelled by hand: left as it is
      if (!twin) {
        if (qty > 0) actions.push({ kind: "place", follower: follower.key, symbol, side: order.side, qty, type: order.type, price: order.price, leaderOrder: order.id });
        continue;
      }
      if (twin.side !== order.side || twin.type !== order.type || twin.qty !== qty) {
        actions.push({ kind: "cancel", follower: follower.key, symbol, order: twin.id, leaderOrder: order.id, why: "resize" });
        if (qty > 0) actions.push({ kind: "place", follower: follower.key, symbol, side: order.side, qty, type: order.type, price: order.price, leaderOrder: order.id });
      } else if (twin.price !== order.price) {
        actions.push({ kind: "modify", follower: follower.key, symbol, order: twin.id, price: order.price, leaderOrder: order.id });
      }
    }
  }
  return actions;
}

/**
 * Market orders bringing each follower to the leader's position at its multiplier, only when the leader's position has
 * changed from `copied` (what was last copied). Run on followers' positions read after their twins' cancels went
 * through.
 */
export function positionActions(symbol: string, leaderPosition: number, copied: number, followers: { follower: Follower; position: number }[]): CopyAction[] {
  if (leaderPosition === copied) return [];
  const actions: CopyAction[] = [];
  for (const { follower, position } of followers) {
    if (!follower.on) continue;
    const move = scaledPosition(leaderPosition, follower) - position;
    if (move === 0) continue;
    actions.push({
      kind: "market",
      follower: follower.key,
      symbol,
      side: move > 0 ? "buy" : "sell",
      qty: Math.min(Math.abs(move), Math.floor(follower.max) * 2),
      from: position,
      to: position + move,
    });
  }
  return actions;
}

/** A multiplier as typed, held to what the copier allows */
export function ratioOf(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, Math.round(n * 100) / 100));
}
