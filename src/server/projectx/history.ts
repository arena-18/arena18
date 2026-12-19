import { aggregateBars } from "@/lib/market/aggregate";
import { barOpenUtc } from "@/lib/market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import { MAX_BARS_PER_REQUEST, type BarUnit, type ProjectXRest, type RawBar } from "./rest";
import type { HistoryShelf } from "./historyShelf";
import { candidateContracts, planSegments, type Segment } from "./rolls";
import { readMinutes } from "../barArchive";

// Server only. Loads chart history from ProjectX in the app's own bar format.

interface Plan {
  /** What to ask ProjectX for */
  unit: BarUnit;
  unitNumber: number;
  /** Seconds covered by one requested bar */
  seconds: number;
  /** Calendar days of history to load */
  days: number;
}

// Only 1m, 5m, 15m and 1h bars are asked of ProjectX. Every other timeframe is
// built here from the longest of them that fits it whole (90m from 15m; 4h,
// 7h and daily from 1h), so bars follow the app's conventions (counted from
// the 18:00 ET open, days keyed by trade date) whatever alignment ProjectX
// uses for its own, and timeframes built from the same bars share one load.
//
// ProjectX keeps minute-based bars for 60 days (measured 29 Sep 2026: 1m, 5m
// and 15m requests all began exactly 60 days back, while hourly bars went back
// a year). Asking for more only spends requests on empty answers.
const MINUTE_HISTORY_DAYS = 61;
/**
 * How far back minute charts reach once the server's own archive of 1-minute
 * bars (barArchive.ts) holds older days than ProjectX: kept short of a year so
 * a 1-minute chart stays quick to draw and work indicators out on.
 */
export const ARCHIVE_SERVE_DAYS = 120;
const PLANS: Record<string, Plan> = {
  "1m": { unit: "minute", unitNumber: 1, seconds: 60, days: MINUTE_HISTORY_DAYS },
  "5m": { unit: "minute", unitNumber: 5, seconds: 300, days: MINUTE_HISTORY_DAYS },
  "15m": { unit: "minute", unitNumber: 15, seconds: 900, days: MINUTE_HISTORY_DAYS },
  "1h": { unit: "hour", unitNumber: 1, seconds: 3600, days: 400 },
};

/** The timeframe ProjectX is asked for to build `timeframe` from, or null when it is asked for as it is */
export function baseTimeframe(timeframe: Timeframe): Timeframe | null {
  if (PLANS[timeframe]) return null;
  const seconds = timeframeSeconds(timeframe);
  const base = (["1h", "15m", "5m", "1m"] as const).find((b) => seconds % timeframeSeconds(b) === 0);
  return base ?? "1m";
}

/** Requests are sized to stay under the per-request cap even if the market never closed */
const BARS_PER_WINDOW = MAX_BARS_PER_REQUEST - 2_000;
/** A full history this fresh is served as it is to a background load (a preload, the bar archive) */
const CACHE_MS = 60_000;
/**
 * A chart's own load is served as it is only this fresh, else topped up first (15 Oct 2026: served up to 60 s old, or
 * older when a top-up had failed, and stamped as loaded then, a refreshed chart showed its forming candle without the
 * trades since and a gap to the live price)
 */
const CHART_FRESH_MS = 2_000;
/**
 * Older than that, it is topped up with just its newest bars (one small
 * request) instead of loaded again whole, which took up to five requests and
 * made switching back to a timeframe slow. Loaded again whole only when this
 * many bars or more have passed.
 */
const TOP_UP_MAX_BARS = 5_000;
/** Bars asked for again before the newest kept one, which may have been still forming */
const TOP_UP_OVERLAP = 3;
/** A history nobody has asked for in this long is let go */
const FORGET_AFTER_MS = 30 * 60_000;
/**
 * Filling in after a dropped connection, a history topped up this recently
 * counts as current: the pages reconnecting after a restart ask one after
 * another, each timeframe of a market, and share the first one's top-up.
 */
const CATCH_UP_FRESH_MS = 1_500;
/** How often a history is saved to disk again as it is topped up */
const SHELVE_EVERY_MS = 5 * 60_000;
/** Which contract was the front month on which days changes about once a quarter */
const SEGMENT_CACHE_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;

export function toBar(raw: RawBar): Bar | null {
  const time = Date.parse(raw.t);
  if (!Number.isFinite(time)) return null;
  return {
    time: Math.floor(time / 1000),
    open: raw.o,
    high: raw.h,
    low: raw.l,
    close: raw.c,
    volume: raw.v,
  };
}

interface Cached<T> {
  value: T;
  loadedAt: number;
}

/** The contract a history's newest stretch is read from: a roll changes it */
export const tailOf = (segments: Segment[]): string | undefined => segments[segments.length - 1]?.contractId;

/** Kept bars with the newest ones put in: theirs from the first new bar on */
export function topUp(kept: Bar[], newest: Bar[]): Bar[] {
  if (!newest.length) return kept;
  const from = newest[0].time;
  let cut = kept.length;
  while (cut > 0 && kept[cut - 1].time >= from) cut -= 1;
  return [...kept.slice(0, cut), ...newest];
}

export class ProjectXHistory {
  /** `tail` is the plan's last stretch the bars were read on (tailOf), unknown for one saved before it was kept */
  private readonly cache = new Map<string, Cached<Bar[]> & { usedAt: number; tail?: string }>();
  private readonly loading = new Map<string, Promise<Bar[]>>();
  private readonly segments = new Map<string, Cached<{ days: number; list: Segment[] }>>();
  /** Plans being worked out, so loads of one market starting together ask ProjectX once */
  private readonly planning = new Map<string, Promise<Segment[]>>();
  /** Histories being read back from disk, and when each was last saved there */
  private readonly unshelving = new Map<string, Promise<{ bars: Bar[]; tail?: string } | null>>();
  private readonly shelvedAt = new Map<string, number>();

  constructor(
    private readonly rest: ProjectXRest,
    private readonly now: () => number = Date.now,
    /** Where loaded histories are kept across restarts (historyShelf.ts), or nowhere */
    private readonly shelf: HistoryShelf | null = null,
  ) {}

  /** A history saved to disk (before a restart, or before it was let go from memory), put in memory as due a top-up */
  private async unshelve(key: string, symbol: string, timeframe: Timeframe): Promise<void> {
    if (!this.shelf || this.cache.has(key) || this.loading.has(key)) return;
    let reading = this.unshelving.get(key);
    if (!reading) {
      reading = this.shelf.read(symbol, timeframe).finally(() => this.unshelving.delete(key));
      this.unshelving.set(key, reading);
    }
    const kept = await reading;
    if (kept?.bars.length && !this.cache.has(key)) this.cache.set(key, { value: kept.bars, loadedAt: 0, usedAt: this.now(), tail: kept.tail });
  }

  private shelve(key: string, symbol: string, timeframe: Timeframe, bars: Bar[], tail?: string): void {
    if (!this.shelf || this.now() - (this.shelvedAt.get(key) ?? 0) < SHELVE_EVERY_MS) return;
    this.shelvedAt.set(key, this.now());
    this.shelf.write(symbol, timeframe, bars, tail).catch((error: unknown) => {
      console.warn(`Could not save ${symbol} ${timeframe} history to disk`, error instanceof Error ? error.message : error);
    });
  }

  /**
   * Bars for a symbol, oldest first, the last one still forming. `recentBars`
   * loads only the tail, for catching up after a dropped connection.
   */
  /** `background` (the bar archive) lets the charts' loads go first */
  async getBars(symbol: string, timeframe: Timeframe, recentBars?: number, background = false): Promise<Bar[]> {
    // Built from another timeframe's bars, which are loaded (and kept) as their own
    const base = baseTimeframe(timeframe);
    if (base) {
      const ratio = Math.ceil(timeframeSeconds(timeframe) / timeframeSeconds(base));
      return aggregateBars(await this.getBars(symbol, base, recentBars === undefined ? undefined : (recentBars + 1) * ratio, background), timeframe);
    }
    // After a restart (or once let go from memory), start from what was saved to disk, so only the bars since are asked for
    await this.unshelve(`${symbol}:${timeframe}:all`, symbol, timeframe);
    if (recentBars === undefined) return this.full(symbol, timeframe, background, background ? CACHE_MS : CHART_FRESH_MS);
    // Just the tail, to fill in after a dropped connection: from the kept history topped up now, so every page
    // and timeframe filling in after a restart shares one small request instead of each loading its own
    if (this.cache.has(`${symbol}:${timeframe}:all`)) return (await this.full(symbol, timeframe, background, CATCH_UP_FRESH_MS)).slice(-recentBars);
    return this.load(symbol, timeframe, recentBars, background);
  }

  /**
   * When a history's bars were last read from ProjectX (unix ms): what a page's live trades continue from. 0 for one read
   * back from disk whose top-up failed; null when none is kept (a tail loaded on its own is as of now)
   */
  asOf(symbol: string, timeframe: Timeframe): number | null {
    const base = baseTimeframe(timeframe) ?? timeframe;
    return this.cache.get(`${symbol}:${base}:all`)?.loadedAt ?? null;
  }

  /** The whole history: kept if loaded within `freshFor`, else topped up (or loaded whole) */
  private async full(symbol: string, timeframe: Timeframe, background: boolean, freshFor: number): Promise<Bar[]> {
    const key = `${symbol}:${timeframe}:all`;
    const now = this.now();
    for (const [old, entry] of this.cache) if (now - entry.usedAt > FORGET_AFTER_MS) this.cache.delete(old);
    const cached = this.cache.get(key);
    if (cached) cached.usedAt = now;
    if (cached && now - cached.loadedAt < freshFor) return cached.value;

    // A page reload while a long load is running joins it instead of starting another. A chart's
    // load never joins one running in the background, which waits behind everything a chart needs
    const loadKey = background ? `${key}:background` : key;
    let pending = this.loading.get(key) ?? (background ? this.loading.get(loadKey) : undefined);
    let tail = cached?.tail;
    if (!pending) {
      const plan = PLANS[timeframe];
      let kept = cached?.value ?? null;
      // A roll since these bars were read (or not known what they were read on): those from the new stretch's
      // start are read again, on the contract taking over, so a kept history never ends on the old month's prices
      if (kept) {
        const segments = await this.planFor(symbol, 1, background).catch((): Segment[] => []);
        tail = tailOf(segments) ?? tail;
        if (tail !== cached?.tail) {
          const from = barOpenUtc(segments[segments.length - 1].fromDay * 86_400, "1D");
          kept = cached?.tail ? kept.filter((b) => b.time < from) : null;
        }
      }
      const last = kept?.[kept.length - 1];
      const behind = last ? Math.ceil((now / 1000 - last.time) / plan.seconds) + TOP_UP_OVERLAP : Infinity;
      if (behind > TOP_UP_MAX_BARS) kept = null;
      pending = (
        kept
          ? this.load(symbol, timeframe, behind, background).then(
              // No further back than a whole load reaches, so a server running for weeks does not keep growing it
              (newest) => {
                const reach = (plan.unit === "minute" ? Math.max(plan.days, ARCHIVE_SERVE_DAYS) : plan.days) * 86_400;
                const bars = topUp(kept, newest);
                const first = bars.findIndex((b) => b.time >= now / 1000 - reach);
                return first > 0 ? bars.slice(first) : bars;
              },
              // ProjectX not answering: what is kept is better than nothing, and the next ask tries again
              () => kept,
            )
          : this.load(symbol, timeframe, undefined, background).then(async (bars) => {
              tail = tailOf(await this.planFor(symbol, 1, background).catch(() => [])) ?? tail;
              return bars;
            })
      ).finally(() => this.loading.delete(loadKey));
      this.loading.set(loadKey, pending);
    }
    const bars = await pending;
    // A failed top-up keeps its old load time, so the next ask tries again
    if (this.cache.get(key)?.value !== bars) {
      this.cache.set(key, { value: bars, loadedAt: this.now(), usedAt: this.now(), tail });
      this.shelve(key, symbol, timeframe, bars, tail);
    }
    return bars;
  }

  /** Which contract to read for which days, covering the last `days` days. */
  private async planFor(symbol: string, days: number, background = false): Promise<Segment[]> {
    const cached = this.segments.get(symbol);
    if (cached && cached.value.days >= days && this.now() - cached.loadedAt < SEGMENT_CACHE_MS) {
      return cached.value.list;
    }
    // As with loads, a chart's never joins one running in the background
    const key = `${symbol}:${days}`;
    const planKey = background ? `${key}:background` : key;
    let pending = this.planning.get(key) ?? (background ? this.planning.get(planKey) : undefined);
    if (!pending) {
      pending = this.plan(symbol, days, background).finally(() => this.planning.delete(planKey));
      this.planning.set(planKey, pending);
    }
    return pending;
  }

  private async plan(symbol: string, days: number, background: boolean): Promise<Segment[]> {
    const active = await this.rest.activeContract(symbol);
    const candidates = candidateContracts(active.id, symbol, days);
    const end = this.now();
    // A margin before the first day, so the front month on that day is clear
    const start = end - (days + 10) * DAY_MS;
    const daily = await Promise.all(
      candidates.map((contractId) =>
        this.rest
          .retrieveBars(
            {
              contractId,
              start: new Date(start),
              end: new Date(end),
              unit: "day",
              unitNumber: 1,
              includePartialBar: true,
            },
            background,
          )
          // A contract ProjectX does not know is simply left out of the plan
          .catch(() => [] as RawBar[]),
      ),
    );
    const list = planSegments(candidates, daily, Math.floor(start / DAY_MS));
    this.segments.set(symbol, { value: { days, list }, loadedAt: this.now() });
    return list;
  }

  private async load(symbol: string, timeframe: Timeframe, recentBars?: number, background = false): Promise<Bar[]> {
    const plan = PLANS[timeframe];
    const end = this.now();
    const span = recentBars ? recentBars * plan.seconds * 1.6 * 1000 : plan.days * DAY_MS;
    const start = end - span;
    const windowMs = BARS_PER_WINDOW * plan.seconds * 1000;
    const segments = await this.planFor(symbol, Math.ceil(span / DAY_MS), background);

    const requests: { contractId: string; from: number; to: number; newest: boolean }[] = [];
    for (const segment of segments) {
      // A trade date opens at 18:00 New York the evening before
      const opens = barOpenUtc(segment.fromDay * 86_400, "1D") * 1000;
      const closes = segment.toDay === null ? end : barOpenUtc(segment.toDay * 86_400, "1D") * 1000;
      const from = Math.max(start, opens);
      const to = Math.min(end, closes);
      for (let at = from; at < to; at += windowMs) {
        requests.push({
          contractId: segment.contractId,
          from: at,
          to: Math.min(at + windowMs, to),
          newest: segment.toDay === null && at + windowMs >= to,
        });
      }
    }

    const pages = await Promise.all(
      requests.map((request) =>
        this.rest.retrieveBars(
          {
            contractId: request.contractId,
            start: new Date(request.from),
            end: new Date(request.to),
            unit: plan.unit,
            unitNumber: plan.unitNumber,
            // Only the newest window can hold the bar still forming
            includePartialBar: request.newest,
          },
          background,
        ),
      ),
    );

    // Pages are in time order; where two meet, the later one's bar is kept so
    // a bar on a roll boundary comes from the contract taking over
    const byTime = new Map<number, Bar>();
    for (const raw of pages.flat()) {
      const bar = toBar(raw);
      if (bar) byTime.set(bar.time, bar);
    }
    const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
    // Minute charts reach further back from the archive, where it has the days ProjectX no longer keeps
    if (plan.unit !== "minute" || recentBars || !bars.length) return bars;
    const older = readMinutes(symbol, Math.floor(end / 1000) - ARCHIVE_SERVE_DAYS * 86_400, bars[0].time);
    if (!older.length) return bars;
    return [...(timeframe === "1m" ? older : aggregateBars(older, timeframe)), ...bars];
  }
}
