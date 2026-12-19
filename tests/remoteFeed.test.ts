import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyTrade } from "@/lib/market/aggregate";
import { AutoFeed } from "@/lib/market/autoFeed";
import { getFeedStatus, setFeedStatus } from "@/lib/market/feedStatus";
import { RemoteFeed, type TradeStream } from "@/lib/market/remoteFeed";
import { holdsStream } from "@/lib/market/streamTurn";
import type { Bar } from "@/lib/market/types";
import { et } from "./helpers";

class FakeStream implements TradeStream {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 1;
  closed = false;
  private handlers = new Map<string, (event: MessageEvent) => void>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.handlers.set(type, listener);
  }
  close() {
    this.closed = true;
  }
  send(type: string, data: unknown) {
    this.handlers.get(type)?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const bar = (time: number, close: number, volume = 100): Bar => ({
  time,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume,
});

function setup(history: Bar[], loadedAt = et(29, 9, 32) * 1000) {
  const streams: FakeStream[] = [];
  const requests: string[] = [];
  let reply = { bars: history, loadedAt };
  const feed = new RemoteFeed({
    label: "ProjectX",
    fetcher: (async (url: string | URL | Request) => {
      requests.push(String(url));
      return new Response(JSON.stringify(reply));
    }) as typeof fetch,
    openStream: (url) => {
      const stream = new FakeStream(url);
      streams.push(stream);
      return stream;
    },
  });
  return {
    feed,
    streams,
    requests,
    latest: () => streams[streams.length - 1],
    setReply: (bars: Bar[], at: number) => {
      reply = { bars, loadedAt: at };
    },
  };
}

const trade = (time: number, price: number, size = 1, symbol = "NQ") => ({ symbol, price, size, time });

beforeEach(() => {
  vi.useFakeTimers();
  // The page's clock where the histories below were loaded
  vi.setSystemTime(et(29, 9, 32) * 1000);
  setFeedStatus({ state: "checking", label: "Connecting", detail: "" });
});

describe("building bars from trades", () => {
  it("extends the bar a trade falls in", () => {
    const next = applyTrade(bar(et(29, 9, 30), 100), "5m", { time: et(29, 9, 33), price: 105, size: 4 });
    expect(next).toEqual({ time: et(29, 9, 30), open: 100, high: 105, low: 99, close: 105, volume: 104 });
  });

  it("starts a new bar when the period has passed", () => {
    const next = applyTrade(bar(et(29, 9, 30), 100), "5m", { time: et(29, 9, 35), price: 98, size: 2 });
    expect(next).toEqual({ time: et(29, 9, 35), open: 98, high: 98, low: 98, close: 98, volume: 2 });
  });

  it("refuses a trade from before the bar being built", () => {
    expect(applyTrade(bar(et(29, 9, 30), 100), "5m", { time: et(29, 9, 29), price: 50, size: 1 })).toBeNull();
  });

  it("files an evening trade under the next trade date on a daily chart", () => {
    const next = applyTrade(undefined, "1D", { time: et(29, 18, 5), price: 10, size: 1 });
    expect(next?.time).toBe(Date.UTC(2026, 8, 30) / 1000);
  });
});

describe("live feed", () => {
  it("loads history and continues it with live trades", async () => {
    const { feed, latest, requests } = setup([bar(et(29, 9, 25), 100), bar(et(29, 9, 30), 101)]);
    const bars = await feed.getBars("NQ", "5m");
    expect(requests[0]).toBe("/api/feed/bars?symbol=NQ&timeframe=5m");
    expect(bars).toHaveLength(2);

    const received: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => received.push(b));
    vi.advanceTimersByTime(60);
    expect(latest().url).toBe("/api/feed/stream?symbols=NQ");

    latest().send("trades", [trade(et(29, 9, 33), 104, 5), trade(et(29, 9, 36), 97, 2)]);
    expect(received).toEqual([
      { time: et(29, 9, 30), open: 101, high: 104, low: 100, close: 104, volume: 105 },
      { time: et(29, 9, 35), open: 97, high: 97, low: 97, close: 97, volume: 2 },
    ]);
  });

  it("skips trades that the loaded history already contains", async () => {
    const { feed, latest } = setup([bar(et(29, 9, 30), 101)], et(29, 9, 32) * 1000);
    await feed.getBars("NQ", "5m");
    const received: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => received.push(b));
    vi.advanceTimersByTime(60);
    latest().send("trades", [trade(et(29, 9, 31), 500, 50)]);
    expect(received).toEqual([]);
  });

  it("sends each trade only to the charts showing that symbol", async () => {
    const { feed, latest } = setup([bar(et(29, 9, 30), 101)]);
    await feed.getBars("NQ", "5m");
    await feed.getBars("ES", "5m");
    const nq: Bar[] = [];
    const es: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => nq.push(b));
    feed.subscribeBars("ES", "5m", (b) => es.push(b));
    vi.advanceTimersByTime(60);
    expect(latest().url).toBe("/api/feed/stream?symbols=ES,NQ");
    latest().send("trades", [trade(et(29, 9, 33), 7_700, 1, "ES")]);
    expect(nq).toHaveLength(0);
    expect(es).toHaveLength(1);
  });

  it("opens one stream for a burst of subscriptions, and closes it when nobody is listening", async () => {
    const { feed, streams } = setup([bar(et(29, 9, 30), 101)]);
    const stops = ["NQ", "ES", "YM"].map((symbol) => feed.subscribeQuote(symbol, () => {}));
    vi.advanceTimersByTime(60);
    expect(streams).toHaveLength(1);
    expect(streams[0].url).toBe("/api/feed/stream?symbols=ES,NQ,YM");
    for (const stop of stops) stop();
    vi.advanceTimersByTime(60);
    expect(streams[0].closed).toBe(true);
    expect(streams).toHaveLength(1);
  });

  it("passes the last traded price to quote listeners", async () => {
    const { feed, latest } = setup([]);
    const prices: number[] = [];
    feed.subscribeQuote("NQ", (quote) => prices.push(quote.price));
    vi.advanceTimersByTime(60);
    latest().send("trades", [trade(et(29, 9, 33), 30_650.25), trade(et(29, 9, 33), 30_650.5)]);
    expect(prices).toEqual([30_650.25, 30_650.5]);
  });

  it("passes each trade with its side to order flow, on the one stream the prices come on", async () => {
    const { feed, latest, streams } = setup([]);
    const prints: [number, number, number][] = [];
    feed.subscribeBars("NQ", "5m", () => {});
    feed.subscribePrints("NQ", (p) => prints.push([p.price, p.size, p.side]));
    vi.advanceTimersByTime(60);
    expect(streams).toHaveLength(1);
    latest().send("trades", [{ ...trade(et(29, 9, 33), 30_650.25, 3), side: 1 }, { ...trade(et(29, 9, 33), 30_650, 2), side: -1 }, trade(et(29, 9, 33), 30_650, 1)]);
    expect(prints).toEqual([
      [30_650.25, 3, 1],
      [30_650, 2, -1],
      [30_650, 1, 0],
    ]);
  });

  it("fills in what traded while the connection was down", async () => {
    const { feed, latest, setReply, requests } = setup([bar(et(29, 9, 30), 101)]);
    await feed.getBars("NQ", "5m");
    const received: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => received.push(b));
    vi.advanceTimersByTime(60);
    latest().onopen?.(new Event("open"));
    // Open is not enough: Live only once the server says ProjectX's connection is up
    expect(getFeedStatus().state).not.toBe("live");
    latest().send("hub", { up: true });
    expect(getFeedStatus()).toMatchObject({ state: "live", label: "Live · ProjectX" });
    latest().send("hub", { up: false });
    expect(getFeedStatus().state).toBe("reconnecting");
    latest().send("hub", { up: true });

    latest().onerror?.(new Event("error"));
    expect(getFeedStatus().state).toBe("reconnecting");

    setReply(
      [bar(et(29, 9, 25), 100), bar(et(29, 9, 30), 103), bar(et(29, 9, 35), 99), bar(et(29, 9, 40), 98)],
      et(29, 9, 41) * 1000,
    );
    latest().onopen?.(new Event("open"));
    latest().send("hub", { up: true });
    await vi.advanceTimersByTimeAsync(100);

    expect(requests.at(-1)).toBe("/api/feed/bars?symbol=NQ&timeframe=5m&recent=300");
    // The bar that was forming is corrected, the missed ones follow; older ones are left alone
    expect(received.map((b) => [b.time, b.close])).toEqual([
      [et(29, 9, 30), 103],
      [et(29, 9, 35), 99],
      [et(29, 9, 40), 98],
    ]);
    expect(getFeedStatus().state).toBe("live");
  });

  it("fills in on the stream's first open when the bars it continues are older than a moment", async () => {
    // A kept copy served as of two minutes before (its top-up failed): the trades since never come over the stream
    const { feed, latest, setReply, requests } = setup([bar(et(29, 9, 25), 100)], et(29, 9, 30) * 1000);
    await feed.getBars("NQ", "5m");
    const received: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => received.push(b));
    vi.advanceTimersByTime(60);
    setReply([bar(et(29, 9, 25), 102), bar(et(29, 9, 30), 104)], et(29, 9, 32) * 1000);
    latest().onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(100);
    expect(requests.at(-1)).toBe("/api/feed/bars?symbol=NQ&timeframe=5m&recent=300");
    expect(received.map((b) => [b.time, b.close])).toEqual([
      [et(29, 9, 25), 102],
      [et(29, 9, 30), 104],
    ]);
  });

  it("asks again a few times while the server's bars are still behind", async () => {
    const { feed, latest, setReply, requests } = setup([bar(et(29, 9, 25), 100)], et(29, 9, 30) * 1000);
    await feed.getBars("NQ", "5m");
    feed.subscribeBars("NQ", "5m", () => {});
    vi.advanceTimersByTime(60);
    latest().onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(100);
    expect(requests).toHaveLength(2);
    // Still two minutes behind: asked again in 5 s
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(3);
    // Caught up (as of the moment it is asked): no more
    setReply([bar(et(29, 9, 25), 100)], Date.now() + 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(4);
  });

  it("leaves fresh bars alone on the stream's first open", async () => {
    const { feed, latest, requests } = setup([bar(et(29, 9, 30), 101)], et(29, 9, 32) * 1000);
    await feed.getBars("NQ", "5m");
    feed.subscribeBars("NQ", "5m", () => {});
    vi.advanceTimersByTime(60);
    latest().onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(100);
    expect(requests).toHaveLength(1);
  });

  it("opens the stream again when the server turned it away, which the browser never retries", async () => {
    const { feed, streams, latest } = setup([bar(et(29, 9, 30), 101)]);
    await feed.getBars("NQ", "5m");
    feed.subscribeBars("NQ", "5m", () => {});
    vi.advanceTimersByTime(60);
    expect(streams).toHaveLength(1);
    // A dropped connection the browser retries itself: nothing to do
    latest().onerror?.(new Event("error"));
    vi.advanceTimersByTime(5_000);
    expect(streams).toHaveLength(1);
    // Turned away: the browser gives up, so the feed asks again
    latest().readyState = 2;
    latest().onerror?.(new Event("error"));
    vi.advanceTimersByTime(3_000);
    expect(streams).toHaveLength(2);
    expect(latest().url).toBe("/api/feed/stream?symbols=NQ");
  });

  it("sends background loads one at a time, marked so the server serves charts first, and drops one called off", async () => {
    const { feed, requests } = setup([bar(et(29, 9, 30), 101)]);
    const off = new AbortController();
    const first = feed.getBars("NQ", "5m", { background: true });
    const second = feed.getBars("NQ", "1h", { background: true, signal: off.signal });
    const third = feed.getBars("NQ", "15m", { background: true });
    // A chart's own load does not wait for them
    await feed.getBars("ES", "5m");
    expect(requests).toEqual(["/api/feed/bars?symbol=ES&timeframe=5m", "/api/feed/bars?symbol=NQ&timeframe=5m&background=1"]);
    off.abort();
    await first;
    await expect(second).rejects.toThrow("Called off");
    await third;
    expect(requests.slice(2)).toEqual(["/api/feed/bars?symbol=NQ&timeframe=15m&background=1"]);
  });

  it("reports a history failure in words and in the status badge", async () => {
    const feed = new RemoteFeed({
      label: "ProjectX",
      fetcher: (async () =>
        new Response(JSON.stringify({ error: "Sign-in was rejected. Check the username and API key." }), {
          status: 401,
        })) as typeof fetch,
      openStream: (url) => new FakeStream(url),
    });
    await expect(feed.getBars("NQ", "5m")).rejects.toThrow("Sign-in was rejected");
    expect(getFeedStatus()).toMatchObject({ state: "problem", detail: expect.stringContaining("Sign-in was rejected") });
  });
});

describe("choosing the feed", () => {
  const replying = (body: unknown) =>
    (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

  it("uses the simulator when no live feed is configured, and says so", async () => {
    const feed = new AutoFeed(replying({ provider: "sim", ready: true }));
    const bars = await feed.getBars("NQ", "1h");
    expect(bars.length).toBeGreaterThan(100);
    expect(feed.kind).toBe("simulated");
    expect(getFeedStatus().state).toBe("simulated");
  });

  it("refuses to show simulated prices when live data is configured but broken", async () => {
    const feed = new AutoFeed(
      replying({ provider: "projectx", ready: false, problem: "Missing PROJECTX_API_KEY in .env.local" }),
    );
    await expect(feed.getBars("NQ", "1h")).rejects.toThrow("Missing PROJECTX_API_KEY");
    expect(getFeedStatus()).toMatchObject({ state: "problem" });
  });

  it("lets a subscription be cancelled before the feed is even chosen", async () => {
    const feed = new AutoFeed(replying({ provider: "sim", ready: true }));
    const onBar = vi.fn();
    feed.subscribeBars("NQ", "1h", onBar)();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onBar).not.toHaveBeenCalled();
  });
});

describe("one stream for the tab in turn (streamTurn.ts)", () => {
  it("holds a stream in view, or as the tab looked at last", () => {
    expect([holdsStream(true, "b", "a"), holdsStream(false, "a", "a"), holdsStream(false, "b", "a"), holdsStream(false, null, "a")]).toEqual([true, true, false, false]);
  });

  it("lets the stream go out of view and opens it again, filling in every chart, on its return", async () => {
    let mine = true;
    const listeners = new Set<() => void>();
    const turn = { mine: () => mine, watch: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) };
    const setTurn = (value: boolean) => {
      mine = value;
      for (const fn of listeners) fn();
    };
    const streams: FakeStream[] = [];
    const requests: string[] = [];
    const feed = new RemoteFeed({
      label: "ProjectX",
      fetcher: (async (url: string | URL | Request) => {
        requests.push(String(url));
        return new Response(JSON.stringify({ bars: [bar(et(29, 9, 30), 100)], loadedAt: Date.now() }));
      }) as typeof fetch,
      openStream: (url) => {
        const stream = new FakeStream(url);
        streams.push(stream);
        return stream;
      },
      turn,
    });
    await feed.getBars("NQ", "5m");
    feed.subscribeBars("NQ", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(streams).toHaveLength(1);
    streams[0].onopen?.(new Event("open"));

    // Out of view, another tab looked at since: gone after a few seconds, and not opened again by a new subscription
    setTurn(false);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(streams[0].closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(streams[0].closed).toBe(true);
    feed.subscribeBars("ES", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(streams).toHaveLength(1);

    // Back: opened again for every market, and each chart's recent bars read again
    setTurn(true);
    expect(streams).toHaveLength(2);
    expect(streams[1].url).toContain("ES,NQ");
    requests.length = 0;
    streams[1].onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(100);
    expect(requests.filter((r) => r.includes("recent=")).length).toBe(2);
  });

  it("keeps the stream when back in view before the standby passes", async () => {
    let mine = true;
    const listeners = new Set<() => void>();
    const streams: FakeStream[] = [];
    const feed = new RemoteFeed({
      label: "ProjectX",
      fetcher: (async () => new Response(JSON.stringify({ bars: [], loadedAt: Date.now() }))) as typeof fetch,
      openStream: (url) => {
        const stream = new FakeStream(url);
        streams.push(stream);
        return stream;
      },
      turn: { mine: () => mine, watch: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) },
    });
    feed.subscribeBars("NQ", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    mine = false;
    for (const fn of listeners) fn();
    await vi.advanceTimersByTimeAsync(3_000);
    mine = true;
    for (const fn of listeners) fn();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(streams.map((s) => s.closed)).toEqual([false]);
  });
});

describe("the price stream never waits behind charts loading (17 Dec 2026)", () => {
  const onNq = async () => {
    const s = setup([bar(et(29, 9, 30), 100)]);
    const prices: number[] = [];
    await s.feed.getBars("NQ", "5m");
    s.feed.subscribeBars("NQ", "5m", (b) => prices.push(b.close));
    await vi.advanceTimersByTimeAsync(100);
    s.latest().onopen?.(new Event("open"));
    s.latest().send("hub", { up: true });
    return { ...s, prices };
  };

  it("keeps the stream it has until the one for a new market delivers, counting no trade twice", async () => {
    const { feed, streams, prices } = await onNq();
    const bars: Bar[] = [];
    feed.subscribeBars("NQ", "5m", (b) => bars.push(b));
    feed.subscribeBars("ES", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(streams).toHaveLength(2);
    // The new one is still waiting to open: prices go on
    streams[0].send("trades", [{ ...trade(et(29, 9, 33), 101), n: 11 }]);
    expect(prices.at(-1)).toBe(101);
    expect(streams[0].closed).toBe(false);
    // Both deliver for a moment
    streams[1].onopen?.(new Event("open"));
    streams[1].send("trades", [{ ...trade(et(29, 9, 33), 101), n: 11 }, { ...trade(et(29, 9, 33), 102), n: 12 }]);
    streams[0].send("trades", [{ ...trade(et(29, 9, 33), 102), n: 12 }]);
    expect(bars.at(-1)).toMatchObject({ close: 102, volume: 102 });
    streams[1].send("hub", { up: true });
    expect(streams.map((s) => s.closed)).toEqual([true, false]);
    // The old one says nothing more
    streams[0].send("trades", [{ ...trade(et(29, 9, 33), 50), n: 13 }]);
    expect(prices.at(-1)).toBe(102);
  });

  it("reads again only the chart of the market added, not every chart on the page", async () => {
    const { feed, streams, requests, setReply } = await onNq();
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      streams[0].send("beat", {});
    }
    setReply([bar(et(29, 9, 30), 100)], Date.now());
    requests.length = 0;
    feed.subscribeBars("ES", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    streams.at(-1)!.onopen?.(new Event("open"));
    streams.at(-1)!.send("hub", { up: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(requests).toEqual(["/api/feed/bars?symbol=ES&timeframe=5m&recent=300"]);
  });

  it("stops saying Live while a stream is slow to open", async () => {
    const { feed, streams } = await onNq();
    expect(getFeedStatus().state).toBe("live");
    feed.subscribeBars("ES", "5m", () => undefined);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(getFeedStatus().state).toBe("reconnecting");
    streams.at(-1)!.onopen?.(new Event("open"));
    streams.at(-1)!.send("hub", { up: true });
    expect(getFeedStatus().state).toBe("live");
  });

  it("opens a stream that has gone quiet again, and leaves one that only beats alone", async () => {
    const { streams, requests } = await onNq();
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      streams[0].send("beat", {});
    }
    expect(streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(43_000);
    expect(streams.map((s) => s.closed)).toEqual([true, false]);
    expect(getFeedStatus().state).toBe("reconnecting");
    // Every chart is filled in once it is back
    requests.length = 0;
    streams[1].onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(10);
    expect(requests.some((r) => r.includes("recent="))).toBe(true);
  });

  it("loads three charts at once, those waiting to be shown first, so an order always has a connection", async () => {
    const asked: string[] = [];
    const answer: (() => void)[] = [];
    const feed = new RemoteFeed({
      label: "ProjectX",
      fetcher: ((url: string) => {
        asked.push(new URL(url, "http://x").searchParams.get("symbol")!);
        return new Promise((resolve) => answer.push(() => resolve(new Response(JSON.stringify({ bars: [], loadedAt: Date.now() })))));
      }) as unknown as typeof fetch,
      openStream: (url) => new FakeStream(url),
    });
    for (const symbol of ["NQ", "ES", "YM", "RTY", "CL"]) void feed.getBars(symbol, "5m");
    void feed.getBars("GC", "5m", { first: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["NQ", "ES", "YM"]);
    for (let i = 0; i < 6; i++) {
      answer[i]();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(asked).toEqual(["NQ", "ES", "YM", "GC", "RTY", "CL"]);
  });
});
