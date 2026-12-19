import type { Side } from "@/lib/broker/types";
import { roundToTick } from "@/lib/market/symbols";
import type { BoardMarket } from "@/lib/trading/board";
import {
  FILL_HISTORY_DAYS,
  type LiveAccount,
  type LiveFill,
  type LiveOrder,
  type LiveOrderRequest,
  type LiveResult,
  type LiveState,
} from "@/lib/trading/live";
import { symbolOf, type ProjectXAccounts, type WireTrade } from "../projectx/account";
import type { ProjectXRest } from "../projectx/rest";
import type { AccountFeed } from "../projectx/userHub";
import { checkOrder, entryReference } from "./validate";

// Server only. Sends, moves, cancels and closes TopstepX orders through the
// ProjectX Gateway API. What ProjectX does with brackets was verified live by
// the trade copier this app replaces:
//
// - A stop or target attached to an order is a distance in ticks from the
//   fill, signed: a long's stop is negative and its target positive, a
//   short's the other way round. Unsigned distances are refused.
// - The account must be set to "Auto OCO Brackets" in TopstepX; with
//   "Position Brackets" on, ProjectX refuses attached brackets.
// - Closing a position does NOT cancel its stop and target. Left alone, the
//   survivor opens a position the other way, so flatten cancels them first.
// - The attached stop and target only appear as orders once the entry fills.

const TYPE_CODES = { limit: 1, market: 2, stop: 4 } as const;
const STOP_CODE = 4;
const LIMIT_CODE = 1;
/**
 * Reads within this long share one snapshot: the chart polls every 2 s and
 * the Risk-Sync engine reads each account on its own schedule, so the chart
 * mostly reuses the engine's read, sparing ProjectX's 200 requests a minute.
 * Anything this app sends to an account drops its snapshot.
 */
const SNAPSHOT_MS = 1_900;
/** Fills change only when something trades; the chart asks every few seconds at most */
const FILLS_MS = 4_000;

interface WireOrder {
  id: number;
  contractId: string;
  /** 1 limit, 2 market, 3 stop-limit, 4 stop, 5 trailing stop */
  type: number;
  /** 0 buy, 1 sell */
  side: number;
  size: number;
  limitPrice: number | null;
  stopPrice: number | null;
}

interface WirePosition {
  contractId: string;
  /** 1 long, 2 short */
  type: number;
  size: number;
  averagePrice: number;
}

interface Snapshot {
  at: number;
  orders: WireOrder[];
  positions: WirePosition[];
  /** From the user hub's pushed picture */
  pushed?: boolean;
}

/** After the app itself sends something to an account, its reads go to ProjectX until the hub has caught up */
const SETTLE_MS = 3_000;
/** A fresh read this new is good for the next step of the same action; the order itself is still checked by ProjectX */
const JUST_READ_MS = 1_500;
/** With the hub counting fills, a list of fills stays good until the next one, re-read at least this often */
const PUSHED_FILLS_MS = 60_000;

/** The stop and target sent with a resting entry, kept to draw them before ProjectX creates them */
export interface AttachedLevels {
  accountId: number;
  contractId: string;
  side: Side;
  qty: number;
  stopPrice?: number;
  targetPrice?: number;
}

function toLiveOrder(order: WireOrder): LiveOrder {
  const type = order.type === 1 ? "limit" : order.type === 2 ? "market" : order.type === 4 ? "stop" : "other";
  return {
    id: String(order.id),
    side: order.side === 0 ? "buy" : "sell",
    qty: order.size,
    type,
    price: type === "stop" ? order.stopPrice : order.limitPrice ?? order.stopPrice,
    waiting: false,
  };
}

function refusal(reply: { errorMessage?: string | null; errorCode?: number }, what: string): string {
  const reason = reply.errorMessage?.trim() || `error code ${reply.errorCode ?? "unknown"}`;
  const hint = /bracket/i.test(reason)
    ? " In TopstepX settings, set brackets to Auto OCO Brackets (not Position Brackets)."
    : "";
  return `TopstepX refused ${what}: ${reason}.${hint}`;
}

export class ProjectXTrading {
  private readonly snapshots = new Map<number, Snapshot>();
  /** The last fresh read of each account, for the steps of one action made one after another (its requests are limited) */
  private readonly lately = new Map<number, Snapshot>();
  private readonly fillCache = new Map<number, { at: number; trades: WireTrade[]; seen: number }>();
  /** When this app last sent each account an order, change or cancel */
  private readonly acted = new Map<number, number>();

  constructor(
    private readonly rest: ProjectXRest,
    private readonly accounts: ProjectXAccounts,
    private readonly now: () => number = Date.now,
    /**
     * Resting entry order id -> the stop and target that go with it. Passed
     * in so it outlives this object when the code reloads in development.
     */
    private readonly attached: Map<number, AttachedLevels> = new Map(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** ProjectX's user hub; without it every read asks ProjectX */
    private readonly feed: AccountFeed | null = null,
  ) {}

  async list(): Promise<LiveAccount[]> {
    const accounts = await this.accounts.accounts();
    // The hub starts on every account, so it is in step before the first trade
    for (const account of accounts) this.feed?.watch(account.id);
    return accounts.map((account) => ({
      key: `topstepx:${account.id}`,
      venue: "topstepx" as const,
      name: account.name,
      platform: "TopstepX",
      balance: account.balance,
      canTrade: account.canTrade,
    }));
  }

  /**
   * The account's fills in a symbol over the last few days, for the chart.
   * Read at most every few seconds per account; voided fills are left out.
   */
  async fills(accountId: number, symbol: string): Promise<LiveFill[]> {
    let cached = this.fillCache.get(accountId);
    const seen = this.feed?.trades(accountId) ?? 0;
    // With the hub watching, a new fill is announced, so the list is only read again after one
    const pushed = Boolean(this.feed?.picture(accountId));
    const fresh = cached && (pushed ? cached.seen === seen && this.now() - cached.at < PUSHED_FILLS_MS : this.now() - cached.at <= FILLS_MS);
    if (!cached || !fresh) {
      const startTimestamp = new Date(this.now() - FILL_HISTORY_DAYS * 86_400_000).toISOString();
      const body = await this.rest.read<{ trades?: WireTrade[] }>("/api/Trade/search", { accountId, startTimestamp });
      cached = { at: this.now(), trades: body.trades ?? [], seen };
      this.fillCache.set(accountId, cached);
    }
    return cached.trades
      .filter((t) => !t.voided && symbolOf(t.contractId).symbol === symbol)
      .map((t) => ({
        id: String(t.id),
        side: t.side === 0 ? "buy" : "sell",
        qty: t.size,
        price: t.price,
        time: Date.parse(t.creationTimestamp),
      }));
  }

  private async snapshot(accountId: number, fresh = false): Promise<Snapshot> {
    this.feed?.watch(accountId);
    // The pushed picture, when it is trusted and the hub has had time to show what this app just did
    const settled = this.now() - (this.acted.get(accountId) ?? 0) > SETTLE_MS;
    const picture = !fresh && settled ? this.feed?.picture(accountId) : null;
    if (picture) return { at: this.now(), orders: picture.orders, positions: picture.positions, pushed: true };
    const cached = this.snapshots.get(accountId);
    if (!fresh && cached && this.now() - cached.at < SNAPSHOT_MS) return cached;
    const [orders, positions] = await Promise.all([
      this.rest.read<{ orders?: WireOrder[] }>("/api/Order/searchOpen", { accountId }, fresh),
      this.rest.read<{ positions?: WirePosition[] }>("/api/Position/searchOpen", { accountId }, fresh),
    ]);
    const snapshot = { at: this.now(), orders: orders.orders ?? [], positions: positions.positions ?? [] };
    this.snapshots.set(accountId, snapshot);
    if (fresh) this.lately.set(accountId, snapshot);
    return snapshot;
  }

  /** A fresh read made moments ago, else one made now */
  private async justRead(accountId: number): Promise<Snapshot> {
    const last = this.lately.get(accountId);
    return last && this.now() - last.at < JUST_READ_MS ? last : this.snapshot(accountId, true);
  }

  /** The account's position and orders in a symbol; `fresh` asks ProjectX rather than using the pushed picture */
  async state(accountId: number, symbol: string, fresh = false): Promise<LiveState> {
    const contract = await this.rest.activeContract(symbol);
    const snap = await this.snapshot(accountId, fresh);
    return { ...this.picture(accountId, snap, symbol), contract: contract.name, ...(snap.pushed ? { pushed: true } : {}) };
  }

  /** Every market the account has a position or an order in, for the orders board */
  async board(accountId: number): Promise<BoardMarket[]> {
    const snap = await this.snapshot(accountId);
    const contracts = new Map<string, string>();
    for (const { contractId } of [...snap.positions, ...snap.orders]) {
      const { symbol, contract } = symbolOf(contractId);
      if (!contracts.has(symbol)) contracts.set(symbol, contract);
    }
    return [...contracts].map(([symbol, contract]) => ({ symbol, contract, ...this.picture(accountId, snap, symbol) }));
  }

  /** A symbol's position and orders in a snapshot, with the stop and target waiting on resting entries */
  private picture(accountId: number, snap: Snapshot, symbol: string): Pick<LiveState, "position" | "orders"> {
    const ofSymbol = (contractId: string) => symbolOf(contractId).symbol === symbol;

    let qty = 0;
    let cost = 0;
    for (const position of snap.positions.filter((p) => ofSymbol(p.contractId))) {
      const signed = position.type === 1 ? position.size : -position.size;
      qty += signed;
      cost += position.size * position.averagePrice;
    }
    const size = snap.positions.filter((p) => ofSymbol(p.contractId)).reduce((sum, p) => sum + p.size, 0);

    const orders = snap.orders.filter((o) => ofSymbol(o.contractId)).map(toLiveOrder);
    const working = new Set(snap.orders.map((o) => o.id));
    for (const [entryId, levels] of this.attached) {
      if (levels.accountId !== accountId) continue;
      // Once the entry has filled or gone, ProjectX shows the real orders instead
      if (!working.has(entryId)) {
        this.attached.delete(entryId);
        continue;
      }
      if (!ofSymbol(levels.contractId)) continue;
      const exit: Side = levels.side === "buy" ? "sell" : "buy";
      if (levels.stopPrice !== undefined) {
        orders.push({ id: `${entryId}:stop`, side: exit, qty: levels.qty, type: "stop", price: levels.stopPrice, waiting: true });
      }
      if (levels.targetPrice !== undefined) {
        orders.push({ id: `${entryId}:target`, side: exit, qty: levels.qty, type: "limit", price: levels.targetPrice, waiting: true });
      }
    }

    return { position: qty === 0 || size === 0 ? null : { qty, avgPrice: cost / size }, orders };
  }

  async place(accountId: number, request: LiveOrderRequest): Promise<LiveResult> {
    const contract = await this.rest.activeContract(request.symbol);
    const tick = contract.tickSize;
    const problem = checkOrder(request, tick);
    if (problem) return { ok: false, error: problem };

    const long = request.side === "buy";
    const sign = long ? 1 : -1;
    const reference = entryReference(request, tick);
    const body: Record<string, unknown> = {
      accountId,
      contractId: contract.id,
      type: TYPE_CODES[request.type],
      side: long ? 0 : 1,
      size: request.qty,
    };
    if (request.type === "limit") body.limitPrice = roundToTick(request.price!, tick);
    if (request.type === "stop") body.stopPrice = roundToTick(request.price!, tick);
    const ticksTo = (level: number) => Math.round(Math.abs(roundToTick(level, tick) - reference) / tick);
    if (request.stopPrice !== undefined) {
      const ticks = ticksTo(request.stopPrice);
      if (ticks < 1) return { ok: false, error: "The stop must be at least a tick from the entry" };
      body.stopLossBracket = { ticks: -sign * ticks, type: STOP_CODE };
    }
    if (request.targetPrice !== undefined) {
      const ticks = ticksTo(request.targetPrice);
      if (ticks < 1) return { ok: false, error: "The target must be at least a tick from the entry" };
      body.takeProfitBracket = { ticks: sign * ticks, type: LIMIT_CODE };
    }

    const reply = await this.rest.trade<{ orderId?: number | null }>("/api/Order/place", body);
    this.snapshots.delete(accountId);
    this.acted.set(accountId, this.now());
    if (!reply.success || reply.orderId === undefined || reply.orderId === null) {
      return { ok: false, error: refusal(reply, "the order") };
    }
    if (request.type !== "market" && (request.stopPrice !== undefined || request.targetPrice !== undefined)) {
      this.attached.set(reply.orderId, {
        accountId,
        contractId: contract.id,
        side: request.side,
        qty: request.qty,
        stopPrice:
          request.stopPrice === undefined
            ? undefined
            : roundToTick(reference - sign * ticksTo(request.stopPrice) * tick, tick),
        targetPrice:
          request.targetPrice === undefined
            ? undefined
            : roundToTick(reference + sign * ticksTo(request.targetPrice) * tick, tick),
      });
    }
    return { ok: true, orderId: String(reply.orderId) };
  }

  async modify(accountId: number, orderId: string, price: number, qty?: number): Promise<LiveResult> {
    let order = (await this.justRead(accountId)).orders.find((o) => String(o.id) === orderId);
    // A resting entry's price is needed as it is now, for the stop and target that move with it
    if (!order || this.attached.has(order.id)) order = (await this.snapshot(accountId, true)).orders.find((o) => String(o.id) === orderId);
    if (!order) return { ok: false, error: "That order is no longer working." };
    const tick = (await this.rest.activeContract(symbolOf(order.contractId).symbol)).tickSize;
    const at = roundToTick(price, tick);
    if (!(at > 0)) return { ok: false, error: "Enter a price for this order" };
    const body: Record<string, unknown> = { accountId, orderId: order.id };
    if (order.type === STOP_CODE) body.stopPrice = at;
    else if (order.type === LIMIT_CODE) body.limitPrice = at;
    else return { ok: false, error: "Only limit and stop orders can be moved." };
    if (qty !== undefined) body.size = qty;
    const reply = await this.rest.trade("/api/Order/modify", body);
    this.snapshots.delete(accountId);
    this.acted.set(accountId, this.now());
    if (!reply.success) return { ok: false, error: refusal(reply, "the change") };
    // A resting entry's attached stop and target are tick distances from its fill, so they move with it
    const levels = this.attached.get(order.id);
    const was = order.type === STOP_CODE ? order.stopPrice : order.limitPrice;
    if (levels && was !== null) {
      const by = at - was;
      this.attached.set(order.id, {
        ...levels,
        stopPrice: levels.stopPrice === undefined ? undefined : roundToTick(levels.stopPrice + by, tick),
        targetPrice: levels.targetPrice === undefined ? undefined : roundToTick(levels.targetPrice + by, tick),
      });
    }
    return { ok: true };
  }

  /** Closes `qty` of the symbol's position at market, in the contract it is held in; its stop and target are left as they are */
  async closeSome(accountId: number, symbol: string, qty: number): Promise<LiveResult> {
    const snap = await this.justRead(accountId);
    const position = snap.positions.find((p) => symbolOf(p.contractId).symbol === symbol && p.size >= qty);
    if (!position) return { ok: false, error: "The position is smaller than that now." };
    // Spent: a second press reads the position again
    this.lately.delete(accountId);
    const reply = await this.rest.trade<{ orderId?: number | null }>("/api/Order/place", {
      accountId,
      contractId: position.contractId,
      type: TYPE_CODES.market,
      side: position.type === 1 ? 1 : 0,
      size: qty,
    });
    this.snapshots.delete(accountId);
    this.acted.set(accountId, this.now());
    return reply.success ? { ok: true } : { ok: false, error: refusal(reply, "the closing order") };
  }

  async cancel(accountId: number, orderId: string): Promise<LiveResult> {
    const id = Number(orderId);
    if (!Number.isInteger(id)) return { ok: false, error: "That order cannot be cancelled here." };
    const reply = await this.rest.trade("/api/Order/cancel", { accountId, orderId: id });
    this.snapshots.delete(accountId);
    this.acted.set(accountId, this.now());
    this.attached.delete(id);
    return reply.success ? { ok: true } : { ok: false, error: refusal(reply, "the cancel") };
  }

  /** Cancels the symbol's working orders and leaves its position open. */
  cancelAll(accountId: number, symbol: string): Promise<LiveResult> {
    return this.clear(accountId, (contractId) => symbolOf(contractId).symbol === symbol, false);
  }

  /** Cancels the symbol's working orders, then closes its position at market. */
  flatten(accountId: number, symbol: string): Promise<LiveResult> {
    return this.clear(accountId, (contractId) => symbolOf(contractId).symbol === symbol, true);
  }

  /** Cancels every working order and closes every position in the account. */
  flattenAll(accountId: number): Promise<LiveResult> {
    return this.clear(accountId, () => true, true);
  }

  /**
   * Cancels the matching working orders, then (if `close`) closes the
   * matching positions at market. Cancelling comes first: ProjectX leaves a
   * closed position's stop and target working, and either could then open a
   * new position.
   */
  private async clear(accountId: number, matches: (contractId: string) => boolean, close: boolean): Promise<LiveResult> {
    const problems: string[] = [];
    const before = await this.snapshot(accountId, true);
    // Cancelling one side of a bracket may take the other with it, so what
    // counts is what is still working afterwards, not each reply
    let allCancelled = true;
    for (const order of before.orders.filter((o) => matches(o.contractId))) {
      const reply = await this.cancel(accountId, String(order.id)).catch(() => null);
      if (!reply?.ok) allCancelled = false;
    }
    // Its stop is gone now, so the position must not be left for want of a read: asked again, and with every order
    // confirmed cancelled (none of them can have filled) the position is still the one read before
    let after: Snapshot | null = null;
    for (let tries = 0; !after && tries < 3; tries++) {
      if (tries) await this.sleep(700);
      after = await this.snapshot(accountId, true).catch(() => null);
    }
    if (!after) {
      if (!allCancelled) return { ok: false, error: "Its orders were cancelled but the account could not be read to close the position. Flatten again, or close it at the broker." };
      after = { ...before, orders: before.orders.filter((o) => !matches(o.contractId)) };
    }
    // A cancel can take a moment to finish; look again briefly before calling an order stuck
    for (let tries = 0; after.orders.some((o) => matches(o.contractId)) && tries < 3; tries++) {
      await this.sleep(400);
      after = await this.snapshot(accountId, true).catch(() => after!);
    }
    const left = after.orders.filter((o) => matches(o.contractId)).length;
    if (left) problems.push(`${left} order${left === 1 ? "" : "s"} could not be cancelled; check the account.`);
    for (const position of close ? after.positions.filter((p) => matches(p.contractId)) : []) {
      const reply = await this.rest.trade<{ orderId?: number }>("/api/Order/place", {
        accountId,
        contractId: position.contractId,
        type: TYPE_CODES.market,
        side: position.type === 1 ? 1 : 0,
        size: position.size,
      });
      if (!reply.success) problems.push(refusal(reply, "the closing order"));
    }
    this.snapshots.delete(accountId);
    this.acted.set(accountId, this.now());
    return problems.length ? { ok: false, error: problems.join(" ") } : { ok: true };
  }
}
