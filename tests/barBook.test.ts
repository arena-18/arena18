import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEEP_AFTER_MS, heldBars, holdBars, openBars, openLoadedBars, preloadBars, resetBarBook, watchHeld } from "@/lib/market/barBook";
import type { Bar, MarketDataFeed, Timeframe } from "@/lib/market/types";

const bar = (time: number, close: number): Bar => ({ time, open: close, high: close, low: close, close, volume: 1 });

/** A feed that counts its loads and lets the test push bars to subscribers */
function fakeFeed() {
  const subscribers = new Map<string, Set<(bar: Bar) => void>>();
  let loads = 0;
  const backgroundLoads: string[] = [];
  const feed: MarketDataFeed = {
    id: "fake",
    label: "Fake",
    kind: "simulated",
    async getBars(symbol: string, _timeframe, options) {
      loads += 1;
      if (options?.background) backgroundLoads.push(symbol);
      return [bar(0, symbol.length), bar(60, symbol.length + 1)];
    },
    subscribeBars(symbol, timeframe, onBar) {
      const key = `${symbol}:${timeframe}`;
      const set = subscribers.get(key) ?? new Set();
      set.add(onBar);
      subscribers.set(key, set);
      return () => set.delete(onBar);
    },
    subscribeQuote: () => () => {},
  };
  const push = (symbol: string, timeframe: Timeframe, next: Bar) => {
    for (const onBar of subscribers.get(`${symbol}:${timeframe}`) ?? []) onBar(next);
  };
  return { feed, push, loads: () => loads, backgroundLoads, subscribed: (symbol: string, timeframe: Timeframe) => subscribers.get(`${symbol}:${timeframe}`)?.size ?? 0 };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetBarBook();
  vi.useRealTimers();
});

describe("the bar book", () => {
  it("loads only preloads in the background; everything a chart needs now in the foreground", async () => {
    const { feed, backgroundLoads } = fakeFeed();
    holdBars(feed, "MES", "5m");
    watchHeld(feed, "MYM", "5m", () => {});
    await openBars(feed, "MNQ", "5m", () => {});
    preloadBars(feed, "MNQ", "1h");
    expect(backgroundLoads).toEqual(["MNQ"]);
  });

  it("loads at once in the foreground what a chart needs while only a preload is fetching it, and calls the preload off", async () => {
    const calls: { background: boolean; signal?: AbortSignal; resolve: (bars: Bar[]) => void }[] = [];
    const feed: MarketDataFeed = {
      id: "slow",
      label: "Slow",
      kind: "simulated",
      getBars: (_symbol, _timeframe, options) =>
        new Promise<Bar[]>((resolve, reject) => {
          calls.push({ background: Boolean(options?.background), signal: options?.signal, resolve });
          options?.signal?.addEventListener("abort", () => reject(new DOMException("Called off", "AbortError")));
        }),
      subscribeBars: () => () => {},
      subscribeQuote: () => () => {},
    };
    preloadBars(feed, "MES", "1h");
    const opening = openBars(feed, "MES", "1h", () => {});
    expect(calls.map((c) => c.background)).toEqual([true, false]);
    expect(calls[0].signal?.aborted).toBe(true);
    calls[1].resolve([bar(0, 7)]);
    expect((await opening).bars).toEqual([bar(0, 7)]);
    expect(heldBars(feed, "MES", "1h")).toEqual([bar(0, 7)]);
    // A second chart joins the foreground load rather than starting another
    await openBars(feed, "MES", "1h", () => {});
    expect(calls).toHaveLength(2);
  });

  it("loads a held market once, keeps it up to date, and hands each chart its own copy", async () => {
    const { feed, push, loads, subscribed } = fakeFeed();
    const release = holdBars(feed, "NQ", "1m");
    await vi.waitFor(() => expect(heldBars(feed, "NQ", "1m")).toHaveLength(2));
    push("NQ", "1m", bar(120, 9));
    expect(heldBars(feed, "NQ", "1m")).toHaveLength(3);

    // A chart switching to it: no second load, the bars as they stand, then each update
    const seen: Bar[] = [];
    const chart = await openBars(feed, "NQ", "1m", (b) => seen.push(b));
    expect(loads()).toBe(1);
    expect(chart.bars.map((b) => b.time)).toEqual([0, 60, 120]);
    push("NQ", "1m", bar(120, 10));
    push("NQ", "1m", bar(180, 11));
    expect(seen.map((b) => [b.time, b.close])).toEqual([
      [120, 10],
      [180, 11],
    ]);
    // Its copy is its own: the book's updates do not change it
    expect(chart.bars).toHaveLength(3);
    expect(subscribed("NQ", "1m")).toBe(1);

    chart.close();
    release();
    // Kept a while after the last let go, then dropped
    vi.advanceTimersByTime(KEEP_AFTER_MS - 1);
    expect(subscribed("NQ", "1m")).toBe(1);
    vi.advanceTimersByTime(1);
    expect(subscribed("NQ", "1m")).toBe(0);
    expect(heldBars(feed, "NQ", "1m")).toBeNull();
  });

  it("opens a loaded market at once, and says when one is not loaded", async () => {
    const { feed, push } = fakeFeed();
    expect(openLoadedBars(feed, "ES", "1m", () => {})).toBeNull();
    const release = holdBars(feed, "ES", "1m");
    await vi.waitFor(() => expect(heldBars(feed, "ES", "1m")).not.toBeNull());
    const seen: number[] = [];
    const chart = openLoadedBars(feed, "ES", "1m", (b) => seen.push(b.time))!;
    expect(chart.bars).toHaveLength(2);
    push("ES", "1m", bar(120, 1));
    expect(seen).toEqual([120]);
    chart.close();
    release();
  });

  it("keeps a market let go of when it is taken again in time", async () => {
    const { feed, loads } = fakeFeed();
    const first = await openBars(feed, "ES", "5m", () => {});
    first.close();
    vi.advanceTimersByTime(KEEP_AFTER_MS / 2);
    const second = await openBars(feed, "ES", "5m", () => {});
    vi.advanceTimersByTime(KEEP_AFTER_MS);
    expect(heldBars(feed, "ES", "5m")).not.toBeNull();
    expect(loads()).toBe(1);
    second.close();
  });

  it("tells a watcher when the bars load and change", async () => {
    const { feed, push } = fakeFeed();
    const onChange = vi.fn();
    const stop = watchHeld(feed, "YM", "1m", onChange);
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    push("YM", "1m", bar(120, 3));
    expect(onChange).toHaveBeenCalledTimes(2);
    stop();
  });

  it("asks again after a failed load", async () => {
    const { feed } = fakeFeed();
    let fail = true;
    const getBars = feed.getBars.bind(feed);
    feed.getBars = async (symbol, timeframe) => {
      if (fail) throw new Error("down");
      return getBars(symbol, timeframe);
    };
    await expect(openBars(feed, "NQ", "1m", () => {})).rejects.toThrow("down");
    fail = false;
    const chart = await openBars(feed, "NQ", "1m", () => {});
    expect(chart.bars).toHaveLength(2);
    chart.close();
  });
});
