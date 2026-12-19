import { describe, expect, it } from "vitest";
import { PaperBroker } from "@/lib/broker/paperBroker";
import type { Bar, MarketDataFeed, Quote } from "@/lib/market/types";
import { getSymbol } from "@/lib/market/symbols";
import type { OpenTrade } from "@/lib/trading/manageTrade";
import { addSize, closeHalfQty, splitTarget, trailByR, trailBySwing } from "@/lib/trading/scaling";

const nq = getSymbol("NQ");
const mnq = getSymbol("MNQ");
const long = (change: Partial<OpenTrade> = {}): OpenTrade => ({ side: "long", qty: 4, avg: 100, stop: 90, target: 120, firstStop: 90, ...change });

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

function paper(price = 20000) {
  const feed = new FakeFeed();
  const broker = new PaperBroker(feed);
  broker.watch("NQ");
  feed.push("NQ", price);
  const guards = () =>
    broker
      .getState()
      .orders.filter((o) => o.status === "working" && o.role !== "entry")
      .map((o) => `${o.role === "stop-loss" ? "SL" : "TP"} ${o.qty}@${o.price}`)
      .sort();
  return { feed, broker, guards };
}

describe("the paper account's stops and targets fit the position", () => {
  it("joins an add's stop and target to the trade's when their prices agree", async () => {
    const { broker, feed, guards } = paper();
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 2, type: "market", bracket: { stopPrice: 19990, targetPrice: 20020 } });
    feed.push("NQ", 20005);
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 1, type: "market", bracket: { stopPrice: 19990, targetPrice: 20020 } });
    expect(guards()).toEqual(["SL 3@19990", "TP 3@20020"]);
  });

  it("leaves the stop on the rest when a target for part of the position fills", async () => {
    const { broker, feed, guards } = paper();
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 3, type: "market", bracket: { stopPrice: 19990 } });
    expect((await broker.addProtection("NQ", { targetPrice: 20010, qty: 2 })).ok).toBe(true);
    expect((await broker.addProtection("NQ", { targetPrice: 20030, qty: 1 })).ok).toBe(true);
    // A third target would cover more than the 3 held
    expect((await broker.addProtection("NQ", { targetPrice: 20040, qty: 1 })).ok).toBe(false);
    feed.push("NQ", 20010);
    expect(broker.getState().positions.NQ.qty).toBe(1);
    expect(guards()).toEqual(["SL 1@19990", "TP 1@20030"]);
    feed.push("NQ", 20030);
    expect(broker.getState().positions.NQ).toBeUndefined();
    expect(guards()).toEqual([]);
  });

  it("takes a partial close off the stop and off the nearest target, so the runner keeps its far one", async () => {
    const { broker, guards } = paper();
    await broker.placeOrder({ symbol: "NQ", side: "buy", qty: 4, type: "market", bracket: { stopPrice: 19990 } });
    await broker.addProtection("NQ", { targetPrice: 20010, qty: 2 });
    await broker.addProtection("NQ", { targetPrice: 20030, qty: 2 });
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 2, type: "market" });
    expect(guards()).toEqual(["SL 2@19990", "TP 2@20030"]);
  });

  it("still closes the whole trade on a full stop or target, as one group did", async () => {
    const { broker, feed, guards } = paper();
    await broker.placeOrder({ symbol: "NQ", side: "sell", qty: 2, type: "market", bracket: { stopPrice: 20010, targetPrice: 19980 } });
    feed.push("NQ", 20010);
    expect(broker.getState().positions.NQ).toBeUndefined();
    expect(guards()).toEqual([]);
  });
});

describe("adding to a trade", () => {
  it("sizes the add so the whole trade loses no more than the risk a trade at the one stop", () => {
    // MNQ: $0.50 a tick, 4 ticks a point. Held 2 at 100 with the stop at 95: $20 at risk
    const add = addSize(mnq, { side: "long", qty: 2, avg: 100 }, 102, 95, 200);
    // 7 points a contract is $14: (200 - 20) / 14 = 12
    expect(add).toMatchObject({ qty: 12, heldRisk: 20, addRisk: 168, totalRisk: 188, block: null });
  });

  it("spends nothing of the held contracts' locked-in profit, and says why it cannot add", () => {
    // Stop above the average: the held contracts risk nothing, but the add still gets only the one budget
    expect(addSize(mnq, { side: "long", qty: 2, avg: 100 }, 110, 101, 200)).toMatchObject({ heldRisk: 0, qty: 11 });
    expect(addSize(nq, { side: "long", qty: 2, avg: 100 }, 100, 90, 300).block).toBe("The trade already risks $400 of your $300: tighten its stop to make room");
    expect(addSize(nq, { side: "long", qty: 1, avg: 100 }, 100, 90, 300).block).toBe("One more contract risks $200, more than the $100 left of your $300");
    expect(addSize(nq, { side: "short", qty: 1, avg: 100 }, 100, 90, 300).block).toBe("The stop must be above the add's entry");
  });
});

describe("scaling out", () => {
  it("closes half, rounded down, and leaves one contract to Flatten", () => {
    expect(closeHalfQty(5)).toBe(2);
    expect(closeHalfQty(2)).toBe(1);
    expect(closeHalfQty(1)).toBeNull();
  });

  it("splits the target: half at 1R, the rest at the trade's target past it, else 2R", () => {
    expect(splitTarget(long(), 104, 0.25)).toEqual({ first: { qty: 2, price: 110 }, runner: { qty: 2, price: 120 } });
    expect(splitTarget(long({ qty: 3, target: 105 }), 104, 0.25)).toEqual({ first: { qty: 2, price: 110 }, runner: { qty: 1, price: 120 } });
    expect(splitTarget(long({ qty: 1 }), 104, 0.25)).toEqual({ block: "One contract cannot be split" });
    expect(splitTarget(long(), 111, 0.25)).toEqual({ block: "Price is already past 1R" });
    expect(splitTarget(long({ firstStop: null }), 104, 0.25)).toMatchObject({ block: expect.stringContaining("no 1R") });
  });
});

describe("trailing the stop", () => {
  it("follows the best price 1R behind once it has reached +1R, a step at a time", () => {
    // 10 points of risk: at a best of 109.75 it has not reached 1R
    expect(trailByR(long(), 109.75, 109, 0.25)).toBeNull();
    // At 110, break-even
    expect(trailByR(long(), 110, 109, 0.25)).toBe(100);
    expect(trailByR(long({ stop: 100 }), 113, 112, 0.25)).toBe(103);
    // Under two ticks better: left alone
    expect(trailByR(long({ stop: 102.75 }), 113, 112, 0.25)).toBeNull();
    // A short's stop trails above
    expect(trailByR({ side: "short", qty: 1, avg: 100, stop: 110, target: null, firstStop: 110 }, 85, 86, 0.25)).toBe(95);
  });

  it("moves under the newest swing low since the entry, a tick under it", () => {
    const bar = (time: number, low: number, high = low + 2): Bar => ({ time, open: low + 1, high, low, close: low + 1, volume: 1 });
    const bars = [bar(0, 95), bar(60, 99), bar(120, 101), bar(180, 98), bar(240, 102), bar(300, 104), bar(360, 106)];
    // The swing low at 98 (180): lower than the two before and the two after
    expect(trailBySwing(long(), bars, 60, 107, 0.25)).toBe(97.75);
    // Already there or tighter: nothing
    expect(trailBySwing(long({ stop: 98 }), bars, 60, 107, 0.25)).toBeNull();
    // A swing from before the entry does not count
    expect(trailBySwing(long(), bars, 240, 107, 0.25)).toBeNull();
    // Not yet two bars after it: not a swing yet
    expect(trailBySwing(long(), bars.slice(0, 5), 60, 107, 0.25)).toBeNull();
  });
});
