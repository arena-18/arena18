import type { LegStatus } from "../risksync/types";
import type { LiveAccount, LiveOrder } from "./live";

// The orders board (asked for 2 Oct 2026, after a trader on X lost an account
// to a stop order she had forgotten was working: it opened a position while
// she was away, with nothing to stop it). Every real account's positions and
// working orders, each read as one of:
//   ok      part of a trade: a Risk-Sync entry, an entry with its stop
//           waiting, a position's stop or target, a stop waiting for its entry
//   check   nothing behind it: an order that would open a position with no
//           stop if it filled, or stops/targets bigger than the position
//   danger  a position with no stop, or one covering only part of it
//   kept    the trader said this one is meant (an order placed outside the app)
// It only reads and says; cancelling or flattening is the trader's click.

/** One market an account holds a position or orders in */
export interface BoardMarket {
  symbol: string;
  /** The contract, e.g. MNQZ6 */
  contract: string;
  /** Signed: long above 0 */
  position: { qty: number; avgPrice: number } | null;
  orders: LiveOrder[];
}

/** A running Risk-Sync leg, to name its orders and positions */
export interface BoardLeg {
  ideaId: string;
  account: string;
  symbol: string;
  slot: number;
  status: LegStatus;
  /** The entry order's id */
  orderId: string | null;
}

export interface BoardAccount {
  account: LiveAccount;
  markets: BoardMarket[];
  error: string | null;
}

/** What /api/trade/board returns */
export interface BoardReply {
  at: number;
  /** LIVE_TRADING is on, so cancelling and flattening can be sent */
  enabled: boolean;
  tradovateSignedIn: boolean;
  accounts: BoardAccount[];
  legs: BoardLeg[];
}

export type Tone = "ok" | "check" | "danger" | "kept";

export interface ReadOrder {
  order: LiveOrder;
  tone: Tone;
  /** "Sell stop 2 @ 21,450.25" */
  what: string;
  why: string;
  /** A waiting stop or target goes with its entry: cancel the entry instead */
  canCancel: boolean;
  /** For keeping one placed outside the app */
  keepKey: string;
}

export interface ReadMarket {
  symbol: string;
  contract: string;
  position: { qty: number; avgPrice: number; tone: Tone; why: string; leg: number | null } | null;
  orders: ReadOrder[];
}

/** Prices as written on the board */
export const boardPrice = (price: number | null) => (price === null ? "market" : price.toLocaleString("en-US", { maximumFractionDigits: 6 }));

const TYPE_NAMES: Record<LiveOrder["type"], string> = { limit: "limit", stop: "stop", market: "market", other: "order" };

/** "Sell stop 2 @ 21,450.25" */
export function orderWhat(order: LiveOrder): string {
  const side = order.side === "buy" ? "Buy" : "Sell";
  return `${side} ${TYPE_NAMES[order.type]} ${order.qty}${order.type === "market" ? "" : ` @ ${boardPrice(order.price)}`}`;
}

/** The key a kept order is remembered by */
export const keepKeyOf = (account: string, orderId: string) => `${account}|${orderId}`;

/** Which way price has to go for an order to fill */
function reaching(order: LiveOrder): string {
  const up = order.type === "stop" ? order.side === "buy" : order.side === "sell";
  return up ? "rises to" : "falls to";
}

/** Stops count as stops whatever the broker calls them (TopstepX's stop-limits read as "other") */
const isStop = (o: LiveOrder) => o.type === "stop" || o.type === "other";

export function readMarket(account: string, market: BoardMarket, legs: readonly BoardLeg[], kept: ReadonlySet<string>): ReadMarket {
  const pos = market.position?.qty ?? 0;
  const held = Math.abs(pos);
  const out = pos > 0 ? "sell" : pos < 0 ? "buy" : null;
  const protecting = market.orders.filter((o) => !o.waiting && o.side === out);
  const stopQty = protecting.filter(isStop).reduce((sum, o) => sum + o.qty, 0);
  const targetQty = protecting.filter((o) => o.type === "limit").reduce((sum, o) => sum + o.qty, 0);
  const otherWay = out === "sell" ? "short" : "long";
  const mine = legs.filter((l) => l.account === account && l.symbol === market.symbol);

  const orders = market.orders.map((order): ReadOrder => {
    const base = { order, what: orderWhat(order), keepKey: keepKeyOf(account, order.id), canCancel: true };
    if (order.waiting) {
      return { ...base, canCancel: false, tone: "ok", why: `${isStop(order) ? "Stop" : "Target"} waiting for its entry to fill` };
    }
    const leg = mine.find((l) => l.orderId === order.id && l.status === "resting");
    if (leg) return { ...base, tone: "ok", why: `Risk-Sync L${leg.slot} entry, waiting to fill` };
    if (kept.has(base.keepKey)) return { ...base, tone: "kept", why: "You marked this one as meant" };
    if (order.side === out) {
      if (order.type === "market") return { ...base, tone: "ok", why: "Closing your position" };
      const stop = isStop(order);
      const total = stop ? stopQty : targetQty;
      if (total > held) {
        return {
          ...base,
          tone: "check",
          why: `Your ${stop ? "stops" : "targets"} add up to ${total}, more than the ${held} you hold: if ${total === order.qty ? "it fills" : "they all fill"}, the extra ${total - held} opens a ${otherWay} position with no stop.`,
        };
      }
      return { ...base, tone: "ok", why: stop ? "Stop protecting your position" : "Target for your position" };
    }
    // An entry, or adding to the position
    const direction = order.side === "buy" ? "long" : "short";
    const stopWaiting = market.orders.some((o) => o.waiting && o.side !== order.side && isStop(o));
    if (stopWaiting) return { ...base, tone: "ok", why: "Entry, with its stop waiting" };
    if (pos !== 0) {
      return { ...base, tone: "check", why: `If price ${reaching(order)} ${boardPrice(order.price)}, it adds ${order.qty} to your ${direction} position, more than its stop covers.` };
    }
    return {
      ...base,
      tone: "check",
      why:
        order.type === "market"
          ? `A market order with no trade behind it: it opens a ${direction} position of ${order.qty} with no stop.`
          : `No trade behind it. If price ${reaching(order)} ${boardPrice(order.price)}, it opens a ${direction} position of ${order.qty} with no stop.`,
    };
  });

  let position: ReadMarket["position"] = null;
  if (market.position && pos !== 0) {
    const leg = mine.find((l) => l.status === "filled")?.slot ?? null;
    const stops = protecting.filter(isStop);
    const target = protecting.find((o) => o.type === "limit");
    const read =
      stopQty === 0
        ? { tone: "danger" as const, why: "No stop: nothing limits the loss on this position." }
        : stopQty < held
          ? { tone: "danger" as const, why: `The stop covers ${stopQty} of the ${held} you hold.` }
          : { tone: "ok" as const, why: `Stop at ${boardPrice(stops[0].price)}${target ? `, target at ${boardPrice(target.price)}` : ""}` };
    position = { qty: pos, avgPrice: market.position.avgPrice, leg, ...read };
  }
  return { symbol: market.symbol, contract: market.contract, position, orders };
}

/** How many things need a look: orders with nothing behind them, and positions without a full stop */
export function boardProblems(reply: BoardReply | null, kept: ReadonlySet<string>): { check: number; danger: number } {
  let check = 0;
  let danger = 0;
  for (const { account, markets } of reply?.accounts ?? []) {
    for (const market of markets) {
      const read = readMarket(account.key, market, reply!.legs, kept);
      if (read.position?.tone === "danger") danger += 1;
      check += read.orders.filter((o) => o.tone === "check").length;
    }
  }
  return { check, danger };
}

/**
 * The end-of-day check (16 Oct 2026): all clear only when every account the app can
 * see is flat with no working order, kept ones included, and every account could be seen. Worst first: a position
 * with no stop, an order with nothing behind it, anything working at all, accounts not seen, then clear.
 */
export interface BoardStatus {
  state: "danger" | "check" | "working" | "unseen" | "clear";
  positions: number;
  orders: number;
  danger: number;
  check: number;
  /** Accounts read and flat with nothing working */
  flat: number;
  /** Accounts that could not be read */
  failed: number;
  /** Lucid and Tradeify cannot be seen while Tradovate is signed out */
  tradovateOut: boolean;
}

export function boardStatus(accounts: readonly { read: readonly ReadMarket[]; error: string | null }[], tradovateSignedIn: boolean): BoardStatus {
  const all = accounts.flatMap((a) => a.read);
  const positions = all.filter((m) => m.position).length;
  // A stop or target waiting on its entry is part of that order, not one more
  const orders = all.reduce((sum, m) => sum + m.orders.filter((o) => !o.order.waiting).length, 0);
  const danger = all.filter((m) => m.position?.tone === "danger").length;
  const check = all.reduce((sum, m) => sum + m.orders.filter((o) => o.tone === "check").length, 0);
  const failed = accounts.filter((a) => a.error).length;
  const flat = accounts.filter((a) => !a.error && a.read.every((m) => !m.position && m.orders.length === 0)).length;
  const tradovateOut = !tradovateSignedIn;
  const state = danger ? "danger" : check ? "check" : positions || orders ? "working" : failed || tradovateOut ? "unseen" : "clear";
  return { state, positions, orders, danger, check, flat, failed, tradovateOut };
}
