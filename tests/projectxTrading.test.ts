import { describe, expect, it } from "vitest";
import type { LiveOrderRequest } from "@/lib/trading/live";
import { ProjectXAccounts } from "@/server/projectx/account";
import { ProjectXRest } from "@/server/projectx/rest";
import type { AccountFeed, AccountPicture } from "@/server/projectx/userHub";
import { ProjectXTrading } from "@/server/trading/projectx";

const config = {
  userName: "jane.trader",
  apiKey: "test-key-not-real",
  apiUrl: "https://api.example.test",
  rtcUrl: "https://rtc.example.test",
  live: false,
};

const CONTRACTS = [
  { id: "CON.F.US.MES.Z26", name: "MESZ6", description: "Micro E-mini S&P 500", tickSize: 0.25, tickValue: 1.25, activeContract: true, symbolId: "F.US.MES" },
  { id: "CON.F.US.MNQ.Z26", name: "MNQZ6", description: "Micro E-mini NASDAQ-100", tickSize: 0.25, tickValue: 0.5, activeContract: true, symbolId: "F.US.MNQ" },
];

interface Order {
  id: number;
  accountId: number;
  contractId: string;
  type: number;
  side: number;
  size: number;
  limitPrice: number | null;
  stopPrice: number | null;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const TRADES = [
  { id: 1, contractId: "CON.F.US.MES.Z26", creationTimestamp: minutesAgo(30), price: 7731.25, profitAndLoss: null, side: 0, size: 2, voided: false, orderId: 50 },
  { id: 2, contractId: "CON.F.US.MES.Z26", creationTimestamp: minutesAgo(20), price: 7735.5, profitAndLoss: 42.5, side: 1, size: 2, voided: false, orderId: 51 },
  { id: 3, contractId: "CON.F.US.MNQ.Z26", creationTimestamp: minutesAgo(10), price: 30650, profitAndLoss: null, side: 0, size: 1, voided: false, orderId: 52 },
  { id: 4, contractId: "CON.F.US.MES.Z26", creationTimestamp: minutesAgo(5), price: 7736, profitAndLoss: null, side: 1, size: 1, voided: true, orderId: 53 },
];

/** A stand-in TopstepX account: it keeps orders and positions and records every request. */
function fakeGateway(options: { refuse?: string; feed?: AccountFeed; now?: () => number; readsFail?: (calls: readonly { path: string }[]) => boolean } = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  let nextId = 100;
  const orders: Order[] = [];
  const positions: { accountId: number; contractId: string; type: number; size: number; averagePrice: number }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, body });
    const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (path.endsWith("searchOpen") && options.readsFail?.(calls)) return new Response("", { status: 503 });
    switch (path) {
      case "/api/Auth/loginKey":
        return reply({ token: "token", success: true });
      case "/api/Contract/available":
        return reply({ contracts: CONTRACTS, success: true });
      case "/api/Account/search":
        return reply({ accounts: [{ id: 7, name: "50KTC-TEST", balance: 50_000, canTrade: true }], success: true });
      case "/api/Order/searchOpen":
        return reply({ orders: orders.filter((o) => o.accountId === body.accountId), success: true });
      case "/api/Trade/search":
        return reply({ trades: body.accountId === 7 ? TRADES : [], success: true });
      case "/api/Position/searchOpen":
        return reply({ positions: positions.filter((p) => p.accountId === body.accountId), success: true });
      case "/api/Order/place": {
        if (options.refuse) return reply({ success: false, errorCode: 2, errorMessage: options.refuse });
        const id = nextId++;
        if (body.type === 2) {
          // A market order fills at once: closing trades come off the position
          const held = positions.findIndex((p) => p.accountId === body.accountId && p.contractId === body.contractId);
          if (held >= 0 && (positions[held].type === 1) === (body.side === 1)) {
            if (positions[held].size > (body.size as number)) positions[held].size -= body.size as number;
            else positions.splice(held, 1);
          }
          return reply({ orderId: id, success: true });
        }
        orders.push({
          id,
          accountId: body.accountId as number,
          contractId: body.contractId as string,
          type: body.type as number,
          side: body.side as number,
          size: body.size as number,
          limitPrice: (body.limitPrice as number) ?? null,
          stopPrice: (body.stopPrice as number) ?? null,
        });
        return reply({ orderId: id, success: true });
      }
      case "/api/Order/modify":
      case "/api/Order/cancel": {
        const index = orders.findIndex((o) => o.id === body.orderId);
        if (index < 0) return reply({ success: false, errorCode: 1, errorMessage: "Order not found" });
        if (path.endsWith("cancel")) orders.splice(index, 1);
        else Object.assign(orders[index], body.limitPrice !== undefined ? { limitPrice: body.limitPrice } : { stopPrice: body.stopPrice });
        return reply({ success: true });
      }
      default:
        return reply({ success: false, errorMessage: `unexpected ${path}` });
    }
  }) as typeof fetch;
  const rest = new ProjectXRest(config, fetcher);
  const trading = new ProjectXTrading(rest, new ProjectXAccounts(rest), options.now, undefined, options.readsFail ? async () => {} : undefined, options.feed ?? null);
  const placed = () => calls.filter((c) => c.path === "/api/Order/place").map((c) => c.body);
  return { trading, calls, orders, positions, placed };
}

const request = (overrides: Partial<LiveOrderRequest>): LiveOrderRequest => ({
  account: "topstepx:7",
  symbol: "MES",
  side: "buy",
  qty: 2,
  type: "limit",
  price: 7731.25,
  reference: 7731.25,
  ...overrides,
});

describe("TopstepX trading", () => {
  it("lists the accounts it can trade", async () => {
    const { trading } = fakeGateway();
    expect(await trading.list()).toEqual([
      { key: "topstepx:7", venue: "topstepx", name: "50KTC-TEST", platform: "TopstepX", balance: 50_000, canTrade: true },
    ]);
  });

  it("sends a long's stop as negative ticks and its target as positive", async () => {
    const { trading, placed } = fakeGateway();
    const result = await trading.place(7, request({ stopPrice: 7727.25, targetPrice: 7739.25 }));
    expect(result).toEqual({ ok: true, orderId: "100" });
    expect(placed()[0]).toEqual({
      accountId: 7,
      contractId: "CON.F.US.MES.Z26",
      type: 1,
      side: 0,
      size: 2,
      limitPrice: 7731.25,
      stopLossBracket: { ticks: -16, type: 4 },
      takeProfitBracket: { ticks: 32, type: 1 },
    });
  });

  it("sends a short's stop as positive ticks, measured from the market for a market order", async () => {
    const { trading, placed } = fakeGateway();
    await trading.place(
      7,
      request({ side: "sell", type: "market", price: undefined, reference: 7730, stopPrice: 7735, targetPrice: 7720 }),
    );
    expect(placed()[0]).toEqual({
      accountId: 7,
      contractId: "CON.F.US.MES.Z26",
      type: 2,
      side: 1,
      size: 2,
      stopLossBracket: { ticks: 20, type: 4 },
      takeProfitBracket: { ticks: -40, type: 1 },
    });
  });

  it("refuses a stop on the wrong side before anything is sent", async () => {
    const { trading, placed } = fakeGateway();
    expect(await trading.place(7, request({ stopPrice: 7735 }))).toEqual({
      ok: false,
      error: "The stop must be below the entry",
    });
    expect(await trading.place(7, request({ qty: 0 }))).toMatchObject({ ok: false });
    expect(placed()).toHaveLength(0);
  });

  it("says why TopstepX refused, with the bracket setting when that is the cause", async () => {
    const { trading } = fakeGateway({ refuse: "Brackets are not allowed with position brackets enabled" });
    const result = await trading.place(7, request({ stopPrice: 7727.25 }));
    expect(result).toEqual({
      ok: false,
      error:
        "TopstepX refused the order: Brackets are not allowed with position brackets enabled. In TopstepX settings, set brackets to Auto OCO Brackets (not Position Brackets).",
    });
  });

  it("shows a resting entry's stop and target as waiting until ProjectX creates them", async () => {
    const { trading, orders } = fakeGateway();
    await trading.place(7, request({ stopPrice: 7727.25, targetPrice: 7739.25 }));
    const state = await trading.state(7, "MES");
    expect(state.contract).toBe("MESZ6");
    expect(state.orders).toEqual([
      { id: "100", side: "buy", qty: 2, type: "limit", price: 7731.25, waiting: false },
      { id: "100:stop", side: "sell", qty: 2, type: "stop", price: 7727.25, waiting: true },
      { id: "100:target", side: "sell", qty: 2, type: "limit", price: 7739.25, waiting: true },
    ]);
    // The entry fills: it leaves the open orders, and the waiting levels go with it
    orders.splice(0, 1);
    // Once the shared snapshot (under 2 s) has lapsed
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect((await trading.state(7, "MES")).orders).toEqual([]);
  });

  it("moves a resting entry's waiting stop and target with it, as TopstepX measures them from the fill", async () => {
    const { trading } = fakeGateway();
    await trading.place(7, request({ stopPrice: 7727.25, targetPrice: 7739.25 }));
    expect(await trading.modify(7, "100", 7729.25)).toEqual({ ok: true });
    const waiting = (await trading.state(7, "MES", true)).orders.filter((o) => o.waiting);
    expect(waiting.map((o) => o.price)).toEqual([7725.25, 7737.25]);
  });

  it("moves a stop by its stop price and a limit by its limit price", async () => {
    const { trading, orders, calls } = fakeGateway();
    orders.push(
      { id: 1, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 4, side: 1, size: 2, limitPrice: null, stopPrice: 7727.25 },
      { id: 2, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 1, side: 1, size: 2, limitPrice: 7739.25, stopPrice: null },
    );
    expect(await trading.modify(7, "1", 7729.1)).toEqual({ ok: true });
    expect(await trading.modify(7, "2", 7741)).toEqual({ ok: true });
    const modifies = calls.filter((c) => c.path === "/api/Order/modify").map((c) => c.body);
    expect(modifies).toEqual([
      { accountId: 7, orderId: 1, stopPrice: 7729 },
      { accountId: 7, orderId: 2, limitPrice: 7741 },
    ]);
    expect(await trading.modify(7, "99", 7741)).toEqual({ ok: false, error: "That order is no longer working." });
  });

  it("flattens by cancelling the stop and target first, then closing at market", async () => {
    const { trading, orders, positions, calls } = fakeGateway();
    positions.push({ accountId: 7, contractId: "CON.F.US.MES.Z26", type: 1, size: 3, averagePrice: 7731 });
    orders.push(
      { id: 1, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 4, side: 1, size: 3, limitPrice: null, stopPrice: 7727 },
      { id: 2, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 1, side: 1, size: 3, limitPrice: 7740, stopPrice: null },
      { id: 3, accountId: 7, contractId: "CON.F.US.MNQ.Z26", type: 1, side: 0, size: 1, limitPrice: 30000, stopPrice: null },
    );
    expect(await trading.flatten(7, "MES")).toEqual({ ok: true });
    const trades = calls
      .filter((c) => c.path === "/api/Order/cancel" || c.path === "/api/Order/place")
      .map((c) => [c.path, c.body]);
    expect(trades).toEqual([
      ["/api/Order/cancel", { accountId: 7, orderId: 1 }],
      ["/api/Order/cancel", { accountId: 7, orderId: 2 }],
      ["/api/Order/place", { accountId: 7, contractId: "CON.F.US.MES.Z26", type: 2, side: 1, size: 3 }],
    ]);
    // The MNQ order on the same account is left alone
    expect(orders.map((o) => o.id)).toEqual([3]);
  });

  it("still closes the position when the account cannot be read once its stop is cancelled (16 Dec 2026)", async () => {
    const { trading, orders, positions, placed } = fakeGateway({ readsFail: (calls) => calls.some((c) => c.path === "/api/Order/cancel") });
    positions.push({ accountId: 7, contractId: "CON.F.US.MES.Z26", type: 1, size: 3, averagePrice: 7731 });
    orders.push({ id: 1, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 4, side: 1, size: 3, limitPrice: null, stopPrice: 7727 });
    expect(await trading.flatten(7, "MES")).toEqual({ ok: true });
    expect(placed()).toEqual([{ accountId: 7, contractId: "CON.F.US.MES.Z26", type: 2, side: 1, size: 3 }]);
    expect(positions).toEqual([]);
  });

  it("takes part of a position off at market and resizes a stop in place", async () => {
    const { trading, orders, positions, placed, calls } = fakeGateway();
    positions.push({ accountId: 7, contractId: "CON.F.US.MES.Z26", type: 2, size: 3, averagePrice: 7731 });
    orders.push({ id: 1, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 4, side: 0, size: 3, limitPrice: null, stopPrice: 7740 });
    expect(await trading.closeSome(7, "MES", 2)).toEqual({ ok: true });
    expect(placed()).toEqual([{ accountId: 7, contractId: "CON.F.US.MES.Z26", type: 2, side: 0, size: 2 }]);
    expect(positions[0].size).toBe(1);
    expect(await trading.modify(7, "1", 7740, 1)).toEqual({ ok: true });
    expect(calls.at(-1)?.body).toEqual({ accountId: 7, orderId: 1, stopPrice: 7740, size: 1 });
    expect(await trading.closeSome(7, "MES", 2)).toMatchObject({ ok: false });
  });

  it("cancels one symbol's orders and leaves the position; flatten all clears every symbol", async () => {
    const { trading, orders, positions, calls } = fakeGateway();
    positions.push(
      { accountId: 7, contractId: "CON.F.US.MES.Z26", type: 1, size: 2, averagePrice: 7731 },
      { accountId: 7, contractId: "CON.F.US.MNQ.Z26", type: 2, size: 1, averagePrice: 30000 },
    );
    orders.push(
      { id: 1, accountId: 7, contractId: "CON.F.US.MES.Z26", type: 4, side: 1, size: 2, limitPrice: null, stopPrice: 7727 },
      { id: 3, accountId: 7, contractId: "CON.F.US.MNQ.Z26", type: 4, side: 0, size: 1, limitPrice: null, stopPrice: 30050 },
    );
    expect(await trading.cancelAll(7, "MES")).toEqual({ ok: true });
    expect(orders.map((o) => o.id)).toEqual([3]);
    expect(positions).toHaveLength(2);
    expect(calls.some((c) => c.path === "/api/Order/place")).toBe(false);

    expect(await trading.flattenAll(7)).toEqual({ ok: true });
    expect(orders).toHaveLength(0);
    expect(positions).toHaveLength(0);
    const closes = calls.filter((c) => c.path === "/api/Order/place").map((c) => c.body);
    expect(closes).toEqual([
      { accountId: 7, contractId: "CON.F.US.MES.Z26", type: 2, side: 1, size: 2 },
      { accountId: 7, contractId: "CON.F.US.MNQ.Z26", type: 2, side: 0, size: 1 },
    ]);
  });

  it("reads one symbol's fills for the chart, without voided ones, and reuses them for a few seconds", async () => {
    const { trading, calls } = fakeGateway();
    const fills = await trading.fills(7, "MES");
    expect(fills.map((f) => [f.id, f.side, f.qty, f.price])).toEqual([
      ["1", "buy", 2, 7731.25],
      ["2", "sell", 2, 7735.5],
    ]);
    expect(fills[0].time).toBe(Date.parse(TRADES[0].creationTimestamp));
    await trading.fills(7, "MNQ");
    expect(calls.filter((c) => c.path === "/api/Trade/search")).toHaveLength(1);
  });
});

describe("TopstepX with ProjectX's pushed account picture", () => {
  const MES = "CON.F.US.MES.Z26";
  function stand() {
    let picture: AccountPicture | null = {
      orders: [{ id: 5, contractId: MES, type: 1, side: 0, size: 2, limitPrice: 7700, stopPrice: null }],
      positions: [{ contractId: MES, type: 1, size: 3, averagePrice: 7702 }],
    };
    const watched: number[] = [];
    let trades = 0;
    const feed: AccountFeed = { watch: (id) => void watched.push(id), picture: () => picture, trades: () => trades };
    let now = 1_000_000;
    const gateway = fakeGateway({ feed, now: () => now });
    const reads = () => gateway.calls.filter((c) => c.path === "/api/Order/searchOpen" || c.path === "/api/Position/searchOpen").length;
    return {
      ...gateway,
      watched,
      reads,
      later: (ms: number) => (now += ms),
      distrust: () => (picture = null),
      fill: () => (trades += 1),
    };
  }

  it("reads a watched account from the pushed picture, asking ProjectX nothing", async () => {
    const t = stand();
    const state = await t.trading.state(7, "MES");
    expect(state).toMatchObject({ position: { qty: 3, avgPrice: 7702 }, pushed: true });
    expect(state.orders).toEqual([{ id: "5", side: "buy", qty: 2, type: "limit", price: 7700, waiting: false }]);
    expect(t.reads()).toBe(0);
    expect(t.watched).toContain(7);
  });

  it("asks ProjectX for a fresh read, and when the picture is not trusted", async () => {
    const t = stand();
    expect((await t.trading.state(7, "MES", true)).pushed).toBeUndefined();
    expect(t.reads()).toBe(2);
    t.distrust();
    t.later(5_000);
    expect((await t.trading.state(7, "MES")).pushed).toBeUndefined();
    expect(t.reads()).toBe(4);
  });

  it("asks ProjectX for a few seconds after this app sends the account something, until the hub has caught up", async () => {
    const t = stand();
    t.orders.push({ id: 5, accountId: 7, contractId: MES, type: 1, side: 0, size: 2, limitPrice: 7700, stopPrice: null });
    await t.trading.cancel(7, "5");
    expect((await t.trading.state(7, "MES")).pushed).toBeUndefined();
    t.later(3_100);
    expect((await t.trading.state(7, "MES")).pushed).toBe(true);
  });

  it("keeps the account's fills until the hub reports a new one", async () => {
    const t = stand();
    const searches = () => t.calls.filter((c) => c.path === "/api/Trade/search").length;
    await t.trading.fills(7, "MES");
    t.later(30_000);
    await t.trading.fills(7, "MES");
    expect(searches()).toBe(1);
    t.fill();
    await t.trading.fills(7, "MES");
    expect(searches()).toBe(2);
  });
});
