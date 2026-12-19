import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveAccount, LiveOrder, LiveOrderRequest, LiveResult, LiveState } from "@/lib/trading/live";

// The copier's whole pass (src/server/copy/copier.ts) against stand-in accounts: what it reads, what it sends, and in
// what order. The rules alone are tested in copyMirror.test.ts.

interface FakeAccount {
  position: Map<string, number>;
  orders: Map<string, LiveOrder & { symbol: string }>;
}

const fake = vi.hoisted(() => ({
  accounts: new Map<string, FakeAccount>(),
  sent: [] as string[],
  live: true,
  // One folder for the file, as the copier reads its path once
  dir: "",
  next: 1,
}));

vi.mock("@/server/dataDir", () => ({ dataFile: (...parts: string[]) => path.join(fake.dir, ...parts) }));
vi.mock("@/server/projectx/config", () => ({ readConfig: () => ({ missing: ["PROJECTX_API_KEY"] }) }));
vi.mock("@/server/projectx", () => ({ getProjectX: () => ({}) }));
vi.mock("@/server/trading/guard", () => ({ liveTradingOn: () => fake.live, TRADING_OFF: "Live trading is switched off." }));
vi.mock("@/server/trading", () => {
  const stateOf = (key: string, symbol: string): LiveState => {
    const a = fake.accounts.get(key)!;
    const qty = a.position.get(symbol) ?? 0;
    return {
      contract: `${symbol}Z6`,
      position: qty ? { qty, avgPrice: 100 } : null,
      orders: [...a.orders.values()].filter((o) => o.symbol === symbol).map(({ symbol: _, ...o }) => o),
    };
  };
  const handle = (key: string) => ({
    account: { key } as LiveAccount,
    state: async (symbol: string) => stateOf(key, symbol),
    fills: async () => [],
    place: async (r: LiveOrderRequest): Promise<LiveResult> => {
      const a = fake.accounts.get(key)!;
      fake.sent.push(`${key} ${r.type} ${r.side} ${r.qty} ${r.symbol}${r.price === undefined ? "" : ` @${r.price}`}`);
      if (r.type === "market") {
        a.position.set(r.symbol, (a.position.get(r.symbol) ?? 0) + (r.side === "buy" ? r.qty : -r.qty));
        return { ok: true, orderId: `m${fake.next++}` };
      }
      const id = `o${fake.next++}`;
      a.orders.set(id, { id, symbol: r.symbol, side: r.side, qty: r.qty, type: r.type, price: r.price ?? null, waiting: false });
      return { ok: true, orderId: id };
    },
    modify: async (id: string, price: number): Promise<LiveResult> => {
      fake.sent.push(`${key} modify ${id} @${price}`);
      fake.accounts.get(key)!.orders.get(id)!.price = price;
      return { ok: true };
    },
    cancel: async (id: string): Promise<LiveResult> => {
      fake.sent.push(`${key} cancel ${id}`);
      fake.accounts.get(key)!.orders.delete(id);
      return { ok: true };
    },
    flatten: async () => ({ ok: true }),
    cancelAll: async () => ({ ok: true }),
    flattenAll: async () => ({ ok: true }),
  });
  return {
    liveAccounts: async (): Promise<LiveAccount[]> =>
      [...fake.accounts.keys()].map((key) => ({ key, venue: "topstepx", name: key, platform: "TopstepX", balance: 50_000, canTrade: true })),
    tradableAccount: async (key: string) => handle(key),
    accountBoard: async (account: LiveAccount) => {
      const a = fake.accounts.get(account.key)!;
      const symbols = new Set([...[...a.position].filter(([, q]) => q !== 0).map(([s]) => s), ...[...a.orders.values()].map((o) => o.symbol)]);
      return [...symbols].map((symbol) => ({ symbol, ...stateOf(account.key, symbol) }));
    },
  };
});

fake.dir = fs.mkdtempSync(path.join(os.tmpdir(), "copier-"));
const { copierPass, setCopier, stopCopier } = await import("@/server/copy/copier");
const { clearEngineHolds, holdWhileArming, setEngineTrades } = await import("@/server/trading/engineHolds");

const account = (): FakeAccount => ({ position: new Map(), orders: new Map() });
const leader = () => fake.accounts.get("lead")!;
const follower = () => fake.accounts.get("f1")!;
/** An order the leader placed in its own platform */
function leaderOrder(id: string, side: "buy" | "sell", qty: number, type: "limit" | "stop", price: number) {
  leader().orders.set(id, { id, symbol: "MNQ", side, qty, type, price, waiting: false });
}
/** An order filling at the broker */
function fill(a: FakeAccount, id: string) {
  const o = a.orders.get(id)!;
  a.orders.delete(id);
  a.position.set(o.symbol, (a.position.get(o.symbol) ?? 0) + (o.side === "buy" ? o.qty : -o.qty));
}
const twins = () => [...follower().orders.values()].map((o) => `${o.type} ${o.side} ${o.qty} @${o.price}`).sort();

beforeEach(async () => {
  vi.useFakeTimers();
  fs.rmSync(path.join(fake.dir, "copier.json"), { force: true });
  fake.accounts = new Map([
    ["lead", account()],
    ["f1", account()],
  ]);
  fake.sent = [];
  fake.live = true;
  delete (globalThis as { __sinktradesCopier?: unknown }).__sinktradesCopier;
  clearEngineHolds();
});

afterEach(() => {
  stopCopier();
  vi.useRealTimers();
});

afterAll(() => fs.rmSync(fake.dir, { recursive: true, force: true }));

const start = () => setCopier({ on: true, leader: "lead", followers: [{ key: "f1", ratio: 1.5, max: 10, on: true }] });

describe("the copier", () => {
  it("copies a limit entry, its move, the fill and the bracket, then the exit", async () => {
    expect(await start()).toBeNull();
    leaderOrder("L1", "buy", 2, "limit", 100);
    await copierPass();
    expect(twins()).toEqual(["limit buy 3 @100"]);

    leader().orders.get("L1")!.price = 99.5;
    await copierPass();
    expect(twins()).toEqual(["limit buy 3 @99.5"]);

    // The leader fills and its bracket goes on; the follower's twin did not fill: it is cancelled, then bought at market
    fill(leader(), "L1");
    leaderOrder("S", "sell", 2, "stop", 95);
    leaderOrder("T", "sell", 2, "limit", 110);
    await copierPass();
    expect(follower().position.get("MNQ")).toBe(3);
    expect(fake.sent.slice(-2)).toEqual([expect.stringMatching(/^f1 cancel/), "f1 market buy 3 MNQ"]);
    await copierPass();
    expect(twins()).toEqual(["limit sell 3 @110", "stop sell 3 @95"]);

    // The target fills on both; the leader's stop goes (OCO), so the follower's twin stop is cancelled
    const target = [...follower().orders.values()].find((o) => o.type === "limit")!.id;
    fill(leader(), "T");
    leader().orders.delete("S");
    fill(follower(), target);
    const before = fake.sent.length;
    await copierPass();
    expect(follower().position.get("MNQ")).toBe(0);
    expect(twins()).toEqual([]);
    expect(fake.sent.slice(before)).toEqual([expect.stringMatching(/^f1 cancel/)]);
  });

  it("never doubles a twin that filled with the leader's order", async () => {
    await start();
    leaderOrder("L1", "sell", 2, "limit", 105);
    await copierPass();
    fill(leader(), "L1");
    fill(follower(), [...follower().orders.keys()][0]);
    const before = fake.sent.length;
    await copierPass();
    expect(fake.sent.slice(before)).toEqual([]);
    expect(follower().position.get("MNQ")).toBe(-3);
  });

  it("copies a market order placed on the leader, and its close", async () => {
    await start();
    leader().position.set("MNQ", -1);
    await copierPass();
    expect(follower().position.get("MNQ")).toBe(-2);
    leader().position.set("MNQ", 0);
    await copierPass();
    expect(follower().position.get("MNQ")).toBe(0);
  });

  it("leaves a trade the leader was already in when copying started", async () => {
    leader().position.set("MNQ", 2);
    await start();
    await copierPass();
    expect(fake.sent).toEqual([]);
    leader().position.set("MNQ", 0);
    await copierPass();
    expect(fake.sent).toEqual([]);
  });

  it("switched off, cancels the followers' copied entries and keeps the stops on their positions", async () => {
    await start();
    leader().position.set("MNQ", 2);
    await copierPass();
    leaderOrder("S", "sell", 2, "stop", 95);
    leaderOrder("L2", "buy", 1, "limit", 97);
    await copierPass();
    expect(twins()).toEqual(["limit buy 2 @97", "stop sell 3 @95"]);
    expect(await setCopier({ on: false, leader: "lead", followers: [{ key: "f1", ratio: 1.5, max: 10, on: true }] })).toBeNull();
    expect(twins()).toEqual(["stop sell 3 @95"]);
  });

  it("sends nothing with live trading off", async () => {
    fake.live = false;
    expect(await start()).toMatch(/switched off/);
    leader().position.set("MNQ", 1);
    await copierPass();
    expect(fake.sent).toEqual([]);
  });
});

describe("the mirror beside the Risk-Sync engine (15 Dec 2026)", () => {
  it("leaves a follower alone in a trade the engine armed, from before its first order to a minute after it ends", async () => {
    expect(await start()).toBeNull();
    // The engine holds the accounts, then sends the lead's entry and the follower's own, sized by its own dollars
    const release = holdWhileArming({ accounts: ["lead", "f1"], symbols: ["MNQ", "NQ"] });
    leaderOrder("E", "buy", 2, "limit", 100);
    follower().orders.set("own", { id: "own", symbol: "MNQ", side: "buy", qty: 5, type: "limit", price: 100, waiting: false });
    await copierPass();
    expect(fake.sent).toEqual([]);

    // Recorded as a running trade, the arming hold let go: still left alone, through the fills and the bracket
    let running = [{ accounts: ["lead", "f1"], symbols: ["MNQ", "NQ"] }];
    setEngineTrades(() => running);
    release();
    fill(leader(), "E");
    fill(follower(), "own");
    leaderOrder("S", "sell", 2, "stop", 95);
    await copierPass();
    expect(fake.sent).toEqual([]);
    expect(follower().position.get("MNQ")).toBe(5);

    // The trade ends: both flat. The mirror does not "bring the follower in step" from a read a moment old
    leader().position.set("MNQ", 0);
    leader().orders.clear();
    running = [];
    await copierPass();
    expect(fake.sent).toEqual([]);

    // A minute on, a trade placed in the broker's own platform is mirrored as ever
    vi.advanceTimersByTime(61_000);
    follower().position.set("MNQ", 0);
    leaderOrder("L2", "buy", 2, "limit", 101);
    await copierPass();
    expect(twins()).toEqual(["limit buy 3 @101"]);
  });

  it("still mirrors a follower the engine's trade does not hold, and another market", async () => {
    expect(await start()).toBeNull();
    setEngineTrades(() => [{ accounts: ["lead"], symbols: ["MNQ"] }]);
    leaderOrder("E", "buy", 2, "limit", 100);
    await copierPass();
    expect(twins()).toEqual(["limit buy 3 @100"]);
  });
});
