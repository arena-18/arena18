import { describe, expect, it } from "vitest";
import type { LiveOrderRequest } from "@/lib/trading/live";
import { TradovateClient } from "@/server/trading/tradovate/client";
import { apiHost, apiHostsText, grantFrom, hostsFrom, socketToken, tokenShape, type TradovateGrant } from "@/server/trading/tradovate/signin";
import { TradovateTrading, frontMonth, rootOf } from "@/server/trading/tradovate/trading";

const NOW = Date.parse("2026-09-29T15:00:00Z");

const grant: TradovateGrant = {
  accessToken: "token-1",
  expiresAt: NOW + 80 * 60_000,
  userId: 42,
  userName: "jane",
  issuer: "demo",
};

interface Order {
  id: number;
  accountId: number;
  contractId: number;
  action: "Buy" | "Sell";
  ordStatus: string;
  version: { orderQty: number; orderType: string; price?: number | null; stopPrice?: number | null };
}

const CONTRACTS = [
  { id: 3001, name: "MESZ6" },
  { id: 3002, name: "MNQZ6" },
];

/** A stand-in for Tradovate's demo REST API that keeps orders and positions. */
function fakeTradovate(options: { refuse?: string; cancelLeaves?: "PendingCancel" | "Working" } = {}) {
  const calls: { method: string; host: string; path: string; body?: Record<string, unknown>; auth: string | null }[] = [];
  const orders: Order[] = [];
  const positions: { accountId: number; contractId: number; netPos: number; netPrice: number }[] = [];
  let nextId = 900;
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname.replace(/^\/v1/, "") + parsed.search;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({
      method: init?.method ?? "GET",
      host: parsed.host,
      path,
      body,
      auth: new Headers(init?.headers).get("Authorization"),
    });
    const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    const live = parsed.host.startsWith("live");
    if (path === "/account/list") {
      return reply(live ? [] : [{ id: 11, name: "LFE-TEST-1", active: true }, { id: 12, name: "OLD", archived: true }]);
    }
    if (path === "/cashBalance/list") return reply([{ accountId: 11, amount: 50_125.5 }]);
    if (path === "/position/list") return reply(positions);
    if (path === "/fill/list") {
      const at = (m: number) => new Date(NOW - m * 60_000).toISOString();
      return reply([
        { id: 1, orderId: 700, contractId: 3001, timestamp: at(30), action: "Buy", qty: 3, price: 7731.25, active: true },
        { id: 2, orderId: 701, contractId: 3001, timestamp: at(20), action: "Sell", qty: 3, price: 7733, active: true },
        { id: 3, orderId: 702, contractId: 3002, timestamp: at(10), action: "Buy", qty: 1, price: 30650, active: true },
        { id: 4, orderId: 703, contractId: 3001, timestamp: at(5), action: "Sell", qty: 1, price: 7734, active: false },
        { id: 5, orderId: 704, contractId: 3001, timestamp: at(60 * 24 * 30), action: "Buy", qty: 1, price: 7000, active: true },
      ]);
    }
    if (path === "/order/list") {
      // order/list carries no prices; those come from orderVersion
      return reply(orders.map((order) => ({ id: order.id, accountId: order.accountId, contractId: order.contractId, action: order.action, ordStatus: order.ordStatus })));
    }
    if (path.startsWith("/orderVersion/ldeps")) {
      const ids = (parsed.searchParams.get("masterids") ?? "").split(",").map(Number);
      return reply(orders.filter((o) => ids.includes(o.id)).map((o) => ({ id: o.id * 10, orderId: o.id, ...o.version })));
    }
    if (path.startsWith("/contract/item")) {
      return reply(CONTRACTS.find((c) => c.id === Number(parsed.searchParams.get("id"))));
    }
    if (path.startsWith("/contract/find")) {
      return reply(CONTRACTS.find((c) => c.name === parsed.searchParams.get("name")) ?? null);
    }
    if (path.startsWith("/contract/suggest")) {
      return reply([{ id: 2999, name: "MESU6" }, { id: 3001, name: "MESZ6" }, { id: 3003, name: "MESH7" }, { id: 4000, name: "MES2" }]);
    }
    if (path === "/order/placeOSO" || path === "/order/placeorder") {
      if (options.refuse) return reply({ failureReason: "RiskCheck", failureText: options.refuse });
      const id = nextId++;
      if (body!.orderType === "Market") {
        const held = positions.findIndex((p) => p.accountId === body!.accountId);
        if (held >= 0) positions.splice(held, 1);
      } else {
        orders.push({
          id,
          accountId: body!.accountId as number,
          contractId: CONTRACTS.find((c) => c.name === body!.symbol)!.id,
          action: body!.action as "Buy" | "Sell",
          ordStatus: "Working",
          version: {
            orderQty: body!.orderQty as number,
            orderType: body!.orderType as string,
            price: (body!.price as number) ?? null,
            stopPrice: (body!.stopPrice as number) ?? null,
          },
        });
      }
      return reply({ orderId: id });
    }
    if (path === "/order/modifyorder") {
      const order = orders.find((o) => o.id === body!.orderId)!;
      order.version = { ...order.version, price: (body!.price as number) ?? order.version.price, stopPrice: (body!.stopPrice as number) ?? order.version.stopPrice };
      return reply({ commandId: 1 });
    }
    if (path === "/order/cancelorder") {
      const index = orders.findIndex((o) => o.id === body!.orderId);
      if (index < 0) return reply({ failureReason: "UnknownOrder", failureText: "Order not found" });
      // Tradovate can take a moment to finish a cancel; or, in a bad case, not do it at all
      if (options.cancelLeaves) orders[index].ordStatus = options.cancelLeaves;
      else orders.splice(index, 1);
      return reply({ commandId: 2 });
    }
    if (path === "/auth/renewAccessToken") {
      return reply({ accessToken: "token-2", expirationTime: new Date(NOW + 180 * 60_000).toISOString() });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const trading = new TradovateTrading(
    async (symbol) => (symbol === "MES" ? "MESZ6" : symbol === "MNQ" ? "MNQZ6" : null),
    async () => grant,
    fetcher,
    () => NOW,
  );
  const sent = (path: string) => calls.filter((c) => c.path === path).map((c) => c.body);
  return { trading, calls, orders, positions, sent, fetcher };
}

const KEY = "tradovate:42:11";

const request = (overrides: Partial<LiveOrderRequest>): LiveOrderRequest => ({
  account: KEY,
  symbol: "MES",
  side: "buy",
  qty: 3,
  type: "limit",
  price: 7731.25,
  reference: 7731.25,
  ...overrides,
});

describe("Tradovate trading", () => {
  it("lists the signed-in login's active accounts with balances, from the demo side", async () => {
    const { trading } = fakeTradovate();
    expect(await trading.connect()).toEqual([
      { key: KEY, venue: "tradovate", name: "LFE-TEST-1", platform: "Tradovate demo", balance: 50_125.5, canTrade: true },
    ]);
    expect(trading.sessionList()).toEqual([{ id: "42", name: "jane", expiresAt: grant.expiresAt, accounts: 1 }]);
  });

  it("places a bracket as placeOSO with the target first and exact prices", async () => {
    const { trading, sent } = fakeTradovate();
    await trading.connect();
    const result = await trading.place(KEY, request({ stopPrice: 7727.25, targetPrice: 7739.25 }));
    expect(result).toEqual({ ok: true, orderId: "900" });
    expect(sent("/order/placeOSO")).toEqual([
      {
        accountSpec: "LFE-TEST-1",
        accountId: 11,
        action: "Buy",
        symbol: "MESZ6",
        orderQty: 3,
        orderType: "Limit",
        isAutomated: false,
        price: 7731.25,
        bracket1: { action: "Sell", orderType: "Limit", price: 7739.25 },
        bracket2: { action: "Sell", orderType: "Stop", stopPrice: 7727.25 },
      },
    ]);
  });

  it("puts a lone stop in bracket1, and sends a plain order with no bracket", async () => {
    const { trading, sent } = fakeTradovate();
    await trading.connect();
    await trading.place(KEY, request({ side: "sell", type: "market", price: undefined, reference: 7730, stopPrice: 7735 }));
    await trading.place(KEY, request({ type: "stop", price: 7740, reference: 7740 }));
    expect(sent("/order/placeOSO")[0]).toMatchObject({
      action: "Sell",
      orderType: "Market",
      bracket1: { action: "Buy", orderType: "Stop", stopPrice: 7735 },
    });
    expect(sent("/order/placeOSO")[0]).not.toHaveProperty("bracket2");
    expect(sent("/order/placeorder")).toEqual([
      { accountSpec: "LFE-TEST-1", accountId: 11, action: "Buy", symbol: "MESZ6", orderQty: 3, orderType: "Stop", isAutomated: false, stopPrice: 7740 },
    ]);
  });

  it("reports a refusal that arrives with HTTP 200", async () => {
    const { trading } = fakeTradovate({ refuse: "Exceeds maximum position" });
    await trading.connect();
    expect(await trading.place(KEY, request({}))).toEqual({
      ok: false,
      error: "Tradovate refused the order: Exceeds maximum position.",
    });
  });

  it("reads orders with their prices and marks a waiting bracket leg", async () => {
    const { trading, orders, positions } = fakeTradovate();
    await trading.connect();
    positions.push({ accountId: 11, contractId: 3001, netPos: -2, netPrice: 7735.5 });
    orders.push(
      { id: 1, accountId: 11, contractId: 3001, action: "Buy", ordStatus: "Working", version: { orderQty: 2, orderType: "Stop", stopPrice: 7740 } },
      { id: 2, accountId: 11, contractId: 3001, action: "Buy", ordStatus: "Suspended", version: { orderQty: 2, orderType: "Limit", price: 7725 } },
      { id: 3, accountId: 11, contractId: 3002, action: "Buy", ordStatus: "Working", version: { orderQty: 1, orderType: "Limit", price: 30000 } },
      { id: 4, accountId: 11, contractId: 3001, action: "Buy", ordStatus: "Filled", version: { orderQty: 2, orderType: "Limit", price: 7730 } },
    );
    expect(await trading.state(KEY, "MES")).toEqual({
      position: { qty: -2, avgPrice: 7735.5 },
      contract: "MESZ6",
      orders: [
        { id: "1", side: "buy", qty: 2, type: "stop", price: 7740, waiting: false },
        { id: "2", side: "buy", qty: 2, type: "limit", price: 7725, waiting: true },
      ],
    });
  });

  it("moves an order with its quantity and type, and refuses to move a waiting leg", async () => {
    const { trading, orders, sent } = fakeTradovate();
    await trading.connect();
    orders.push(
      { id: 1, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Working", version: { orderQty: 3, orderType: "Stop", stopPrice: 7727.25 } },
      { id: 2, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Suspended", version: { orderQty: 3, orderType: "Limit", price: 7739.25 } },
    );
    expect(await trading.modify(KEY, "1", 7729.1, "MES")).toEqual({ ok: true });
    expect(sent("/order/modifyorder")).toEqual([
      { orderId: 1, orderQty: 3, orderType: "Stop", isAutomated: false, stopPrice: 7729 },
    ]);
    expect(await trading.modify(KEY, "2", 7741, "MES")).toEqual({
      ok: false,
      error: "This stop or target waits for its entry to fill; move it after that.",
    });
  });

  it("takes part of a position off at market and resizes a stop in place (16 Dec 2026)", async () => {
    const { trading, orders, positions, sent } = fakeTradovate();
    await trading.connect();
    positions.push({ accountId: 11, contractId: 3001, netPos: 3, netPrice: 7731 });
    orders.push({ id: 1, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Working", version: { orderQty: 3, orderType: "Stop", stopPrice: 7727.25 } });
    expect(await trading.closeSome(KEY, "MES", 2)).toMatchObject({ ok: true });
    expect(sent("/order/placeorder")).toMatchObject([{ action: "Sell", orderQty: 2, orderType: "Market" }]);
    expect(await trading.modify(KEY, "1", 7727.25, "MES", 1)).toEqual({ ok: true });
    expect(sent("/order/modifyorder")).toEqual([{ orderId: 1, orderQty: 1, orderType: "Stop", isAutomated: false, stopPrice: 7727.25 }]);
  });

  it("flattens by cancelling working orders first, then closing at market", async () => {
    const { trading, orders, positions, calls } = fakeTradovate();
    await trading.connect();
    positions.push({ accountId: 11, contractId: 3001, netPos: 3, netPrice: 7731 });
    orders.push(
      { id: 1, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Working", version: { orderQty: 3, orderType: "Stop", stopPrice: 7727 } },
      { id: 2, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Working", version: { orderQty: 3, orderType: "Limit", price: 7740 } },
      { id: 3, accountId: 11, contractId: 3002, action: "Buy", ordStatus: "Working", version: { orderQty: 1, orderType: "Limit", price: 30000 } },
    );
    expect(await trading.flatten(KEY, "MES")).toEqual({ ok: true });
    const trades = calls
      .filter((c) => c.path === "/order/cancelorder" || c.path === "/order/placeorder")
      .map((c) => [c.path, c.body]);
    expect(trades).toEqual([
      ["/order/cancelorder", { orderId: 1 }],
      ["/order/cancelorder", { orderId: 2 }],
      ["/order/placeorder", { accountSpec: "LFE-TEST-1", accountId: 11, action: "Sell", symbol: "MESZ6", orderQty: 3, orderType: "Market", isAutomated: false }],
    ]);
    expect(orders.map((o) => o.id)).toEqual([3]);
  });

  it("cancels one symbol's orders and leaves the position; flatten all clears every symbol", async () => {
    const { trading, orders, positions, calls } = fakeTradovate();
    await trading.connect();
    positions.push({ accountId: 11, contractId: 3001, netPos: 2, netPrice: 7731 });
    orders.push(
      { id: 1, accountId: 11, contractId: 3001, action: "Sell", ordStatus: "Working", version: { orderQty: 2, orderType: "Stop", stopPrice: 7727 } },
      { id: 3, accountId: 11, contractId: 3002, action: "Buy", ordStatus: "Working", version: { orderQty: 1, orderType: "Limit", price: 30000 } },
    );
    expect(await trading.cancelAll(KEY, "MES")).toEqual({ ok: true });
    expect(orders.map((o) => o.id)).toEqual([3]);
    expect(positions).toHaveLength(1);

    expect(await trading.flattenAll(KEY)).toEqual({ ok: true });
    expect(orders).toHaveLength(0);
    expect(positions).toHaveLength(0);
    expect(calls.filter((c) => c.path === "/order/placeorder").map((c) => c.body)).toEqual([
      { accountSpec: "LFE-TEST-1", accountId: 11, action: "Sell", symbol: "MESZ6", orderQty: 2, orderType: "Market", isAutomated: false },
    ]);
  });

  it("does not call an order stuck while Tradovate is still cancelling it, but does if it stays working", async () => {
    const naps: number[] = [];
    for (const leaves of ["PendingCancel", "Working"] as const) {
      const { fetcher, orders } = fakeTradovate({ cancelLeaves: leaves });
      const trading = new TradovateTrading(async () => "MESZ6", async () => grant, fetcher, () => NOW, new Map(), async (ms) => {
        naps.push(ms);
      });
      await trading.connect();
      orders.push({ id: 1, accountId: 11, contractId: 3001, action: "Buy", ordStatus: "Working", version: { orderQty: 1, orderType: "Limit", price: 7700 } });
      const result = await trading.cancelAll(KEY, "MES");
      if (leaves === "PendingCancel") expect(result).toEqual({ ok: true });
      else expect(result).toEqual({ ok: false, error: "1 order could not be cancelled; check the account." });
    }
    // Only the order that stayed working was looked at again, three times
    expect(naps).toEqual([400, 400, 400]);
  });

  it("keeps sign-ins in the store it is given, so a new instance sees them", async () => {
    const logins = new Map();
    const first = new TradovateTrading(async () => "MESZ6", async () => grant, fakeTradovate().fetcher, () => NOW, logins);
    await first.connect();
    const second = new TradovateTrading(async () => "MESZ6", async () => grant, fakeTradovate().fetcher, () => NOW, logins);
    expect((await second.list()).map((a) => a.key)).toEqual([KEY]);
  });

  it("never swaps in a different month from the chart's", async () => {
    const other = new TradovateTrading(async () => "MESH8", async () => grant, fakeTradovate().fetcher, () => NOW);
    await other.connect();
    await expect(other.place(KEY, request({}))).rejects.toThrow("Tradovate has no MESH8 contract, the month the chart shows.");
  });

  it("renews the token before it runs out", async () => {
    const { calls, fetcher } = fakeTradovate();
    let now = NOW;
    const client = new TradovateClient(grant, fetcher, () => now);
    await client.get("demo", "/account/list");
    now = grant.expiresAt - 10 * 60_000;
    await client.get("demo", "/account/list");
    expect(calls.map((c) => [c.host, c.path, c.auth])).toEqual([
      ["demo.tradovateapi.com", "/account/list", "Bearer token-1"],
      // A prop firm login's token came from the demo side, so it is renewed there
      ["demo.tradovateapi.com", "/auth/renewAccessToken", "Bearer token-1"],
      ["demo.tradovateapi.com", "/account/list", "Bearer token-2"],
    ]);
  });
});

describe("Tradovate contracts and sign-in replies", () => {
  it("reads the root symbol from a contract name", () => {
    expect(rootOf("MESZ6")).toBe("MES");
    expect(rootOf("M2KZ26")).toBe("M2K");
    expect(rootOf("NQH7")).toBe("NQ");
  });

  it("picks the front month, rolling a week before expiry", () => {
    const names = ["MESU6", "MESZ6", "MESH7"];
    expect(frontMonth(names, new Date("2026-09-01T00:00:00Z"))).toBe("MESU6");
    // September expires on the 18th; within five days it has rolled
    expect(frontMonth(names, new Date("2026-09-15T00:00:00Z"))).toBe("MESZ6");
    expect(frontMonth(["junk"], new Date(NOW))).toBeNull();
  });

  it("keeps only a reply that carries a token", () => {
    expect(
      grantFrom(
        { accessToken: "t", expirationTime: "2026-09-29T16:30:00Z", userId: 5, name: "jane" },
        NOW,
        "https://demo.tradovateapi.com/v1/auth/accesstokenrequest",
      ),
    ).toEqual({
      accessToken: "t",
      expiresAt: Date.parse("2026-09-29T16:30:00Z"),
      userId: 5,
      userName: "jane",
      issuer: "demo",
      host: "https://demo.tradovateapi.com/v1",
    });
    expect(grantFrom({ accessToken: "t" }, NOW, "https://live.tradovateapi.com/v1/auth/accesstokenrequest")).toMatchObject({
      issuer: "live",
      expiresAt: NOW + 60 * 60_000,
    });
    expect(grantFrom({ userId: 5 }, NOW)).toBeNull();
  });

  it("reads one symbol's recent fills for the chart, leaving out busted and old ones", async () => {
    const { trading } = fakeTradovate();
    await trading.connect();
    const fills = await trading.fills(KEY, "MES");
    expect(fills.map((f) => [f.id, f.side, f.qty, f.price])).toEqual([
      ["1", "buy", 3, 7731.25],
      ["2", "sell", 3, 7733],
    ]);
  });
});

// A sign-in with no account to trade says why (2 Nov 2026: "lists no accounts" said the same whether Tradovate turned the
// request away or the login held none open)
describe("a Tradovate sign-in with no account to trade", () => {
  const signIn = (lists: { demo: Response | (() => Response); live: Response | (() => Response) }) =>
    new TradovateTrading(
      async () => null,
      async () => grant,
      (async (url: string | URL | Request) => {
        const side = new URL(String(url)).host.startsWith("live") ? lists.live : lists.demo;
        return typeof side === "function" ? side() : side.clone();
      }) as typeof fetch,
      () => NOW,
    ).connect();
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

  it("says when its accounts are all closed", async () => {
    await expect(signIn({ demo: json([{ id: 1, name: "LFE-1", active: false }, { id: 2, name: "LFE-2", archived: true }]), live: json([]) })).rejects.toThrow(
      "Signed in to Tradovate as jane, but its 2 accounts are closed or archived",
    );
  });

  it("says when Tradovate turned the account list away", async () => {
    await expect(signIn({ demo: () => new Response("", { status: 429 }), live: json([]) })).rejects.toThrow(
      "Tradovate would not list its accounts (demo and live: Tradovate asked for fewer requests.",
    );
  });

  it("says each side's answer, with what Tradovate wrote", async () => {
    await expect(signIn({ demo: json([]), live: () => new Response('{"errorText":"Not found"}', { status: 404 }) })).rejects.toThrow(
      'Tradovate would not list its accounts (demo: no accounts; live: Tradovate /account/list failed (HTTP 404: {"errorText":"Not found"})).',
    );
  });

  it("says what the sign-in's reply left waiting: terms to accept, the login's status", async () => {
    expect(grantFrom({ accessToken: "t", userStatus: "UnconfirmedEmail", outdatedTaC: true, outdatedSentiment: false }, NOW)?.waiting).toEqual([
      "status UnconfirmedEmail",
      "outdatedTaC",
    ]);
    expect(grantFrom({ accessToken: "t", userStatus: "Active" }, NOW)?.waiting).toBeUndefined();
    const waiting = new TradovateTrading(
      async () => null,
      async () => ({ ...grant, waiting: ["outdatedTaC"] }),
      (async () => new Response("", { status: 404 })) as typeof fetch,
      () => NOW,
    ).connect();
    await expect(waiting).rejects.toThrow("Tradovate says this login is waiting on: outdatedTaC. Sign in at trader.tradovate.com in your own browser");
  });

  it("says when the login holds no account at all", async () => {
    await expect(signIn({ demo: json([]), live: json([]) })).rejects.toThrow("this login has no accounts. Sign in with the login Lucid or Tradeify gave you");
  });
});

// 2 Nov 2026: a login signed in, then both usual servers answered its account list with 404, Tradovate's answer to a
// request carrying no token it can read (a wrong token is 401)
describe("a Tradovate token the servers do not read", () => {
  it("knows Tradovate's API servers and nothing else", () => {
    expect(apiHost("https://demo-d.tradovateapi.com/v1/auth/accesstokenrequest")).toBe("https://demo-d.tradovateapi.com/v1");
    expect(apiHost("http://demo.tradovateapi.com/v1/x")).toBeNull();
    expect(apiHost("https://tradovateapi.com.evil.example/v1/x")).toBeNull();
    expect(apiHost("not a url")).toBeNull();
  });

  it("reads Lucid's apiHosts as its reply gave them on 2 Nov 2026", () => {
    expect(
      hostsFrom({
        live: "live.tradovateapi.com",
        demo: "demo-api.lucid.ninjatrader.com",
        mdLive: "md.tradovateapi.com",
        mdDemo: "md-demo-api.lucid.ninjatrader.com",
        replay: "replay.tradovateapi.com",
        reportingLive: "rpt-live.tradovateapi.com",
        reportingDemo: "rpt-demo-api.lucid.ninjatrader.com",
        riskMonitorLive: "risk-monitor-api-live.ninjatrader.com",
        riskMonitorDemo: "risk-monitor-api.lucid.ninjatrader.com",
        userContext: "user-context-api.ninjatrader.com",
      }),
    ).toEqual({ live: "https://live.tradovateapi.com/v1", demo: "https://demo-api.lucid.ninjatrader.com/v1" });
    expect(apiHost("https://ninjatrader.com.evil.example/v1")).toBeNull();
    // Whatever order they come in, a market data or reporting server is never taken for the trading one
    expect(hostsFrom({ mdDemo: "md-demo-api.lucid.ninjatrader.com", reportingDemo: "rpt-demo.x.ninjatrader.com", demo: "demo-api.lucid.ninjatrader.com" })).toEqual({
      demo: "https://demo-api.lucid.ninjatrader.com/v1",
    });
  });

  it("reads the servers a reply's apiHosts names, in any shape, never off Tradovate's", () => {
    expect(hostsFrom({ demo: "lucid-demo.tradovateapi.com", live: "wss://lucid-live.tradovateapi.com/v1/websocket" })).toEqual({
      demo: "https://lucid-demo.tradovateapi.com/v1",
      live: "https://lucid-live.tradovateapi.com/v1",
    });
    expect(hostsFrom(["https://demo-x.tradovateapi.com", "evil.example.com"])).toEqual({ demo: "https://demo-x.tradovateapi.com/v1" });
    expect(hostsFrom({ sim: { rest: "a1.tradovateapi.com" } })).toEqual({ demo: "https://a1.tradovateapi.com/v1" });
    expect(hostsFrom(undefined)).toEqual({});
    expect(apiHostsText({ demo: "a.tradovateapi.com", key: "x".repeat(200) })).toBe('{"demo":"a.tradovateapi.com","key":"(long string)"}');
  });

  it("asks the servers the reply's apiHosts names first", async () => {
    const hosts: string[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      hosts.push(new URL(String(url)).host);
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    const client = new TradovateClient(
      { ...grant, issuer: "live", host: "https://live.tradovateapi.com/v1", hosts: { demo: "https://lucid-demo.tradovateapi.com/v1" } },
      fetcher,
      () => NOW,
    );
    await client.get("demo", "/account/list");
    await client.get("live", "/account/list");
    expect(hosts).toEqual(["lucid-demo.tradovateapi.com", "live.tradovateapi.com"]);
  });

  it("reads the token from the web trader's WebSocket authorize frame", () => {
    expect(socketToken("authorize\n0\n\nabc.def.ghi")).toBe("abc.def.ghi");
    expect(socketToken("account/list\n1\n\n")).toBeNull();
    expect(tokenShape("abc.def.ghi")).toBe("11 characters, 3 parts");
  });

  it("uses the server the sign-in reply came from for its side", async () => {
    const hosts: string[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      hosts.push(new URL(String(url)).host);
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    const client = new TradovateClient({ ...grant, host: "https://demo-d.tradovateapi.com/v1" }, fetcher, () => NOW);
    await client.get("demo", "/account/list");
    await client.get("live", "/account/list");
    expect(hosts).toEqual(["demo-d.tradovateapi.com", "live.tradovateapi.com"]);
  });

  it("tries the token the page itself sent once the reply's is not read", async () => {
    const calls: [string, string | null][] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization");
      calls.push([new URL(String(url)).host, auth]);
      return auth === "Bearer page-token" ? new Response('[{"id":1}]', { status: 200 }) : new Response("", { status: 404 });
    }) as typeof fetch;
    const client = new TradovateClient({ ...grant, pageToken: { token: "page-token", host: null } }, fetcher, () => NOW);
    expect(await client.get("demo", "/account/list")).toEqual([{ id: 1 }]);
    await client.get("demo", "/account/list");
    expect(calls).toEqual([
      ["demo.tradovateapi.com", "Bearer token-1"],
      ["demo.tradovateapi.com", "Bearer page-token"],
      ["demo.tradovateapi.com", "Bearer page-token"],
    ]);
  });

  it("says the token was not read, naming the side", async () => {
    const fetcher = (async () => new Response("", { status: 404 })) as typeof fetch;
    await expect(new TradovateTrading(async () => null, async () => grant, fetcher, () => NOW).connect()).rejects.toThrow(
      "Tradovate would not list its accounts (demo and live: the sign-in's token was not read on /account/list (HTTP 404)).",
    );
  });
});
