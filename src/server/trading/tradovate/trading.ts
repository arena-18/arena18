import type { CapturedFill } from "@/lib/journal/tradovateTrips";
import type { BoardMarket } from "@/lib/trading/board";
import { describeSymbol, roundToTick } from "@/lib/market/symbols";
import {
  FILL_HISTORY_DAYS,
  type LiveAccount,
  type LiveFill,
  type LiveOrder,
  type LiveOrderRequest,
  type LiveResult,
  type LiveState,
} from "@/lib/trading/live";
import { checkOrder } from "../validate";
import { TradovateClient, TradovateError, type TradovateEnv } from "./client";
import { signInWithBrowser, type TradovateGrant } from "./signin";

// Server only. Trades the accounts under each Tradovate login the trader has
// signed in with. Order shapes follow what the trade copier this replaces
// verified on Tradovate:
//
// - A bracket is order/placeOSO: the entry plus bracket1 and bracket2, which
//   cancel each other. bracket1 is required, so with no target the stop takes it.
// - Stop and target are exact prices (unlike TopstepX's tick distances).
// - A refused order still answers HTTP 200, with failureReason in the body.
// - order/list has no prices; each order's latest orderVersion has them.
// - Tradovate limits sessions per login and drops the oldest, so signing in
//   here can sign out a copier or TradingView using the same login.
//
// Orders carry isAutomated: false because a person clicked for each one.

const SNAPSHOT_MS = 1_500;
/** Fills change only when something trades; the chart asks every few seconds at most */
const FILLS_MS = 4_000;
/** order/item lookups (to find a fill's account) allowed per minute, as the trade copier budgets them */
const ITEM_BUDGET = 15;
/** After fillFee/list fails, leave it alone this long and save fills without fees */
const FEES_RETRY_MS = 10 * 60_000;
const FEE_FIELDS = ["clearingFee", "exchangeFee", "nfaFee", "brokerageFee", "ipFee", "commission", "orderRoutingFee"] as const;
const MONTHS = "FGHJKMNQUVXZ";
/** Liquidity moves to the next contract about a week before expiry */
const ROLL_BUFFER_DAYS = 5;
const WORKING = new Set(["Working", "PendingNew", "PendingReplace", "PendingCancel"]);
/** A bracket's stop or target waiting for its entry to fill */
const WAITING = "Suspended";

interface WireAccount {
  id: number;
  name: string;
  active?: boolean;
  archived?: boolean;
}

interface WirePosition {
  accountId: number;
  contractId: number;
  netPos: number;
  netPrice: number | null;
}

interface WireOrder {
  id: number;
  accountId: number;
  contractId: number;
  action: "Buy" | "Sell";
  ordStatus: string;
}

interface WireVersion {
  id: number;
  orderId: number;
  orderQty?: number;
  orderType?: string;
  price?: number | null;
  stopPrice?: number | null;
}

/** A fill; `active` is false for one the exchange busted. Most carry no accountId; their order says whose it is. */
interface WireFill {
  id: number;
  orderId: number;
  contractId: number;
  timestamp: string;
  action: "Buy" | "Sell";
  qty: number;
  price: number;
  active?: boolean;
  accountId?: number;
}

/** A fill's fees, by the fill's id */
type WireFillFee = { id: number } & Partial<Record<(typeof FEE_FIELDS)[number], number>>;

interface WireContract {
  id: number;
  name: string;
}

interface Account extends WireAccount {
  env: TradovateEnv;
}

/** One Tradovate login the trader has signed in with, and its accounts */
export interface SignedInLogin {
  id: string;
  client: TradovateClient;
  accounts: Account[];
  balances: Map<number, number>;
}

interface Snapshot {
  at: number;
  positions: WirePosition[];
  orders: WireOrder[];
}

type Failure = { failureReason?: string; failureText?: string; orderId?: number };

/** "MESZ6" -> "MES" */
export function rootOf(name: string): string {
  const match = new RegExp(`^([A-Z0-9]+?)[${MONTHS}]\\d{1,2}$`).exec(name.toUpperCase());
  return match ? match[1] : name.toUpperCase();
}

/** Third Friday of the month: equity-index expiry, near enough for ordering the rest. */
function thirdFriday(year: number, month: number): Date {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const firstFriday = 1 + ((5 - first.getUTCDay() + 7) % 7);
  return new Date(Date.UTC(year, month - 1, firstFriday + 14));
}

/** The contract that is trading now, from names like "MESZ6", "MESH7". */
export function frontMonth(names: string[], today: Date): string | null {
  const decoded: { name: string; expiry: Date }[] = [];
  for (const name of names) {
    const match = new RegExp(`^[A-Z0-9]+?([${MONTHS}])(\\d{1,2})$`).exec(name);
    if (!match) continue;
    const digits = Number(match[2]);
    const year = today.getUTCFullYear();
    let full = digits;
    if (match[2].length === 1) {
      const decade = year - (year % 10);
      full = [decade - 10 + digits, decade + digits, decade + 10 + digits].reduce((best, y) =>
        Math.abs(y - year) < Math.abs(best - year) ? y : best,
      );
    } else {
      full = 2000 + digits;
    }
    decoded.push({ name, expiry: thirdFriday(full, MONTHS.indexOf(match[1]) + 1) });
  }
  const cutoff = new Date(today.getTime() + ROLL_BUFFER_DAYS * 86_400_000);
  const pool =
    [decoded.filter((d) => d.expiry >= cutoff), decoded.filter((d) => d.expiry >= today), decoded].find(
      (list) => list.length > 0,
    ) ?? [];
  pool.sort((a, b) => a.expiry.getTime() - b.expiry.getTime());
  return pool[0]?.name ?? null;
}

function failure(reply: unknown, what: string): string | null {
  if (!reply || typeof reply !== "object") return null;
  const { failureReason, failureText } = reply as Failure;
  if (!failureReason && !failureText) return null;
  return `Tradovate refused ${what}: ${failureText || failureReason}.`;
}

/**
 * Why a sign-in found no account to trade (2 Nov 2026, a trader saw only "lists no accounts", which said the same
 * whether Tradovate turned the request away or the login holds none open): the login signed in with, and which it was
 */
/** What one side of Tradovate said to the account list */
export interface SideSaid {
  side: "demo" | "live";
  said: string;
  /** It turned the request away, rather than answering with no account */
  refused: boolean;
}

/** Each side's answer in a line, sides that said the same thing together: "demo and live: HTTP 404" */
const sidesLine = (problems: readonly SideSaid[]): string => {
  const by = new Map<string, string[]>();
  for (const p of problems) by.set(p.said, [...(by.get(p.said) ?? []), p.side]);
  return [...by].map(([said, sides]) => `${sides.join(" and ")}: ${said}`).join("; ");
};

export function noAccountsText(login: string | null, closed: number, problems: readonly SideSaid[], waiting: readonly string[] = []): string {
  const as = login ? `Signed in to Tradovate as ${login}` : "Signed in to Tradovate";
  // What the sign-in's reply said the login still waits on: terms or a policy to accept, or an account status
  if (waiting.length) {
    return `${as}, but Tradovate says this login is waiting on: ${waiting.join(", ")}. Sign in at trader.tradovate.com in your own browser, do what it asks there (accept the terms, confirm the email), then sign in here again. (${sidesLine(problems)})`;
  }
  if (closed > 0) {
    return `${as}, but its ${closed === 1 ? "account is" : `${closed} accounts are`} closed or archived, so there is none to trade. Check the firm's dashboard, or sign in with the login of an account that is open.`;
  }
  if (problems.some((p) => p.refused)) return `${as}, but Tradovate would not list its accounts (${sidesLine(problems)}). Try signing in again in a minute.`;
  return `${as}, but this login has no accounts. Sign in with the login Lucid or Tradeify gave you for the account (a personal Tradovate login holds none of them).`;
}

export class TradovateTrading {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly fillLists = new Map<string, { at: number; fills: WireFill[] }>();
  private readonly versions = new Map<number, WireVersion>();
  private readonly contractNames = new Map<number, string>();
  private readonly contracts = new Map<string, { day: string; contract: WireContract }>();
  /** Order id to account id, for telling whose a fill is */
  private readonly orderOwners = new Map<number, number>();
  private itemCalls: number[] = [];
  private feesFailedAt = new Map<string, number>();

  constructor(
    /** The contract the chart shows for a symbol ("MESZ6"), so orders go to the same month */
    private readonly chartContract: (symbol: string) => Promise<string | null>,
    private readonly signIn: () => Promise<TradovateGrant> = signInWithBrowser,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    /**
     * The signed-in logins. Passed in so they can outlive this object: in
     * development the code reloads, and a sign-in should not have to.
     */
    private readonly sessions: Map<string, SignedInLogin> = new Map(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /** Opens the sign-in window and adds the login's accounts once the trader has signed in. */
  async connect(): Promise<LiveAccount[]> {
    const client = new TradovateClient(await this.signIn(), this.fetcher, this.now);
    const accounts: Account[] = [];
    let closed = 0;
    const problems: SideSaid[] = [];
    // Prop firm accounts sit on Tradovate's demo side even when funded; look at both
    for (const env of ["demo", "live"] as const) {
      try {
        const list = await client.get<WireAccount[]>(env, "/account/list");
        if (!Array.isArray(list) || list.length === 0) problems.push({ side: env, said: "no accounts", refused: false });
        for (const account of Array.isArray(list) ? list : []) {
          if (account.active !== false && !account.archived) accounts.push({ ...account, env });
          else closed += 1;
        }
      } catch (error) {
        if (error instanceof TradovateError && error.signedOut) throw error;
        // That side would not list them: said below when no account is found on either
        problems.push({ side: env, said: error instanceof Error ? error.message : String(error), refused: true });
      }
    }
    if (accounts.length === 0) throw new Error(noAccountsText(client.userName, closed, problems, client.waiting));
    const id = String(client.userId ?? accounts[0].id);
    // Signing in again with the same login replaces the old session
    this.sessions.set(id, { id, client, accounts, balances: new Map() });
    await this.refreshBalances(this.sessions.get(id)!);
    return this.accountsOf(this.sessions.get(id)!);
  }

  signOut(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  sessionList(): { id: string; name: string | null; expiresAt: number; accounts: number }[] {
    return [...this.sessions.values()].map((session) => ({
      id: session.id,
      name: session.client.userName,
      expiresAt: session.client.expiresAt,
      accounts: session.accounts.length,
    }));
  }

  async list(): Promise<LiveAccount[]> {
    const lists = await Promise.all(
      [...this.sessions.values()].map(async (session) => {
        await this.refreshBalances(session).catch(() => {});
        return this.accountsOf(session);
      }),
    );
    return lists.flat();
  }

  private accountsOf(session: SignedInLogin): LiveAccount[] {
    return session.accounts.map((account) => ({
      key: `tradovate:${session.id}:${account.id}`,
      venue: "tradovate" as const,
      name: account.name,
      platform: `Tradovate ${account.env}`,
      balance: session.balances.get(account.id) ?? null,
      canTrade: true,
    }));
  }

  private async refreshBalances(session: SignedInLogin): Promise<void> {
    for (const env of new Set(session.accounts.map((a) => a.env))) {
      const list = await session.client.get<{ accountId: number; amount: number }[]>(env, "/cashBalance/list");
      for (const row of Array.isArray(list) ? list : []) session.balances.set(row.accountId, row.amount);
    }
  }

  private locate(key: string): { session: SignedInLogin; account: Account } {
    const [, sessionId, accountId] = key.split(":");
    const session = this.sessions.get(sessionId);
    const account = session?.accounts.find((a) => String(a.id) === accountId);
    if (!session || !account) {
      throw new TradovateError("That Tradovate account is not signed in. Sign in again.", true);
    }
    return { session, account };
  }

  private async snapshot(session: SignedInLogin, env: TradovateEnv, fresh = false): Promise<Snapshot> {
    const key = `${session.id}:${env}`;
    const cached = this.snapshots.get(key);
    if (!fresh && cached && this.now() - cached.at < SNAPSHOT_MS) return cached;
    const [positions, orders] = await Promise.all([
      session.client.get<WirePosition[]>(env, "/position/list"),
      session.client.get<WireOrder[]>(env, "/order/list"),
    ]);
    const snapshot = {
      at: this.now(),
      positions: Array.isArray(positions) ? positions : [],
      orders: Array.isArray(orders) ? orders : [],
    };
    this.snapshots.set(key, snapshot);
    return snapshot;
  }

  private async contractName(session: SignedInLogin, env: TradovateEnv, contractId: number): Promise<string> {
    const known = this.contractNames.get(contractId);
    if (known) return known;
    const item = await session.client.get<WireContract>(env, `/contract/item?id=${contractId}`);
    const name = item?.name ?? String(contractId);
    this.contractNames.set(contractId, name);
    return name;
  }

  /** The contract to trade `symbol` on: the chart's month when known, never a different one. */
  private async contract(session: SignedInLogin, env: TradovateEnv, symbol: string): Promise<WireContract> {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const cacheKey = `${session.id}:${env}:${symbol}`;
    const cached = this.contracts.get(cacheKey);
    if (cached && cached.day === day) return cached.contract;

    let contract: WireContract | null = null;
    const wanted = await this.chartContract(symbol).catch(() => null);
    if (wanted) {
      contract = await session.client.get<WireContract | null>(env, `/contract/find?name=${encodeURIComponent(wanted)}`);
      if (!contract?.id) throw new Error(`Tradovate has no ${wanted} contract, the month the chart shows.`);
    } else {
      const suggested = await session.client.get<WireContract[]>(env, `/contract/suggest?t=${encodeURIComponent(symbol)}&l=10`);
      const candidates = (Array.isArray(suggested) ? suggested : []).filter((c) => rootOf(c.name) === symbol);
      const best = frontMonth(candidates.map((c) => c.name), new Date(this.now()));
      contract = candidates.find((c) => c.name === best) ?? null;
      if (!contract) throw new Error(`Tradovate has no contract for ${symbol}.`);
    }
    this.contracts.set(cacheKey, { day, contract });
    this.contractNames.set(contract.id, contract.name);
    return contract;
  }

  private async versionsFor(session: SignedInLogin, env: TradovateEnv, orderIds: number[]): Promise<void> {
    const missing = orderIds.filter((id) => !this.versions.has(id));
    if (missing.length === 0) return;
    const list = await session.client.get<WireVersion[]>(env, `/orderVersion/ldeps?masterids=${missing.join(",")}`);
    for (const version of Array.isArray(list) ? list : []) {
      const current = this.versions.get(version.orderId);
      if (!current || version.id > current.id) this.versions.set(version.orderId, version);
    }
  }

  /** The account's orders for a symbol (or every symbol, given null) that are working or waiting on an entry. */
  private async openOrders(session: SignedInLogin, account: Account, symbol: string | null, fresh = false) {
    const snap = await this.snapshot(session, account.env, fresh);
    const open = snap.orders.filter(
      (o) => o.accountId === account.id && (WORKING.has(o.ordStatus) || o.ordStatus === WAITING),
    );
    const mine: WireOrder[] = [];
    for (const order of open) {
      if (symbol === null || rootOf(await this.contractName(session, account.env, order.contractId)) === symbol) {
        mine.push(order);
      }
    }
    await this.versionsFor(session, account.env, mine.map((o) => o.id));
    return { snap, orders: mine };
  }

  async state(key: string, symbol: string, fresh = false): Promise<LiveState> {
    const { session, account } = this.locate(key);
    const contract = await this.contract(session, account.env, symbol);
    const { snap, orders } = await this.openOrders(session, account, symbol, fresh);

    let qty = 0;
    let cost = 0;
    for (const position of snap.positions) {
      if (position.accountId !== account.id || position.netPos === 0) continue;
      if (rootOf(await this.contractName(session, account.env, position.contractId)) !== symbol) continue;
      qty += position.netPos;
      cost += Math.abs(position.netPos) * (position.netPrice ?? 0);
    }

    return {
      position: qty === 0 ? null : { qty, avgPrice: cost / Math.abs(qty) },
      orders: orders.map((order) => this.liveOrder(order)),
      contract: contract.name,
    };
  }

  /** An order as the app shows it, from its latest version */
  private liveOrder(order: WireOrder): LiveOrder {
    const version = this.versions.get(order.id);
    const kind = (version?.orderType ?? "").toLowerCase();
    const type = kind === "limit" ? "limit" : kind === "stop" ? "stop" : kind === "market" ? "market" : "other";
    return {
      id: String(order.id),
      side: order.action === "Buy" ? "buy" : "sell",
      qty: version?.orderQty ?? 0,
      type,
      price: (type === "stop" ? version?.stopPrice : version?.price ?? version?.stopPrice) ?? null,
      waiting: order.ordStatus === WAITING,
    };
  }

  /** Every market the account has a position or an order in, for the orders board */
  async board(key: string): Promise<BoardMarket[]> {
    const { session, account } = this.locate(key);
    const { snap, orders } = await this.openOrders(session, account, null);
    const markets = new Map<string, BoardMarket & { cost: number }>();
    const marketOf = async (contractId: number) => {
      const contract = await this.contractName(session, account.env, contractId);
      const symbol = rootOf(contract);
      let market = markets.get(symbol);
      if (!market) markets.set(symbol, (market = { symbol, contract, position: null, orders: [], cost: 0 }));
      return market;
    };
    for (const position of snap.positions) {
      if (position.accountId !== account.id || position.netPos === 0) continue;
      const market = await marketOf(position.contractId);
      const qty = (market.position?.qty ?? 0) + position.netPos;
      market.cost += Math.abs(position.netPos) * (position.netPrice ?? 0);
      market.position = { qty, avgPrice: 0 };
    }
    for (const order of orders) (await marketOf(order.contractId)).orders.push(this.liveOrder(order));
    return [...markets.values()].map(({ cost, ...market }) => ({
      ...market,
      position: market.position && market.position.qty !== 0 ? { qty: market.position.qty, avgPrice: cost / Math.abs(market.position.qty) } : null,
    }));
  }

  /**
   * The account's fills in a symbol, for the chart. fill/list covers the
   * whole login, so each fill is matched to its account through its order;
   * a login with one account on that side needs no matching.
   */
  async fills(key: string, symbol: string): Promise<LiveFill[]> {
    const { session, account } = this.locate(key);
    const listKey = `${session.id}:${account.env}`;
    let cached = this.fillLists.get(listKey);
    if (!cached || this.now() - cached.at > FILLS_MS) {
      const list = await session.client.get<WireFill[]>(account.env, "/fill/list");
      cached = { at: this.now(), fills: Array.isArray(list) ? list : [] };
      this.fillLists.set(listKey, cached);
    }
    const alone = session.accounts.filter((a) => a.env === account.env).length === 1;
    const snap = alone ? null : await this.snapshot(session, account.env);
    const owner = new Map(snap?.orders.map((o) => [o.id, o.accountId]) ?? []);
    const since = this.now() - FILL_HISTORY_DAYS * 86_400_000;
    const fills: LiveFill[] = [];
    for (const fill of cached.fills) {
      if (fill.active === false) continue;
      if (!alone && owner.get(fill.orderId) !== account.id) continue;
      const time = Date.parse(fill.timestamp);
      if (!(time >= since)) continue;
      if (rootOf(await this.contractName(session, account.env, fill.contractId)) !== symbol) continue;
      fills.push({ id: String(fill.id), side: fill.action === "Buy" ? "buy" : "sell", qty: fill.qty, price: fill.price, time });
    }
    return fills;
  }

  /**
   * Every fill Tradovate still holds for the signed-in logins, with its
   * account, contract and fees, for the journal. Tradovate keeps only recent
   * fills (the trade copier found at least the current session) and has no
   * trade history to search, so the server saves these as it sees them
   * (history.ts). A fill whose account cannot be told yet is left for the next
   * look; a login Tradovate has signed out is dropped.
   */
  async recentFills(): Promise<{ fills: CapturedFill[]; accounts: string[]; problems: string[]; signedOut: boolean }> {
    const fills: CapturedFill[] = [];
    const accounts: string[] = [];
    const problems: string[] = [];
    let signedOut = false;
    for (const session of [...this.sessions.values()]) {
      for (const env of new Set(session.accounts.map((a) => a.env))) {
        try {
          fills.push(...(await this.fillsOn(session, env)));
          accounts.push(...session.accounts.filter((a) => a.env === env).map((a) => a.name));
        } catch (error) {
          if (error instanceof TradovateError && error.signedOut) {
            this.signOut(session.id);
            signedOut = true;
          }
          problems.push(error instanceof Error ? error.message : "Could not read Tradovate fills.");
        }
      }
    }
    return { fills, accounts, problems, signedOut };
  }

  private async fillsOn(session: SignedInLogin, env: TradovateEnv): Promise<CapturedFill[]> {
    const list = await session.client.get<WireFill[]>(env, "/fill/list");
    const wire = Array.isArray(list) ? list : [];
    this.fillLists.set(`${session.id}:${env}`, { at: this.now(), fills: wire });
    const accounts = session.accounts.filter((a) => a.env === env);
    const fees = await this.fillFees(session, env);
    const snap = accounts.length > 1 ? await this.snapshot(session, env) : null;
    for (const order of snap?.orders ?? []) this.orderOwners.set(order.id, order.accountId);

    const captured: CapturedFill[] = [];
    for (const fill of wire) {
      if (fill.active === false) continue;
      const accountId = fill.accountId ?? (accounts.length === 1 ? accounts[0].id : await this.orderOwner(session, env, fill.orderId));
      const account = accounts.find((a) => a.id === accountId);
      if (!account) continue;
      const time = Date.parse(fill.timestamp);
      if (!Number.isFinite(time) || !(fill.qty > 0)) continue;
      const contract = await this.contractName(session, env, fill.contractId);
      captured.push({
        id: String(fill.id),
        orderId: String(fill.orderId),
        accountId: account.id,
        account: account.name,
        contract,
        symbol: rootOf(contract),
        side: fill.action === "Buy" ? "buy" : "sell",
        qty: fill.qty,
        price: fill.price,
        time,
        fees: fees.get(fill.id) ?? null,
      });
    }
    return captured;
  }

  /** Whose order this is: from order/list when it is still there, else order/item, a few a minute */
  private async orderOwner(session: SignedInLogin, env: TradovateEnv, orderId: number): Promise<number | null> {
    const known = this.orderOwners.get(orderId);
    if (known !== undefined) return known;
    const now = this.now();
    this.itemCalls = this.itemCalls.filter((t) => now - t < 60_000);
    if (this.itemCalls.length >= ITEM_BUDGET) return null;
    this.itemCalls.push(now);
    let item: { accountId?: number } | null = null;
    try {
      item = await session.client.get<{ accountId?: number } | null>(env, `/order/item?id=${orderId}`);
    } catch (error) {
      if (error instanceof TradovateError && error.signedOut) throw error;
      return null;
    }
    if (typeof item?.accountId !== "number") return null;
    this.orderOwners.set(orderId, item.accountId);
    return item.accountId;
  }

  /** Each fill's commissions and fees. Not every login answers this; then fills are saved without. */
  private async fillFees(session: SignedInLogin, env: TradovateEnv): Promise<Map<number, number>> {
    const key = `${session.id}:${env}`;
    const fees = new Map<number, number>();
    if (this.now() - (this.feesFailedAt.get(key) ?? -Infinity) < FEES_RETRY_MS) return fees;
    try {
      const list = await session.client.get<WireFillFee[]>(env, "/fillFee/list");
      for (const row of Array.isArray(list) ? list : []) {
        const total = FEE_FIELDS.reduce((sum, field) => sum + (typeof row[field] === "number" ? row[field] : 0), 0);
        fees.set(row.id, Math.round(total * 100) / 100);
      }
    } catch (error) {
      if (error instanceof TradovateError && error.signedOut) throw error;
      this.feesFailedAt.set(key, this.now());
    }
    return fees;
  }

  async place(key: string, request: LiveOrderRequest): Promise<LiveResult> {
    const { session, account } = this.locate(key);
    const tick = describeSymbol(request.symbol).tickSize;
    const problem = checkOrder(request, tick);
    if (problem) return { ok: false, error: problem };
    const contract = await this.contract(session, account.env, request.symbol);

    const entry = request.side === "buy" ? "Buy" : "Sell";
    const exit = request.side === "buy" ? "Sell" : "Buy";
    const body: Record<string, unknown> = {
      accountSpec: account.name,
      accountId: account.id,
      action: entry,
      symbol: contract.name,
      orderQty: request.qty,
      orderType: request.type === "market" ? "Market" : request.type === "limit" ? "Limit" : "Stop",
      isAutomated: false,
    };
    if (request.type === "limit") body.price = roundToTick(request.price!, tick);
    if (request.type === "stop") body.stopPrice = roundToTick(request.price!, tick);

    const stop =
      request.stopPrice === undefined
        ? null
        : { action: exit, orderType: "Stop", stopPrice: roundToTick(request.stopPrice, tick) };
    const target =
      request.targetPrice === undefined
        ? null
        : { action: exit, orderType: "Limit", price: roundToTick(request.targetPrice, tick) };
    let path = "/order/placeorder";
    if (stop || target) {
      path = "/order/placeOSO";
      // bracket1 is required; with no target the stop takes its place
      body.bracket1 = target ?? stop;
      if (target && stop) body.bracket2 = stop;
    }

    const reply = await session.client.post<Failure>(account.env, path, body);
    this.snapshots.delete(`${session.id}:${account.env}`);
    const refused = failure(reply, "the order");
    if (refused) return { ok: false, error: refused };
    if (!reply?.orderId) return { ok: false, error: "Tradovate did not confirm the order. Check the account before trying again." };
    return { ok: true, orderId: String(reply.orderId) };
  }

  async modify(key: string, orderId: string, price: number, symbol: string, qty?: number): Promise<LiveResult> {
    const { session, account } = this.locate(key);
    const { orders } = await this.openOrders(session, account, symbol, true);
    const order = orders.find((o) => String(o.id) === orderId);
    if (!order || order.ordStatus === WAITING) {
      return {
        ok: false,
        error: order ? "This stop or target waits for its entry to fill; move it after that." : "That order is no longer working.",
      };
    }
    const version = this.versions.get(order.id);
    const kind = version?.orderType;
    if (kind !== "Limit" && kind !== "Stop") return { ok: false, error: "Only limit and stop orders can be moved." };
    const at = roundToTick(price, describeSymbol(symbol).tickSize);
    const body: Record<string, unknown> = {
      orderId: order.id,
      orderQty: qty ?? version!.orderQty,
      orderType: kind,
      isAutomated: false,
      ...(kind === "Stop" ? { stopPrice: at } : { price: at }),
    };
    const reply = await session.client.post<Failure>(account.env, "/order/modifyorder", body);
    this.versions.delete(order.id);
    this.snapshots.delete(`${session.id}:${account.env}`);
    const refused = failure(reply, "the change");
    return refused ? { ok: false, error: refused } : { ok: true };
  }

  /** Closes `qty` of the symbol's position at market, in the contract it is held in; its stop and target are left as they are */
  async closeSome(key: string, symbol: string, qty: number): Promise<LiveResult> {
    const { session, account } = this.locate(key);
    const snap = await this.snapshot(session, account.env, true);
    for (const position of snap.positions) {
      if (position.accountId !== account.id || Math.abs(position.netPos) < qty || position.netPos === 0) continue;
      const name = await this.contractName(session, account.env, position.contractId);
      if (rootOf(name) !== symbol) continue;
      const reply = await session.client.post<Failure>(account.env, "/order/placeorder", {
        accountSpec: account.name,
        accountId: account.id,
        action: position.netPos > 0 ? "Sell" : "Buy",
        symbol: name,
        orderQty: qty,
        orderType: "Market",
        isAutomated: false,
      });
      this.snapshots.delete(`${session.id}:${account.env}`);
      const refused = failure(reply, "the closing order");
      return refused ? { ok: false, error: refused } : { ok: true };
    }
    return { ok: false, error: "The position is smaller than that now." };
  }

  async cancel(key: string, orderId: string): Promise<LiveResult> {
    const { session, account } = this.locate(key);
    const id = Number(orderId);
    if (!Number.isInteger(id)) return { ok: false, error: "That order cannot be cancelled here." };
    const reply = await session.client.post<Failure>(account.env, "/order/cancelorder", { orderId: id });
    this.snapshots.delete(`${session.id}:${account.env}`);
    const refused = failure(reply, "the cancel");
    return refused ? { ok: false, error: refused } : { ok: true };
  }

  /** Orders still live after a cancel: not waiting on an entry, and not already being cancelled */
  private async stillWorking(session: SignedInLogin, account: Account, symbol: string | null): Promise<WireOrder[]> {
    const { orders } = await this.openOrders(session, account, symbol, true);
    return orders.filter((o) => o.ordStatus !== WAITING && o.ordStatus !== "PendingCancel");
  }

  /** Cancels the symbol's working orders and leaves its position open. */
  cancelAll(key: string, symbol: string): Promise<LiveResult> {
    return this.clear(key, symbol, false);
  }

  /** Cancels the symbol's working orders, then closes its position at market. */
  flatten(key: string, symbol: string): Promise<LiveResult> {
    return this.clear(key, symbol, true);
  }

  /** Cancels every working order and closes every position in the account. */
  flattenAll(key: string): Promise<LiveResult> {
    return this.clear(key, null, true);
  }

  /**
   * Cancels the working orders for a symbol (or all, given null), then (if
   * `close`) closes the matching positions at market. A stop or target left
   * working after a close outside its bracket can open a new position, so the
   * orders go first.
   */
  private async clear(key: string, symbol: string | null, close: boolean): Promise<LiveResult> {
    const { session, account } = this.locate(key);
    const problems: string[] = [];
    const { orders } = await this.openOrders(session, account, symbol, true);
    // Cancelling an unfilled entry also voids the stop and target waiting on
    // it, and cancelling one side of a bracket can take the other with it, so
    // what counts is what is still working afterwards, not each reply
    for (const order of orders.filter((o) => o.ordStatus !== WAITING)) {
      await this.cancel(key, String(order.id)).catch(() => null);
    }
    // A cancel takes a moment to finish at Tradovate; look again briefly before calling an order stuck
    let left = await this.stillWorking(session, account, symbol);
    for (let tries = 0; left.length > 0 && tries < 3; tries++) {
      await this.sleep(400);
      left = await this.stillWorking(session, account, symbol);
    }
    if (left.length) {
      problems.push(`${left.length} order${left.length === 1 ? "" : "s"} could not be cancelled; check the account.`);
    }
    const snap = await this.snapshot(session, account.env, true);
    for (const position of close ? snap.positions : []) {
      if (position.accountId !== account.id || position.netPos === 0) continue;
      const name = await this.contractName(session, account.env, position.contractId);
      if (symbol !== null && rootOf(name) !== symbol) continue;
      const reply = await session.client.post<Failure>(account.env, "/order/placeorder", {
        accountSpec: account.name,
        accountId: account.id,
        action: position.netPos > 0 ? "Sell" : "Buy",
        symbol: name,
        orderQty: Math.abs(position.netPos),
        orderType: "Market",
        isAutomated: false,
      });
      const refused = failure(reply, "the closing order");
      if (refused) problems.push(refused);
    }
    this.snapshots.delete(`${session.id}:${account.env}`);
    return problems.length ? { ok: false, error: problems.join(" ") } : { ok: true };
  }
}
