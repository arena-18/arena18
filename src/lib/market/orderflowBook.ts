import { addTrade, minuteAtOrAfter, ORDERFLOW_MARKETS, parseLines, type FootprintMinute } from "./orderflow";
import { getSymbol } from "./symbols";
import { tradeDay } from "./time";
import type { MarketDataFeed, Unsubscribe } from "./types";

// Order flow held in the page and shared by every chart (26 Oct 2026, for the bubbles and delta candles): a market's
// recorded minutes from the server (/api/orderflow), a trade date at a time, and the minutes since the server's newest
// built from the live stream's prints, which carry ProjectX's Buy or Sell mark. The stream is the one the prices come
// on (RemoteFeed), so this opens no connection of its own. While held, the newest recorded day is asked again every
// REFRESH_MS from its last minute, and the recorder's minutes replace the ones built live (which miss the trades before
// the page started listening, and any while the stream was down).

/** Recorded trade dates held before the chart's moment, at most */
export const FLOW_DAYS = 5;
const REFRESH_MS = 30_000;
const RETRY_MS = 30_000;
/** How long a market nobody holds stays loaded */
const KEEP_AFTER_MS = 60_000;

/** What a chart reads of a market's order flow */
export interface FlowView {
  /** The market is one the server records */
  recorded: boolean;
  /** The first minute recorded, unix seconds; null before any */
  since: number | null;
  /** The minutes held, in time order */
  minutes: readonly FootprintMinute[];
  /** Changes whenever the minutes starting before `settledTo` change (a load, other days), so work on those can be kept */
  key: string;
  /** Minutes starting before this are the recorder's; from it on they are built live and change with each trade */
  settledTo: number;
  /** A load still to come in */
  loading: boolean;
}

interface Market {
  symbol: string;
  tick: number;
  index: { days: string[]; since: number | null; recorded: boolean } | null;
  indexLoading: boolean;
  days: Map<string, FootprintMinute[]>;
  loading: Set<string>;
  /** Days whose load failed, and when: asked again only after RETRY_MS */
  failed: Map<string, number>;
  /** The newest minute the server has given */
  serverLast: number;
  live: Map<number, FootprintMinute>;
  version: number;
  holds: number;
  feed: MarketDataFeed | null;
  stopPrints: Unsubscribe | null;
  refresh: ReturnType<typeof setInterval> | null;
  letGo: ReturnType<typeof setTimeout> | null;
  merged: { key: string; minutes: FootprintMinute[] } | null;
  liveVersion: number;
}

const isoOf = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

export function createFlowBook(fetcher: typeof fetch = (...args) => fetch(...args)) {
  const markets = new Map<string, Market>();
  const listeners = new Set<(symbol: string) => void>();
  const changed = (m: Market) => {
    for (const listener of listeners) listener(m.symbol);
  };

  function marketOf(symbol: string): Market {
    let m = markets.get(symbol);
    if (!m) {
      m = {
        symbol,
        tick: getSymbol(symbol).tickSize,
        index: null,
        indexLoading: false,
        days: new Map(),
        loading: new Set(),
        failed: new Map(),
        serverLast: 0,
        live: new Map(),
        version: 0,
        holds: 0,
        feed: null,
        stopPrints: null,
        refresh: null,
        letGo: null,
        merged: null,
        liveVersion: 0,
      };
      markets.set(symbol, m);
    }
    return m;
  }

  async function loadIndex(m: Market): Promise<void> {
    if (m.indexLoading) return;
    m.indexLoading = true;
    try {
      const reply = (await (await fetcher(`/api/orderflow?symbol=${m.symbol}`)).json()) as { recorded?: boolean; days?: string[]; since?: number | null };
      const before = JSON.stringify(m.index);
      m.index = { recorded: reply.recorded === true, days: reply.days ?? [], since: reply.since ?? null };
      if (JSON.stringify(m.index) !== before) changed(m);
    } catch {
      // Asked again on the next refresh
    } finally {
      m.indexLoading = false;
    }
  }

  /** A day's minutes, or those after `after` added to the ones held */
  async function loadDay(m: Market, iso: string, after?: number): Promise<void> {
    if (m.loading.has(iso)) return;
    m.loading.add(iso);
    try {
      const response = await fetcher(`/api/orderflow?symbol=${m.symbol}&date=${iso}${after !== undefined ? `&after=${after}` : ""}`);
      if (!response.ok) {
        m.failed.set(iso, Date.now());
        return;
      }
      m.failed.delete(iso);
      const minutes = parseLines(await response.text());
      const held = after !== undefined ? (m.days.get(iso) ?? []) : [];
      if (after !== undefined && !minutes.length && m.days.has(iso)) return;
      const next = after !== undefined ? [...held.filter((x) => x.time <= after), ...minutes] : minutes;
      m.days.set(iso, next);
      const last = next[next.length - 1]?.time ?? 0;
      if (last > m.serverLast) {
        m.serverLast = last;
        // The recorder's minutes replace those built live
        for (const t of [...m.live.keys()]) if (t <= last) m.live.delete(t);
      }
      m.version++;
      m.merged = null;
      changed(m);
    } catch {
      // Asked again when next needed, after a while
      m.failed.set(iso, Date.now());
    } finally {
      m.loading.delete(iso);
    }
  }

  /** The newest recorded day again from its last minute, and the list of days */
  function refresh(m: Market): void {
    void loadIndex(m).then(() => {
      const newest = m.index?.days[m.index.days.length - 1];
      if (!newest) return;
      const held = m.days.get(newest);
      if (held) void loadDay(m, newest, held[held.length - 1]?.time ?? 0);
    });
  }

  function onPrint(m: Market, time: number, price: number, size: number, side: 1 | -1 | 0): void {
    const minute = Math.floor(time / 60) * 60;
    if (minute <= m.serverLast || size <= 0) return;
    m.live.set(minute, addTrade(m.live.get(minute), time, price, size, side, m.tick));
    m.liveVersion++;
  }

  return {
    /** Keeps a market's order flow loaded and following the live prints; the returned function lets it go */
    hold(feed: MarketDataFeed, symbol: string): () => void {
      if (!ORDERFLOW_MARKETS.includes(symbol)) return () => {};
      const m = marketOf(symbol);
      m.holds++;
      if (m.letGo) clearTimeout(m.letGo);
      m.letGo = null;
      if (m.feed !== feed) {
        m.stopPrints?.();
        m.feed = feed;
        m.stopPrints = feed.subscribePrints?.(symbol, (p) => onPrint(m, p.time, p.price, p.size, p.side)) ?? null;
      }
      if (!m.index) void loadIndex(m);
      if (!m.refresh) m.refresh = setInterval(() => refresh(m), REFRESH_MS);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        m.holds--;
        if (m.holds > 0) return;
        m.letGo = setTimeout(() => {
          m.stopPrints?.();
          if (m.refresh) clearInterval(m.refresh);
          markets.delete(symbol);
        }, KEEP_AFTER_MS);
      };
    },

    /**
     * A market's order flow up to `to` (unix seconds; Infinity live): the minutes of its newest FLOW_DAYS recorded trade
     * dates up to then, and the live ones, loading the days not held yet
     */
    view(symbol: string, to = Infinity): FlowView {
      const m = markets.get(symbol);
      if (!ORDERFLOW_MARKETS.includes(symbol)) return { recorded: false, since: null, minutes: [], key: "", settledTo: 0, loading: false };
      if (!m) return { recorded: true, since: null, minutes: [], key: "", settledTo: 0, loading: true };
      const last = Number.isFinite(to) ? isoOf(tradeDay(to)) : "9999-12-31";
      const days = (m.index?.days ?? []).filter((d) => d <= last).slice(-FLOW_DAYS);
      for (const d of days) if (!m.days.has(d) && Date.now() - (m.failed.get(d) ?? 0) > RETRY_MS) void loadDay(m, d);
      const loading = !m.index || days.some((d) => !m.days.has(d));
      const live = Number.isFinite(to) && to < m.serverLast ? [] : [...m.live.values()].sort((a, b) => a.time - b.time);
      const key = `${m.version}:${m.liveVersion}:${days.join(",")}:${live.length}`;
      if (m.merged?.key !== key) {
        const minutes: FootprintMinute[] = [];
        for (const d of days) minutes.push(...(m.days.get(d) ?? []));
        minutes.push(...live);
        m.merged = { key, minutes };
      }
      let minutes = m.merged.minutes;
      if (Number.isFinite(to)) minutes = minutes.slice(0, minuteAtOrAfter(minutes, to));
      return {
        recorded: m.index?.recorded ?? true,
        since: m.index?.since ?? null,
        minutes,
        key: `${m.version}:${days.join(",")}`,
        settledTo: m.serverLast + 60,
        loading,
      };
    },

    /** Told the market whenever a load changes what it holds */
    onChange(listener: (symbol: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type FlowBook = ReturnType<typeof createFlowBook>;

/** The page's one book */
export const flowBook = createFlowBook();
