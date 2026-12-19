import type { OrderType, Side } from "../broker/types";

// Shapes shared by the server that sends real orders and the browser that asks
// it to. Nothing here talks to a broker.

/** "paper" is a simulated Risk-Sync test account on this app's server */
export type Venue = "topstepx" | "tradovate" | "paper";

/** A real broker account this app can trade, as the browser sees it. */
export interface LiveAccount {
  /** "topstepx:<id>", "tradovate:<session>:<id>" or "paper:<n>" */
  key: string;
  venue: Venue;
  name: string;
  /** Where it lives, e.g. "TopstepX" or "Tradovate demo" */
  platform: string;
  balance: number | null;
  canTrade: boolean;
  /** What it made since the 18:00 open, as the server read it (src/server/trading/dayStarts.ts); null unknown */
  today?: number | null;
}

export interface LiveOrder {
  id: string;
  side: Side;
  qty: number;
  type: "limit" | "stop" | "market" | "other";
  /** The limit price, or the trigger price of a stop */
  price: number | null;
  /**
   * A stop or target attached to an entry that has not filled yet. It shows
   * where the level will be but cannot be moved until the entry fills.
   */
  waiting: boolean;
}

export interface LiveState {
  /** Signed: positive long, negative short */
  position: { qty: number; avgPrice: number } | null;
  orders: LiveOrder[];
  /** The contract orders for this symbol go to, e.g. "MESZ6" */
  contract: string;
  /**
   * Read from ProjectX's pushed picture rather than asked for: current, but
   * an order and the position replacing it can arrive a moment apart, so
   * anything ending (a cancel, a close) is confirmed with a fresh read.
   */
  pushed?: boolean;
}

export interface LiveOrderRequest {
  account: string;
  symbol: string;
  side: Side;
  qty: number;
  type: OrderType;
  /** Required for limit and stop orders */
  price?: number;
  /**
   * The price the stop and target were drawn against: the entry price, or
   * the market price for a market order.
   */
  reference: number;
  stopPrice?: number;
  targetPrice?: number;
}

/** A fill in an account, for the chart's execution marks */
export interface LiveFill {
  id: string;
  side: Side;
  qty: number;
  price: number;
  /** Unix milliseconds */
  time: number;
}

/** How far back the chart asks for an account's fills */
export const FILL_HISTORY_DAYS = 7;

/** `unanswered`: the broker gave no answer in time, so the order may still have gone through (the Risk-Sync engine's time limit) */
export type LiveResult = { ok: true; orderId?: string } | { ok: false; error: string; unanswered?: boolean };

/** The one header every trading request from this app's pages carries. */
export const TRADE_HEADER = "x-sinktrades";

/** The most contracts one order may carry, whatever the sizing says. */
export const MAX_LIVE_QTY = 100;
