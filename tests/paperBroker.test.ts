import { describe, expect, it } from "vitest";
import { PaperBroker } from "@/lib/broker/paperBroker";
import type { ClosedTrade } from "@/lib/broker/types";
import type { Bar, MarketDataFeed, Quote } from "@/lib/market/types";

class FakeFeed implements MarketDataFeed {
  readonly id = "fake";
  readonly label = "Fake";
  readonly kind = "simulated" as const;
  private subs = new Map<string, Set<(quote: Quote) => void>>();

  async getBars(): Promise<Bar[]> {
    return [];
  }
  subscribeBars() {
    return () => {};
  }
  subscribeQuote(symbol: string, onQuote: (quote: Quote) => void) {
    if (!this.subs.has(symbol)) this.subs.set(symbol, new Set());
    this.subs.get(symbol)!.add(onQuote);
    return () => this.subs.get(symbol)!.delete(onQuote);
  }
  push(symbol: string, price: number) {
    for (const sub of this.subs.get(symbol) ?? []) sub({ symbol, price, time: Date.now() });
  }
}

function setup(price = 20000) {
  const feed = new FakeFeed();
  const broker = new PaperBroker(feed);
  const closed: ClosedTrade[] = [];
  broker.onTradeClosed((trade) => closed.push(trade));
  broker.watch("NQ");
  feed.push("NQ", price);
  return { feed, broker, closed };
}

const working = (broker: PaperBroker) =>
  broker.getState().orders.filter((order) => order.status === "working");

describe("PaperBroker", () => {
  it("fills a market order at the current price", async () => {
    const { broker } = setup(20000);
    const result = await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 2, type: "market" });
    expect(result.ok).toBe(true);
    const position = broker.getState().positions.NQ;
    expect(position.qty).toBe(2);
    expect(position.avgPrice).toBe(20000);
  });

  it("books P&L in dollars when a long is closed", async () => {
    const { broker, feed, closed } = setup(20000);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 2, type: "market" });
    feed.push("NQ", 20010);
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 2, type: "market" });
    // 10 points = 40 ticks x $5 x 2 contracts
    expect(broker.getState().realizedPnl).toBe(400);
    expect(broker.getState().positions.NQ).toBeUndefined();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ side: "long", qty: 2, entryPrice: 20000, exitPrice: 20010, pnl: 400 });
  });

  it("books a loss on a short that moves against it", async () => {
    const { broker, feed, closed } = setup(20000);
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 1, type: "market" });
    feed.push("NQ", 20005);
    await broker.flatten("NQ");
    expect(closed.at(-1)).toMatchObject({ side: "short", pnl: -100 });
  });

  it("averages the entry price when adding to a position", async () => {
    const { broker, feed } = setup(20000);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market" });
    feed.push("NQ", 20010);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market" });
    expect(broker.getState().positions.NQ).toMatchObject({ qty: 2, avgPrice: 20005 });
  });

  it("splits a reversing order into a close and a new position", async () => {
    const { broker, feed, closed } = setup(20000);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market" });
    feed.push("NQ", 20004);
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 3, type: "market" });
    expect(closed).toHaveLength(1);
    expect(closed[0].pnl).toBe(80);
    expect(broker.getState().positions.NQ).toMatchObject({ qty: -2, avgPrice: 20004 });
  });

  it("holds a limit order until price reaches it", async () => {
    const { broker, feed } = setup(20000);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "limit", price: 19990 });
    expect(broker.getState().positions.NQ).toBeUndefined();
    feed.push("NQ", 19995);
    expect(broker.getState().positions.NQ).toBeUndefined();
    feed.push("NQ", 19989.5);
    expect(broker.getState().positions.NQ).toMatchObject({ qty: 1, avgPrice: 19989.5 });
  });

  it("rejects a stop order on the wrong side of the market", async () => {
    const { broker } = setup(20000);
    const result = await broker.placeOrder({
      symbol: "NQ",
      side: "buy",
      qty: 1,
      type: "stop",
      price: 19990,
    });
    expect(result.ok).toBe(false);
    expect(working(broker)).toHaveLength(0);
  });

  it("rejects invalid quantities", async () => {
    const { broker } = setup(20000);
    for (const qty of [0, -1, 1.5, 101]) {
      const result = await broker.placeOrder({ symbol: "NQ", side: "buy", qty, type: "market" });
      expect(result.ok).toBe(false);
    }
  });

  it("places a bracket and cancels the target when the stop fills", async () => {
    const { broker, feed, closed } = setup(20000);
    await broker.placeOrder({
      symbol: "NQ",
      side: "buy",
      qty: 1,
      type: "market",
      bracket: { stopTicks: 20, targetTicks: 40 },
    });
    const legs = working(broker);
    expect(legs.map((o) => [o.role, o.price]).sort()).toEqual([
      ["stop-loss", 19995],
      ["take-profit", 20010],
    ]);
    feed.push("NQ", 19994.75);
    expect(broker.getState().positions.NQ).toBeUndefined();
    expect(working(broker)).toHaveLength(0);
    expect(closed[0].pnl).toBe(-105);
  });

  it("fills the target and cancels the stop", async () => {
    const { broker, feed, closed } = setup(20000);
    await broker.placeOrder({
      symbol: "NQ",
      side: "sell",
      qty: 2,
      type: "market",
      bracket: { stopTicks: 20, targetTicks: 40 },
    });
    feed.push("NQ", 19990);
    expect(working(broker)).toHaveLength(0);
    expect(closed[0]).toMatchObject({ side: "short", pnl: 400 });
  });

  it("never lets a protective order flip the position", async () => {
    const { broker, feed } = setup(20000);
    await broker.placeOrder({
      symbol: "NQ",
      side: "buy",
      qty: 2,
      type: "market",
      bracket: { stopTicks: 20 },
    });
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 1, type: "market" });
    feed.push("NQ", 19990);
    expect(broker.getState().positions.NQ).toBeUndefined();
  });

  it("flatten cancels working orders and closes the position", async () => {
    const { broker } = setup(20000);
    await broker.placeOrder({
      symbol: "NQ",
      side: "buy",
      qty: 1,
      type: "market",
      bracket: { stopTicks: 10, targetTicks: 10 },
    });
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "limit", price: 19900 });
    await broker.flatten("NQ");
    expect(broker.getState().positions.NQ).toBeUndefined();
    expect(working(broker)).toHaveLength(0);
  });

  it("restores the account from storage", async () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
    const feed = new FakeFeed();
    const first = new PaperBroker(feed, storage);
    first.watch("NQ");
    feed.push("NQ", 20000);
    await first.placeOrder({ symbol: "NQ", side: "buy", qty: 3, type: "market" });

    const second = new PaperBroker(new FakeFeed(), storage);
    expect(second.getState().positions.NQ).toMatchObject({ qty: 3, avgPrice: 20000 });
  });
  describe("exact-price brackets (position tool)", () => {
    it("attaches the drawn stop and target, not ones measured from the fill", async () => {
      const { broker, feed } = setup(20000);
      await broker.placeOrder({
        symbol: "NQ",
        side: "buy",
        qty: 1,
        type: "limit",
        price: 19990,
        bracket: { stopPrice: 19980, targetPrice: 20010.25 },
      });
      // Gaps through the limit and fills better, at 19988
      feed.push("NQ", 19988);
      const prices = working(broker).map((o) => [o.role, o.price]);
      expect(prices).toEqual([
        ["stop-loss", 19980],
        ["take-profit", 20010.25],
      ]);
    });

    it("snaps drawn prices to the tick", async () => {
      const { broker } = setup(20000);
      await broker.placeOrder({
        symbol: "NQ",
        side: "sell",
        qty: 1,
        type: "market",
        bracket: { stopPrice: 20010.1, targetPrice: 19979.9 },
      });
      expect(working(broker).map((o) => o.price)).toEqual([20010, 19980]);
    });

    it("refuses a stop on the wrong side of the entry", async () => {
      const { broker } = setup(20000);
      const long = await broker.placeOrder({
        symbol: "NQ",
        side: "buy",
        qty: 1,
        type: "market",
        bracket: { stopPrice: 20005 },
      });
      expect(long).toEqual({ ok: false, error: "The stop must be below the current price" });
      const short = await broker.placeOrder({
        symbol: "NQ",
        side: "sell",
        qty: 1,
        type: "limit",
        price: 20010,
        bracket: { stopPrice: 20020, targetPrice: 20015 },
      });
      expect(short).toEqual({ ok: false, error: "The target must be below the entry" });
      expect(broker.getState().orders).toHaveLength(0);
    });
  });

  describe("moving orders", () => {
    async function longWithBracket() {
      const ctx = setup(20000);
      await ctx.broker.placeOrder({
        symbol: "NQ",
        side: "buy",
        qty: 2,
        type: "market",
        bracket: { stopPrice: 19990, targetPrice: 20020 },
      });
      const [stop, target] = working(ctx.broker);
      return { ...ctx, stop, target };
    }

    it("moves a stop loss, which then fills at its new price", async () => {
      const { broker, feed, stop } = await longWithBracket();
      expect(await broker.modifyOrder(stop.id, { price: 19995.1 })).toEqual({ ok: true });
      expect(working(broker).find((o) => o.id === stop.id)?.price).toBe(19995);
      feed.push("NQ", 19995);
      expect(broker.getState().positions.NQ).toBeUndefined();
      // 5 points x 4 ticks x $5 x 2 contracts
      expect(broker.getState().realizedPnl).toBe(-200);
    });

    it("will not drag a stop loss or take profit past the market", async () => {
      const { broker, stop, target } = await longWithBracket();
      expect(await broker.modifyOrder(stop.id, { price: 20001 })).toEqual({
        ok: false,
        error: "The stop loss on a long must stay below the current price. Use Flatten to close now.",
      });
      expect(await broker.modifyOrder(target.id, { price: 19999 })).toEqual({
        ok: false,
        error: "The take profit on a long must stay above the current price. Use Flatten to close now.",
      });
      expect(working(broker).map((o) => o.price)).toEqual([19990, 20020]);
    });

    it("moves the stop waiting on a resting entry, keeping it below the entry", async () => {
      const { broker, feed } = setup(20000);
      const placed = await broker.placeOrder({
        symbol: "NQ",
        side: "buy",
        qty: 1,
        type: "limit",
        price: 19990,
        bracket: { stopTicks: 40, targetPrice: 20010 },
      });
      if (!placed.ok) throw new Error(placed.error);
      expect(await broker.modifyOrder(placed.orderId, { stopPrice: 19992 })).toEqual({
        ok: false,
        error: "The stop must be below the entry",
      });
      expect(await broker.modifyOrder(placed.orderId, { stopPrice: 19985 })).toEqual({ ok: true });
      expect(await broker.modifyOrder(placed.orderId, { price: 19995 })).toEqual({ ok: true });
      feed.push("NQ", 19995);
      expect(working(broker).map((o) => [o.role, o.price])).toEqual([
        ["stop-loss", 19985],
        ["take-profit", 20010],
      ]);
    });

    it("reports an order that has already gone", async () => {
      const { broker } = setup(20000);
      expect(await broker.modifyOrder("ord-missing", { price: 1 })).toEqual({
        ok: false,
        error: "That order is no longer working.",
      });
    });
  });

  describe("adding a stop or target to an open position", () => {
    it("adds both, sized to the position, cancelling each other", async () => {
      const { broker, feed } = setup(20000);
      await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 3, type: "market" });
      expect(await broker.addProtection("NQ", { stopPrice: 20012 })).toEqual({ ok: true });
      expect(await broker.addProtection("NQ", { targetPrice: 19975 })).toEqual({ ok: true });
      const [stop, target] = working(broker);
      expect(stop).toMatchObject({ role: "stop-loss", side: "buy", type: "stop", qty: 3, price: 20012 });
      expect(target).toMatchObject({ role: "take-profit", side: "buy", type: "limit", qty: 3, price: 19975 });
      expect(target.ocoGroup).toBe(stop.ocoGroup);
      feed.push("NQ", 19975);
      expect(broker.getState().positions.NQ).toBeUndefined();
      expect(working(broker)).toHaveLength(0);
    });

    it("refuses a second stop, a stop past the market, or no position", async () => {
      const { broker } = setup(20000);
      expect(await broker.addProtection("NQ", { stopPrice: 19990 })).toEqual({
        ok: false,
        error: "There is no open position to protect.",
      });
      await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market" });
      expect(await broker.addProtection("NQ", { stopPrice: 20001 })).toEqual({
        ok: false,
        error: "The stop must be below the current price",
      });
      await broker.addProtection("NQ", { stopPrice: 19990 });
      expect(await broker.addProtection("NQ", { stopPrice: 19980 })).toEqual({
        ok: false,
        error: "This position already has a stop loss. Drag it on the chart to move it.",
      });
    });
  });
  it("cancels one symbol's orders, and flattens every symbol at once", async () => {
    const { broker, feed } = setup(20000);
    broker.watch("MES");
    feed.push("MES", 7730);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market", bracket: { stopTicks: 40 } });
    await broker.placeOrder({ symbol: "MES", side: "sell", qty: 2, type: "market" });
    await broker.placeOrder({ symbol: "MES", side: "buy", qty: 1, type: "limit", price: 7700 });
    await broker.cancelAll("MES");
    expect(working(broker).map((o) => o.symbol)).toEqual(["NQ"]);
    expect(Object.keys(broker.getState().positions).sort()).toEqual(["MES", "NQ"]);

    await broker.flattenAll();
    expect(working(broker)).toHaveLength(0);
    expect(broker.getState().positions).toEqual({});
  });
});
