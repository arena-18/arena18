import { getSymbol, pnlForMove, roundToTick } from "../market/symbols";
import { bracketProblem, snapBracket } from "../trading/checks";
import type { MarketDataFeed, Unsubscribe } from "../market/types";
import type {
  Bracket,
  Broker,
  BrokerState,
  ChangeResult,
  ClosedTrade,
  Fill,
  Order,
  OrderChange,
  OrderRequest,
  OrderResult,
  Position,
  Side,
} from "./types";

/** A new price alone is passed on at most this often (fills at once) */
const QUOTE_NOTIFY_MS = 150;

const STORAGE_KEY = "sinktrades.paper.v1";
const STARTING_BALANCE = 50_000;
const MAX_QTY = 100;
const MAX_FILLS_KEPT = 500;
const FIRST_QUOTE_TIMEOUT_MS = 3000;

/**
 * Said when no trade came in FIRST_QUOTE_TIMEOUT_MS. It read "No price available for this symbol yet" until 2 Dec 2026,
 * when a dropped price feed left a chart showing its last candle and that message under an order: the chart's last
 * price is from history, and the paper account fills only at a live one
 */
export function noLivePrice(symbol: string): string {
  return `No live price for ${symbol} in the last few seconds. The price feed may be reconnecting or the market shut: try again in a moment.`;
}

export const EMPTY_BROKER_STATE: BrokerState = {
  accountName: "Paper account",
  startingBalance: STARTING_BALANCE,
  realizedPnl: 0,
  positions: {},
  orders: [],
  fills: [],
  lastPrices: {},
};

interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Fills orders against the market data feed with pretend money. It only
 * evaluates orders while the app is open, which is fine for practice but is
 * exactly why live stops and risk limits have to live at the broker or on a
 * server rather than in the browser.
 */
export class PaperBroker implements Broker {
  readonly id = "paper";
  readonly label = "Paper account";
  readonly mode = "paper" as const;

  private state: BrokerState = EMPTY_BROKER_STATE;
  private listeners = new Set<() => void>();
  private tradeListeners = new Set<(trade: ClosedTrade) => void>();
  private quoteSubs = new Map<string, Unsubscribe>();
  private sequence = 0;

  constructor(
    private readonly feed: MarketDataFeed,
    private readonly storage?: KeyValueStore,
  ) {
    this.load();
    for (const symbol of this.activeSymbols()) this.watch(symbol);
  }

  getState(): BrokerState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onTradeClosed(listener: (trade: ClosedTrade) => void): () => void {
    this.tradeListeners.add(listener);
    return () => this.tradeListeners.delete(listener);
  }

  async placeOrder(request: OrderRequest): Promise<OrderResult> {
    let info;
    try {
      info = getSymbol(request.symbol);
    } catch {
      return { ok: false, error: `Unknown symbol ${request.symbol}` };
    }
    if (!Number.isInteger(request.qty) || request.qty < 1 || request.qty > MAX_QTY) {
      return { ok: false, error: `Quantity must be a whole number from 1 to ${MAX_QTY}` };
    }
    for (const ticks of [request.bracket?.stopTicks, request.bracket?.targetTicks]) {
      if (ticks !== undefined && (!Number.isInteger(ticks) || ticks < 1)) {
        return { ok: false, error: "Stop and target distances must be whole ticks of 1 or more" };
      }
    }

    const market = await this.currentPrice(request.symbol);
    if (market === null) return { ok: false, error: noLivePrice(request.symbol) };

    let price: number | undefined;
    if (request.type !== "market") {
      if (request.price === undefined || !Number.isFinite(request.price) || request.price <= 0) {
        return { ok: false, error: "Enter a price for this order" };
      }
      price = roundToTick(request.price, info.tickSize);
      if (request.type === "stop") {
        if (request.side === "buy" && price <= market) {
          return { ok: false, error: "A buy stop must be above the current price" };
        }
        if (request.side === "sell" && price >= market) {
          return { ok: false, error: "A sell stop must be below the current price" };
        }
      }
    }

    const bracket = snapBracket(request.bracket, info.tickSize);
    const problem = bracketProblem(
      request.side,
      price ?? market,
      bracket,
      price === undefined ? "the current price" : "the entry",
    );
    if (problem) return { ok: false, error: problem };

    const order: Order = {
      id: this.nextId("ord"),
      symbol: request.symbol,
      side: request.side,
      qty: request.qty,
      type: request.type,
      price,
      role: "entry",
      status: "working",
      createdAt: Date.now(),
      bracket,
    };
    this.update({ orders: [...this.state.orders, order] });

    if (order.type === "market") this.fill(order, market);
    else this.evaluate(order.symbol, market);
    this.commit();
    return { ok: true, orderId: order.id };
  }

  async cancelOrder(orderId: string): Promise<void> {
    this.update({
      orders: this.state.orders.map((order) =>
        order.id === orderId && order.status === "working"
          ? { ...order, status: "cancelled" as const }
          : order,
      ),
    });
    this.commit();
  }

  async modifyOrder(orderId: string, change: OrderChange): Promise<ChangeResult> {
    const symbol = this.state.orders.find((o) => o.id === orderId)?.symbol;
    const market = symbol ? await this.currentPrice(symbol) : null;
    // Looked up again after waiting for a price: it may have filled meanwhile
    const order = this.state.orders.find((o) => o.id === orderId && o.status === "working");
    if (!order) return { ok: false, error: "That order is no longer working." };
    if (market === null) return { ok: false, error: noLivePrice(order.symbol) };
    const info = getSymbol(order.symbol);
    const next: Order = { ...order };

    if (change.price !== undefined) {
      if (order.price === undefined) return { ok: false, error: "A market order has no price to move." };
      const price = roundToTick(change.price, info.tickSize);
      if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "Enter a price for this order" };
      const buy = order.side === "buy";
      if (order.role !== "entry") {
        // A protective order dragged past the market would close the trade at once
        const long = !buy;
        const name = order.role === "stop-loss" ? "stop loss" : "take profit";
        const below = order.role === "stop-loss" ? long : !long;
        if (below ? price >= market : price <= market) {
          return {
            ok: false,
            error: `The ${name} on a ${long ? "long" : "short"} must stay ${below ? "below" : "above"} the current price. Use Flatten to close now.`,
          };
        }
      } else if (order.type === "stop" && (buy ? price <= market : price >= market)) {
        return { ok: false, error: `A ${buy ? "buy stop must be above" : "sell stop must be below"} the current price` };
      }
      next.price = price;
    }

    if (change.stopPrice !== undefined || change.targetPrice !== undefined) {
      if (order.role !== "entry" || !order.bracket) {
        return { ok: false, error: "Only a resting entry has a stop and target waiting to attach." };
      }
      const bracket: Bracket = { ...order.bracket };
      // A dragged level becomes an exact price in place of its tick distance
      if (change.stopPrice !== undefined) {
        bracket.stopPrice = change.stopPrice;
        delete bracket.stopTicks;
      }
      if (change.targetPrice !== undefined) {
        bracket.targetPrice = change.targetPrice;
        delete bracket.targetTicks;
      }
      next.bracket = snapBracket(bracket, info.tickSize);
    }

    if (next.role === "entry" && next.price !== undefined) {
      const problem = bracketProblem(next.side, next.price, next.bracket, "the entry");
      if (problem) return { ok: false, error: problem };
    }

    this.update({ orders: this.state.orders.map((o) => (o.id === orderId ? next : o)) });
    this.evaluate(order.symbol, market);
    this.commit();
    return { ok: true };
  }

  async addProtection(
    symbol: string,
    levels: { stopPrice?: number; targetPrice?: number; qty?: number },
  ): Promise<ChangeResult> {
    if (levels.stopPrice === undefined && levels.targetPrice === undefined) {
      return { ok: false, error: "Choose a stop or a target to add." };
    }
    const market = await this.currentPrice(symbol);
    const position = this.state.positions[symbol];
    if (!position) return { ok: false, error: "There is no open position to protect." };
    if (market === null) return { ok: false, error: noLivePrice(symbol) };
    const info = getSymbol(symbol);
    const long = position.qty > 0;
    const guards = this.state.orders.filter(
      (o) => o.symbol === symbol && o.status === "working" && o.role !== "entry",
    );
    const held = Math.abs(position.qty);
    const qty = levels.qty ?? held;
    if (!Number.isInteger(qty) || qty < 1) return { ok: false, error: "Contracts must be a whole number of 1 or more." };
    // Stops and targets each cover the position at most: a part of it may have one of its own (a split target)
    const covered = (role: Order["role"]) => guards.filter((o) => o.role === role).reduce((sum, o) => sum + o.qty, 0);
    if (levels.stopPrice !== undefined && covered("stop-loss") + qty > held) {
      return { ok: false, error: "This position already has a stop loss. Drag it on the chart to move it." };
    }
    if (levels.targetPrice !== undefined && covered("take-profit") + qty > held) {
      return { ok: false, error: "This position already has a take profit. Drag it on the chart to move it." };
    }
    const bracket = snapBracket(levels, info.tickSize);
    const problem = bracketProblem(long ? "buy" : "sell", market, bracket, "the current price");
    if (problem) return { ok: false, error: problem };

    // Joins the position's existing stop or target, so whichever fills cancels the other
    const ocoGroup = guards.find((o) => o.ocoGroup)?.ocoGroup ?? this.nextId("oco");
    const base = {
      symbol,
      side: (long ? "sell" : "buy") as Side,
      qty,
      status: "working" as const,
      createdAt: Date.now(),
      ocoGroup,
    };
    const added: Order[] = [];
    if (bracket?.stopPrice !== undefined) {
      added.push({ ...base, id: this.nextId("ord"), type: "stop", role: "stop-loss", price: bracket.stopPrice });
    }
    if (bracket?.targetPrice !== undefined) {
      added.push({ ...base, id: this.nextId("ord"), type: "limit", role: "take-profit", price: bracket.targetPrice });
    }
    this.update({ orders: fitProtection([...this.state.orders, ...added], symbol, position.qty) });
    this.commit();
    return { ok: true };
  }

  async flatten(symbol: string): Promise<ChangeResult> {
    this.update({
      orders: this.state.orders.map((order) =>
        order.symbol === symbol && order.status === "working"
          ? { ...order, status: "cancelled" as const }
          : order,
      ),
    });
    const position = this.state.positions[symbol];
    if (position) {
      const market = await this.currentPrice(symbol);
      if (market !== null) {
        const order: Order = {
          id: this.nextId("ord"),
          symbol,
          side: position.qty > 0 ? "sell" : "buy",
          qty: Math.abs(position.qty),
          type: "market",
          role: "entry",
          status: "working",
          createdAt: Date.now(),
        };
        this.update({ orders: [...this.state.orders, order] });
        this.fill(order, market);
      }
    }
    this.commit();
    return { ok: true };
  }

  async cancelAll(symbol: string): Promise<ChangeResult> {
    this.update({
      orders: this.state.orders.map((order) =>
        order.symbol === symbol && order.status === "working" ? { ...order, status: "cancelled" as const } : order,
      ),
    });
    this.commit();
    return { ok: true };
  }

  async flattenAll(): Promise<ChangeResult> {
    const symbols = new Set([
      ...Object.keys(this.state.positions),
      ...this.state.orders.filter((o) => o.status === "working").map((o) => o.symbol),
    ]);
    for (const symbol of symbols) await this.flatten(symbol);
    return { ok: true };
  }

  /** Wipes the paper account back to its starting balance. */
  reset(): void {
    for (const unsubscribe of this.quoteSubs.values()) unsubscribe();
    this.quoteSubs.clear();
    this.state = { ...EMPTY_BROKER_STATE, lastPrices: this.state.lastPrices };
    this.commit();
  }

  /** Keeps a live price for the symbol so the ticket can show it. */
  watch(symbol: string): void {
    if (this.quoteSubs.has(symbol)) return;
    const unsubscribe = this.feed.subscribeQuote(symbol, (quote) => {
      this.state = {
        ...this.state,
        lastPrices: { ...this.state.lastPrices, [symbol]: quote.price },
      };
      const before = this.state;
      this.evaluate(symbol, quote.price);
      // A fill is told at once; a price alone at most every QUOTE_NOTIFY_MS (13 Oct 2026: every trade re-rendered the
      // page, and the 09:30 burst froze it)
      if (this.state.orders !== before.orders) {
        this.save();
        this.notify();
      } else this.notifySoon();
    });
    this.quoteSubs.set(symbol, unsubscribe);
  }

  private async currentPrice(symbol: string): Promise<number | null> {
    this.watch(symbol);
    const known = this.state.lastPrices[symbol];
    if (known !== undefined) return known;
    return new Promise((resolve) => {
      const started = Date.now();
      const poll = setInterval(() => {
        const price = this.state.lastPrices[symbol];
        if (price !== undefined || Date.now() - started > FIRST_QUOTE_TIMEOUT_MS) {
          clearInterval(poll);
          resolve(price ?? null);
        }
      }, 50);
    });
  }

  /** Fills any working orders for the symbol that the price has reached. */
  private evaluate(symbol: string, price: number): void {
    for (const order of this.state.orders) {
      if (order.symbol !== symbol || order.status !== "working" || order.price === undefined) {
        continue;
      }
      // An earlier fill in this pass may have cancelled this order
      const live = this.state.orders.find((o) => o.id === order.id);
      if (!live || live.status !== "working") continue;

      if (order.type === "limit") {
        const reached = order.side === "buy" ? price <= order.price : price >= order.price;
        if (!reached) continue;
        // A limit never fills worse than its price, but can fill better
        const fillPrice =
          order.side === "buy" ? Math.min(order.price, price) : Math.max(order.price, price);
        this.fill(order, fillPrice);
      } else if (order.type === "stop") {
        const reached = order.side === "buy" ? price >= order.price : price <= order.price;
        if (reached) this.fill(order, price);
      }
    }
  }

  private fill(requested: Order, price: number): void {
    let order = requested;
    if (order.role !== "entry") {
      // Protective orders only ever reduce: never let one flip the position
      const held = this.state.positions[order.symbol]?.qty ?? 0;
      const reducible = order.side === "sell" ? Math.max(0, held) : Math.max(0, -held);
      if (reducible === 0) {
        this.update({
          orders: this.state.orders.map((o) =>
            o.id === order.id ? { ...o, status: "cancelled" as const } : o,
          ),
        });
        return;
      }
      order = { ...order, qty: Math.min(order.qty, reducible) };
    }
    const time = Date.now();
    const fill: Fill = {
      id: this.nextId("fill"),
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      qty: order.qty,
      price,
      time,
    };

    // A stop or target filling leaves the others to fit what is left of the position (fitProtection, below), rather
    // than cancelling them as a group: a target for half the position leaves the stop on the other half
    let orders = this.state.orders.map((o) => (o.id === order.id ? { ...o, status: "filled" as const } : o));

    const positions = { ...this.state.positions };
    let realizedPnl = this.state.realizedPnl;
    const closed: ClosedTrade[] = [];
    const info = getSymbol(order.symbol);
    const existing = positions[order.symbol];
    const direction = order.side === "buy" ? 1 : -1;
    let remaining = order.qty;

    if (existing && Math.sign(existing.qty) !== direction) {
      const closing = Math.min(Math.abs(existing.qty), remaining);
      const side = existing.qty > 0 ? "long" : "short";
      const banked = pnlForMove(info, side, existing.avgPrice, price, closing);
      realizedPnl += banked;
      remaining -= closing;
      const updated: Position = {
        ...existing,
        qty: existing.qty + direction * closing,
        realized: existing.realized + banked,
        exitQty: existing.exitQty + closing,
        exitValue: existing.exitValue + closing * price,
        fills: [...existing.fills, { ...fill, qty: closing }],
      };
      if (updated.qty === 0) {
        delete positions[order.symbol];
        closed.push({
          symbol: order.symbol,
          side,
          qty: updated.entryQty,
          entryTime: updated.openedAt,
          exitTime: time,
          entryPrice: updated.entryValue / updated.entryQty,
          exitPrice: updated.exitValue / updated.exitQty,
          pnl: Math.round(updated.realized * 100) / 100,
          fills: updated.fills,
        });
        // Protective orders have nothing left to protect
        orders = orders.map((o) =>
          o.symbol === order.symbol && o.status === "working" && o.role !== "entry"
            ? { ...o, status: "cancelled" as const }
            : o,
        );
      } else {
        positions[order.symbol] = updated;
      }
    }

    if (remaining > 0) {
      const current = positions[order.symbol];
      const opening: Fill = { ...fill, qty: remaining };
      if (current) {
        const size = Math.abs(current.qty);
        positions[order.symbol] = {
          ...current,
          qty: current.qty + direction * remaining,
          avgPrice: (current.avgPrice * size + price * remaining) / (size + remaining),
          entryQty: current.entryQty + remaining,
          entryValue: current.entryValue + remaining * price,
          fills: [...current.fills, opening],
        };
      } else {
        positions[order.symbol] = {
          symbol: order.symbol,
          qty: direction * remaining,
          avgPrice: price,
          openedAt: time,
          realized: 0,
          entryQty: remaining,
          entryValue: remaining * price,
          exitQty: 0,
          exitValue: 0,
          fills: [opening],
        };
      }
    }

    if (order.bracket && positions[order.symbol]) {
      orders = [...orders, ...this.bracketOrders(order, price, info.tickSize)];
    }
    // One stop and one target for the whole position where their prices agree, none covering more than it holds
    orders = fitProtection(orders, order.symbol, positions[order.symbol]?.qty ?? 0);

    this.update({
      orders: this.prune(orders),
      positions,
      realizedPnl: Math.round(realizedPnl * 100) / 100,
      fills: [...this.state.fills, fill].slice(-MAX_FILLS_KEPT),
    });
    for (const trade of closed) {
      for (const listener of this.tradeListeners) listener(trade);
    }
  }

  private bracketOrders(entry: Order, fillPrice: number, tickSize: number): Order[] {
    const exitSide: Side = entry.side === "buy" ? "sell" : "buy";
    const away = entry.side === "buy" ? 1 : -1;
    const ocoGroup = this.nextId("oco");
    const orders: Order[] = [];
    const base = {
      symbol: entry.symbol,
      side: exitSide,
      qty: entry.qty,
      status: "working" as const,
      createdAt: Date.now(),
      ocoGroup,
    };
    const bracket = entry.bracket;
    // Exact prices win; tick distances are measured from the actual fill
    const stopPrice =
      bracket?.stopPrice ??
      (bracket?.stopTicks ? roundToTick(fillPrice - away * bracket.stopTicks * tickSize, tickSize) : undefined);
    const targetPrice =
      bracket?.targetPrice ??
      (bracket?.targetTicks ? roundToTick(fillPrice + away * bracket.targetTicks * tickSize, tickSize) : undefined);
    if (stopPrice !== undefined) {
      orders.push({ ...base, id: this.nextId("ord"), type: "stop", role: "stop-loss", price: stopPrice });
    }
    if (targetPrice !== undefined) {
      orders.push({ ...base, id: this.nextId("ord"), type: "limit", role: "take-profit", price: targetPrice });
    }
    return orders;
  }

  /** Finished orders are history; keep only a short tail of them. */
  private prune(orders: Order[]): Order[] {
    const working = orders.filter((o) => o.status === "working");
    const done = orders.filter((o) => o.status !== "working").slice(-50);
    return [...done, ...working];
  }

  private activeSymbols(): string[] {
    const symbols = new Set(Object.keys(this.state.positions));
    for (const order of this.state.orders) {
      if (order.status === "working") symbols.add(order.symbol);
    }
    return [...symbols];
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${Date.now().toString(36)}-${this.sequence}`;
  }

  private update(patch: Partial<BrokerState>): void {
    this.state = { ...this.state, ...patch };
  }

  private commit(): void {
    this.save();
    this.notify();
  }

  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Tells the listeners within QUOTE_NOTIFY_MS, once however many prices came meanwhile */
  private notifySoon(): void {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.notify();
    }, QUOTE_NOTIFY_MS);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private save(): void {
    if (!this.storage) return;
    // Prices are live data, not account state
    const persisted: BrokerState = { ...this.state, lastPrices: {} };
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      // Storage can be full or blocked; the account still works for this session
    }
  }

  private load(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<BrokerState>;
      this.state = { ...EMPTY_BROKER_STATE, ...saved, lastPrices: {} };
    } catch {
      this.state = EMPTY_BROKER_STATE;
    }
  }
}

/**
 * The position's stops and targets made to fit it (2 Dec 2026, for adding and scaling out): those at one price are one
 * order (an add's stop joins the trade's), and neither the stops nor the targets cover more contracts than the
 * position holds. After a partial exit the extra comes off the stop placed last, and off the target nearest the
 * entry first, so a runner keeps its far target. Flat, they are all cancelled.
 */
export function fitProtection(orders: Order[], symbol: string, positionQty: number): Order[] {
  const held = Math.abs(positionQty);
  const mine = (o: Order) => o.symbol === symbol && o.status === "working" && o.role !== "entry";
  if (held === 0) return orders.map((o) => (mine(o) ? { ...o, status: "cancelled" as const } : o));
  let out = orders;
  for (const role of ["stop-loss", "take-profit"] as const) {
    const guards = out.filter((o) => mine(o) && o.role === role);
    // Merged by price: the first placed keeps its id, so a line being dragged keeps its place
    const byPrice = new Map<number, Order>();
    const gone = new Set<string>();
    const grown = new Map<string, number>();
    for (const o of guards) {
      const kept = byPrice.get(o.price ?? NaN);
      if (kept) {
        grown.set(kept.id, (grown.get(kept.id) ?? kept.qty) + o.qty);
        gone.add(o.id);
      } else byPrice.set(o.price ?? NaN, o);
    }
    let merged = guards.filter((o) => !gone.has(o.id)).map((o) => (grown.has(o.id) ? { ...o, qty: grown.get(o.id)! } : o));
    let extra = merged.reduce((sum, o) => sum + o.qty, 0) - held;
    if (extra > 0) {
      const long = positionQty > 0;
      // Targets nearest the price first (the runner keeps the far one); stops the newest first
      const order =
        role === "take-profit"
          ? [...merged].sort((a, b) => (long ? (a.price ?? 0) - (b.price ?? 0) : (b.price ?? 0) - (a.price ?? 0)))
          : [...merged].sort((a, b) => b.createdAt - a.createdAt);
      const trimmed = new Map<string, number>();
      for (const o of order) {
        if (extra <= 0) break;
        const take = Math.min(o.qty, extra);
        trimmed.set(o.id, o.qty - take);
        extra -= take;
      }
      merged = merged.map((o) => (trimmed.has(o.id) ? { ...o, qty: trimmed.get(o.id)! } : o));
    }
    const final = new Map(merged.map((o) => [o.id, o]));
    out = out.map((o) => {
      if (gone.has(o.id)) return { ...o, status: "cancelled" as const };
      const f = final.get(o.id);
      if (!f) return o;
      return f.qty <= 0 ? { ...o, status: "cancelled" as const } : f;
    });
  }
  return out;
}
