import type { Bar, MarketDataFeed, Timeframe, Unsubscribe } from "./types";

// Bars shared by every chart on the page. Each market and timeframe is loaded
// once and kept up to date from one subscription, so charts showing the same
// market share it, and a chart switching to a market already held (the
// trader's group of correlated markets) has its bars at once instead of
// loading them again. A market nobody holds is let go a few minutes later,
// so switching back and forth stays quick too.

type Listener = (bar: Bar) => void;

interface Entry {
  bars: Bar[] | null;
  loading: Promise<Bar[]> | null;
  /** While the load running is only a preload: a chart that needs it now loads it itself, and this is called off */
  preloading: AbortController | null;
  listeners: Set<Listener>;
  /** Anything that wants it kept: open charts and holds */
  holds: number;
  unsubscribe: Unsubscribe | null;
  letGo: ReturnType<typeof setTimeout> | null;
}

/** How long a market nobody holds stays loaded */
export const KEEP_AFTER_MS = 60_000;

const entries = new Map<string, Entry>();
/** A market's whole history, or (`recent`) only its latest bars, kept apart so neither stands in for the other */
const keyOf = (feed: MarketDataFeed, symbol: string, timeframe: Timeframe, recent?: number) => `${feed.id}:${symbol}:${timeframe}${recent ? `:tail${recent}` : ""}`;

function load(feed: MarketDataFeed, key: string, held: Entry, symbol: string, timeframe: Timeframe, background: boolean, recent?: number, first = false): void {
  // A preload overtaken by a chart that needs the bars now is called off
  held.preloading?.abort();
  const abort = background ? new AbortController() : null;
  held.preloading = abort;
  const options = { ...(abort ? { background: true, signal: abort.signal } : {}), ...(recent ? { recent } : {}), ...(first ? { first } : {}) };
  const loading: Promise<Bar[]> = feed.getBars(symbol, timeframe, Object.keys(options).length ? options : undefined).then(
    (bars) => {
      // Overtaken (a preload that answered all the same): the newer load decides
      if (held.loading !== loading) return held.loading ?? held.bars ?? bars;
      held.bars = bars;
      held.loading = null;
      held.preloading = null;
      held.unsubscribe = feed.subscribeBars(symbol, timeframe, (bar) => {
        const list = held.bars!;
        const last = list[list.length - 1];
        if (!last || bar.time > last.time) list.push(bar);
        else if (bar.time === last.time) list[list.length - 1] = bar;
        else return;
        for (const listener of held.listeners) listener(bar);
      });
      return bars;
    },
    (error) => {
      if (held.loading !== loading) return held.loading ?? held.bars ?? [];
      // Asked again next time rather than remembered as broken
      if (entries.get(key) === held) entries.delete(key);
      throw error;
    },
  );
  held.loading = loading;
}

function take(feed: MarketDataFeed, symbol: string, timeframe: Timeframe, background = false, recent?: number, first = false): { entry: Entry; release: () => void } {
  const key = keyOf(feed, symbol, timeframe, recent);
  let entry = entries.get(key);
  if (!entry) {
    entry = { bars: null, loading: null, preloading: null, listeners: new Set(), holds: 0, unsubscribe: null, letGo: null };
    entries.set(key, entry);
  }
  const held = entry;
  held.holds += 1;
  if (held.letGo) clearTimeout(held.letGo);
  held.letGo = null;
  // Loaded once; again at once in the foreground when a chart needs bars only a preload is fetching
  if (!held.bars && (!held.loading || (held.preloading && !background))) load(feed, key, held, symbol, timeframe, background, recent, first);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.holds -= 1;
    if (held.holds > 0) return;
    held.letGo = setTimeout(() => {
      if (held.holds > 0) return;
      held.unsubscribe?.();
      if (entries.get(key) === held) entries.delete(key);
    }, KEEP_AFTER_MS);
  };
  return { entry: held, release };
}

/**
 * A market's bars for a chart: a copy of them now, and every update after
 * through `onBar`. Close it when the chart moves on.
 */
export async function openBars(
  feed: MarketDataFeed,
  symbol: string,
  timeframe: Timeframe,
  onBar: Listener,
): Promise<{ bars: Bar[]; close: () => void }> {
  const { entry, release } = take(feed, symbol, timeframe, false, undefined, true);
  try {
    if (!entry.bars) await entry.loading;
  } catch (error) {
    release();
    throw error;
  }
  // Copied and listened to in the same turn, so no update falls between them
  const bars = entry.bars!.slice();
  entry.listeners.add(onBar);
  return {
    bars,
    close: () => {
      entry.listeners.delete(onBar);
      release();
    },
  };
}

/** As openBars, at once, for a market already loaded; null when it is not */
export function openLoadedBars(
  feed: MarketDataFeed,
  symbol: string,
  timeframe: Timeframe,
  onBar: Listener,
): { bars: Bar[]; close: () => void } | null {
  if (!entries.get(keyOf(feed, symbol, timeframe))?.bars) return null;
  const { entry, release } = take(feed, symbol, timeframe);
  const bars = entry.bars!.slice();
  entry.listeners.add(onBar);
  return {
    bars,
    close: () => {
      entry.listeners.delete(onBar);
      release();
    },
  };
}

/** Keeps a market's bars loaded and up to date without showing them, so a chart switching to it has them at once. */
export function holdBars(feed: MarketDataFeed, symbol: string, timeframe: Timeframe): () => void {
  const { entry, release } = take(feed, symbol, timeframe);
  // A failed load is simply not held; the chart that opens it says why
  entry.loading?.catch(() => undefined);
  return release;
}

/**
 * As holdBars, for bars the trader may want next (a timeframe they might
 * switch to): loaded in the background, one at a time, so nothing a chart
 * needs now waits behind it, and loaded again at once if a chart needs it
 * before it is in.
 */
export function preloadBars(feed: MarketDataFeed, symbol: string, timeframe: Timeframe): () => void {
  const { entry, release } = take(feed, symbol, timeframe, true);
  entry.loading?.catch(() => undefined);
  return release;
}

/**
 * A chart's load that has waited too long (9 Oct 2026, a 5m chart stuck at "Loading chart" in a replay): says how the
 * market's entry stands, for the log, and starts it loading again in the foreground when it still has no bars
 */
export function reloadBars(feed: MarketDataFeed, symbol: string, timeframe: Timeframe): string {
  const key = keyOf(feed, symbol, timeframe);
  const held = entries.get(key);
  if (!held) return "no entry";
  const state = `bars ${held.bars ? held.bars.length : "none"}, loading ${held.loading ? "yes" : "no"}, preload ${held.preloading ? (held.preloading.signal.aborted ? "called off" : "running") : "no"}, holds ${held.holds}`;
  if (!held.bars) load(feed, key, held, symbol, timeframe, false, undefined, true);
  return state;
}

/** What the book holds, for the stall log: markets and timeframes, and bars across them (9 Oct 2026) */
export function heldStats(): { held: number; bars: number } {
  let bars = 0;
  for (const entry of entries.values()) bars += entry.bars?.length ?? 0;
  return { held: entries.size, bars };
}

/** The bars held for a market as they stand (not to be changed), or null while they load */
export function heldBars(feed: MarketDataFeed, symbol: string, timeframe: Timeframe): readonly Bar[] | null {
  return entries.get(keyOf(feed, symbol, timeframe))?.bars ?? null;
}

/**
 * Called on every update to a held market's bars, and once when they first load; returns the way to stop. With
 * `background`, loaded as preloadBars loads, behind every chart's own load
 */
export function watchHeld(feed: MarketDataFeed, symbol: string, timeframe: Timeframe, onChange: () => void, background = false): () => void {
  const { entry, release } = take(feed, symbol, timeframe, background);
  const listener = () => onChange();
  entry.listeners.add(listener);
  entry.loading?.then(onChange, () => undefined);
  return () => {
    entry.listeners.delete(listener);
    release();
  };
}

/** For tests: forget everything held */
export function resetBarBook(): void {
  for (const entry of entries.values()) {
    if (entry.letGo) clearTimeout(entry.letGo);
    entry.unsubscribe?.();
  }
  entries.clear();
}

/**
 * The latest `count` bars of a market kept loaded and live, without its whole history (3 Dec 2026: the higher-timeframe
 * panels show five candles and read forty, and loading a year of hourly bars for each, behind the background queue,
 * kept a market's panels waiting a minute or two). Called on every update and once loaded; returns the way to stop.
 */
export function watchTail(feed: MarketDataFeed, symbol: string, timeframe: Timeframe, count: number, onChange: () => void, background = false): () => void {
  const { entry, release } = take(feed, symbol, timeframe, background, count);
  const listener = () => onChange();
  entry.listeners.add(listener);
  entry.loading?.then(onChange, () => undefined);
  return () => {
    entry.listeners.delete(listener);
    release();
  };
}

/** A market's latest bars: its whole history where a chart holds it (the fuller one), else the tail held for it */
export function tailBars(feed: MarketDataFeed, symbol: string, timeframe: Timeframe, count: number): readonly Bar[] | null {
  return entries.get(keyOf(feed, symbol, timeframe))?.bars ?? entries.get(keyOf(feed, symbol, timeframe, count))?.bars ?? null;
}
