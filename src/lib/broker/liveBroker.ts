import { getSymbol, roundToTick } from "../market/symbols";
import type { MarketDataFeed, Unsubscribe } from "../market/types";
import { noLivePrice } from "./paperBroker";
import { TRADE_HEADER, type LiveAccount, type LiveFill, type LiveOrder, type LiveResult, type LiveState } from "../trading/live";
import type {
  Broker,
  BrokerState,
  ChangeResult,
  ManagedPlan,
  Order,
  OrderChange,
  OrderRequest,
  OrderResult,
} from "./types";

// A real broker account, reached through this app's own /api/trade routes.
// The server holds the connection and sends the orders; this keeps the
// chart's picture of the account fresh and turns the chart's requests into
// calls to those routes. Every call here follows a click by the trader.

/** A new price alone is passed on at most this often */
const QUOTE_NOTIFY_MS = 150;

const POLL_MS = 2_000;
/** Fills, for the chart's execution marks, are read this often, and whenever the position changes */
const FILLS_MS = 10_000;

const emptyState = (name: string): BrokerState => ({
  accountName: name,
  startingBalance: 0,
  realizedPnl: 0,
  positions: {},
  orders: [],
  fills: [],
  lastPrices: {},
  problem: null,
});

/** A real order as the chart draws it, with its job worked out from the position it sits against. */
export function toOrder(order: LiveOrder, symbol: string, positionQty: number): Order {
  const exits = positionQty > 0 ? "sell" : positionQty < 0 ? "buy" : null;
  const protective = order.waiting || (exits !== null && order.side === exits);
  const role: Order["role"] = !protective ? "entry" : order.type === "stop" ? "stop-loss" : "take-profit";
  return {
    id: order.id,
    symbol,
    side: order.side,
    qty: order.qty,
    type: order.type === "stop" ? "stop" : order.type === "market" ? "market" : "limit",
    price: order.price ?? undefined,
    role,
    status: "working",
    createdAt: 0,
    waiting: order.waiting,
  };
}

export class LiveBroker implements Broker {
  readonly id: string;
  readonly label: string;
  readonly mode = "live" as const;

  private state: BrokerState;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The symbols on screen: how many charts show each, and its live quote */
  private readonly watched = new Map<string, { count: number; stopQuotes: Unsubscribe }>();
  private reading: Promise<void> | null = null;
  private readAgain = false;
  /** When each symbol's fills were last read, and the position then, so a change reads them again at once */
  private readonly fillsRead = new Map<string, { at: number; qty: number }>();

  constructor(
    readonly account: LiveAccount,
    private readonly feed: MarketDataFeed,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {
    this.id = account.key;
    this.label = account.name;
    this.state = emptyState(account.name);
  }

  getState(): BrokerState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  }

  /** Closed trades reach the journal from the broker's own records, not from here. */
  onTradeClosed(): () => void {
    return () => {};
  }

  /**
   * Keeps a symbol's position, orders and fills fresh while a chart shows it;
   * several charts can show several symbols. Returns the way to stop watching.
   */
  watch(symbol: string): () => void {
    const known = this.watched.get(symbol);
    if (known) {
      known.count += 1;
    } else {
      const stopQuotes = this.feed.subscribeQuote(symbol, (quote) => {
        // The price is kept on every trade but passed on at most every QUOTE_NOTIFY_MS (13 Oct 2026: every trade
        // re-rendered the page, and the 09:30 burst froze it)
        this.state = { ...this.state, lastPrices: { ...this.state.lastPrices, [symbol]: quote.price } };
        if (this.quoteTimer) return;
        this.quoteTimer = setTimeout(() => {
          this.quoteTimer = null;
          for (const listener of this.listeners) listener();
        }, QUOTE_NOTIFY_MS);
      });
      this.watched.set(symbol, { count: 1, stopQuotes });
      void this.refresh();
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      const entry = this.watched.get(symbol);
      if (!entry || --entry.count > 0) return;
      entry.stopQuotes();
      this.watched.delete(symbol);
      this.fillsRead.delete(symbol);
      const positions = { ...this.state.positions };
      delete positions[symbol];
      this.update({
        positions,
        orders: this.state.orders.filter((o) => o.symbol !== symbol),
        fills: this.state.fills.filter((f) => f.symbol !== symbol),
      });
    };
  }

  private start(): void {
    this.timer ??= setInterval(() => void this.refresh(), POLL_MS);
    void this.refresh();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Reads the account's position and orders for every symbol on screen. A
   * call made while a read is under way waits for one that starts after it,
   * so an order just sent is always in what comes back.
   */
  refresh(): Promise<void> {
    if (this.reading) {
      this.readAgain = true;
      return this.reading;
    }
    this.reading = (async () => {
      do {
        this.readAgain = false;
        await Promise.all([...this.watched.keys()].map((symbol) => this.read(symbol)));
      } while (this.readAgain);
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async read(symbol: string): Promise<void> {
    try {
      const url = `/api/trade/state?account=${encodeURIComponent(this.account.key)}&symbol=${encodeURIComponent(symbol)}`;
      const reply = (await (await this.fetcher(url)).json()) as {
        ok: boolean;
        state?: LiveState;
        kept?: Omit<ManagedPlan, "timeframe"> | null;
        error?: string;
      };
      if (!this.watched.has(symbol)) return;
      if (!reply.ok || !reply.state) {
        this.update({ problem: reply.error ?? "Could not read the account." });
        return;
      }
      const { position, orders } = reply.state;
      const positions = { ...this.state.positions };
      if (position) {
        const size = Math.abs(position.qty);
        positions[symbol] = {
          symbol,
          qty: position.qty,
          avgPrice: position.avgPrice,
          openedAt: 0,
          entryQty: size,
          entryValue: size * position.avgPrice,
          exitQty: 0,
          exitValue: 0,
          realized: 0,
          fills: [],
        };
      } else {
        delete positions[symbol];
      }
      const managed = { ...this.state.managed };
      if (reply.kept) managed[symbol] = { ...reply.kept, timeframe: "" };
      else delete managed[symbol];
      this.update({
        positions,
        orders: [
          ...this.state.orders.filter((o) => o.symbol !== symbol),
          ...orders.map((order) => toOrder(order, symbol, position?.qty ?? 0)),
        ],
        managed,
        problem: null,
      });
      await this.readFills(symbol, position?.qty ?? 0);
    } catch {
      this.update({ problem: "Could not reach this app's server to read the account." });
    }
  }

  /** The account's recent fills in the symbol, for the chart. A failure here leaves the last ones shown. */
  private async readFills(symbol: string, qty: number): Promise<void> {
    const last = this.fillsRead.get(symbol);
    if (last && last.qty === qty && Date.now() - last.at < FILLS_MS) return;
    this.fillsRead.set(symbol, { at: Date.now(), qty });
    try {
      const url = `/api/trade/fills?account=${encodeURIComponent(this.account.key)}&symbol=${encodeURIComponent(symbol)}`;
      const reply = (await (await this.fetcher(url)).json()) as { ok: boolean; fills?: LiveFill[] };
      if (!reply.ok || !reply.fills || !this.watched.has(symbol)) return;
      this.update({
        fills: [
          ...this.state.fills.filter((f) => f.symbol !== symbol),
          ...reply.fills.map((fill) => ({ id: fill.id, orderId: "", symbol, side: fill.side, qty: fill.qty, price: fill.price, time: fill.time })),
        ],
      });
    } catch {
      // Marks are a nicety; the position and orders above are what matter
    }
  }

  private async send(action: string, body: Record<string, unknown>): Promise<LiveResult> {
    let result: LiveResult;
    try {
      const response = await this.fetcher(`/api/trade/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
        body: JSON.stringify({ account: this.account.key, ...body }),
      });
      result = (await response.json()) as LiveResult;
    } catch {
      // The request may or may not have reached the broker, so say so plainly
      result = { ok: false, error: "No answer from this app's server. Check the account before trying again." };
    }
    await this.refresh();
    return result;
  }

  async placeOrder(request: OrderRequest): Promise<OrderResult> {
    const info = getSymbol(request.symbol);
    const tick = info.tickSize;
    const market = this.state.lastPrices[request.symbol];
    const reference = request.type === "market" ? market : request.price;
    if (reference === undefined || !Number.isFinite(reference)) {
      return { ok: false, error: request.type === "market" ? noLivePrice(request.symbol) : "Enter a price for this order" };
    }
    const away = request.side === "buy" ? 1 : -1;
    const bracket = request.bracket;
    const stopPrice =
      bracket?.stopPrice ??
      (bracket?.stopTicks ? roundToTick(reference - away * bracket.stopTicks * tick, tick) : undefined);
    const targetPrice =
      bracket?.targetPrice ??
      (bracket?.targetTicks ? roundToTick(reference + away * bracket.targetTicks * tick, tick) : undefined);
    const result = await this.send("order", {
      symbol: request.symbol,
      side: request.side,
      qty: request.qty,
      type: request.type,
      price: request.price,
      reference,
      stopPrice,
      targetPrice,
      plan: request.plan,
      ...(request.addTo ? { addTo: request.addTo } : {}),
    });
    return result.ok ? { ok: true, orderId: result.orderId ?? "" } : result;
  }

  async cancelOrder(orderId: string): Promise<void> {
    const result = await this.send("cancel", { orderId });
    if (!result.ok) this.update({ problem: result.error });
  }

  async modifyOrder(orderId: string, change: OrderChange): Promise<ChangeResult> {
    const order = this.state.orders.find((o) => o.id === orderId);
    if (!order) return { ok: false, error: "That order is no longer working." };
    if (order.waiting || change.price === undefined) {
      return { ok: false, error: "This stop or target waits for its entry to fill; move it after that." };
    }
    // A protective order dragged past the market would close the trade at once
    const market = this.state.lastPrices[order.symbol];
    if (order.role !== "entry" && market !== undefined) {
      const long = order.side === "sell";
      const name = order.role === "stop-loss" ? "stop loss" : "take profit";
      const below = order.role === "stop-loss" ? long : !long;
      if (below ? change.price >= market : change.price <= market) {
        return {
          ok: false,
          error: `The ${name} on a ${long ? "long" : "short"} must stay ${below ? "below" : "above"} the current price. Use Flatten to close now.`,
        };
      }
    }
    return this.send("modify", { orderId, price: change.price, symbol: order.symbol });
  }

  /**
   * A stop or target for a position that has none (placed elsewhere, or its own was cancelled): one stop or limit
   * order on the exit side. Not tied to each other as an entry's brackets are, so the server's keeper cancels what is
   * left once the position is closed.
   */
  async addProtection(symbol: string, levels: { stopPrice?: number; targetPrice?: number; qty?: number }): Promise<ChangeResult> {
    const position = this.state.positions[symbol];
    if (!position || position.qty === 0) return { ok: false, error: "No position to protect." };
    const long = position.qty > 0;
    const side = long ? "sell" : "buy";
    const qty = Math.min(levels.qty ?? Math.abs(position.qty), Math.abs(position.qty));
    const market = this.state.lastPrices[symbol];
    for (const [type, price] of [["stop", levels.stopPrice], ["limit", levels.targetPrice]] as const) {
      if (price === undefined) continue;
      const below = type === "stop" ? long : !long;
      if (market !== undefined && (below ? price >= market : price <= market)) {
        const name = type === "stop" ? "stop" : "target";
        return { ok: false, error: `A ${long ? "long" : "short"}'s ${name} goes ${below ? "below" : "above"} the price.` };
      }
      const result = await this.send("order", { symbol, side, qty, type, price, reference: price, protect: true });
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  /** Part of the position off: the server closes it, then cuts the stop and targets to what is left (trading/scaleOut.ts) */
  async reduce(symbol: string, qty: number): Promise<ChangeResult> {
    const result = await this.send("reduce", { symbol, qty });
    return result.ok ? { ok: true } : result;
  }

  async splitTarget(symbol: string, first: { qty: number; price: number }, runner: { qty: number; price: number }): Promise<ChangeResult> {
    const result = await this.send("split", { symbol, first, runner });
    return result.ok ? { ok: true } : result;
  }

  async flatten(symbol: string): Promise<ChangeResult> {
    const result = await this.send("flatten", { symbol });
    if (!result.ok) this.update({ problem: result.error });
    return result.ok ? { ok: true } : result;
  }

  async cancelAll(symbol: string): Promise<ChangeResult> {
    const result = await this.send("cancel-all", { symbol });
    if (!result.ok) this.update({ problem: result.error });
    return result.ok ? { ok: true } : result;
  }

  async flattenAll(): Promise<ChangeResult> {
    const result = await this.send("flatten-all", {});
    if (!result.ok) this.update({ problem: result.error });
    return result.ok ? { ok: true } : result;
  }

  /**
   * A change to the trade the server keeps (auto break-even, the trail, break-even done): shown at once, then read
   * back from the server.
   */
  async patchPlan(symbol: string, patch: Partial<Pick<ManagedPlan, "autoBe" | "trail" | "beDone" | "firstStop">>): Promise<LiveResult> {
    const known = this.state.managed?.[symbol];
    if (known) this.update({ managed: { ...this.state.managed, [symbol]: { ...known, ...patch, beDone: known.beDone || patch.beDone === true } } });
    return this.send("manage", { symbol, patch });
  }

  private quoteTimer: ReturnType<typeof setTimeout> | null = null;

  private update(patch: Partial<BrokerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
