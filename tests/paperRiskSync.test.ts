import { describe, expect, it } from "vitest";
import { pnlForMove, describeSymbol } from "@/lib/market/symbols";
import type { ArmRequest, Idea } from "@/lib/risksync/types";
import { RiskSyncEngine, type IdeaStore } from "@/server/risksync/engine";
import { emptyPaperData, PaperVenue, type PaperTrade, type PriceSource } from "@/server/risksync/paper";

const MES = describeSymbol("MES");

/** A stand-in for the live feed: the test says what trades. */
function fakeFeed() {
  const listeners = new Map<string, Set<(trade: PaperTrade) => void>>();
  const source: PriceSource = {
    async subscribe(symbol, listener) {
      if (!listeners.has(symbol)) listeners.set(symbol, new Set());
      listeners.get(symbol)!.add(listener);
      return () => listeners.get(symbol)?.delete(listener);
    },
    contract: async (symbol) => `${symbol}Z6`,
  };
  const trade = (price: number, symbol = "MES") => {
    for (const listener of listeners.get(symbol) ?? []) listener({ symbol, price });
  };
  return { source, trade, watching: (symbol = "MES") => listeners.get(symbol)?.size ?? 0 };
}

function setup() {
  let now = 1_000_000;
  const feed = fakeFeed();
  const saves: number[] = [];
  const paper = new PaperVenue(
    emptyPaperData(),
    feed.source,
    () => saves.push(now),
    new Map(),
    undefined,
    () => now,
    async (ms) => {
      now += ms;
    },
  );
  return { paper, feed, saves, later: (ms: number) => (now += ms), clock: () => now };
}

const order = { account: "paper:1", symbol: "MES", reference: 7700 } as const;

describe("paper accounts", () => {
  it("rests a limit with its bracket waiting, fills it when price gets there, then works the pair", async () => {
    const { paper, feed } = setup();
    const one = paper.handle("paper:1");
    const placed = await one.place({ ...order, side: "buy", qty: 4, type: "limit", price: 7700, stopPrice: 7690, targetPrice: 7720 });
    expect(placed.ok).toBe(true);
    let state = await one.state("MES");
    expect(state.contract).toBe("MESZ6");
    expect(state.orders.map((o) => `${o.type} ${o.side} ${o.price} ${o.waiting ? "waiting" : "working"}`)).toEqual([
      "limit buy 7700 working",
      "stop sell 7690 waiting",
      "limit sell 7720 waiting",
    ]);

    feed.trade(7700.25);
    expect((await one.state("MES")).position).toBeNull();
    // A limit fills at its price or better
    feed.trade(7699.5);
    state = await one.state("MES");
    expect(state.position).toEqual({ qty: 4, avgPrice: 7699.5 });
    expect(state.orders.every((o) => !o.waiting)).toBe(true);

    // The target fills and takes the stop with it
    feed.trade(7720);
    state = await one.state("MES");
    expect(state.position).toBeNull();
    expect(state.orders).toEqual([]);
    expect(paper.summary()[0].realized).toBe(pnlForMove(MES, "long", 7699.5, 7720, 4));
    expect(paper.fills().map((f) => f.pnl)).toEqual([410, null]);
    // Nothing left to watch, so the feed is let go
    await Promise.resolve();
    expect(feed.watching()).toBe(0);
  });

  it("fills a stop at the first trade past it, gaps included", async () => {
    const { paper, feed } = setup();
    const one = paper.handle("paper:1");
    await one.place({ ...order, side: "buy", qty: 2, type: "limit", price: 7700, stopPrice: 7690 });
    feed.trade(7700);
    feed.trade(7689.25);
    expect((await one.state("MES")).position).toBeNull();
    expect(paper.summary()[0].realized).toBe(pnlForMove(MES, "long", 7700, 7689.25, 2));
  });

  it("fills a market order at the last trade, or at the page's price when nothing has traded", async () => {
    const { paper, feed } = setup();
    const one = paper.handle("paper:1");
    // The tab warms the chart's symbol, so a price is waiting before any order
    paper.warm("MES");
    feed.trade(7701);
    expect((await one.place({ ...order, side: "buy", qty: 1, type: "market", stopPrice: 7690 })).ok).toBe(true);
    const state = await one.state("MES");
    expect(state.position).toEqual({ qty: 1, avgPrice: 7701 });
    expect(state.orders.map((o) => `${o.type} ${o.price} ${o.waiting}`)).toEqual(["stop 7690 false"]);

    // Quiet for five seconds: the price the page showed (the reference) stands in
    const two = paper.handle("paper:2");
    expect((await two.place({ ...order, account: "paper:2", symbol: "MNQ", side: "sell", qty: 1, type: "market", reference: 30000.3 })).ok).toBe(true);
    expect((await two.state("MNQ")).position).toEqual({ qty: -1, avgPrice: 30000.25 });
  });

  it("moves, cancels and flattens like a broker", async () => {
    const { paper, feed } = setup();
    const one = paper.handle("paper:1");
    const entry = await one.place({ ...order, side: "sell", qty: 3, type: "limit", price: 7710, stopPrice: 7720, targetPrice: 7690 });
    if (!entry.ok) throw new Error(entry.error);
    const waitingStop = (await one.state("MES")).orders.find((o) => o.type === "stop")!;
    expect((await one.modify(waitingStop.id, 7718, "MES")).ok).toBe(false);
    expect(await one.modify(entry.orderId!, 7711, "MES")).toEqual({ ok: true, orderId: entry.orderId });

    // Cancelling the entry takes its waiting stop and target too
    expect((await one.cancel(entry.orderId!)).ok).toBe(true);
    expect((await one.state("MES")).orders).toEqual([]);

    await one.place({ ...order, side: "sell", qty: 3, type: "limit", price: 7710, stopPrice: 7720, targetPrice: 7690 });
    feed.trade(7710);
    const stop = (await one.state("MES")).orders.find((o) => o.type === "stop")!;
    expect((await one.modify(stop.id, 7715, "MES")).ok).toBe(true);
    feed.trade(7706);
    expect((await one.flatten("MES")).ok).toBe(true);
    const state = await one.state("MES");
    expect(state.position).toBeNull();
    expect(state.orders).toEqual([]);
    expect(paper.summary()[0].realized).toBe(pnlForMove(MES, "short", 7710, 7706, 3));
  });

  it("resets to empty accounts", async () => {
    const { paper, feed } = setup();
    await paper.handle("paper:2").place({ ...order, account: "paper:2", side: "buy", qty: 1, type: "limit", price: 7700 });
    feed.trade(7700);
    paper.reset();
    expect(paper.summary().every((a) => a.positions.length === 0 && a.workingOrders === 0 && a.realized === 0)).toBe(true);
  });
});

function memoryStore(): IdeaStore {
  let ideas: Idea[] = [];
  return { load: () => ideas, save: (next) => (ideas = structuredClone(next)) };
}

const PAPER_LONG: ArmRequest = {
  symbol: "MES",
  side: "long",
  leaderType: "limit",
  entry: 7700,
  stop: 7690,
  target: 7720,
  riskPerAccount: 200,
  buffer: 0,
  limits: {},
  slots: [
    { primary: "paper:1", followers: [] },
    { primary: "paper:2", followers: [] },
    { primary: "paper:3", followers: [] },
  ],
};

describe("Risk-Sync on paper accounts", () => {
  it("runs a whole trade on live-style prices: leg 1 fills, deeper legs go in, leg 1's exit closes the rest", async () => {
    const { paper, feed, clock } = setup();
    const engine = new RiskSyncEngine({ handle: async (key) => paper.handle(key) }, memoryStore(), clock);
    const armed = await engine.arm(PAPER_LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.paper).toBe(true);

    feed.trade(7700);
    await engine.tick();
    let idea = engine.list()[0];
    expect(idea.status).toBe("active");
    const [, leg2, leg3] = idea.legs;
    expect(leg2.status).toBe("resting");
    expect(leg3.status).toBe("resting");

    // Leg 2 fills; leg 3 never gets there before the target
    feed.trade(leg2.entry);
    await engine.tick();
    feed.trade(7720);
    await engine.tick();
    await engine.tick();
    idea = engine.list()[0];
    expect(idea.legs.map((l) => l.status)).toEqual(["closed", "closed", "cancelled"]);
    expect(idea.status).toBe("closed");

    // Each closed leg has what it made, read from its account's fills
    expect(idea.legs.map((l) => [l.pnl, l.exitPrice])).toEqual([
      [pnlForMove(MES, "long", 7700, 7720, 4), 7720],
      [pnlForMove(MES, "long", leg2.entry, 7720, leg2.contracts), 7720],
      [undefined, undefined],
    ]);
    const [one, two, three] = paper.summary();
    expect(one.realized).toBe(pnlForMove(MES, "long", 7700, 7720, 4));
    expect(two.realized).toBe(pnlForMove(MES, "long", leg2.entry, 7720, leg2.contracts));
    expect(three.realized).toBe(0);
    expect(three.workingOrders).toBe(0);
  });

  it("never mixes paper and real accounts in one trade", async () => {
    const { paper } = setup();
    const engine = new RiskSyncEngine({ handle: async (key) => paper.handle(key) }, memoryStore());
    const mixed = await engine.arm({ ...PAPER_LONG, slots: [{ primary: "paper:1", followers: ["topstepx:1"] }, null, null] });
    expect(mixed).toEqual({
      ok: false,
      error: "A Risk-Sync trade is either all paper accounts or all real ones. Take the paper accounts out, or use only paper.",
    });
    expect(paper.summary()[0].workingOrders).toBe(0);
  });
});
