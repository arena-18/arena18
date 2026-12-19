import { afterEach, describe, expect, it, vi } from "vitest";
import { HtfFeed, PANEL_TAIL } from "@/components/chart/htfLayer";
import { openBars, resetBarBook, tailBars, watchTail } from "@/lib/market/barBook";
import type { Bar, BarsOptions, MarketDataFeed, Timeframe } from "@/lib/market/types";

// The higher-timeframe panels (3 Dec 2026): live they hold only the latest candles, the chart's market at a chart's
// priority and the correlated ones behind it; in a replay they are built from minutes around the moment

const bar = (time: number, close: number): Bar => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 1 });

function fakeFeed() {
  const asked: { symbol: string; timeframe: Timeframe; options?: BarsOptions }[] = [];
  const feed: MarketDataFeed = {
    id: "fake",
    label: "Fake",
    kind: "simulated",
    async getBars(symbol, timeframe, options) {
      asked.push({ symbol, timeframe, options });
      const all = Array.from({ length: 500 }, (_, i) => bar(i * 900, 100 + i));
      return options?.recent ? all.slice(-options.recent) : all;
    },
    subscribeBars: () => () => {},
    subscribeQuote: () => () => {},
  };
  return { feed, asked };
}

afterEach(() => resetBarBook());

describe("a market's latest bars in the bar book", () => {
  it("are held apart from its whole history, which stands in for them once a chart holds it", async () => {
    const { feed, asked } = fakeFeed();
    const stop = watchTail(feed, "MNQ", "15m", 60, () => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(asked[0].options).toEqual({ recent: 60 });
    expect(tailBars(feed, "MNQ", "15m", 60)?.length).toBe(60);
    await openBars(feed, "MNQ", "15m", () => {});
    expect(asked[1].options).toEqual({ first: true });
    expect(tailBars(feed, "MNQ", "15m", 60)?.length).toBe(500);
    stop();
  });
});

describe("the higher-timeframe panels", () => {
  it("live, ask for the latest candles only: the chart's market first, its correlated markets once those are in", async () => {
    const { feed, asked } = fakeFeed();
    const htf = new HtfFeed(feed, () => {});
    htf.show("MNQ", "5m", ["15m", "1h"]);
    expect(asked.map((a) => [a.symbol, a.timeframe, a.options])).toEqual([
      ["MNQ", "15m", { recent: PANEL_TAIL }],
      ["MNQ", "1h", { recent: PANEL_TAIL }],
    ]);
    await vi.waitFor(() => expect(asked.length).toBe(6));
    const pairs = asked.slice(2);
    expect(pairs.map((a) => a.symbol).sort()).toEqual(["MES", "MES", "MYM", "MYM"]);
    expect(pairs.every((a) => !a.options?.background && a.options?.recent === PANEL_TAIL)).toBe(true);
    // Another market lets the old ones go and starts again from its own
    htf.show("MES", "5m", ["15m", "1h"]);
    expect(asked.slice(6).map((a) => a.symbol)).toEqual([]);
    htf.close();
  });

  it("in a replay, are built from minutes, the correlated markets' loaded around the moment, and ask the feed for nothing", async () => {
    const { feed, asked } = fakeFeed();
    let changed = 0;
    const htf = new HtfFeed(feed, () => (changed += 1));
    const fetch = vi.fn(async (url: string) => {
      const symbol = new URL(url, "http://x").searchParams.get("symbol");
      const rows = Array.from({ length: 600 }, (_, i) => [T0 + i * 60, symbol === "MES" ? 50 : 70, 71, 49, 60, 1]);
      return new Response(JSON.stringify({ rows }));
    });
    vi.stubGlobal("fetch", fetch);
    // Wed 2 Sep 2026, from 07:00 New York
    const T0 = Date.UTC(2026, 8, 2, 11) / 1000;
    const minutes = Array.from({ length: 600 }, (_, i) => bar(T0 + i * 60, 200 + i / 10));
    htf.show("MNQ", "5m", ["15m", "1h"], { history: "kept" });
    const at = T0 + 307 * 60;
    const first = htf.panels(at, { at, minutes });
    expect(asked).toEqual([]);
    expect(first.map((p) => p.tf)).toEqual(["15m", "1h"]);
    // The forming 15m candle is built from the minutes up to the moment
    const last = first[0].candles[first[0].candles.length - 1];
    expect(last.closed).toBe(false);
    await vi.waitFor(() => expect(changed).toBe(2));
    expect(fetch.mock.calls.map(([url]) => new URL(url as string, "http://x").searchParams.get("symbol")).sort()).toEqual(["MES", "MYM"]);
    // Stepping on within the day loads nothing again
    htf.panels(at + 60, { at: at + 60, minutes });
    expect(fetch).toHaveBeenCalledTimes(2);
    htf.close();
    vi.unstubAllGlobals();
  });
});
