import { afterEach, describe, expect, it } from "vitest";
import { openBars, preloadBars, reloadBars, resetBarBook } from "@/lib/market/barBook";
import type { Bar, MarketDataFeed } from "@/lib/market/types";

// A chart's load that waits too long is asked again (9 Oct 2026, a 5m chart stuck at "Loading chart" in a replay)

const bar = (time: number): Bar => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });

/** A feed whose first request for anything never answers, and every later one answers at once */
function stuckOnce(): MarketDataFeed & { asked: string[] } {
  const asked: string[] = [];
  return {
    id: "stuck-once",
    label: "test",
    simulated: true,
    asked,
    getBars: (symbol: string, timeframe: string, options?: { background?: boolean }) => {
      asked.push(`${symbol}:${timeframe}:${options?.background ? "bg" : "fg"}`);
      return asked.length === 1 ? new Promise<Bar[]>(() => {}) : Promise.resolve([bar(60), bar(120)]);
    },
    subscribeBars: () => () => {},
    subscribeQuote: () => () => {},
  } as unknown as MarketDataFeed & { asked: string[] };
}

afterEach(() => resetBarBook());

describe("asking a stuck load again", () => {
  it("starts it again in the foreground, so a chart that opens it again gets its bars", async () => {
    const feed = stuckOnce();
    void openBars(feed, "MES", "5m", () => {});
    expect(reloadBars(feed, "MES", "5m")).toBe("bars none, loading yes, preload no, holds 1");
    const opened = await openBars(feed, "MES", "5m", () => {});
    expect(opened.bars.map((b) => b.time)).toEqual([60, 120]);
    expect(feed.asked).toEqual(["MES:5m:fg", "MES:5m:fg"]);
  });

  it("takes over a preload that never answered", async () => {
    const feed = stuckOnce();
    preloadBars(feed, "MES", "5m");
    // A chart needing it now loads it itself, as before
    const opened = await openBars(feed, "MES", "5m", () => {});
    expect(opened.bars).toHaveLength(2);
    expect(feed.asked).toEqual(["MES:5m:bg", "MES:5m:fg"]);
  });

  it("says when the market is not held at all, and leaves loaded bars alone", async () => {
    const feed = stuckOnce();
    expect(reloadBars(feed, "MNQ", "1m")).toBe("no entry");
    feed.asked.push("first");
    await openBars(feed, "MNQ", "1m", () => {});
    expect(reloadBars(feed, "MNQ", "1m")).toBe("bars 2, loading no, preload no, holds 1");
    expect(feed.asked).toHaveLength(2);
  });
});
