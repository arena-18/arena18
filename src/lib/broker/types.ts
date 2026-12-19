export type Side = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop";
export type OrderRole = "entry" | "stop-loss" | "take-profit";

export interface Bracket {
  /** Distance from the entry fill, in ticks. Omit a leg to leave it off. */
  stopTicks?: number;
  targetTicks?: number;
  /** Exact prices, as drawn with the position tool. Used instead of the tick distances. */
  stopPrice?: number;
  targetPrice?: number;
}

export interface OrderRequest {
  symbol: string;
  side: Side;
  qty: number;
  type: OrderType;
  /** Required for limit and stop orders */
  price?: number;
  bracket?: Bracket;
  /**
   * How a real account's server keeps the trade (break-even by itself, the trail, its leftovers cleared once flat);
   * the paper account keeps its own in the page
   */
  plan?: PlanToKeep;
  /** An add to the position held: how many contracts it has now, so a real account's server keeps the two as one trade */
  addTo?: number;
}

/** A trade's plan as sent to the server with a real account's order */
export interface PlanToKeep {
  side: "long" | "short";
  firstStop: number | null;
  autoBe: { at: 0.5 | 1; ticks: 0 | 1 | 2 } | null;
  beDone?: boolean;
  trail: "off" | "r" | "swing";
  timeframe: string;
}

/** A real account's trade as its server keeps it: the page reads its plan from here, never a copy of its own */
export interface ManagedPlan extends PlanToKeep {
  beDone: boolean;
  placedAt: number;
  problem: string | null;
}

export interface Order {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  type: OrderType;
  price?: number;
  role: OrderRole;
  status: "working" | "filled" | "cancelled";
  createdAt: number;
  bracket?: Bracket;
  /** Orders in the same group cancel each other when one fills */
  ocoGroup?: string;
  /** A real account's stop or target that goes live once its entry fills; it cannot be moved yet */
  waiting?: boolean;
}

export interface Fill {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  /** Unix milliseconds */
  time: number;
}

export interface Position {
  symbol: string;
  /** Signed: positive is long, negative is short */
  qty: number;
  avgPrice: number;
  openedAt: number;
  /** Contracts and notional traded into and out of this trade, for average prices */
  entryQty: number;
  entryValue: number;
  exitQty: number;
  exitValue: number;
  /** Dollars already banked by partial exits of this trade */
  realized: number;
  /** Every fill since the position opened */
  fills: Fill[];
}

/** A finished round trip: flat, into a position, and back to flat. */
export interface ClosedTrade {
  symbol: string;
  side: "long" | "short";
  qty: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  fills: Fill[];
}

export interface BrokerState {
  accountName: string;
  startingBalance: number;
  realizedPnl: number;
  positions: Record<string, Position>;
  orders: Order[];
  /** Most recent fills, newest last */
  fills: Fill[];
  lastPrices: Record<string, number>;
  /** Why the account could not be read or the last action failed, for a real account */
  problem?: string | null;
  /** A real account's trades as the server keeps them, by market, with what it could not do */
  managed?: Record<string, ManagedPlan>;
}

export type OrderResult = { ok: true; orderId: string } | { ok: false; error: string };
export type ChangeResult = { ok: true } | { ok: false; error: string };

/** What dragging an order's line on the chart changes */
export interface OrderChange {
  /** The order's own price (a limit, a stop, or a resting entry) */
  price?: number;
  /** The stop or target a resting entry will attach once it fills */
  stopPrice?: number;
  targetPrice?: number;
}

/**
 * The chart and order ticket only talk to this interface. The paper broker
 * implements it today; a Tradovate connection implements it later.
 */
export interface Broker {
  readonly id: string;
  readonly label: string;
  readonly mode: "paper" | "demo" | "live";
  getState(): BrokerState;
  subscribe(listener: () => void): () => void;
  onTradeClosed(listener: (trade: ClosedTrade) => void): () => void;
  placeOrder(request: OrderRequest): Promise<OrderResult>;
  cancelOrder(orderId: string): Promise<void>;
  /** Moves a working order, or the stop or target waiting on a resting entry */
  modifyOrder(orderId: string, change: OrderChange): Promise<ChangeResult>;
  /** Adds a stop loss and/or take profit to the open position */
  addProtection(symbol: string, levels: { stopPrice?: number; targetPrice?: number; qty?: number }): Promise<ChangeResult>;
  /**
   * Takes contracts off the position at market, its stop and targets cut to what is left. Left out where closing them is
   * enough (the paper broker cuts them itself)
   */
  reduce?(symbol: string, qty: number): Promise<ChangeResult>;
  /** The position's target replaced by two; left out where the two can be placed one by one (the paper broker) */
  splitTarget?(symbol: string, first: { qty: number; price: number }, runner: { qty: number; price: number }): Promise<ChangeResult>;
  /** Cancels working orders for the symbol and closes its position at market */
  flatten(symbol: string): Promise<ChangeResult>;
  /** Cancels the symbol's working orders and leaves any position open */
  cancelAll(symbol: string): Promise<ChangeResult>;
  /** Cancels every working order and closes every position in the account, whatever the symbol */
  flattenAll(): Promise<ChangeResult>;
  /**
   * Keeps the symbol's price and account details up to date while it is on
   * screen. Several charts can watch several symbols; a broker that stops
   * watching when none shows a symbol returns the way to say so.
   */
  watch?(symbol: string): (() => void) | void;
}
