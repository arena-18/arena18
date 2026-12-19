import { describe, expect, it } from "vitest";
import { buildAccounts } from "@/lib/journal/entries";
import { linkLegs } from "@/lib/journal/link";
import type { SinkLeg, SinkTrade } from "@/lib/journal/sink";
import type { JournalTrade } from "@/lib/journal/store";
import { tripsFromFills, type CapturedFill } from "@/lib/journal/tradovateTrips";
import type { TradovateGrant } from "@/server/trading/tradovate/signin";
import { emptyFillHistory, FillHistory } from "@/server/trading/tradovate/history";
import { TradovateTrading } from "@/server/trading/tradovate/trading";

const NOW = Date.parse("2026-09-29T15:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const grant: TradovateGrant = { accessToken: "token-1", expiresAt: NOW + 80 * 60_000, userId: 42, userName: "jane", issuer: "demo" };

/** A stand-in Tradovate with two accounts on one login, whose fills mostly carry no account */
function fakeTradovate(options: { feesFail?: boolean; signedOutOn?: string } = {}) {
  const calls: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname.replace(/^\/v1/, "") + parsed.search;
    calls.push(path);
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (options.signedOutOn && path.startsWith(options.signedOutOn)) return new Response("", { status: 401 });
    const live = parsed.host.startsWith("live");
    if (path === "/account/list") return reply(live ? [] : [{ id: 11, name: "LFE-1", active: true }, { id: 12, name: "TDY-2", active: true }]);
    if (path === "/cashBalance/list") return reply([]);
    if (path === "/position/list") return reply([]);
    // Order 700 is still on order/list; order 701's account needs order/item
    if (path === "/order/list") return reply([{ id: 700, accountId: 11, contractId: 3001, action: "Buy", ordStatus: "Filled" }]);
    if (path.startsWith("/order/item")) return reply({ id: Number(parsed.searchParams.get("id")), accountId: 12 });
    if (path.startsWith("/contract/item")) return reply({ id: 3001, name: "MESZ6" });
    if (path === "/fill/list") {
      return reply([
        { id: 1, orderId: 700, contractId: 3001, timestamp: at(30), action: "Buy", qty: 2, price: 7731.25, active: true },
        { id: 2, orderId: 701, contractId: 3001, timestamp: at(20), action: "Sell", qty: 1, price: 7735, active: true },
        { id: 3, orderId: 702, contractId: 3001, timestamp: at(10), action: "Sell", qty: 2, price: 7733, active: true, accountId: 11 },
        { id: 4, orderId: 703, contractId: 3001, timestamp: at(5), action: "Buy", qty: 1, price: 7734, active: false, accountId: 11 },
      ]);
    }
    if (path === "/fillFee/list") {
      if (options.feesFail) return new Response("no", { status: 404 });
      return reply([
        { id: 1, commission: 0.5, exchangeFee: 0.7, clearingFee: 0.1 },
        { id: 3, commission: 0.5, exchangeFee: 0.7, clearingFee: 0.1, nfaFee: 0.04 },
      ]);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const trading = new TradovateTrading(async () => "MESZ6", async () => grant, fetcher, () => NOW);
  return { trading, calls };
}

describe("saving Tradovate fills for the journal", () => {
  it("reads every fill the login holds, tells whose each is, and adds its fees", async () => {
    const { trading } = fakeTradovate();
    await trading.connect();
    const { fills, accounts, problems } = await trading.recentFills();
    expect(problems).toEqual([]);
    expect(accounts).toEqual(["LFE-1", "TDY-2"]);
    expect(fills.map((f) => [f.id, f.account, f.symbol, f.contract, f.side, f.qty, f.price, f.fees])).toEqual([
      ["1", "LFE-1", "MES", "MESZ6", "buy", 2, 7731.25, 1.3],
      ["2", "TDY-2", "MES", "MESZ6", "sell", 1, 7735, null],
      ["3", "LFE-1", "MES", "MESZ6", "sell", 2, 7733, 1.34],
    ]);
  });

  it("saves the fills without fees when Tradovate will not give them, and asks again only later", async () => {
    const { trading, calls } = fakeTradovate({ feesFail: true });
    await trading.connect();
    expect((await trading.recentFills()).fills.every((f) => f.fees === null)).toBe(true);
    await trading.recentFills();
    expect(calls.filter((c) => c === "/fillFee/list")).toHaveLength(1);
  });

  it("drops a login Tradovate has signed out, and says so", async () => {
    const { trading } = fakeTradovate({ signedOutOn: "/fill/list" });
    await trading.connect();
    const result = await trading.recentFills();
    expect(result).toMatchObject({ fills: [], signedOut: true });
    expect(result.problems[0]).toMatch(/Sign in again/);
    expect(trading.sessionList()).toEqual([]);
  });

  it("keeps each fill once, fills in fees that come later, and starts each account's history at the first look", () => {
    const saved: number[] = [];
    const history = new FillHistory(emptyFillHistory(), (data) => saved.push(data.fills.length), () => NOW);
    const fill = (id: string, fees: number | null, minutesAgo = 10): CapturedFill => ({
      id,
      orderId: "o",
      accountId: 11,
      account: "LFE-1",
      contract: "MESZ6",
      symbol: "MES",
      side: "buy",
      qty: 1,
      price: 7731,
      time: NOW - minutesAgo * 60_000,
      fees,
    });
    expect(history.add([fill("1", null, 90), fill("2", 1.3)], ["LFE-1", "TDY-2"])).toBe(2);
    expect(history.add([fill("1", 1.3, 90), fill("2", 1.3)])).toBe(0);
    expect(history.fills().map((f) => f.fees)).toEqual([1.3, 1.3]);
    expect(history.since()).toEqual([
      { account: "LFE-1", since: NOW - 90 * 60_000 },
      { account: "TDY-2", since: NOW },
    ]);
    // Nothing new, nothing saved
    history.add([fill("2", 1.3)]);
    expect(saved).toEqual([2, 2]);
  });
});

describe("Tradovate round trips", () => {
  const fill = (id: string, side: "buy" | "sell", qty: number, price: number, minute: number, over: Partial<CapturedFill> = {}): CapturedFill => ({
    id,
    orderId: `o${id}`,
    accountId: 11,
    account: "LFE-1",
    contract: "MESZ6",
    symbol: "MES",
    side,
    qty,
    price,
    time: NOW + minute * 60_000,
    fees: 0.62,
    ...over,
  });

  it("works out each trip's P&L from its prices, since Tradovate fills carry none", () => {
    const { trips } = tripsFromFills([
      fill("1", "buy", 2, 7731.25, 0),
      fill("2", "buy", 1, 7730, 1),
      fill("3", "sell", 3, 7735, 2),
      // A short in another account, left open: not a trip yet
      fill("4", "sell", 1, 7740, 3, { accountId: 12, account: "TDY-2" }),
    ]);
    expect(trips).toHaveLength(1);
    // MES is $5 a point: 2 × 3.75 + 1 × 5 = 12.5 points = $62.50
    expect(trips[0]).toMatchObject({ id: "tradovate-11-1", account: "LFE-1", side: "long", qty: 3, pnl: 62.5, fees: 1.86, exitPrice: 7735 });
    expect(trips[0].entryPrice).toBeCloseTo(7730.8333, 3);
  });

  it("gives a trip no fees when Tradovate did not report them for every fill, and skips symbols it cannot price", () => {
    const { trips, unknownSymbols } = tripsFromFills([
      fill("1", "sell", 1, 7740, 0, { fees: null }),
      fill("2", "buy", 1, 7736, 1),
      fill("3", "buy", 1, 50, 0, { contract: "ZZZZ6", symbol: "ZZZ" }),
      fill("4", "sell", 1, 51, 1, { contract: "ZZZZ6", symbol: "ZZZ" }),
    ]);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ side: "short", pnl: 20 });
    expect(trips[0].fees).toBeUndefined();
    expect(unknownSymbols).toEqual(["ZZZ"]);
  });
});

describe("joining Tradovate trips to the app's Risk-Sync legs", () => {
  const trip = (id: string, account: string, entryPrice: number, time: string, pnl: number): JournalTrade => ({
    id,
    source: "tradovate",
    account,
    symbol: "MES",
    side: "long",
    qty: 2,
    entryTime: Date.parse(`2026-09-30T${time}:00Z`),
    exitTime: Date.parse(`2026-09-30T${time}:00Z`) + 30 * 60_000,
    entryPrice,
    exitPrice: entryPrice + 10,
    pnl,
    setup: "",
    tags: [],
    notes: "",
    rating: null,
    fills: [],
  });
  const leg = (slot: 1 | 2 | 3, over: Partial<SinkLeg>): SinkLeg => ({ slot, account: null, accountSource: "engine", triggered: true, result: "W", pnl: 200, ...over });
  const sink = (over: Partial<SinkTrade>): SinkTrade => ({
    id: "t",
    origin: "import",
    paper: false,
    date: "2026-09-30",
    entryTime: null,
    exitTime: null,
    symbol: "MES",
    side: "long",
    riskPerEntry: 200,
    pnlBasis: "planned",
    legs: [],
    setup: "",
    tags: [],
    notes: "",
    rating: null,
    ...over,
  });

  it("joins leg by leg, by account and fill price", () => {
    const engine = sink({
      id: "engine-1",
      origin: "engine",
      pnlBasis: "fills",
      entryTime: Date.parse("2026-09-30T13:40:00Z"),
      exitTime: Date.parse("2026-09-30T14:30:00Z"),
      legs: [leg(1, { account: "TDY-2", accountSource: "engine", entry: 7740 }), leg(3, { account: "LFE-1", accountSource: "engine", entry: 7720 })],
    });
    const links = linkLegs([engine], [trip("a", "TDY-2", 7740, "13:45", 100), trip("b", "LFE-1", 7720, "13:55", 300)]);
    expect(links.legs.get("engine-1")?.map((l) => [l.leg, l.trade.id])).toEqual([
      [0, "a"],
      [1, "b"],
    ]);
    // In the Accounts view, each Tradovate trip says which leg it was
    const entries = buildAccounts([trip("a", "TDY-2", 7740, "13:45", 100), trip("b", "LFE-1", 7720, "13:55", 300)], [engine], "live");
    expect(entries.map((e) => [e.account, e.platform, e.leg?.index])).toEqual([
      ["LFE-1", "Tradovate", 1],
      ["TDY-2", "Tradovate", 0],
    ]);
  });
});
