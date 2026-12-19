import { applyTrade } from "./aggregate";
import { timed } from "../perfWatch";
import { setFeedStatus } from "./feedStatus";
import { browserTurn, type StreamTurn } from "./streamTurn";
import type { Bar, BarsOptions, MarketDataFeed, Print, Quote, Timeframe, Unsubscribe } from "./types";

// Real market data, by way of this app's own server (/api/feed/*), which
// holds the provider credentials and the single connection to the provider.
// History arrives as bars; live prices arrive as trades, which are folded
// into the bar being built for whatever timeframe each chart is showing.

interface Trade {
  symbol: string;
  price: number;
  size: number;
  /** Unix seconds */
  time: number;
  /** ProjectX's Buy (+1) or Sell (−1) mark, when it gives one */
  side?: 1 | -1;
  /** The server's count, higher for every trade: two streams overlapping during a handover never count one twice */
  n?: number;
}

interface BarSubscription {
  symbol: string;
  timeframe: Timeframe;
  last: Bar | undefined;
  /** Trades at or before this moment are already inside `last` */
  seededAt: number;
  /** Nothing missed since `seededAt`: its market has been on an open stream since */
  inStep: boolean;
  /** The stream dropped since, so its bars are read again however fresh they look */
  lost: boolean;
  onBar: (bar: Bar) => void;
}

interface QuoteSubscription {
  symbol: string;
  onQuote: (quote: Quote) => void;
}

interface PrintSubscription {
  symbol: string;
  onPrint: (print: Print) => void;
}

/** One stream and the markets on it */
interface Link {
  stream: TradeStream;
  key: string;
  symbols: Set<string>;
  open: boolean;
  /** When it was asked for, and when anything last came on it (ms) */
  askedAt: number;
  heardAt: number;
}

/** Minimal surface of EventSource, so tests can supply their own */
export interface TradeStream {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  /** 2 once the browser has given up on it (EventSource.CLOSED) */
  readonly readyState?: number;
  close(): void;
}

export interface RemoteFeedOptions {
  label: string;
  fetcher?: typeof fetch;
  openStream?: (url: string) => TradeStream;
  /** Which tab keeps the stream (streamTurn.ts); every tab, where not given and there is no browser */
  turn?: StreamTurn;
}

const RESTREAM_DELAY_MS = 50;
/** After the server turns the stream away, how long before asking again */
const REOPEN_MS = 3_000;
const CLOSED = 2;
const CATCH_UP_BARS = 300;
/** Trades this close before a history load may or may not be in it; they are applied */
const SEED_TOLERANCE_S = 2;
/** Bars older than this when the stream first opens are filled in from the server (15 Oct 2026) */
const SEED_STALE_S = 3;
/** Fill-ins asked again while the server's bars are still behind, this far apart */
const REFILLS = 6;
const REFILL_MS = 5_000;
/** A tab out of view, and not the one looked at last, lets its stream go after this long (streamTurn.ts) */
const STANDBY_MS = 5_000;
/**
 * Bars for charts loading at once. A browser opens six connections to the app in all, for the prices, the bars and the
 * orders alike. On 17 Dec 2026 the trader's price stood still on a page saying "Live": ProjectX's limit on history was
 * holding bar loads up for 30 s at a time, they had every connection, and a market switch had closed the price stream to
 * open another, which waited behind them (36 s and more on the stand-in). Three, with one background load and the
 * stream, leave one for an order.
 */
export const FOREGROUND_LOADS = 3;
/** The server sends a beat every 15 s through a quiet market: nothing at all for this long is a dead stream */
export const QUIET_MS = 40_000;
/** A stream asked for and not open after this long: the badge stops saying Live */
export const SLOW_OPEN_MS = 5_000;
const WATCH_MS = 2_500;

export class RemoteFeed implements MarketDataFeed {
  readonly id = "remote";
  readonly kind = "realtime" as const;
  readonly label: string;

  private readonly fetcher: typeof fetch;
  private readonly openStream: (url: string) => TradeStream;
  private readonly seeds = new Map<string, { bar: Bar | undefined; at: number }>();
  private readonly barSubs = new Set<BarSubscription>();
  private readonly quoteSubs = new Set<QuoteSubscription>();
  private readonly printSubs = new Set<PrintSubscription>();
  private link: Link | null = null;
  /** The stream that will take over from `link`, which goes on delivering until this one does */
  private pending: Link | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;
  private restream: ReturnType<typeof setTimeout> | null = null;
  private reopen: ReturnType<typeof setTimeout> | null = null;
  /** The current stream broke: the browser is bringing it back, or another is opened */
  private dropped = false;
  /** The last trade taken of each market, by the server's count */
  private readonly taken = new Map<string, number>();
  /** Another fill-in while the server's bars are still behind (its top-up refused), and how many are left */
  private refill: ReturnType<typeof setTimeout> | null = null;
  private refills = 0;
  private filling = false;
  private fillAgain = false;
  /** Goes up with every drop, so a fill-in asked for before one does not count for after it */
  private epoch = 0;
  /** The stream let go while the tab is out of view, and opened again on its return (everything since filled in) */
  private readonly turn: StreamTurn;
  private standby: ReturnType<typeof setTimeout> | null = null;
  private resting = false;

  constructor(options: RemoteFeedOptions) {
    this.label = options.label;
    this.fetcher = options.fetcher ?? ((...args) => fetch(...args));
    this.openStream = options.openStream ?? ((url) => new EventSource(url));
    this.turn = options.turn ?? browserTurn();
    this.turn.watch(() => this.onTurn());
    this.onTurn();
  }

  /** Out of view and not looked at last: the stream goes after STANDBY_MS; back in turn, it opens again */
  private onTurn(): void {
    if (this.turn.mine()) {
      if (this.standby) clearTimeout(this.standby);
      this.standby = null;
      if (!this.resting) return;
      this.resting = false;
      this.connect();
      return;
    }
    if (this.standby || this.resting) return;
    this.standby = setTimeout(() => {
      this.standby = null;
      if (this.turn.mine()) return;
      this.resting = true;
      if (this.reopen) clearTimeout(this.reopen);
      this.reopen = null;
      // Every chart misses trades from here until the tab is back
      this.loseAll();
      this.letGo();
    }, STANDBY_MS);
  }

  async getBars(symbol: string, timeframe: Timeframe, options?: BarsOptions): Promise<Bar[]> {
    const { bars, loadedAt } = options?.background
      ? await this.inBackground(() => this.load(symbol, timeframe, options.recent, true, options.signal), options.signal)
      : await this.inForeground(() => this.load(symbol, timeframe, options?.recent, false, options?.signal), options?.first);
    this.seeds.set(`${symbol}:${timeframe}`, { bar: bars[bars.length - 1], at: loadedAt / 1000 });
    return bars;
  }

  /**
   * Background loads go one at a time. A browser opens only six connections
   * to this app at once; when preloads took them all (and waited on the
   * server's background share of ProjectX's limit), the charts' own loads
   * could not even be sent and every chart sat at "Loading chart" (1 Oct 2026).
   */
  private backgroundTurn: Promise<unknown> = Promise.resolve();

  private inBackground<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const turn = this.backgroundTurn.then(() => {
      if (signal?.aborted) throw new DOMException("Called off", "AbortError");
      return work();
    });
    this.backgroundTurn = turn.catch(() => undefined);
    return turn;
  }

  /** Charts' own loads, FOREGROUND_LOADS at a time: those a chart is waiting to show first, then in the order asked */
  private loadsRunning = 0;
  private readonly loadsWaiting: { start: () => void; first: boolean }[] = [];

  private async inForeground<T>(work: () => Promise<T>, first = false): Promise<T> {
    if (this.loadsRunning >= FOREGROUND_LOADS) {
      // Its place is handed over by the load that finishes, so the count stays as it is
      await new Promise<void>((start) => {
        const ahead = first ? this.loadsWaiting.findIndex((w) => !w.first) : -1;
        this.loadsWaiting.splice(ahead < 0 ? this.loadsWaiting.length : ahead, 0, { start, first });
      });
    } else {
      this.loadsRunning += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.loadsWaiting.shift();
      if (next) next.start();
      else this.loadsRunning -= 1;
    }
  }

  private async load(
    symbol: string,
    timeframe: Timeframe,
    recent?: number,
    background = false,
    signal?: AbortSignal,
  ): Promise<{ bars: Bar[]; loadedAt: number }> {
    const query = new URLSearchParams({ symbol, timeframe });
    if (recent) query.set("recent", String(recent));
    if (background) query.set("background", "1");
    const response = await this.fetcher(`/api/feed/bars?${query}`, signal ? { signal } : undefined);
    // Read in timed, for the stall log: a 1m history is about 10 MB
    const text = await response.text();
    const body = timed(`bars json ${symbol} ${timeframe} ${Math.round(text.length / 1024)}kB`, () => JSON.parse(text)) as { bars?: Bar[]; loadedAt?: number; error?: string };
    if (!response.ok || !body.bars) {
      const message = body.error ?? `Could not load ${symbol} history`;
      setFeedStatus({ state: "problem", label: "Data problem", detail: message });
      throw new Error(message);
    }
    return { bars: body.bars, loadedAt: body.loadedAt ?? Date.now() };
  }

  subscribeBars(symbol: string, timeframe: Timeframe, onBar: (bar: Bar) => void): Unsubscribe {
    const seed = this.seeds.get(`${symbol}:${timeframe}`);
    const sub: BarSubscription = {
      symbol,
      timeframe,
      last: seed?.bar,
      seededAt: seed?.at ?? 0,
      // On a stream already running and loaded a moment ago: nothing is missing. Otherwise it is filled in
      inStep: this.streamed(symbol) && (seed?.at ?? 0) >= Date.now() / 1000 - SEED_STALE_S,
      lost: false,
      onBar,
    };
    this.barSubs.add(sub);
    this.scheduleStream();
    return () => {
      this.barSubs.delete(sub);
      this.scheduleStream();
    };
  }

  subscribeQuote(symbol: string, onQuote: (quote: Quote) => void): Unsubscribe {
    const sub: QuoteSubscription = { symbol, onQuote };
    this.quoteSubs.add(sub);
    this.scheduleStream();
    return () => {
      this.quoteSubs.delete(sub);
      this.scheduleStream();
    };
  }

  /** Each trade with its side, from the same stream as the prices (no connection of its own) */
  subscribePrints(symbol: string, onPrint: (print: Print) => void): Unsubscribe {
    const sub: PrintSubscription = { symbol, onPrint };
    this.printSubs.add(sub);
    this.scheduleStream();
    return () => {
      this.printSubs.delete(sub);
      this.scheduleStream();
    };
  }

  private wantedSymbols(): string[] {
    const symbols = new Set<string>();
    for (const sub of this.barSubs) symbols.add(sub.symbol);
    for (const sub of this.quoteSubs) symbols.add(sub.symbol);
    for (const sub of this.printSubs) symbols.add(sub.symbol);
    return [...symbols].sort();
  }

  /** Subscriptions tend to change in bursts (a chart switching symbol), so wait for them to settle. */
  private scheduleStream(): void {
    if (this.restream) clearTimeout(this.restream);
    this.restream = setTimeout(() => {
      this.restream = null;
      this.connect();
    }, RESTREAM_DELAY_MS);
  }

  private connect(): void {
    if (this.reopen) clearTimeout(this.reopen);
    this.reopen = null;
    if (this.resting) return;
    const key = this.wantedSymbols().join(",");
    if (!key) {
      this.letGo();
      return;
    }
    if (this.link?.key === key && !this.dropped) {
      this.pending?.stream.close();
      this.pending = null;
      // A chart added on a market already streaming may have bars from a kept copy
      void this.fillIn();
      return;
    }
    if ((this.pending ?? this.link)?.key === key) return;
    this.pending?.stream.close();
    this.pending = null;
    const next = this.start(key);
    // The stream there is goes on until the new one delivers: closing it first left every chart still for as long as the
    // new one took to open
    if (this.link && !this.dropped) this.pending = next;
    else {
      this.link?.stream.close();
      this.link = next;
      this.dropped = false;
    }
    this.watch ??= setInterval(() => this.check(), WATCH_MS);
  }

  private start(key: string): Link {
    const stream = this.openStream(`/api/feed/stream?symbols=${key}`);
    const now = Date.now();
    const link: Link = { stream, key, symbols: new Set(key.split(",")), open: false, askedAt: now, heardAt: now };
    const held = () => this.link === link || this.pending === link;
    const heard = () => {
      link.heardAt = Date.now();
    };
    // Live only while the server says ProjectX's connection is up, not merely when this stream opens (4 Dec 2026: a server
    // whose connection ProjectX kept closing flashed Live and Reconnecting every second)
    stream.onopen = () => {
      if (!held()) return;
      heard();
      link.open = true;
      if (this.link !== link) return;
      // The browser reconnects by itself; whatever traded meanwhile is fetched, as are charts whose bars are older than a
      // moment (served from a kept copy, or loaded a while before the stream came up)
      this.dropped = false;
      this.settle();
    };
    stream.onerror = () => {
      if (!held()) return;
      link.open = false;
      const closed = stream.readyState === CLOSED;
      if (this.link === link) {
        this.dropped = true;
        this.loseAll();
        this.say("The live connection dropped. Prices shown may be behind until it returns.");
        if (closed) this.link = null;
      } else if (closed) this.pending = null;
      // The browser reconnects a dropped stream by itself, but never one the server
      // turned away (an error reply, or the server restarting): open it again shortly
      if (closed) this.connectIn(REOPEN_MS);
    };
    stream.addEventListener("trades", (event) => {
      if (!held()) return;
      heard();
      const trades = JSON.parse(String(event.data)) as Trade[];
      // Timed for the stall log, with how many came in the batch (13 Oct 2026, the 09:30 burst)
      timed(`stream ${trades.length}`, () => {
        for (const trade of trades) this.take(trade);
      });
    });
    stream.addEventListener("beat", () => {
      if (held()) heard();
    });
    stream.addEventListener("hub", (event) => {
      if (!held()) return;
      heard();
      // Its markets are subscribed: it takes over
      if (this.pending === link) {
        this.link?.stream.close();
        this.link = link;
        this.pending = null;
        this.dropped = false;
        this.settle();
      }
      const { up } = JSON.parse(String(event.data)) as { up: boolean };
      if (up) setFeedStatus({ state: "live", label: `Live · ${this.label}`, detail: `Real-time prices from ${this.label}.` });
      else this.say(`The server's connection to ${this.label} is down and being started again. Prices shown may be behind until it returns.`);
    });
    stream.addEventListener("problem", (event) => {
      if (!held()) return;
      heard();
      const problem = JSON.parse(String(event.data)) as { symbol?: string; message: string };
      setFeedStatus({
        state: "problem",
        label: "Data problem",
        detail: problem.symbol ? `${problem.symbol}: ${problem.message}` : problem.message,
      });
    });
    return link;
  }

  private say(detail: string): void {
    setFeedStatus({ state: "reconnecting", label: "Reconnecting", detail });
  }

  private connectIn(ms: number): void {
    if (this.reopen) clearTimeout(this.reopen);
    this.reopen = setTimeout(() => {
      this.reopen = null;
      this.connect();
    }, ms);
  }

  private letGo(): void {
    this.link?.stream.close();
    this.pending?.stream.close();
    this.link = null;
    this.pending = null;
    this.dropped = false;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
  }

  /** A stream that has gone quiet is replaced, and one slow to open is never called Live */
  private check(): void {
    const now = Date.now();
    const waiting = [this.pending, this.link].find((l) => l && !l.open && now - l.askedAt >= SLOW_OPEN_MS);
    if (waiting && !this.dropped) this.say("Waiting for the live connection to open. Prices shown may be behind until it does.");
    if (this.pending && now - this.pending.heardAt >= QUIET_MS) {
      this.pending.stream.close();
      this.pending = null;
      this.connectIn(0);
    }
    if (this.link && now - this.link.heardAt >= QUIET_MS) {
      this.link.stream.close();
      this.link = null;
      this.dropped = false;
      this.loseAll();
      this.say("No prices were arriving, so the live connection is being opened again.");
      this.connectIn(0);
    }
  }

  private streamed(symbol: string): boolean {
    return Boolean(this.link?.open && !this.dropped && this.link.symbols.has(symbol));
  }

  private loseAll(): void {
    this.epoch += 1;
    for (const sub of this.barSubs) {
      sub.inStep = false;
      sub.lost = true;
    }
  }

  /** The stream is open: charts loaded a moment ago carry on from it, the others are filled in */
  private settle(): void {
    const fresh = Date.now() / 1000 - SEED_STALE_S;
    for (const sub of this.barSubs) if (!sub.inStep && !sub.lost && this.streamed(sub.symbol) && sub.seededAt >= fresh) sub.inStep = true;
    this.refills = REFILLS;
    void this.fillIn();
  }

  /** A trade from either stream of a handover, once */
  private take(trade: Trade): void {
    if (trade.n !== undefined) {
      if (trade.n <= (this.taken.get(trade.symbol) ?? 0)) return;
      this.taken.set(trade.symbol, trade.n);
    }
    this.onTrade(trade);
  }

  private onTrade(trade: Trade): void {
    for (const sub of this.barSubs) {
      if (sub.symbol !== trade.symbol) continue;
      if (trade.time < sub.seededAt - SEED_TOLERANCE_S) continue;
      const bar = applyTrade(sub.last, sub.timeframe, { ...trade, time: Math.floor(trade.time) });
      if (!bar) continue;
      sub.last = bar;
      sub.onBar(bar);
    }
    for (const sub of this.quoteSubs) {
      if (sub.symbol !== trade.symbol) continue;
      sub.onQuote({ symbol: trade.symbol, price: trade.price, time: trade.time * 1000 });
    }
    for (const sub of this.printSubs) {
      if (sub.symbol !== trade.symbol) continue;
      sub.onPrint({ symbol: trade.symbol, price: trade.price, size: trade.size, time: trade.time, side: trade.side ?? 0 });
    }
  }

  /**
   * Re-reads the recent bars of every chart that missed some and replays the ones that are new or changed, one chart at a
   * time. Until 17 Dec 2026 every chart was read again each time the markets on the page changed, up to seven times over,
   * which by itself used up ProjectX's limit on history
   */
  private async fillIn(): Promise<void> {
    if (this.filling) {
      this.fillAgain = true;
      return;
    }
    this.filling = true;
    do {
      this.fillAgain = false;
      const tried = new Set<BarSubscription>();
      for (;;) {
        const sub = [...this.barSubs].find((s) => !s.inStep && !tried.has(s) && this.streamed(s.symbol));
        if (!sub) break;
        tried.add(sub);
        const { epoch } = this;
        const asked = Date.now() / 1000;
        try {
          const { bars, loadedAt } = await this.inForeground(() => this.load(sub.symbol, sub.timeframe, CATCH_UP_BARS));
          if (!this.barSubs.has(sub)) continue;
          const from = sub.last?.time ?? 0;
          for (const bar of bars) {
            if (bar.time < from) continue;
            sub.last = bar;
            sub.onBar(bar);
          }
          sub.seededAt = loadedAt / 1000;
          // Not while the server's own copy is behind, nor if the stream dropped meanwhile
          if (this.epoch === epoch && sub.seededAt >= asked - SEED_STALE_S) {
            sub.inStep = true;
            sub.lost = false;
          }
        } catch {
          // load() has already put the reason in the status badge
        }
      }
    } while (this.fillAgain);
    this.filling = false;
    // Still behind (the server could not top its copy up, as right after a restart when ProjectX turns requests away):
    // ask again in a few seconds, a few times
    const behind = [...this.barSubs].some((sub) => !sub.inStep && this.streamed(sub.symbol));
    if (behind && this.refills > 0 && !this.refill) {
      this.refills -= 1;
      this.refill = setTimeout(() => {
        this.refill = null;
        void this.fillIn();
      }, REFILL_MS);
    }
  }
}
