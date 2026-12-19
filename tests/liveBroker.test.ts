import { describe, expect, it } from "vitest";
import { LiveBroker, toOrder } from "@/lib/broker/liveBroker";
import type { LiveAccount, LiveState } from "@/lib/trading/live";
import type { MarketDataFeed, Quote } from "@/lib/market/types";

const account: LiveAccount = {
  key: "topstepx:7",
  venue: "topstepx",
  name: "50KTC-TEST",
  platform: "TopstepX",
  balance: 50_000,
  canTrade: true,
};

function setup(state: LiveState) {
  const sent: { url: string; body: Record<string, unknown> | null; header: string | null }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : null,
      header: new Headers(init?.headers).get("x-sinktrades"),
    });
    const reply = String(url).startsWith("/api/trade/state")
      ? { ok: true, state }
      : String(url).startsWith("/api/trade/fills")
        ? { ok: true, fills: [{ id: "f1", side: "buy", qty: 2, price: 7730, time: 1_790_000_000_000 }] }
        : { ok: true, orderId: "55" };
    return new Response(JSON.stringify(reply));
  }) as typeof fetch;
  let onQuote: ((quote: Quote) => void) | null = null;
  const feed = {
    subscribeQuote: (_symbol: string, listener: (quote: Quote) => void) => {
      onQuote = listener;
      return () => {};
    },
  } as unknown as MarketDataFeed;
  const broker = new LiveBroker(account, feed, fetcher);
  broker.watch("MES");
  onQuote!({ symbol: "MES", price: 7731.25, time: 0 });
  const orders = () => sent.filter((s) => !s.url.startsWith("/api/trade/state") && !s.url.startsWith("/api/trade/fills"));
  return { broker, sent, orders };
}

const flat: LiveState = { position: null, orders: [], contract: "MESZ6" };

describe("live broker", () => {
  it("works out each order's job from the position it sits against", () => {
    const stop = { id: "1", side: "sell" as const, qty: 2, type: "stop" as const, price: 7727, waiting: false };
    expect(toOrder(stop, "MES", 2).role).toBe("stop-loss");
    expect(toOrder({ ...stop, type: "limit", price: 7740 }, "MES", 2).role).toBe("take-profit");
    expect(toOrder({ ...stop, side: "buy", type: "limit" }, "MES", 2).role).toBe("entry");
    expect(toOrder(stop, "MES", 0).role).toBe("entry");
    expect(toOrder({ ...stop, waiting: true }, "MES", 0)).toMatchObject({ role: "stop-loss", waiting: true });
  });

  it("sends the position tool's exact stop and target with the entry price as the reference", async () => {
    const { broker, orders } = setup(flat);
    await broker.placeOrder({
      symbol: "MES",
      side: "buy",
      qty: 3,
      type: "limit",
      price: 7729,
      bracket: { stopPrice: 7725, targetPrice: 7737 },
    });
    expect(orders()[0]).toEqual({
      url: "/api/trade/order",
      header: "1",
      body: {
        account: "topstepx:7",
        symbol: "MES",
        side: "buy",
        qty: 3,
        type: "limit",
        price: 7729,
        reference: 7729,
        stopPrice: 7725,
        targetPrice: 7737,
      },
    });
  });

  it("turns the ticket's tick distances into prices from the market for a market order", async () => {
    const { broker, orders } = setup(flat);
    await broker.placeOrder({ symbol: "MES", side: "sell", qty: 1, type: "market", bracket: { stopTicks: 8, targetTicks: 16 } });
    expect(orders()[0].body).toMatchObject({ type: "market", reference: 7731.25, stopPrice: 7733.25, targetPrice: 7727.25 });
  });

  it("will not drag a live stop past the market, or move a waiting one", async () => {
    const { broker, orders } = setup({
      position: { qty: 2, avgPrice: 7730 },
      contract: "MESZ6",
      orders: [
        { id: "1", side: "sell", qty: 2, type: "stop", price: 7727, waiting: false },
        { id: "2", side: "sell", qty: 2, type: "limit", price: 7740, waiting: true },
      ],
    });
    await broker.refresh();
    expect(await broker.modifyOrder("1", { price: 7732 })).toEqual({
      ok: false,
      error: "The stop loss on a long must stay below the current price. Use Flatten to close now.",
    });
    expect(await broker.modifyOrder("2", { price: 7742 })).toEqual({
      ok: false,
      error: "This stop or target waits for its entry to fill; move it after that.",
    });
    expect(orders()).toHaveLength(0);
    expect(await broker.modifyOrder("1", { price: 7728.5 })).toEqual({ ok: true, orderId: "55" });
    expect(orders()[0].body).toEqual({ account: "topstepx:7", orderId: "1", price: 7728.5, symbol: "MES" });
  });

  it("reads the account's fills for the chart's execution marks, and not again until something changes", async () => {
    const { broker, sent } = setup(flat);
    await broker.refresh();
    await broker.refresh();
    expect(broker.getState().fills).toEqual([
      { id: "f1", orderId: "", symbol: "MES", side: "buy", qty: 2, price: 7730, time: 1_790_000_000_000 },
    ]);
    expect(sent.filter((s) => s.url.startsWith("/api/trade/fills"))).toHaveLength(1);
  });

  it("keeps every symbol on screen fresh, and lets one go when no chart shows it", async () => {
    const { broker, sent } = setup({
      position: { qty: 1, avgPrice: 7730 },
      contract: "X",
      orders: [{ id: "1", side: "sell", qty: 1, type: "stop", price: 7720, waiting: false }],
    });
    const stopMnq = broker.watch("MNQ");
    const stopMnqAgain = broker.watch("MNQ");
    await broker.refresh();
    expect(Object.keys(broker.getState().positions).sort()).toEqual(["MES", "MNQ"]);
    expect(broker.getState().orders.map((o) => o.symbol).sort()).toEqual(["MES", "MNQ"]);
    expect(sent.some((s) => s.url.includes("symbol=MNQ"))).toBe(true);
    // Still on one chart: kept
    stopMnq();
    expect(Object.keys(broker.getState().positions).sort()).toEqual(["MES", "MNQ"]);
    // On none: gone
    stopMnqAgain();
    expect(Object.keys(broker.getState().positions)).toEqual(["MES"]);
    expect(broker.getState().orders.map((o) => o.symbol)).toEqual(["MES"]);
  });
});

