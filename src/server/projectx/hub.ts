import {
  HttpTransportType,
  HubConnectionBuilder,
  HubConnectionState,
  LogLevel,
  type HubConnection,
} from "@microsoft/signalr";
import { sideOf } from "@/lib/market/orderflow";
import type { ProjectXConfig } from "./config";

// Server only. One shared connection to ProjectX's market hub. Every browser
// tab that wants live prices listens to this one connection through
// /api/feed/stream instead of opening its own.

export interface LiveTrade {
  symbol: string;
  price: number;
  size: number;
  /** Unix seconds, fractional */
  time: number;
  /** ProjectX's mark, +1 Buy or −1 Sell, when it gives one (the order flow recorder reads it; the browser is not sent it) */
  side?: 1 | -1;
  /** This server's count, higher for every trade it hands on (and after a restart, as it starts from the clock) */
  n?: number;
}

/** The best bid and ask, as ProjectX pushes them */
export interface LiveQuote {
  symbol: string;
  bid: number;
  ask: number;
  /** Unix seconds, fractional */
  time: number;
}

export type HubStatus = "idle" | "connecting" | "connected" | "reconnecting" | "failed";

type TradeListener = (trade: LiveTrade) => void;
/** Told when the connection drops (`down`) and when it is back after a drop (`back`), so pages can say so and fill in */
export type HubChange = "down" | "back";
type ChangeListener = (change: HubChange) => void;

/**
 * How long a start may take. A start that never answered (30 Nov 2026) left every later subscriber waiting on it, so no
 * page could bring the stream back until the app restarted
 */
export const START_LIMIT_MS = 20_000;

/** Waits before starting a closed connection again: 1 s, doubling to 30 s */
export function restartDelay(tries: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.min(tries, 5));
}

/**
 * Raised whenever MarketHub's behaviour changes. The hub is kept on globalThis across development reloads, so a hub
 * made by older code keeps running it, and the connections it started, until the server restarts (2 Dec 2026: a dev
 * server started before the stray-connection fix closed every page's stream every 2 s for hours and delivered no
 * prices). Such a hub cannot be mended in place, as its strays are held by nothing, so the server says to restart.
 */
export const HUB_CODE = 5;

/** How long the connection is kept after the last page stops listening, for the page opening its stream again */
export const STOP_GRACE_MS = 10_000;

/**
 * ProjectX sends one login's live prices to one session at a time: the last to connect and subscribe. The session that
 * loses them is told "GatewayMarketDataReplaced" and keeps its connection, with no more trades (11 Dec 2026: the public
 * edition beside the trader's own app on one TopstepX login read "connected" for two hours with no candle moving, and
 * each took the prices from the other 45 times in a week). A new subscription on the same connection does not bring
 * them back, only a new connection does (tried the same day).
 */
export const REPLACED =
  "Another session on this ProjectX login took the live prices (another copy of the app, or another computer). One login's prices go to one session at a time.";
/** A hub set to keep the prices reconnects this long after losing them */
export const RETAKE_AFTER_MS = 1_500;

/**
 * How long a connection must stay up before the waits between restarts go back to 1 s. Until 4 Dec 2026 a start that
 * succeeded reset them at once, so a connection ProjectX closed as it subscribed was opened again every second, for good
 */
export const SETTLED_MS = 30_000;
type QuoteListener = (quote: LiveQuote) => void;

interface Subscription<L> {
  symbol: string;
  contractId: string;
  listeners: Set<L>;
}

interface WireTrade {
  price?: number;
  volume?: number;
  timestamp?: string;
  /** TradeLogType: 0 Buy, 1 Sell */
  type?: number;
}

interface WireQuote {
  bestBid?: number;
  bestAsk?: number;
  timestamp?: string;
  lastUpdated?: string;
}

/** A trade event carries one trade or a batch of them, depending on the firm's setup. */
export function parseTrades(symbol: string, payload: unknown, receivedAt: number): LiveTrade[] {
  const items = (Array.isArray(payload) ? payload : [payload]) as (WireTrade | null)[];
  const trades: LiveTrade[] = [];
  for (const item of items) {
    if (!item || typeof item.price !== "number" || !Number.isFinite(item.price)) continue;
    const stamped = item.timestamp ? Date.parse(item.timestamp) : Number.NaN;
    const trade: LiveTrade = {
      symbol,
      price: item.price,
      size: typeof item.volume === "number" && item.volume > 0 ? item.volume : 0,
      time: (Number.isFinite(stamped) ? stamped : receivedAt) / 1000,
    };
    const side = sideOf(item.type);
    if (side) trade.side = side;
    trades.push(trade);
  }
  return trades;
}

/**
 * A quote event's best bid and ask on top of the last ones known (an event may carry only what changed); null until both
 * are known
 */
export function parseQuote(symbol: string, payload: unknown, last: LiveQuote | undefined, receivedAt: number): LiveQuote | null {
  const item = (Array.isArray(payload) ? payload[payload.length - 1] : payload) as WireQuote | null;
  if (!item) return null;
  const bid = typeof item.bestBid === "number" && item.bestBid > 0 ? item.bestBid : last?.bid;
  const ask = typeof item.bestAsk === "number" && item.bestAsk > 0 ? item.bestAsk : last?.ask;
  if (!bid || !ask) return null;
  const stamp = item.timestamp ?? item.lastUpdated;
  const stamped = stamp ? Date.parse(stamp) : Number.NaN;
  return { symbol, bid, ask, time: (Number.isFinite(stamped) ? stamped : receivedAt) / 1000 };
}

export class MarketHub {
  private connection: HubConnection | null = null;
  private starting: Promise<void> | null = null;
  private readonly subscriptions = new Map<string, Subscription<TradeListener>>();
  private readonly quoteSubscriptions = new Map<string, Subscription<QuoteListener>>();
  private readonly lastQuotes = new Map<string, LiveQuote>();
  private state: HubStatus = "idle";
  private lastError: string | null = null;
  private lastTradeAt: number | null = null;
  private count = Date.now() * 1_000;
  private readonly changeListeners = new Set<ChangeListener>();
  /** Set while the connection is down with charts still wanting prices; cleared once it is back */
  private wasDown = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTries = 0;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  /** ProjectX is sending this login's prices to another session: connected, with no trades coming */
  private replaced = false;
  /** Which version of this code made the hub (see HUB_CODE) */
  readonly code = HUB_CODE;

  constructor(
    private readonly config: ProjectXConfig,
    private readonly getToken: () => Promise<string>,
    private readonly resolveContract: (symbol: string) => Promise<string>,
    /** Drops the session token, so the next connect signs in again (after ProjectX logs the session out) */
    private readonly forgetToken: () => void = () => {},
    private readonly createConnection: (url: string, getToken: () => Promise<string>) => HubConnection = buildConnection,
    /**
     * Take the prices back whenever another session takes them (PROJECTX_KEEP_PRICES=on). Off unless asked: two copies
     * both set to keep them would take them from each other without end, held only by the restart delays
     */
    private readonly keepPrices: boolean = false,
  ) {}

  /** Listens for the connection dropping and coming back. Returns the way to stop. */
  onChange(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private wanted(): boolean {
    return this.subscriptions.size + this.quoteSubscriptions.size > 0;
  }

  private tell(change: HubChange): void {
    if (change === "down") {
      if (this.wasDown || !this.wanted()) return;
      this.wasDown = true;
    } else {
      if (!this.wasDown) return;
      this.wasDown = false;
    }
    for (const listener of this.changeListeners) listener(change);
  }

  /**
   * A connection closed for good (ProjectX logged the session out, or automatic reconnection stopped) is started again
   * while any chart still wants prices. Until 30 Nov 2026 it was left closed: the stream read "failed" from 01:03 and
   * no candle moved until the app restarted.
   */
  private restartLater(): void {
    if (this.restartTimer || !this.wanted()) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.wanted() || this.connection) return;
      // A start that fails schedules the next itself
      this.ensureStarted().catch(() => {});
    }, restartDelay(this.restartTries));
    this.restartTries += 1;
    (this.restartTimer as { unref?: () => void }).unref?.();
  }

  /** The waits between restarts start again from 1 s once a connection has stayed up a while */
  private settleLater(connection: HubConnection): void {
    const timer = setTimeout(() => {
      if (this.connection === connection && connection.state === HubConnectionState.Connected) this.restartTries = 0;
    }, SETTLED_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  status(): { state: HubStatus; error: string | null; symbols: string[]; lastTradeAt: number | null } {
    return {
      state: this.state,
      error: this.lastError,
      symbols: [...this.subscriptions.values()].map((s) => s.symbol),
      lastTradeAt: this.lastTradeAt,
    };
  }

  /** Starts delivering a symbol's trades to `listener`. Returns the way to stop. */
  async subscribe(symbol: string, listener: TradeListener): Promise<() => void> {
    const contractId = await this.resolveContract(symbol);
    let subscription = this.subscriptions.get(contractId);
    const isNew = !subscription;
    if (!subscription) {
      subscription = { symbol, contractId, listeners: new Set() };
      this.subscriptions.set(contractId, subscription);
    }
    subscription.listeners.add(listener);

    await this.ensureStarted();
    if (isNew) await this.send("SubscribeContractTrades", contractId);

    const owned = subscription;
    return () => {
      owned.listeners.delete(listener);
      if (owned.listeners.size > 0) return;
      this.subscriptions.delete(contractId);
      void this.send("UnsubscribeContractTrades", contractId);
      this.stopWhenUnused();
    };
  }

  /** Starts delivering a symbol's best bid and ask to `listener`. Returns the way to stop. */
  async subscribeQuotes(symbol: string, listener: QuoteListener): Promise<() => void> {
    const contractId = await this.resolveContract(symbol);
    let subscription = this.quoteSubscriptions.get(contractId);
    const isNew = !subscription;
    if (!subscription) {
      subscription = { symbol, contractId, listeners: new Set() };
      this.quoteSubscriptions.set(contractId, subscription);
    }
    subscription.listeners.add(listener);

    await this.ensureStarted();
    if (isNew) await this.send("SubscribeContractQuotes", contractId);

    const owned = subscription;
    return () => {
      owned.listeners.delete(listener);
      if (owned.listeners.size > 0) return;
      this.quoteSubscriptions.delete(contractId);
      this.lastQuotes.delete(contractId);
      void this.send("UnsubscribeContractQuotes", contractId);
      this.stopWhenUnused();
    };
  }

  /**
   * The connection is put away STOP_GRACE_MS after the last listener leaves, not at once: a page's stream is closed and
   * opened again (a reload, the hub coming back, a chart's markets changing), and each close stopped the connection and
   * each open started another
   */
  private stopWhenUnused(): void {
    if (this.wanted() || this.stopTimer) return;
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (!this.wanted()) void this.stop();
    }, STOP_GRACE_MS);
    (this.stopTimer as { unref?: () => void }).unref?.();
  }

  private async ensureStarted(): Promise<void> {
    // Connected, or reconnecting by itself (onreconnected subscribes everything again): nothing to start. A second
    // connection was started beside one still reconnecting before 30 Nov 2026
    if (this.connection && this.connection.state !== HubConnectionState.Disconnected) return;
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    this.state = "connecting";
    this.lastError = null;
    const connection = this.createConnection(`${this.config.rtcUrl}/hubs/market`, () => this.getToken());

    // ProjectX logs a session out (seen at about 00:46 ET on 29 and 30 Nov 2026) and then closes the connection: the
    // token is dropped so reconnecting signs in again rather than offering the one it refused
    connection.on("GatewayLogout", () => {
      if (this.connection === connection) console.warn("[projectx] ProjectX logged the market stream's session out; signing in again");
      this.forgetToken();
    });

    connection.on("GatewayMarketDataReplaced", () => {
      if (this.connection !== connection) return;
      if (this.keepPrices) {
        console.warn("[projectx] Another session took this login's live prices; reconnecting to take them back");
        const timer = setTimeout(() => this.takeBack(connection), RETAKE_AFTER_MS);
        (timer as { unref?: () => void }).unref?.();
        return;
      }
      console.warn(`[projectx] ${REPLACED}`);
      this.replaced = true;
      this.lastError = REPLACED;
      this.tell("down");
    });

    connection.on("GatewayTrade", (contractId: string, payload: unknown) => {
      const subscription = this.subscriptions.get(contractId);
      if (!subscription) return;
      // Trades again after another session had them (it left, or this one subscribed last): pages fill in what they missed
      if (this.replaced && this.connection === connection) {
        this.replaced = false;
        this.lastError = null;
        this.tell("back");
      }
      const receivedAt = Date.now();
      for (const trade of parseTrades(subscription.symbol, payload, receivedAt)) {
        this.lastTradeAt = receivedAt;
        trade.n = this.count += 1;
        for (const listener of subscription.listeners) listener(trade);
      }
    });
    connection.on("GatewayQuote", (contractId: string, payload: unknown) => {
      const subscription = this.quoteSubscriptions.get(contractId);
      if (!subscription) return;
      const quote = parseQuote(subscription.symbol, payload, this.lastQuotes.get(contractId), Date.now());
      if (!quote) return;
      this.lastQuotes.set(contractId, quote);
      for (const listener of subscription.listeners) listener(quote);
    });
    // A connection this hub has put away, or never took on, is not its: it is stopped, and says nothing. A stray one
    // reconnecting told every page "back", which closes their streams, so on 2 Dec 2026 a dev server's pages lost
    // their prices every two seconds for hours, and its strays shared one token, knocking each other off
    const stray = () => {
      if (this.connection === connection) return false;
      void connection.stop().catch(() => {});
      return true;
    };
    connection.onreconnecting((error) => {
      if (stray()) return;
      this.state = "reconnecting";
      this.lastError = error?.message ?? null;
      this.tell("down");
    });
    connection.onreconnected(() => {
      if (stray()) return;
      this.state = "connected";
      this.lastError = null;
      this.replaced = false;
      this.tell("back");
      // Subscriptions do not survive a reconnect
      for (const { contractId } of this.subscriptions.values()) {
        void this.send("SubscribeContractTrades", contractId);
      }
      for (const { contractId } of this.quoteSubscriptions.values()) {
        void this.send("SubscribeContractQuotes", contractId);
      }
    });
    connection.onclose((error) => {
      // A connection stop() put away is not this hub's any more: nothing to do
      if (this.connection !== connection) return;
      this.connection = null;
      this.state = this.wanted() ? "failed" : "idle";
      this.lastError = error?.message ?? "ProjectX closed the connection without a reason";
      console.warn(`[projectx] The market stream was closed: ${this.lastError}`);
      this.tell("down");
      this.restartLater();
    });

    try {
      await withinTime(connection.start(), START_LIMIT_MS);
    } catch (error) {
      void connection.stop().catch(() => {});
      this.state = "failed";
      this.lastError = error instanceof Error ? error.message : String(error);
      this.tell("down");
      this.restartLater();
      throw error;
    }
    // Nothing wants prices any more (the last page left while it started), or another connection is in its place: it is
    // not taken on, so it can never become a stray
    if (!this.wanted() || (this.connection && this.connection !== connection)) {
      void connection.stop().catch(() => {});
      if (!this.connection) this.state = "idle";
      return;
    }
    this.connection = connection;
    this.state = "connected";
    this.replaced = false;
    for (const { contractId } of this.subscriptions.values()) {
      await this.send("SubscribeContractTrades", contractId);
    }
    for (const { contractId } of this.quoteSubscriptions.values()) {
      await this.send("SubscribeContractQuotes", contractId);
    }
    // Closed while subscribing (4 Dec 2026: ProjectX closed a dev server's connection as each market was subscribed, and
    // pages were told "back" all the same, so their streams were closed and opened again every second, flashing Live):
    // its close has told pages it is down and started it again
    if (this.connection !== connection || connection.state !== HubConnectionState.Connected) return;
    this.tell("back");
    this.settleLater(connection);
  }

  /** Whether prices are coming in: the connection is up and the prices are this session's (a page's stream says Live only then) */
  isUp(): boolean {
    return this.connection?.state === HubConnectionState.Connected && !this.replaced;
  }

  /** Puts a connection that lost the prices away and starts another, which takes them back as it subscribes */
  private takeBack(connection: HubConnection): void {
    if (this.connection !== connection) return;
    this.connection = null;
    void connection.stop().catch(() => {});
    this.state = this.wanted() ? "failed" : "idle";
    this.lastError = "Taking the live prices back from another session on this ProjectX login";
    this.tell("down");
    this.restartLater();
  }

  private async send(method: string, contractId: string): Promise<void> {
    if (this.connection?.state !== HubConnectionState.Connected) return;
    try {
      await this.connection.invoke(method, contractId);
    } catch (error) {
      // An invocation cut off by the connection closing says nothing the close did not (its reason is kept)
      if (this.connection?.state === HubConnectionState.Connected) this.lastError = error instanceof Error ? error.message : String(error);
    }
  }

  private async stop(): Promise<void> {
    const connection = this.connection;
    this.connection = null;
    this.state = "idle";
    this.wasDown = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.restartTries = 0;
    await connection?.stop().catch(() => {});
  }
}

function buildConnection(url: string, getToken: () => Promise<string>): HubConnection {
  return new HubConnectionBuilder()
    .withUrl(url, {
      skipNegotiation: true,
      transport: HttpTransportType.WebSockets,
      // Asked for on every (re)connect, so a renewed token is picked up
      accessTokenFactory: getToken,
      timeout: 10_000,
    })
    .withAutomaticReconnect({
      // Keep trying while the connection is only dropped, backing off to 30 seconds; a close for good is restartLater's
      nextRetryDelayInMilliseconds: (context) => restartDelay(context.previousRetryCount),
    })
    .configureLogging(LogLevel.Warning)
    .build();
}

function withinTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`ProjectX's market hub did not answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
