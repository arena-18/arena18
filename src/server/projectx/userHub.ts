import {
  HttpTransportType,
  HubConnectionBuilder,
  HubConnectionState,
  LogLevel,
  type HubConnection,
} from "@microsoft/signalr";
import type { ProjectXConfig } from "./config";
import type { ProjectXRest } from "./rest";

// Server only. ProjectX's user hub: each watched account's working orders and
// open positions pushed the moment they change, so the chart and Risk-Sync
// read them from memory instead of asking ProjectX every couple of seconds
// (it allows 200 requests a minute), and a fill is seen at once.
// Reference: https://gateway.docs.projectx.com/docs/realtime/
//
// The pushed picture is only used while it can be trusted: once an account
// has been read from ProjectX after subscribing (events during that read are
// replayed on top), while the connection is up, and while the once-a-minute
// check against ProjectX keeps succeeding. Otherwise callers read ProjectX
// directly, as they did before.

/** An order as ProjectX sends it, on the hub or from Order/searchOpen */
export interface FeedOrder {
  id: number;
  accountId?: number;
  contractId: string;
  /** 1 limit, 2 market, 3 stop-limit, 4 stop, 5 trailing stop */
  type: number;
  /** 0 buy, 1 sell */
  side: number;
  size: number;
  limitPrice: number | null;
  stopPrice: number | null;
  /** 1 open, 2 filled, 3 cancelled, 4 expired, 5 rejected, 6 pending; absent from Order/searchOpen, which lists only open ones */
  status?: number;
}

/** A position as ProjectX sends it, on the hub or from Position/searchOpen */
export interface FeedPosition {
  accountId?: number;
  contractId: string;
  /** 1 long, 2 short */
  type: number;
  size: number;
  averagePrice: number;
}

export interface AccountPicture {
  orders: FeedOrder[];
  positions: FeedPosition[];
}

type Event = { kind: "order"; order: FeedOrder } | { kind: "position"; position: FeedPosition };

/** Still working: open, or pending on its way in */
const WORKING = new Set([1, 6]);
/** How often each account is read from ProjectX to confirm the pushed picture */
export const RESYNC_MS = 60_000;
/** A picture not confirmed for this long (the checks are failing) is not trusted */
const TRUSTED_FOR_MS = 150_000;

interface Entry {
  synced: boolean;
  syncedAt: number;
  orders: Map<number, FeedOrder>;
  positions: Map<string, FeedPosition>;
  /** Events that arrive while the account is being read, replayed on top of what the read returns */
  buffer: Event[] | null;
  /** Fills seen, so a cached list of fills can tell it is out of date */
  trades: number;
}

/**
 * Each hub event carries one item, a batch, or (in some ProjectX set-ups)
 * items wrapped as { action, data }; all come out as plain items.
 */
export function unwrap(payload: unknown): Record<string, unknown>[] {
  const items = Array.isArray(payload) ? payload : [payload];
  const out: Record<string, unknown>[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (!("id" in record) && record.data && typeof record.data === "object") out.push(...unwrap(record.data));
    else out.push(record);
  }
  return out;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function toOrder(item: Record<string, unknown>): FeedOrder | null {
  if (!isNumber(item.id) || typeof item.contractId !== "string" || !isNumber(item.type) || !isNumber(item.side) || !isNumber(item.size)) return null;
  return {
    id: item.id,
    accountId: isNumber(item.accountId) ? item.accountId : undefined,
    contractId: item.contractId,
    type: item.type,
    side: item.side,
    size: item.size,
    limitPrice: isNumber(item.limitPrice) ? item.limitPrice : null,
    stopPrice: isNumber(item.stopPrice) ? item.stopPrice : null,
    status: isNumber(item.status) ? item.status : undefined,
  };
}

function toPosition(item: Record<string, unknown>): FeedPosition | null {
  if (typeof item.contractId !== "string" || !isNumber(item.type) || !isNumber(item.size)) return null;
  return {
    accountId: isNumber(item.accountId) ? item.accountId : undefined,
    contractId: item.contractId,
    type: item.type,
    size: item.size,
    averagePrice: isNumber(item.averagePrice) ? item.averagePrice : 0,
  };
}

/** The pushed picture of each watched account: kept apart from the connection so it can be tested alone. */
export class AccountBook {
  private readonly entries = new Map<number, Entry>();

  private entry(accountId: number): Entry {
    let entry = this.entries.get(accountId);
    if (!entry) {
      entry = { synced: false, syncedAt: 0, orders: new Map(), positions: new Map(), buffer: null, trades: 0 };
      this.entries.set(accountId, entry);
    }
    return entry;
  }

  watched(): number[] {
    return [...this.entries.keys()];
  }

  /** Starts keeping an account; not trusted until its first read from ProjectX */
  add(accountId: number): void {
    this.entry(accountId);
  }

  /** A read from ProjectX is starting: events from now on are also kept to replay on top of it */
  beginSync(accountId: number): void {
    this.entry(accountId).buffer = [];
  }

  finishSync(accountId: number, picture: AccountPicture, at: number): void {
    const entry = this.entry(accountId);
    const events = entry.buffer ?? [];
    entry.orders = new Map(picture.orders.map((order) => [order.id, order]));
    entry.positions = new Map(picture.positions.filter((p) => p.size > 0).map((p) => [p.contractId, p]));
    entry.buffer = null;
    for (const event of events) this.put(entry, event);
    entry.synced = true;
    entry.syncedAt = at;
  }

  failSync(accountId: number): void {
    this.entry(accountId).buffer = null;
  }

  /** The connection dropped: events may be missed until each account is read again */
  distrustAll(): void {
    for (const entry of this.entries.values()) {
      entry.synced = false;
      entry.buffer = null;
    }
  }

  /** Applies an order event; returns the watched accounts it changed */
  order(payload: unknown): number[] {
    return this.apply(payload, (item) => {
      const order = toOrder(item);
      return order && { kind: "order", order };
    });
  }

  position(payload: unknown): number[] {
    return this.apply(payload, (item) => {
      const position = toPosition(item);
      return position && { kind: "position", position };
    });
  }

  /** A fill: counted, so fill lists cached before it are read again */
  trade(payload: unknown): number[] {
    const accounts = new Set<number>();
    for (const item of unwrap(payload)) {
      const entry = isNumber(item.accountId) ? this.entries.get(item.accountId) : undefined;
      if (!entry) continue;
      entry.trades += 1;
      accounts.add(item.accountId as number);
    }
    return [...accounts];
  }

  private apply(payload: unknown, read: (item: Record<string, unknown>) => Event | null): number[] {
    const accounts = new Set<number>();
    for (const item of unwrap(payload)) {
      const event = read(item);
      const accountId = event?.kind === "order" ? event.order.accountId : event?.position.accountId;
      const entry = accountId === undefined ? undefined : this.entries.get(accountId);
      if (!event || !entry || accountId === undefined) continue;
      this.put(entry, event);
      entry.buffer?.push(event);
      accounts.add(accountId);
    }
    return [...accounts];
  }

  private put(entry: Entry, event: Event): void {
    if (event.kind === "order") {
      const { order } = event;
      if (order.status === undefined || WORKING.has(order.status)) entry.orders.set(order.id, order);
      else entry.orders.delete(order.id);
    } else {
      const { position } = event;
      if (position.size > 0 && (position.type === 1 || position.type === 2)) entry.positions.set(position.contractId, position);
      else entry.positions.delete(position.contractId);
    }
  }

  /** The account's working orders and open positions, or null when the pushed picture cannot be trusted */
  picture(accountId: number, now: number): AccountPicture | null {
    const entry = this.entries.get(accountId);
    if (!entry?.synced || now - entry.syncedAt > TRUSTED_FOR_MS) return null;
    return { orders: [...entry.orders.values()], positions: [...entry.positions.values()] };
  }

  trades(accountId: number): number {
    return this.entries.get(accountId)?.trades ?? 0;
  }

  inStep(now: number): number {
    return [...this.entries.values()].filter((e) => e.synced && now - e.syncedAt <= TRUSTED_FOR_MS).length;
  }
}

export type UserHubState = "idle" | "connecting" | "connected" | "reconnecting" | "failed";

export interface UserHubStatus {
  state: UserHubState;
  error: string | null;
  /** Accounts watched, and how many of them the pushed picture is trusted for */
  accounts: number;
  inStep: number;
  lastEventAt: number | null;
}

/** What the trading layer needs from the hub (so tests can stand in for it) */
export interface AccountFeed {
  /** Starts pushing this account's orders and positions; returns at once */
  watch(accountId: number): void;
  picture(accountId: number): AccountPicture | null;
  /** Fills seen for the account since the app started */
  trades(accountId: number): number;
}

export class UserHub implements AccountFeed {
  private readonly book = new AccountBook();
  private connection: HubConnection | null = null;
  private starting: Promise<void> | null = null;
  private state: UserHubState = "idle";
  private lastError: string | null = null;
  private lastEventAt: number | null = null;
  private readonly listeners = new Set<(accountId: number) => void>();
  private resyncTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly config: ProjectXConfig,
    private readonly rest: ProjectXRest,
    private readonly now: () => number = Date.now,
  ) {}

  status(): UserHubStatus {
    return {
      state: this.state,
      error: this.lastError,
      accounts: this.book.watched().length,
      inStep: this.connected() ? this.book.inStep(this.now()) : 0,
      lastEventAt: this.lastEventAt,
    };
  }

  /** Called with an account whenever its orders, positions or fills change. Returns the way to stop. */
  onChange(listener: (accountId: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  watch(accountId: number): void {
    if (this.book.watched().includes(accountId)) return;
    this.book.add(accountId);
    // Checks each account against ProjectX once a minute, and starts the connection again if it closed for good
    this.resyncTimer ??= setInterval(() => void this.resyncAll(), RESYNC_MS);
    void this.ensureStarted()
      .then(() => this.subscribe(accountId))
      .catch(() => {
        // Stays unwatched-in-step; callers read ProjectX directly, and the next reconnect tries again
      });
  }

  picture(accountId: number): AccountPicture | null {
    return this.connected() ? this.book.picture(accountId, this.now()) : null;
  }

  trades(accountId: number): number {
    return this.book.trades(accountId);
  }

  private connected(): boolean {
    return this.connection?.state === HubConnectionState.Connected;
  }

  /** `pushed` for a change ProjectX pushed; a read that corrected the picture tells listeners too, but is not a change seen */
  private changed(accounts: number[], pushed = true): void {
    if (!accounts.length) return;
    if (pushed) this.lastEventAt = this.now();
    for (const accountId of accounts) for (const listener of this.listeners) listener(accountId);
  }

  private async ensureStarted(): Promise<void> {
    if (this.connected()) return;
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    this.state = "connecting";
    this.lastError = null;
    const connection = new HubConnectionBuilder()
      .withUrl(`${this.config.rtcUrl}/hubs/user`, {
        skipNegotiation: true,
        transport: HttpTransportType.WebSockets,
        // Asked for on every (re)connect, so a renewed token is picked up
        accessTokenFactory: () => this.rest.getToken(),
        timeout: 10_000,
      })
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: (context) => Math.min(30_000, 1_000 * 2 ** Math.min(context.previousRetryCount, 5)),
      })
      .configureLogging(LogLevel.Warning)
      .build();

    // ProjectX logs a session out and then closes the connection: sign in again rather than offer the refused token
    connection.on("GatewayLogout", () => this.rest.forgetToken());
    connection.on("GatewayUserOrder", (payload: unknown) => this.changed(this.book.order(payload)));
    connection.on("GatewayUserPosition", (payload: unknown) => this.changed(this.book.position(payload)));
    connection.on("GatewayUserTrade", (payload: unknown) => this.changed(this.book.trade(payload)));
    connection.onreconnecting((error) => {
      this.state = "reconnecting";
      this.lastError = error?.message ?? null;
      this.book.distrustAll();
    });
    connection.onreconnected(() => {
      this.state = "connected";
      this.lastError = null;
      // Subscriptions do not survive a reconnect, and anything may have changed meanwhile
      for (const accountId of this.book.watched()) void this.subscribe(accountId);
    });
    connection.onclose((error) => {
      this.state = "failed";
      this.lastError = error?.message ?? null;
      this.book.distrustAll();
      if (this.connection === connection) this.connection = null;
    });

    try {
      await connection.start();
    } catch (error) {
      this.state = "failed";
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
    this.connection = connection;
    this.state = "connected";
  }

  /** Subscribes to an account's orders, positions and fills, then reads it once from ProjectX to start from */
  private async subscribe(accountId: number): Promise<void> {
    const connection = this.connection;
    if (!connection || connection.state !== HubConnectionState.Connected) return;
    try {
      await connection.invoke("SubscribeOrders", accountId);
      await connection.invoke("SubscribePositions", accountId);
      await connection.invoke("SubscribeTrades", accountId);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return;
    }
    await this.sync(accountId);
  }

  private async resyncAll(): Promise<void> {
    if (!this.connected()) {
      // Closed for good (automatic reconnection gave up): start again
      if (!this.connection && this.book.watched().length) {
        await this.ensureStarted().catch(() => {});
        if (this.connected()) for (const accountId of this.book.watched()) await this.subscribe(accountId);
      }
      return;
    }
    for (const accountId of this.book.watched()) await this.sync(accountId);
  }

  /** Reads the account from ProjectX and takes that as the picture, with anything pushed meanwhile on top */
  private async sync(accountId: number): Promise<void> {
    this.book.beginSync(accountId);
    try {
      const [orders, positions] = await Promise.all([
        this.rest.read<{ orders?: FeedOrder[] }>("/api/Order/searchOpen", { accountId }),
        this.rest.read<{ positions?: FeedPosition[] }>("/api/Position/searchOpen", { accountId }),
      ]);
      this.book.finishSync(accountId, { orders: orders.orders ?? [], positions: positions.positions ?? [] }, this.now());
      this.changed([accountId], false);
    } catch {
      // Too many requests or a blip: the picture ages, and is dropped if the checks keep failing
      this.book.failSync(accountId);
    }
  }
}
