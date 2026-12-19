import { describeSymbol, pnlForMove, roundToTick } from "@/lib/market/symbols";
import type { Side } from "@/lib/broker/types";
import { PAPER_PREFIX } from "@/lib/risksync/types";
import type { LiveAccount, LiveOrder, LiveOrderRequest, LiveResult, LiveState } from "@/lib/trading/live";
import type { AccountHandle } from "../trading";
import { checkOrder } from "../trading/validate";

// Server only. Paper accounts for trying Risk-Sync on live prices with no
// real orders. They live on the server, beside the Risk-Sync engine, so they
// keep filling with no browser open, just as a real broker would.
//
// Orders fill against ProjectX trades as they arrive, by the same rules as
// the chart's paper account (src/lib/broker/paperBroker.ts): a limit fills
// once a trade reaches its price, never worse than it; a stop fills at the
// first trade at or past it; a market order fills at the last trade (or, if
// the symbol has not traded for a while, at the price the page showed). A real
// limit can sit unfilled at its price behind other orders, and real stops can
// slip further, so paper results are kinder than live ones.
//
// An entry's stop and target wait until it fills, then work as a pair: when
// one fills the other is cancelled.

export const PAPER_ACCOUNT_COUNT = 6;
const FILLS_KEPT = 60;
/** How long a market order waits for a first price after subscribing */
const FIRST_PRICE_MS = 5_000;
/** An older last price is not trusted for a market fill */
const PRICE_FRESH_MS = 60_000;

interface PaperOrder {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  type: "limit" | "stop" | "market";
  price: number | null;
  /** The entry a stop or target belongs to; it waits until that entry fills */
  parent: string | null;
  waiting: boolean;
  placedAt: number;
}

export interface PaperFill {
  /** In the order fills happened; absent on fills saved before ids were kept */
  id?: string;
  at: number;
  account: number;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  /** Profit or loss on the contracts this fill closed; null when it only opened */
  pnl: number | null;
}

interface PaperAccountData {
  id: number;
  orders: PaperOrder[];
  /** By symbol; qty is signed, positive long */
  positions: Record<string, { qty: number; avgPrice: number }>;
  realized: number;
}

export interface PaperData {
  accounts: PaperAccountData[];
  fills: PaperFill[];
  lastPrices: Record<string, { price: number; at: number }>;
  sequence: number;
}

export interface PaperTrade {
  symbol: string;
  price: number;
}

/** Where paper accounts get prices: the live ProjectX feed, or a stand-in in tests. */
export interface PriceSource {
  subscribe(symbol: string, listener: (trade: PaperTrade) => void): Promise<() => void>;
  /** The contract a symbol trades as now, e.g. "MESZ6" */
  contract(symbol: string): Promise<string>;
}

export interface PaperAccountSummary {
  key: string;
  name: string;
  realized: number;
  positions: { symbol: string; qty: number; avgPrice: number; open: number | null }[];
  workingOrders: number;
}

export function emptyPaperData(): PaperData {
  return {
    accounts: Array.from({ length: PAPER_ACCOUNT_COUNT }, (_, i) => ({ id: i + 1, orders: [], positions: {}, realized: 0 })),
    fills: [],
    lastPrices: {},
    sequence: 0,
  };
}

const opposite = (side: Side): Side => (side === "buy" ? "sell" : "buy");
const ok = (orderId?: string): LiveResult => ({ ok: true, ...(orderId ? { orderId } : {}) });
const refuse = (error: string): LiveResult => ({ ok: false, error });

export class PaperVenue {
  constructor(
    /** Shared and changed in place, so every copy of this class sees the same accounts */
    private readonly data: PaperData,
    private readonly source: PriceSource,
    private readonly save: (data: PaperData) => void,
    /** Symbol -> the way to stop its feed; shared like `data` */
    private readonly subscriptions: Map<string, Promise<() => void>>,
    /** Where arriving trades go; after a code reload, the newest copy of this class */
    private readonly route: (trade: PaperTrade) => void = (trade) => this.onTrade(trade),
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  accounts(): LiveAccount[] {
    return this.data.accounts.map((a) => ({
      key: `${PAPER_PREFIX}${a.id}`,
      venue: "paper",
      name: `Paper ${a.id}`,
      platform: "Paper (simulated)",
      balance: a.realized,
      canTrade: true,
    }));
  }

  summary(): PaperAccountSummary[] {
    return this.data.accounts.map((a) => ({
      key: `${PAPER_PREFIX}${a.id}`,
      name: `Paper ${a.id}`,
      realized: a.realized,
      positions: Object.entries(a.positions).map(([symbol, p]) => {
        const last = this.data.lastPrices[symbol]?.price;
        const side = p.qty > 0 ? "long" : "short";
        return {
          symbol,
          qty: p.qty,
          avgPrice: p.avgPrice,
          open: last === undefined ? null : pnlForMove(describeSymbol(symbol), side, p.avgPrice, last, Math.abs(p.qty)),
        };
      }),
      workingOrders: a.orders.filter((o) => !o.waiting).length,
    }));
  }

  fills(): PaperFill[] {
    return this.data.fills;
  }

  /** The last trade seen in each symbol, so the page can show the paper feed is alive */
  prices(): Record<string, { price: number; at: number }> {
    return this.data.lastPrices;
  }

  /** Empties every paper account. */
  reset(): void {
    const fresh = emptyPaperData();
    this.data.accounts = fresh.accounts;
    this.data.fills = [];
    this.changed();
  }

  handle(key: string): AccountHandle {
    const account = this.accounts().find((a) => a.key === key);
    const data = this.data.accounts.find((a) => `${PAPER_PREFIX}${a.id}` === key);
    if (!account || !data) throw new Error("There is no paper account with that name.");
    return {
      account,
      state: (symbol) => this.state(data, symbol),
      fills: async (symbol) =>
        this.data.fills
          .filter((f) => f.account === data.id && f.symbol === symbol)
          .map((f, i) => ({ id: f.id ?? `paper-${data.id}-${f.at}-${i}`, side: f.side, qty: f.qty, price: f.price, time: f.at })),
      place: (request) => this.place(data, request),
      modify: async (orderId, price, _symbol, qty) => this.modify(data, orderId, price, qty),
      closeSome: async (symbol, qty) => this.closeSome(data, symbol, qty),
      cancel: async (orderId) => this.cancel(data, orderId),
      flatten: async (symbol) => this.flatten(data, symbol),
      cancelAll: async (symbol) => this.cancelAll(data, symbol),
      flattenAll: async () => this.flattenAll(data),
    };
  }

  // ── Prices ──

  /** Fills whatever a trade reaches. */
  onTrade(trade: PaperTrade): void {
    this.data.lastPrices[trade.symbol] = { price: trade.price, at: this.now() };
    let filled = false;
    for (const account of this.data.accounts) {
      for (const order of [...account.orders]) {
        // An earlier fill in this pass may have cancelled it
        if (order.symbol !== trade.symbol || order.waiting || !account.orders.includes(order)) continue;
        if (order.type === "limit" && order.price !== null) {
          const reached = order.side === "buy" ? trade.price <= order.price : trade.price >= order.price;
          if (!reached) continue;
          // Never worse than the limit, but can be better
          this.fill(account, order, order.side === "buy" ? Math.min(order.price, trade.price) : Math.max(order.price, trade.price));
          filled = true;
        } else if (order.type === "stop" && order.price !== null) {
          const reached = order.side === "buy" ? trade.price >= order.price : trade.price <= order.price;
          if (!reached) continue;
          this.fill(account, order, trade.price);
          filled = true;
        }
      }
    }
    if (filled) this.changed();
  }

  private async lastPrice(symbol: string): Promise<number | null> {
    await this.watch(symbol);
    const started = this.now();
    for (;;) {
      const last = this.data.lastPrices[symbol];
      if (last && this.now() - last.at < PRICE_FRESH_MS) return last.price;
      if (this.now() - started >= FIRST_PRICE_MS) return null;
      await this.sleep(100);
    }
  }

  /**
   * Starts the symbol's feed ahead of any order, so a market order has a
   * price at once. The feed stops again at the next change if nothing uses it.
   */
  warm(symbol: string): void {
    void this.watch(symbol).catch(() => {});
  }

  /** Makes sure trades for the symbol are arriving. */
  private watch(symbol: string): Promise<() => void> {
    let subscription = this.subscriptions.get(symbol);
    if (!subscription) {
      subscription = this.source.subscribe(symbol, (trade) => this.route(trade));
      this.subscriptions.set(symbol, subscription);
      subscription.catch(() => this.subscriptions.delete(symbol));
    }
    return subscription;
  }

  /** Stops the feeds nothing needs, and saves. */
  private changed(): void {
    const needed = new Set<string>();
    for (const account of this.data.accounts) {
      for (const order of account.orders) needed.add(order.symbol);
      for (const symbol of Object.keys(account.positions)) needed.add(symbol);
    }
    for (const [symbol, subscription] of this.subscriptions) {
      if (needed.has(symbol)) continue;
      this.subscriptions.delete(symbol);
      void subscription.then((stop) => stop()).catch(() => {});
    }
    this.save(this.data);
  }

  /** Picks the feeds back up after a restart, for accounts that still hold something. */
  resume(): void {
    for (const account of this.data.accounts) {
      for (const symbol of new Set([...account.orders.map((o) => o.symbol), ...Object.keys(account.positions)])) {
        void this.watch(symbol).catch(() => {});
      }
    }
  }

  // ── Orders ──

  private async state(account: PaperAccountData, symbol: string): Promise<LiveState> {
    const orders: LiveOrder[] = account.orders
      .filter((o) => o.symbol === symbol)
      .map((o) => ({ id: o.id, side: o.side, qty: o.qty, type: o.type, price: o.price, waiting: o.waiting }));
    const position = account.positions[symbol] ?? null;
    return { position: position ? { ...position } : null, orders, contract: await this.source.contract(symbol).catch(() => symbol) };
  }

  private nextId(): string {
    this.data.sequence += 1;
    return `paper-${this.data.sequence}`;
  }

  private async place(account: PaperAccountData, request: LiveOrderRequest): Promise<LiveResult> {
    const info = describeSymbol(request.symbol);
    const problem = checkOrder(request, info.tickSize);
    if (problem) return refuse(problem);
    try {
      await this.watch(request.symbol);
    } catch (error) {
      return refuse(`Paper accounts fill on the live ProjectX feed, which is not available: ${error instanceof Error ? error.message : error}`);
    }
    const at = this.now();
    const entry: PaperOrder = {
      id: this.nextId(),
      symbol: request.symbol,
      side: request.side,
      qty: request.qty,
      type: request.type,
      price: request.type === "market" ? null : roundToTick(request.price!, info.tickSize),
      parent: null,
      waiting: false,
      placedAt: at,
    };
    const exits: PaperOrder[] = [];
    const exit = (type: "stop" | "limit", price: number) =>
      exits.push({
        id: this.nextId(),
        symbol: request.symbol,
        side: opposite(request.side),
        qty: request.qty,
        type,
        price: roundToTick(price, info.tickSize),
        parent: entry.id,
        waiting: true,
        placedAt: at,
      });
    if (request.stopPrice !== undefined) exit("stop", request.stopPrice);
    if (request.targetPrice !== undefined) exit("limit", request.targetPrice);

    if (entry.type === "market") {
      // A quiet market may not trade for a few seconds: then the price the page showed stands in
      const seen = request.reference > 0 ? roundToTick(request.reference, info.tickSize) : null;
      const price = (await this.lastPrice(request.symbol)) ?? seen;
      if (price === null) return refuse(`No ${request.symbol} price to fill at. Is the market open?`);
      account.orders.push(entry, ...exits);
      this.fill(account, entry, price);
    } else {
      // A resting order the market is already through fills on the next trade
      account.orders.push(entry, ...exits);
    }
    this.changed();
    return ok(entry.id);
  }

  private modify(account: PaperAccountData, orderId: string, price: number, qty?: number): LiveResult {
    const order = account.orders.find((o) => o.id === orderId);
    if (!order) return refuse("That order is no longer working.");
    if (order.waiting) return refuse("A stop or target can move once its entry has filled.");
    if (order.type === "market" || !(price > 0)) return refuse("Enter a price.");
    order.price = roundToTick(price, describeSymbol(order.symbol).tickSize);
    if (qty !== undefined) order.qty = qty;
    this.changed();
    return ok(order.id);
  }

  private cancel(account: PaperAccountData, orderId: string): LiveResult {
    const order = account.orders.find((o) => o.id === orderId);
    if (!order) return refuse("That order is no longer working.");
    // An entry takes its waiting stop and target with it
    account.orders = account.orders.filter((o) => o.id !== orderId && !(o.parent === orderId && o.waiting));
    this.changed();
    return ok();
  }

  private cancelAll(account: PaperAccountData, symbol: string): LiveResult {
    account.orders = account.orders.filter((o) => o.symbol !== symbol);
    this.changed();
    return ok();
  }

  private closeSome(account: PaperAccountData, symbol: string, qty: number): LiveResult {
    const position = account.positions[symbol];
    if (!position || Math.abs(position.qty) < qty) return refuse("The position is smaller than that now.");
    const last = this.data.lastPrices[symbol];
    if (!last) return refuse(`No ${symbol} price to close at yet. Try again in a moment.`);
    const closing: PaperOrder = { id: this.nextId(), symbol, side: position.qty > 0 ? "sell" : "buy", qty, type: "market", price: null, parent: null, waiting: false, placedAt: this.now() };
    account.orders.push(closing);
    this.fill(account, closing, last.price);
    this.changed();
    return ok();
  }

  private flatten(account: PaperAccountData, symbol: string): LiveResult {
    account.orders = account.orders.filter((o) => o.symbol !== symbol);
    const position = account.positions[symbol];
    if (position) {
      const last = this.data.lastPrices[symbol];
      if (!last) {
        this.changed();
        return refuse(`No ${symbol} price to close at yet. Orders are cancelled; try again in a moment.`);
      }
      const closing: PaperOrder = {
        id: this.nextId(),
        symbol,
        side: position.qty > 0 ? "sell" : "buy",
        qty: Math.abs(position.qty),
        type: "market",
        price: null,
        parent: null,
        waiting: false,
        placedAt: this.now(),
      };
      account.orders.push(closing);
      this.fill(account, closing, last.price);
    }
    this.changed();
    return ok();
  }

  private flattenAll(account: PaperAccountData): LiveResult {
    const symbols = new Set([...account.orders.map((o) => o.symbol), ...Object.keys(account.positions)]);
    const problems: string[] = [];
    for (const symbol of symbols) {
      const result = this.flatten(account, symbol);
      if (!result.ok) problems.push(result.error);
    }
    return problems.length ? refuse(problems.join(" ")) : ok();
  }

  /** Books a fill: moves the position, releases the entry's stop and target, cancels the other of a pair. */
  private fill(account: PaperAccountData, order: PaperOrder, price: number): void {
    const info = describeSymbol(order.symbol);
    account.orders = account.orders.filter((o) => o.id !== order.id);

    const signed = order.side === "buy" ? order.qty : -order.qty;
    const held = account.positions[order.symbol];
    let pnl: number | null = null;
    if (!held) {
      account.positions[order.symbol] = { qty: signed, avgPrice: price };
    } else if (Math.sign(held.qty) === Math.sign(signed)) {
      const qty = held.qty + signed;
      account.positions[order.symbol] = {
        qty,
        avgPrice: (held.avgPrice * Math.abs(held.qty) + price * order.qty) / Math.abs(qty),
      };
    } else {
      const closing = Math.min(Math.abs(held.qty), order.qty);
      pnl = pnlForMove(info, held.qty > 0 ? "long" : "short", held.avgPrice, price, closing);
      account.realized = Math.round((account.realized + pnl) * 100) / 100;
      const qty = held.qty + signed;
      if (qty === 0) delete account.positions[order.symbol];
      else if (Math.sign(qty) === Math.sign(held.qty)) account.positions[order.symbol] = { qty, avgPrice: held.avgPrice };
      else account.positions[order.symbol] = { qty, avgPrice: price };
    }

    this.data.fills = [
      { id: this.nextId(), at: this.now(), account: account.id, symbol: order.symbol, side: order.side, qty: order.qty, price, pnl },
      ...this.data.fills,
    ].slice(0, FILLS_KEPT);

    if (order.parent === null) {
      // The entry filled: its stop and target start working
      for (const child of account.orders) if (child.parent === order.id) child.waiting = false;
    } else {
      // One of a pair filled: the other goes
      account.orders = account.orders.filter((o) => o.parent !== order.parent);
    }
  }
}
