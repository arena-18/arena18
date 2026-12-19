"use client";

import { useEffect, useMemo, useState } from "react";
import { sessionPreset, sessionsFrom, sessionsIn, WEEKDAYS, type PracticeSession, type SessionId } from "../practice/sessions";
import { minutesOf, useMinutes } from "./minutes";
import { barOpenUtc, tradeDay } from "./time";
import { timeframeSeconds, type Bar, type Timeframe } from "./types";

// A replay's minutes at any moment the history reaches (3 Dec 2026, Stage 4 of the backtester): the live feed's own
// (about 60 days, loaded once, minutes.ts) when they reach far enough before the moment, else a window of the minutes
// this computer keeps (ProjectX's after 60 days, and any bought with the trader's Databento key) around the moment's
// trading day, loaded from the server a window at a time so an old day opens as fast as a recent one. And every session
// those minutes cover, to deal backtest days from all of them.

/**
 * Where a replay's minutes come from: the feed's only (simulated prices, which must never meet real ones), the kept
 * minutes only (real prices while the feed is simulated), or either (a live feed: both are the real market).
 */
export type HistorySource = "feed" | "kept" | "any";

/** The feed's minutes serve a moment when they reach this far before it: a week of candles for the charts behind it */
const FEED_LEAD = 7 * 86_400;
/** A kept window: this many days before the moment's trading day, to its close */
const WINDOW_DAYS = 21;

/** The window of kept minutes for a moment: three weeks before its trading day's 18:00 open, to that day's end */
export function windowOf(at: number): { day: number; from: number; end: number } {
  const day = tradeDay(at);
  const open = barOpenUtc(day * 86_400, "1D");
  return { day, from: open - WINDOW_DAYS * 86_400, end: open + 24 * 3600 };
}

/** A failed load of kept minutes is asked again this many times, after 3 s, 6 s, 9 s and so on */
const RETRIES = 6;
const RETRY_MS = 3_000;

const windows = new Map<string, Promise<Bar[]>>();
/** The windows already in, read in the same render (a chart switching to a market held ready shows it with no wait) */
const windowsReady = new Map<string, Bar[]>();

/** Kept minutes from `from` to before `end` (unix seconds), cached for the page's life (a dozen windows at most) */
export function keptMinutes(symbol: string, from: number, end: number): Promise<Bar[]> {
  const key = `${symbol}:${from}:${end}`;
  let load = windows.get(key);
  if (!load) {
    load = fetch(`/api/feed/window?symbol=${symbol}&timeframe=1m&from=${from}&end=${end}`).then(async (response) => {
      if (!response.ok) throw new Error(`Could not load ${symbol}'s kept minutes (${response.status})`);
      const { rows } = (await response.json()) as { rows: [number, number, number, number, number, number][] };
      return rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
    });
    windows.set(key, load);
    load.then(
      (bars) => windows.get(key) === load && windowsReady.set(key, bars),
      () => windows.delete(key),
    );
    if (windows.size > 12) {
      const oldest = windows.keys().next().value!;
      windows.delete(oldest);
      windowsReady.delete(oldest);
    }
  }
  return load;
}

/** Which minutes serve a moment, from the feed's (null while they load) */
export function minutesFor(source: HistorySource, at: number | null, feed: readonly Bar[] | null, feedFailed: boolean): "feed" | "kept" | "wait" {
  if (source === "feed") return "feed";
  if (source === "kept") return at === null ? "wait" : "kept";
  if (at === null) return "feed";
  if (feed?.length) return feed[0].time <= at - FEED_LEAD ? "feed" : "kept";
  return feedFailed ? "kept" : "wait";
}

/**
 * Another market's minutes around a replay's moment, outside React (the higher-timeframe panels' paired markets): the
 * kept window around its trading day where it reaches the moment, which is small, else the feed's (simulated prices
 * read the feed's alone). Empty when neither has them.
 */
export async function minutesAround(symbol: string, at: number, source: HistorySource): Promise<Bar[]> {
  if (source === "feed") return minutesOf(symbol);
  const window = windowOf(at);
  const kept = await keptMinutes(symbol, window.from, window.end).catch(() => [] as Bar[]);
  if (source === "kept" || (kept.length && kept[kept.length - 1].time >= at - 60)) return kept;
  return minutesOf(symbol).catch(() => kept);
}

/**
 * A replay's minutes at `at`: the feed's, or the kept window around its trading day. The window changes only with the
 * trading day, so stepping through a session never loads again. With `any`, a day the kept minutes do not hold falls
 * back to the feed's.
 */
export function useReplayMinutes(symbol: string | null, at: number | null, source: HistorySource): { minutes: Bar[] | null; error: string | null; kept: boolean } {
  const feed = useMinutes(symbol !== null && source !== "kept" ? symbol : null);
  const pick = symbol === null ? "wait" : minutesFor(source, at, feed.minutes, feed.error !== null);
  const window = pick === "kept" && at !== null ? windowOf(at) : null;
  const key = window && symbol ? `${symbol}:${window.from}:${window.end}` : null;
  const [kept, setKept] = useState<{ key: string | null; minutes: Bar[] | null; error: string | null }>({ key: null, minutes: null, error: null });
  // A load that fails is asked again (13 Dec 2026: one failure held a market's minutes out until the page was reloaded,
  // and End morning waited on them)
  const [attempt, setAttempt] = useState(0);
  useEffect(() => setAttempt(0), [key]);
  useEffect(() => {
    if (!key || !window || !symbol) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    keptMinutes(symbol, window.from, window.end).then(
      (minutes) => live && setKept({ key, minutes, error: null }),
      (error: unknown) => {
        if (!live) return;
        setKept({ key, minutes: null, error: error instanceof Error ? error.message : "Could not load the kept minutes" });
        if (attempt < RETRIES) retry = setTimeout(() => live && setAttempt((n) => n + 1), RETRY_MS * (attempt + 1));
      },
    );
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (pick === "feed") return { ...feed, kept: false };
  if (pick === "wait") return { minutes: null, error: null, kept: false };
  // This window's, else one already in for another reader (the group's markets held ready), in this same render
  const held = kept.key === key ? kept : key && windowsReady.has(key) ? { key, minutes: windowsReady.get(key)!, error: null } : null;
  if (!held) return { minutes: null, error: null, kept: false };
  // A day the kept minutes do not hold: the feed's, where they may serve it
  if (source === "any" && held.minutes?.length === 0 && feed.minutes) return { ...feed, kept: false };
  if (held.minutes?.length === 0) return { minutes: null, error: `No minutes of ${symbol} are kept for that day.`, kept: true };
  return { minutes: held.minutes, error: held.error, kept: true };
}

/** What the kept minutes cover for a market: its sessions by kind, and its first and last minute */
export interface KeptCatalog {
  days: Partial<Record<SessionId, string[]>>;
  span: { first: number; last: number } | null;
}

const catalogs = new Map<string, Promise<KeptCatalog>>();

export function keptCatalog(symbol: string): Promise<KeptCatalog> {
  let load = catalogs.get(symbol);
  if (!load) {
    load = fetch(`/api/feed/days?symbol=${symbol}`).then(async (response) => (response.ok ? ((await response.json()) as KeptCatalog) : { days: {}, span: null }));
    catalogs.set(symbol, load);
    load.catch(() => catalogs.delete(symbol));
    // Asked again after a while: an import or the nightly archive adds days
    setTimeout(() => catalogs.delete(symbol), 10 * 60_000);
  }
  return load;
}

export function useKeptCatalog(symbol: string | null): KeptCatalog | null {
  const [state, setState] = useState<{ symbol: string | null; catalog: KeptCatalog | null }>({ symbol: null, catalog: null });
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    keptCatalog(symbol).then(
      (catalog) => live && setState({ symbol, catalog }),
      () => live && setState({ symbol, catalog: { days: {}, span: null } }),
    );
    return () => {
      live = false;
    };
  }, [symbol]);
  return state.symbol === symbol ? state.catalog : null;
}

/**
 * Every whole session of a kind the source reaches, oldest first: those in the feed's minutes and those on the dates
 * the kept minutes cover. Null while either is still loading.
 */
export function useSessions(symbol: string | null, id: SessionId, source: HistorySource): PracticeSession[] | null {
  const feed = useMinutes(symbol !== null && source !== "kept" ? symbol : null);
  const catalog = useKeptCatalog(symbol !== null && source !== "feed" ? symbol : null);
  return useMemo(() => {
    if (!symbol) return null;
    const now = Date.now() / 1000;
    const preset = sessionPreset(id);
    const fromFeed = source === "kept" ? [] : feed.minutes ? sessionsIn(feed.minutes, preset, WEEKDAYS, now) : feed.error ? [] : null;
    const dates = source === "feed" ? [] : catalog ? (catalog.days[id] ?? []) : null;
    if (fromFeed === null || dates === null) return null;
    return sessionsFrom(dates, preset, fromFeed, now);
  }, [symbol, id, source, feed.minutes, feed.error, catalog]);
}

/** The most markets one replay loads minutes for at once (a run's charts and the markets traded that day) */
export const MOST_REPLAY_MARKETS = 6;

/**
 * Several markets' minutes at `at`, as useReplayMinutes gives each (5 Dec 2026: a backtest trades any market on its
 * charts, each trade played on its own market's minutes). Those past MOST_REPLAY_MARKETS are not loaded; the map holds
 * only the markets whose minutes are in.
 */
export function useReplayMinutesOf(symbols: readonly string[], at: number | null, source: HistorySource): Map<string, Bar[]> {
  const wanted = [...new Set(symbols)].slice(0, MOST_REPLAY_MARKETS);
  const loads = [
    useReplayMinutes(wanted[0] ?? null, at, source).minutes,
    useReplayMinutes(wanted[1] ?? null, at, source).minutes,
    useReplayMinutes(wanted[2] ?? null, at, source).minutes,
    useReplayMinutes(wanted[3] ?? null, at, source).minutes,
    useReplayMinutes(wanted[4] ?? null, at, source).minutes,
    useReplayMinutes(wanted[5] ?? null, at, source).minutes,
  ];
  const key = wanted.join(",");
  // The same map while nothing changed, so what is worked out from it is not worked out again
  return useMemo(() => {
    const out = new Map<string, Bar[]>();
    wanted.forEach((symbol, i) => {
      const minutes = loads[i];
      if (minutes) out.set(symbol, minutes);
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ...loads]);
}

/** Charts of this length or longer read older bars than a replay's minutes reach (three weeks: about 15 daily candles) */
const OLDER_FROM = 3600;
/** How far back they read, in calendar days: a year of days, three of weeks, four months of hours */
const olderDays = (seconds: number): number => (seconds >= 7 * 86_400 ? 3 * 365 : seconds >= 86_400 ? 365 : 120);

const olders = new Map<string, Promise<Bar[]>>();
const NO_BARS: Bar[] = [];

/**
 * A long timeframe's bars from the kept minutes before `before` (a replay's first minute), so a backtest's daily or
 * hourly chart has its history and not only the three weeks its minutes cover (13 Dec 2026: a 2024 backtest's daily
 * chart showed 15 candles). Null while loading, empty where there are none or the source is the feed's alone
 */
export function useOlderBars(symbol: string | null, timeframe: Timeframe, before: number | null, source: HistorySource): Bar[] | null {
  const seconds = timeframeSeconds(timeframe);
  const wanted = symbol !== null && before !== null && source !== "feed" && seconds >= OLDER_FROM;
  const key = wanted ? `${symbol}:${timeframe}:${before}` : null;
  const [state, setState] = useState<{ key: string | null; bars: Bar[] }>({ key: null, bars: [] });
  useEffect(() => {
    if (!key || !symbol || before === null) return;
    let load = olders.get(key);
    if (!load) {
      const count = Math.min(5000, Math.ceil((olderDays(seconds) * 86_400) / seconds / 1.55));
      load = fetch(`/api/feed/window?symbol=${symbol}&timeframe=${timeframe}&end=${before}&count=${count}`).then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const { rows } = (await response.json()) as { rows: [number, number, number, number, number, number][] };
        return rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
      });
      olders.set(key, load);
      load.catch(() => olders.delete(key));
      if (olders.size > 24) olders.delete(olders.keys().next().value!);
    }
    let live = true;
    load.then(
      (bars) => live && setState({ key, bars }),
      () => live && setState({ key, bars: [] }),
    );
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // The same empty list each time: a new one every render would show the chart again every render (13 Dec 2026)
  if (!wanted) return NO_BARS;
  return state.key === key ? state.bars : null;
}
