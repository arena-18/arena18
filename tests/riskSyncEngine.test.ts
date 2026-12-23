import { describe, expect, it } from "vitest";
import type { ArmRequest, Idea } from "@/lib/risksync/types";
import { HALVES } from "@/lib/risksync/sizing";
import { describeSymbol } from "@/lib/market/symbols";
import { propPlan } from "@/lib/practice/prop/firms";
import { passOfRule, closeBlock } from "@/lib/risksync/passLine";
import type { LiveFill, LiveOrder, LiveOrderRequest, LiveResult } from "@/lib/trading/live";
import { loginOf, RiskSyncEngine, type IdeaStore, type TimeLimits } from "@/server/risksync/engine";
import type { AccountHandle } from "@/server/trading";

interface Account {
  name: string;
  position: { qty: number; avgPrice: number } | null;
  orders: (LiveOrder & { entry: boolean; request?: LiveOrderRequest; symbol?: string })[];
  sent: string[];
  refuse?: string;
  unreachable?: boolean;
  /** Like TopstepX: the stop and target keep their tick distance from the price sent, measured from the fill */
  bracketsFromFill?: boolean;
  /** Refuses to move orders, with this reason */
  refuseModify?: string;
  /** How many times its position and orders were read */
  reads: number;
  /** The next this many reads are turned away for too many requests, as ProjectX does */
  limited?: number;
  /**
   * Like ProjectX's user hub: routine reads come from a pushed picture, the
   * account as it is ("mirror") or a moment behind; fresh reads ask the broker
   */
  pushed?: "mirror" | { position: { qty: number; avgPrice: number } | null; orders: LiveOrder[] };
  pushedReads?: number;
  /** The fills its account lists, for a closed leg's P&L */
  fills?: LiveFill[];
  /** The contract its position is in; MES when absent */
  positionSymbol?: string;
  /** Its reads never answer, as a broker hanging at the open */
  hang?: boolean;
  /** Its orders get no answer: "placed" still puts the order on the account, "lost" does not */
  hangPlace?: "placed" | "lost";
}

const never = <T,>() => new Promise<T>(() => {});

/** Stand-in accounts: orders rest until the test fills them, like a broker would. */
function fakeVenue(names: string[]) {
  let nextId = 1;
  const accounts = new Map<string, Account>(
    names.map((name) => [name, { name: name.toUpperCase(), position: null, orders: [], sent: [], reads: 0 }]),
  );
  const get = (key: string) => accounts.get(key)!;

  const handle = (key: string): AccountHandle => {
    const a = get(key);
    const ok = (): LiveResult => ({ ok: true });
    return {
      account: { key, venue: "topstepx", name: a.name, platform: "Test", balance: 50_000, canTrade: true },
      fills: async () => a.fills ?? [],
      async state(symbol, fresh) {
        if (a.pushed && !fresh) {
          a.pushedReads = (a.pushedReads ?? 0) + 1;
          const view = a.pushed === "mirror" ? { position: a.position, orders: a.orders } : a.pushed;
          const orders = view.orders.map((o) => ({ id: o.id, side: o.side, qty: o.qty, type: o.type, price: o.price, waiting: o.waiting }));
          return { position: view.position, orders, contract: "MESZ6", pushed: true };
        }
        if (a.hang) return never();
        if (a.unreachable) throw new Error("signed out");
        if (a.limited) {
          a.limited -= 1;
          throw Object.assign(new Error("ProjectX is rate-limiting requests. Try again in a moment."), { rateLimited: true });
        }
        a.reads += 1;
        // Each contract on its own, as a broker reads it (a mini's position is not its micro's)
        const orders = a.orders
          .filter((o) => (o.symbol ?? "MES") === symbol)
          .map((o) => ({ id: o.id, side: o.side, qty: o.qty, type: o.type, price: o.price, waiting: o.waiting }));
        return { position: (a.positionSymbol ?? "MES") === symbol ? a.position : null, orders, contract: `${symbol}Z6` };
      },
      async place(request) {
        a.sent.push(
          `place ${request.side} ${request.qty}${request.symbol !== "MES" ? ` ${request.symbol}` : ""} ${request.type}${request.price ? ` ${request.price}` : ""} stop ${request.stopPrice} target ${request.targetPrice ?? "-"}`,
        );
        if (a.refuse) return { ok: false, error: a.refuse };
        if (a.hangPlace === "lost") return never();
        const id = String(nextId++);
        if (request.type === "market") {
          fill(key, id, request.reference, request);
        } else {
          a.orders.push({ id, side: request.side, qty: request.qty, type: request.type, price: request.price!, waiting: false, entry: true, request, symbol: request.symbol });
        }
        if (a.hangPlace === "placed") return never();
        return { ok: true, orderId: id };
      },
      async closeSome(symbol, qty) {
        a.sent.push(`close ${qty}${symbol === "MES" ? "" : ` ${symbol}`}`);
        const left = a.position!.qty - Math.sign(a.position!.qty) * qty;
        a.position = left === 0 ? null : { ...a.position!, qty: left };
        return ok();
      },
      async modify(orderId, price, _symbol, qty) {
        a.sent.push(`modify ${orderId} ${price}${qty === undefined ? "" : ` size ${qty}`}`);
        if (a.refuseModify) return { ok: false, error: a.refuseModify };
        const order = a.orders.find((o) => o.id === orderId);
        if (!order) return { ok: false, error: "gone" };
        order.price = price;
        if (qty !== undefined) order.qty = qty;
        return ok();
      },
      async cancel(orderId) {
        a.sent.push(`cancel ${orderId}`);
        const before = a.orders.length;
        a.orders = a.orders.filter((o) => o.id !== orderId);
        return a.orders.length < before ? ok() : { ok: false, error: "gone" };
      },
      async flatten(symbol) {
        a.sent.push(symbol === "MES" ? "flatten" : `flatten ${symbol}`);
        a.orders = a.orders.filter((o) => (o.symbol ?? "MES") !== symbol);
        if ((a.positionSymbol ?? "MES") === symbol) a.position = null;
        return ok();
      },
      async cancelAll() {
        a.orders = [];
        return ok();
      },
      async flattenAll() {
        a.orders = [];
        a.position = null;
        return ok();
      },
    };
  };

  /** The entry fills: a position, with its stop and target now working */
  function fill(key: string, orderId: string, price: number, request?: LiveOrderRequest) {
    const a = get(key);
    const entry = a.orders.find((o) => o.id === orderId);
    const req = request ?? entry!.request!;
    a.orders = a.orders.filter((o) => o.id !== orderId);
    const qty = req.side === "buy" ? req.qty : -req.qty;
    a.position = { qty, avgPrice: price };
    a.positionSymbol = req.symbol;
    const exit = req.side === "buy" ? "sell" : "buy";
    const sent = req.type === "market" ? req.reference : req.price!;
    const at = (level: number) => (a.bracketsFromFill ? level + (price - sent) : level);
    a.orders.push({ id: String(nextId++), side: exit, qty: req.qty, type: "stop", price: at(req.stopPrice!), waiting: false, entry: false, symbol: req.symbol });
    if (req.targetPrice !== undefined) {
      a.orders.push({ id: String(nextId++), side: exit, qty: req.qty, type: "limit", price: at(req.targetPrice), waiting: false, entry: false, symbol: req.symbol });
    }
  }

  const venue = { handle: async (key: string) => handle(key) };
  return { venue, accounts, get, fill };
}

function memoryStore(): IdeaStore & { saved: Idea[][] } {
  const saved: Idea[][] = [];
  return {
    saved,
    load: () => saved.at(-1) ?? [],
    save: (ideas) => saved.push(structuredClone(ideas)),
  };
}

const LONG: ArmRequest = {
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
    { primary: "lucid", followers: ["lucid2"] },
    { primary: "tradeify", followers: [] },
    { primary: "topstep", followers: [] },
  ],
};

function setup(limits?: TimeLimits) {
  let now = 1_000_000;
  const fake = fakeVenue(["lucid", "lucid2", "tradeify", "topstep"]);
  const store = memoryStore();
  const engine = new RiskSyncEngine(fake.venue, store, () => now, undefined, undefined, limits);
  return { engine, store, ...fake, later: (ms: number) => (now += ms) };
}

const statuses = (idea: Idea) => idea.legs.map((l) => `${l.accountName}:${l.status}`);

describe("Risk-Sync engine", () => {
  it("arms by placing only leg 1 and its followers; legs 2 and 3 wait", async () => {
    const { engine, get } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(statuses(armed.idea)).toEqual(["LUCID:resting", "LUCID2:resting", "TRADEIFY:waiting", "TOPSTEP:waiting"]);
    expect(get("lucid").sent).toEqual(["place buy 4 limit 7700 stop 7690 target 7720"]);
    expect(get("lucid2").sent).toEqual(["place buy 4 limit 7700 stop 7690 target 7720"]);
    expect(get("tradeify").sent).toEqual([]);
  });

  it("holds a trade's accounts from the mirror from before its first order, and for as long as it runs (15 Dec 2026)", async () => {
    const { engineTrading, clearEngineHolds } = await import("@/server/trading/engineHolds");
    clearEngineHolds();
    const { engine, venue } = setup();
    // What the mirror would be told as each account's handle is asked for, before any order is sent
    const seen: boolean[] = [];
    const handle = venue.handle.bind(venue);
    let flatChecked = false;
    venue.handle = async (key: string) => {
      const h = await handle(key);
      const place = h.place.bind(h);
      return { ...h, place: async (...args: Parameters<typeof place>) => (seen.push(engineTrading("lucid2", "MES")), flatChecked = true, place(...args)) };
    };
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(flatChecked).toBe(true);
    expect(seen.every(Boolean)).toBe(true);
    // Recorded: the arming hold is gone and the running trade says it, for every account and no other
    expect(engine.engineTrades()).toEqual([{ accounts: ["lucid", "lucid2", "tradeify", "topstep"], symbols: ["MES"] }]);
    expect(engineTrading("lucid2", "MES")).toBe(false);
    clearEngineHolds();
  });

  it("refuses to arm when an account is not flat, and sends nothing else when leg 1 is refused", async () => {
    const { engine, get } = setup();
    get("topstep").position = { qty: 1, avgPrice: 7000 };
    expect(await engine.arm(LONG)).toEqual({
      ok: false,
      error: "TOPSTEP already has a MES position or working orders. Risk-Sync needs every account flat in MES first.",
    });
    get("topstep").position = null;
    get("lucid").refuse = "Insufficient margin";
    expect(await engine.arm(LONG)).toEqual({
      ok: false,
      error: "Leg 1 was refused, so nothing else was sent: Insufficient margin",
    });
    expect(get("lucid2").sent).toEqual([]);
    expect(engine.list()).toEqual([]);
  });

  it("places legs 2 and 3 at thirds from leg 1's actual fill, sized to the same dollars", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    // Leg 1 fills a tick better than its limit
    fill("lucid", armed.idea.legs[0].orderId!, 7699.75);
    await engine.tick();
    const idea = engine.list()[0];
    expect(idea.status).toBe("active");
    // Thirds of 7699.75 -> 7690: 7696.50 and 7693.25; $200 buys 6 ($32.50 each) and 12 ($16.25 each)
    expect(get("tradeify").sent).toEqual(["place buy 6 limit 7696.5 stop 7690 target 7720"]);
    expect(get("topstep").sent).toEqual(["place buy 12 limit 7693.25 stop 7690 target 7720"]);
    expect(statuses(idea)).toEqual(["LUCID:filled", "LUCID2:resting", "TRADEIFY:resting", "TOPSTEP:resting"]);
  });

  it("when leg 1 exits, cancels legs that never filled and closes the ones that did", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    fill("lucid2", armed.idea.legs[1].orderId!, 7700);
    await engine.tick();
    const tradeify = engine.list()[0].legs[2];
    fill("tradeify", tradeify.orderId!, tradeify.entry);
    await engine.tick();
    // Leg 1 is closed by hand on both its accounts; like TopstepX, their stops and targets are left working
    get("lucid").position = null;
    get("lucid2").position = null;
    await engine.tick();
    let idea = engine.list()[0];
    expect(idea.status).toBe("closing");
    expect(get("tradeify").sent.at(-1)).toBe("flatten");
    expect(get("lucid2").sent.at(-1)).toBe("flatten");
    expect(get("topstep").sent.at(-1)).toMatch(/^cancel /);
    expect(get("lucid").sent.at(-1)).toBe("flatten");
    await engine.tick();
    idea = engine.list()[0];
    expect(idea.status).toBe("closed");
    expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:closed", "TRADEIFY:closed", "TOPSTEP:cancelled"]);
  });

  it("calls the trade off when leg 1 is cancelled before it fills", async () => {
    const { engine, get, later } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    get("lucid").orders = [];
    get("lucid2").orders = [];
    later(10_000);
    await engine.tick();
    const idea = engine.list()[0];
    expect(idea.status).toBe("cancelled");
    expect(statuses(idea)).toEqual(["LUCID:cancelled", "LUCID2:cancelled", "TRADEIFY:cancelled", "TOPSTEP:cancelled"]);
  });

  // 3 Dec 2026: Tradeify, leg 1's lead, closed outside the app and the engine flattened Topstep with it; then Tradeify's
  // entry went without a fill while Topstep filled, and the trade was called off with Topstep left unwatched
  describe("leg 1's lead out while another of its accounts is in", () => {
    it("hands the lead to the account still in and closes nothing", async () => {
      const { engine, get, fill } = setup();
      const armed = await engine.arm(LONG);
      if (!armed.ok) throw new Error(armed.error);
      fill("lucid", armed.idea.legs[0].orderId!, 7700);
      fill("lucid2", armed.idea.legs[1].orderId!, 7700);
      await engine.tick();
      get("lucid").position = null;
      await engine.tick();
      let idea = engine.list()[0];
      expect(idea.status).toBe("active");
      expect(idea.legs.find((l) => l.account === "lucid2")?.role).toBe("primary");
      expect(idea.legs.find((l) => l.account === "lucid")?.role).toBe("follower");
      expect(get("lucid2").sent.some((x) => x === "flatten")).toBe(false);
      expect(get("tradeify").sent.some((x) => x.startsWith("cancel"))).toBe(false);
      expect(idea.events.at(-1)?.text).toMatch(/LUCID2 leads leg 1 now/);
      // Once every account of leg 1 is out, the trade ends as before
      get("lucid2").position = null;
      await engine.tick();
      idea = engine.list()[0];
      expect(idea.status).toBe("closed");
      expect(get("tradeify").sent.at(-1)).toMatch(/^cancel /);
    });

    it("goes on from the account that filled when the lead's entry goes without a fill", async () => {
      const { engine, get, fill, later } = setup();
      const armed = await engine.arm(LONG);
      if (!armed.ok) throw new Error(armed.error);
      fill("lucid2", armed.idea.legs[1].orderId!, 7700.25);
      get("lucid").orders = [];
      later(10_000);
      await engine.tick();
      const idea = engine.list()[0];
      expect(idea.status).toBe("active");
      expect(statuses(idea).slice(0, 2)).toEqual(["LUCID:cancelled", "LUCID2:filled"]);
      expect(idea.legs[1].role).toBe("primary");
      // Legs 2 and 3 from the new lead's fill
      expect(get("tradeify").sent).toHaveLength(1);
      expect(get("lucid2").sent.some((x) => x === "flatten")).toBe(false);
    });

    it("in equal division, a lead closed short of its stop does not end the trade for the others", async () => {
      const { engine, get, fill } = setup();
      const armed = await engine.arm({ ...LONG, slots: [LONG.slots[0], { primary: "tradeify", followers: [] }], placement: HALVES, style: "equal" });
      if (!armed.ok) throw new Error(armed.error);
      fill("lucid", armed.idea.legs[0].orderId!, 7700);
      fill("lucid2", armed.idea.legs[1].orderId!, 7700);
      await engine.tick();
      get("lucid").position = null;
      get("lucid").orders = [];
      await engine.tick();
      const idea = engine.list()[0];
      expect(idea.status).toBe("active");
      expect(get("lucid2").sent.some((x) => x === "flatten")).toBe(false);
      expect(get("tradeify").orders.some((o) => o.entry)).toBe(true);
    });
  });

  it("does not mistake a just-placed order for a cancelled one", async () => {
    const { engine, get } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    get("lucid").orders = [];
    await engine.tick();
    expect(engine.list()[0].status).toBe("armed");
  });

  it("moves the stop: filled legs' stop orders move; resting legs go back in re-sized", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await engine.tick();
    const stopOrder = get("lucid").orders.find((o) => o.type === "stop")!;
    expect(await engine.reprice(armed.idea.id, { stop: 7695 })).toEqual({ ok: true });
    expect(get("lucid").sent.at(-1)).toBe(`modify ${stopOrder.id} 7695`);
    // Leg 3 at 7693.25 is past the new stop: cancelled, not placed again
    expect(get("topstep").sent.at(-1)).toMatch(/^cancel /);
    // Leg 2 at 7696.75 is 1.75 points from the new stop: $200 now buys 22
    expect(get("tradeify").sent.at(-1)).toBe("place buy 22 limit 7696.75 stop 7695 target 7720");
    expect(engine.list()[0].stop).toBe(7695);
  });

  it("warns when an account cannot be read, and waits to decide until leg 1's account can be", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    get("lucid").unreachable = true;
    await engine.tick();
    const idea = engine.list()[0];
    expect(idea.warnings).toEqual(["Cannot see LUCID: signed out"]);
    expect(idea.status).toBe("armed");
    expect(get("tradeify").sent).toEqual([]);
  });

  it("flattens the whole trade on request, and keeps its state across a restart", async () => {
    const { engine, store, venue, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await engine.tick();
    await engine.flatten(armed.idea.id);
    expect(get("lucid").sent.at(-1)).toBe("flatten");
    expect(get("tradeify").sent.at(-1)).toMatch(/^cancel /);
    const reloaded = new RiskSyncEngine(venue, store);
    expect(reloaded.list()[0].id).toBe(armed.idea.id);
    expect(reloaded.list()[0].status).toBe("closing");
  });
  it("closes one account out of the trade on request, the rest running on and its leg handed to a follower (8 Dec 2026)", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    fill("lucid2", armed.idea.legs[1].orderId!, 7700);
    await engine.tick();
    const tradeify = engine.list()[0].legs[2];
    fill("tradeify", tradeify.orderId!, tradeify.entry);
    await engine.tick();
    // Leg 1's lead passes its evaluation here: out it goes, its stop and target with it
    expect(await engine.closeAccount(armed.idea.id, "lucid")).toEqual({ ok: true });
    expect(get("lucid").sent.at(-1)).toBe("flatten");
    expect(get("lucid").position).toBeNull();
    let idea = engine.list()[0];
    expect(idea.status).toBe("active");
    expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:filled", "TRADEIFY:filled", "TOPSTEP:resting"]);
    expect(idea.legs.map((l) => l.role)).toEqual(["follower", "primary", "primary", "primary"]);
    expect(idea.events.map((e) => e.text)).toEqual(expect.arrayContaining(["LUCID closed by hand; the trade goes on with its other accounts"]));
    // Nothing else was touched
    expect(get("lucid2").sent.filter((s) => s.startsWith("flatten"))).toEqual([]);
    expect(get("tradeify").sent.filter((s) => s.startsWith("flatten"))).toEqual([]);
    // Now the only account in leg 1, so closing it would end the trade: refused, as is one already out
    expect(await engine.closeAccount(armed.idea.id, "lucid2")).toEqual({ ok: false, error: "LUCID2 is the only account still in leg 1, so closing it would end the trade: use Flatten." });
    expect(await engine.closeAccount(armed.idea.id, "lucid")).toEqual({ ok: false, error: "LUCID is already out." });
    expect(await engine.closeAccount(armed.idea.id, "nobody")).toEqual({ ok: false, error: "That account is not in this trade." });
    // A resting leg's account closed: its order cancelled
    expect(await engine.closeAccount(armed.idea.id, "topstep")).toEqual({ ok: true });
    expect(get("topstep").sent.at(-1)).toMatch(/^cancel /);
    idea = engine.list()[0];
    expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:filled", "TRADEIFY:filled", "TOPSTEP:cancelled"]);
    expect(idea.status).toBe("active");
    // The last account in gets Flatten, not this
    expect(await engine.closeAccount(armed.idea.id, "tradeify")).toEqual({ ok: true });
    expect(await engine.closeAccount(armed.idea.id, "lucid2")).toEqual({ ok: false, error: "LUCID2 is the only account still in: use Flatten to close the trade." });
  });

  it("sizes legs 2 and 3 with each account's own dollars and cap", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm({
      ...LONG,
      limits: { maxContracts: 10, accounts: { topstep: { risk: 500, maxContracts: 25 }, lucid2: { risk: 100 } } },
    });
    if (!armed.ok) throw new Error(armed.error);
    // Leg 1's follower risks $100: 2 contracts at $50 each
    expect(get("lucid2").sent).toEqual(["place buy 2 limit 7700 stop 7690 target 7720"]);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await engine.tick();
    // Leg 2 on $200 at $33.75 a contract is 5; leg 3 on $500 at $16.25 is 30, held to its own cap of 25
    expect(get("tradeify").sent).toEqual(["place buy 5 limit 7696.75 stop 7690 target 7720"]);
    expect(get("topstep").sent).toEqual(["place buy 25 limit 7693.25 stop 7690 target 7720"]);
  });

  it("puts a TopstepX leg's shifted stop and target back on the shared prices once, then leaves them alone", async () => {
    const { engine, get, fill } = setup();
    get("lucid").bracketsFromFill = true;
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    // The limit fills a tick better, so TopstepX puts the stop and target a tick lower too
    fill("lucid", get("lucid").orders[0].id, 7699.75);
    expect(get("lucid").orders.map((o) => `${o.type} ${o.price}`)).toEqual(["stop 7689.75", "limit 7719.75"]);

    await engine.tick();
    expect(get("lucid").orders.map((o) => `${o.type} ${o.price}`)).toEqual(["stop 7690", "limit 7720"]);
    const texts = engine.list()[0].events.map((e) => e.text);
    expect(texts).toContain("LUCID (leg 1): moved its stop from 7689.75 to the shared stop, 7690");
    expect(texts).toContain("LUCID (leg 1): moved its target from 7719.75 to the shared target, 7720");

    // A stop the trader moves at the broker afterwards is theirs
    get("lucid").orders[0].price = 7695;
    const sent = get("lucid").sent.length;
    await engine.tick();
    expect(get("lucid").sent.length).toBe(sent);
  });

  it("sends nothing when a broker already put the stop and target on the shared prices", async () => {
    const { engine, get, fill } = setup();
    await engine.arm(LONG);
    fill("lucid", get("lucid").orders[0].id, 7699.75);
    await engine.tick();
    await engine.tick();
    expect(get("lucid").sent.filter((s) => s.startsWith("modify"))).toEqual([]);
    expect(engine.list()[0].legs[0].checkExitsUntil).toBeNull();
  });

  it("says so loudly when a shifted stop cannot be moved", async () => {
    const { engine, get, fill, later } = setup();
    get("lucid").bracketsFromFill = true;
    get("lucid").refuseModify = "Order is locked";
    await engine.arm(LONG);
    fill("lucid", get("lucid").orders[0].id, 7699.5);
    await engine.tick();
    const bad = () => engine.list()[0].events.filter((e) => e.tone === "bad").map((e) => e.text);
    // Keeps trying for a while before calling it
    expect(bad()).toEqual([]);
    later(31_000);
    await engine.tick();
    expect(bad()).toEqual([
      "LUCID (leg 1): its stop is at 7689.5, not the shared 7690, and could not be moved (Order is locked); its target is at 7719.5, not the shared 7720, and could not be moved (Order is locked). Check it at the broker.",
    ]);
    const tries = get("lucid").sent.filter((s) => s.startsWith("modify")).length;
    await engine.tick();
    expect(get("lucid").sent.filter((s) => s.startsWith("modify")).length).toBe(tries);
  });

  it("leaves a finished trade alone when a flatten or move arrives late", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm({ ...LONG, slots: [{ primary: "lucid", followers: [] }, null, null] });
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", get("lucid").orders[0].id, 7700);
    await engine.tick();
    // The stop hits: the account goes flat and the trade finishes
    get("lucid").position = null;
    get("lucid").orders = [];
    await engine.tick();
    expect(engine.list()[0].status).toBe("closed");

    const sent = get("lucid").sent.length;
    const late = "That trade had already finished (closed), so nothing was sent.";
    expect(await engine.flatten(armed.idea.id)).toEqual({ ok: false, error: late });
    expect(await engine.cancelUnfilled(armed.idea.id)).toEqual({ ok: false, error: late });
    expect(await engine.reprice(armed.idea.id, { stop: 7695 })).toEqual({ ok: false, error: late });
    expect(engine.list()[0].status).toBe("closed");
    expect(get("lucid").sent.length).toBe(sent);
  });

  it("places legs 2 and 3 where the trader put them, measured from leg 1's actual fill", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm({ ...LONG, placement: [0.5, 0.8] });
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.placement).toEqual([0.5, 0.8]);
    fill("lucid", get("lucid").orders[0].id, 7700);
    await engine.tick();
    expect(get("tradeify").sent).toEqual(["place buy 8 limit 7695 stop 7690 target 7720"]);
    expect(get("topstep").sent).toEqual(["place buy 20 limit 7692 stop 7690 target 7720"]);
  });

  it("stores no placement for thirds", async () => {
    const { engine } = setup();
    const armed = await engine.arm({ ...LONG, placement: [1 / 3, 2 / 3] });
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.placement).toBeUndefined();
  });
});

describe("every account on leg 1, one kept at the invalidation (29 Oct 2026)", () => {
  it("arms the tight accounts' trade and the invalidation account's as two one-leg ideas from one entry", async () => {
    const { engine, get } = setup();
    // Every account but Topstep with its stop at leg 2's entry, a third of the way
    const tight = await engine.arm({
      ...LONG,
      stop: 7696.75,
      slots: [{ primary: "lucid", followers: ["lucid2", "tradeify"] }, null, null],
      targetR: 6,
    });
    if (!tight.ok) throw new Error(tight.error);
    expect(statuses(tight.idea)).toEqual(["LUCID:resting", "LUCID2:resting", "TRADEIFY:resting"]);
    expect(tight.idea.wide).toBeUndefined();
    // Topstep at the box's stop with a target of its own
    const wide = await engine.arm({ ...LONG, target: 7730, targetR: 3, slots: [{ primary: "topstep", followers: [] }, null, null], wide: true });
    if (!wide.ok) throw new Error(wide.error);
    expect(wide.idea.wide).toBe(true);
    expect(get("topstep").sent).toEqual(["place buy 4 limit 7700 stop 7690 target 7730"]);
    expect(get("lucid").sent[0]).toContain("stop 7696.75 target 7720");
  });
});

describe("a target pinned at 1R", () => {
  it("is set from leg 1's actual fill once, every filled leg's target moved there, legs 2 and 3 sent with it", async () => {
    const { engine, get, fill } = setup();
    // Armed at 7700 with the stop at 7690: 1R is 7710
    const armed = await engine.arm({ ...LONG, target: 7710, targetR: 1 });
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.targetR).toBe(1);
    // Leg 1 and its follower fill a tick worse: 1R of 7700.25 against 7690 is 7710.5
    fill("lucid", get("lucid").orders[0].id, 7700.25);
    fill("lucid2", get("lucid2").orders[0].id, 7700.25);
    await engine.tick();
    const idea = engine.list()[0];
    expect(idea.target).toBe(7710.5);
    expect(get("lucid").orders.find((o) => o.type === "limit")?.price).toBe(7710.5);
    expect(get("lucid2").orders.find((o) => o.type === "limit")?.price).toBe(7710.5);
    expect(get("tradeify").sent[0]).toMatch(/target 7710\.5$/);
    expect(idea.events.map((e) => e.text)).toContain("Target set at 1R of leg 1's fill (7700.25): 7710.5, from 7710");
    // Set once: the target is the trader's to move afterwards
    expect(idea.targetSetAt).toBeDefined();
    expect(idea.firstTarget).toBe(7710.5);
    const moved = await engine.reprice(idea.id, { target: 7715 });
    expect(moved.ok).toBe(true);
    await engine.tick();
    expect(engine.list()[0].target).toBe(7715);
    // The first is kept, so the journal can tell it was moved
    expect(engine.list()[0].firstTarget).toBe(7710.5);
  });

  it("keeps the first target as leg 1 goes in, a move while it rests included", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm({ ...LONG, target: 7710 });
    if (!armed.ok) throw new Error(armed.error);
    await engine.reprice(armed.idea.id, { target: 7712 });
    expect(engine.list()[0].firstTarget).toBeUndefined();
    fill("lucid", get("lucid").orders[0].id, 7700);
    await engine.tick();
    expect(engine.list()[0].firstTarget).toBe(7712);
  });

  it("leaves the target alone when not pinned", async () => {
    const { engine, get, fill } = setup();
    await engine.arm({ ...LONG, target: 7710 });
    fill("lucid", get("lucid").orders[0].id, 7700.25);
    await engine.tick();
    expect(engine.list()[0].target).toBe(7710);
  });
});

describe("Risk-Sync engine and ProjectX's request limit", () => {
  // The watcher's passes, 2 s apart, as the server runs them
  async function passes(t: ReturnType<typeof setup>, count: number) {
    for (let i = 0; i < count; i++) {
      t.later(2_000);
      await t.engine.tick();
    }
  }

  /** Armed, leg 1 and its follower filled, legs 2 and 3 placed and leg 2 filled: then nothing happens */
  async function holding() {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    t.fill("lucid2", armed.idea.legs[1].orderId!, 7700);
    await passes(t, 1);
    const tradeify = t.engine.list()[0].legs[2];
    t.fill("tradeify", tradeify.orderId!, tradeify.entry);
    await passes(t, 20);
    return t;
  }

  it("reads each account only as often as what it holds needs", async () => {
    const t = await holding();
    for (const name of ["lucid", "lucid2", "tradeify", "topstep"]) t.get(name).reads = 0;
    await passes(t, 30);
    const reads = Object.fromEntries(["lucid", "lucid2", "tradeify", "topstep"].map((n) => [n, t.get(n).reads]));
    // A minute: leg 1 and the resting leg 3 every 4 s, the holding follower and leg 2 every 8 s
    expect(reads).toEqual({ lucid: 15, lucid2: 8, tradeify: 8, topstep: 15 });
    // Two requests a read: about 90 a minute, where reading everything every pass was 240
    expect(2 * Object.values(reads).reduce((a, b) => a + b, 0)).toBeLessThan(100);
  });

  it("still closes every other leg in the pass that sees leg 1 exit", async () => {
    const t = await holding();
    // Both of leg 1's accounts out (the lead out alone hands the lead over, 3 Dec 2026)
    t.get("lucid").position = null;
    t.get("lucid2").position = null;
    // Leg 1 is read every 4 s while it holds
    let waited = 0;
    while (t.engine.list()[0].status === "active" && waited < 20) {
      await passes(t, 1);
      waited += 2;
    }
    expect(waited).toBeLessThanOrEqual(4);
    const idea = t.engine.list()[0];
    expect(idea.status).toBe("closing");
    expect(t.get("lucid2").sent.at(-1)).toBe("flatten");
    expect(t.get("tradeify").sent.at(-1)).toBe("flatten");
    expect(t.get("topstep").sent.at(-1)).toMatch(/^cancel /);
  });

  it("places legs 2 and 3 in the pass that sees leg 1 fill", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    // Arming checks every account is flat; after that, nothing is placed on the deeper legs' accounts,
    // so they are not read while leg 1 rests
    t.get("tradeify").reads = 0;
    t.get("topstep").reads = 0;
    await passes(t, 10);
    expect(t.get("tradeify").reads + t.get("topstep").reads).toBe(0);
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await passes(t, 1);
    expect(t.engine.list()[0].status).toBe("active");
    expect(t.get("tradeify").sent).toHaveLength(1);
    expect(t.get("topstep").sent).toHaveLength(1);
  });

  it("does not give up leg 2 because its account was turned away the moment leg 1 filled", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    t.get("tradeify").limited = 2;
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await passes(t, 1);
    let idea = t.engine.list()[0];
    expect(idea.status).toBe("armed");
    expect(idea.legs[2].status).toBe("waiting");
    // A passing limit is not worth a warning
    expect(idea.warnings).toEqual([]);
    await passes(t, 2);
    idea = t.engine.list()[0];
    expect(idea.status).toBe("active");
    expect(idea.legs[2].status).toBe("resting");
    expect(t.get("tradeify").sent).toEqual(["place buy 5 limit 7696.75 stop 7690 target 7720"]);
    expect(idea.events.filter((e) => e.text.startsWith("Leg 1 filled"))).toHaveLength(1);
  });

  it("gives leg 2 up if its account stays out of reach for 20 seconds after leg 1 fills", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    t.get("tradeify").unreachable = true;
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    // Leg 1's fill is seen on the first pass; 20 s on is the eleventh
    await passes(t, 10);
    expect(t.engine.list()[0].legs[2].status).toBe("waiting");
    await passes(t, 1);
    const idea = t.engine.list()[0];
    expect(idea.legs[2].status).toBe("refused");
    expect(idea.status).toBe("active");
    expect(t.get("topstep").sent).toHaveLength(1);
  });

  it("mentions an account turned away for too many requests only if it lasts", async () => {
    const t = await holding();
    t.get("topstep").limited = 100;
    await passes(t, 5);
    expect(t.engine.list()[0].warnings).toEqual([]);
    await passes(t, 8);
    expect(t.engine.list()[0].warnings).toEqual(["Cannot see TOPSTEP: ProjectX is rate-limiting requests. Try again in a moment."]);
    t.get("topstep").limited = 0;
    await passes(t, 2);
    expect(t.engine.list()[0].warnings).toEqual([]);
  });
});

describe("Risk-Sync engine on ProjectX's pushed account picture", () => {
  async function passes(t: ReturnType<typeof setup>, count: number) {
    for (let i = 0; i < count; i++) {
      t.later(2_000);
      await t.engine.tick();
    }
  }

  /** Every account on the pushed picture, legs 1 and 2 filled, leg 3 resting */
  async function holdingPushed() {
    const t = setup();
    for (const name of ["lucid", "lucid2", "tradeify", "topstep"]) t.get(name).pushed = "mirror";
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    t.fill("lucid2", armed.idea.legs[1].orderId!, 7700);
    await passes(t, 1);
    const tradeify = t.engine.list()[0].legs[2];
    t.fill("tradeify", tradeify.orderId!, tradeify.entry);
    await passes(t, 20);
    return t;
  }

  it("reads accounts on the pushed picture every pass, since that costs ProjectX nothing", async () => {
    const t = await holdingPushed();
    for (const name of ["lucid", "lucid2", "tradeify", "topstep"]) {
      t.get(name).pushedReads = 0;
      t.get(name).reads = 0;
    }
    await passes(t, 30);
    expect(["lucid", "lucid2", "tradeify", "topstep"].map((n) => t.get(n).pushedReads)).toEqual([30, 30, 30, 30]);
    expect(["lucid", "lucid2", "tradeify", "topstep"].map((n) => t.get(n).reads)).toEqual([0, 0, 0, 0]);
  });

  it("does not close the other legs when the picture shows leg 1 flat but the broker still has it", async () => {
    const t = await holdingPushed();
    t.get("lucid").pushed = { position: null, orders: [] };
    await passes(t, 3);
    const idea = t.engine.list()[0];
    expect(idea.status).toBe("active");
    expect(idea.legs[0].status).toBe("filled");
    expect(t.get("lucid2").sent).not.toContain("flatten");
    expect(t.get("tradeify").sent).not.toContain("flatten");
    // Each doubtful pass was checked with the broker itself
    expect(t.get("lucid").reads).toBeGreaterThanOrEqual(3);
  });

  it("closes the other legs in the same pass once the broker confirms leg 1 is flat", async () => {
    const t = await holdingPushed();
    t.get("lucid").position = null;
    t.get("lucid2").position = null;
    await passes(t, 1);
    const idea = t.engine.list()[0];
    expect(idea.status).toBe("closing");
    expect(t.get("lucid2").sent.at(-1)).toBe("flatten");
    expect(t.get("tradeify").sent.at(-1)).toBe("flatten");
    expect(t.get("topstep").sent.at(-1)).toMatch(/^cancel /);
  });

  it("does not call leg 1 cancelled when its order leaves the picture before its position arrives", async () => {
    const t = setup();
    t.get("lucid").pushed = "mirror";
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    await passes(t, 5);
    // Filled at the broker; the picture has the order gone and no position yet
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    t.get("lucid").pushed = { position: null, orders: [] };
    await passes(t, 1);
    const idea = t.engine.list()[0];
    expect(idea.legs[0].status).toBe("filled");
    expect(idea.status).toBe("active");
  });

  it("looks at an account at once when ProjectX pushes a change to it", async () => {
    const t = await holdingPushed();
    // Off the picture: leg 2's account is read every 8 s
    t.get("tradeify").pushed = undefined;
    await passes(t, 4);
    const before = t.get("tradeify").reads;
    t.later(500);
    await t.engine.tick();
    expect(t.get("tradeify").reads).toBe(before);
    t.engine.nudge("tradeify");
    await t.engine.tick();
    expect(t.get("tradeify").reads).toBe(before + 1);
  });
});

describe("thoughts during a trade", () => {
  it("keeps each thought with the trade, stamped with whether leg 1 had filled", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    const before = await t.engine.think(armed.idea.id, { text: " Waiting on the retest ", mood: "Patient", price: 7702, openPnl: null, openR: null });
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await t.engine.tick();
    t.later(60_000);
    const during = await t.engine.think(armed.idea.id, { text: "Heavy at the high", mood: "Anxious", price: 7704, openPnl: 40, openR: 0.4 });
    if (!before.ok || !during.ok) throw new Error("refused");
    expect(before.thought).toMatchObject({ text: "Waiting on the retest", mood: "Patient", phase: "before", price: 7702 });
    expect(during.thought).toMatchObject({ phase: "during", openR: 0.4, at: 1_060_000 });
    expect(t.engine.list()[0].thoughts?.map((th) => th.text)).toEqual(["Waiting on the retest", "Heavy at the high"]);
    // Saved with the trade, so it is still there after a restart
    expect(t.store.saved.at(-1)![0].thoughts).toHaveLength(2);
  });

  it("takes a closing thought after the trade finishes, and refuses an empty one", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await t.engine.tick();
    await t.engine.flatten(armed.idea.id);
    await t.engine.tick();
    await t.engine.tick();
    const after = await t.engine.think(armed.idea.id, { text: "Took it too early" });
    expect(after.ok && after.thought.phase).toBe("after");
    expect(await t.engine.think(armed.idea.id, { text: "   " })).toEqual({ ok: false, error: "Write a thought first." });
  });

  it("takes a thought back", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    const wrong = await t.engine.think(armed.idea.id, { text: "Wrong trade" });
    if (!wrong.ok) throw new Error(wrong.error);
    await t.engine.unthink(armed.idea.id, wrong.thought.id);
    expect(t.engine.list()[0].thoughts).toEqual([]);
  });
});

describe("the trade's plan", () => {
  it("keeps the grade and why given when arming", async () => {
    const t = setup();
    const armed = await t.engine.arm({ ...LONG, plan: { grade: "A", thesis: "Sweep of the overnight low" } });
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.plan).toEqual({ grade: "A", thesis: "Sweep of the overnight low" });
  });

  it("takes a grade after a market entry, changes it, and clears it", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.plan).toBeUndefined();
    await t.engine.setPlan(armed.idea.id, { grade: "B" });
    expect(t.engine.list()[0].plan).toEqual({ grade: "B" });
    await t.engine.setPlan(armed.idea.id, { grade: "B", thesis: "  Late, but clean  " });
    expect(t.engine.list()[0].plan).toEqual({ grade: "B", thesis: "Late, but clean" });
    await t.engine.setPlan(armed.idea.id, {});
    expect(t.engine.list()[0].plan).toBeUndefined();
  });
});

describe("Risk-Sync risk styles", () => {
  it("decreasing: legs 2 and 3 take the contracts each account's dollars buy at leg 1's distance", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm({ ...LONG, style: "decreasing" });
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.style).toBe("decreasing");
    fill("lucid", armed.idea.legs[0].orderId!, 7699.75);
    await engine.tick();
    // 9.75 points to the stop at $5 is $48.75 a contract: 4 for $200, on every leg, with the shared stop
    expect(get("tradeify").sent).toEqual(["place buy 4 limit 7696.5 stop 7690 target 7720"]);
    expect(get("topstep").sent).toEqual(["place buy 4 limit 7693.25 stop 7690 target 7720"]);
  });

  describe("equal division", () => {
    const EQUAL: ArmRequest = { ...LONG, slots: [LONG.slots[0], { primary: "tradeify", followers: [] }, { primary: "topstep", followers: [] }], style: "equal" };

    /** Armed, leg 1 filled at 7699.75 and legs 2 and 3 placed with their own stops */
    async function filled() {
      const t = setup();
      const armed = await t.engine.arm(EQUAL);
      if (!armed.ok) throw new Error(armed.error);
      t.fill("lucid", armed.idea.legs[0].orderId!, 7699.75);
      t.fill("lucid2", armed.idea.legs[1].orderId!, 7699.75);
      await t.engine.tick();
      return t;
    }
    /** An account's position taken out by its stop (or target): flat, its orders gone, the closing fill listed */
    const out = (t: Awaited<ReturnType<typeof filled>>, key: string, price: number, time = 1_000_000 + 60_000) => {
      const a = t.get(key);
      const qty = Math.abs(a.position!.qty);
      a.fills = [...(a.fills ?? []), { id: `${key}-in`, side: "buy", qty, price: a.position!.avgPrice, time: time - 30_000 }, { id: `${key}-out`, side: "sell", qty, price, time }];
      a.position = null;
      a.orders = [];
    };

    it("places leg 1 with leg 2's entry as its stop, each leg sized over its own part", async () => {
      const { engine, get } = setup();
      const armed = await engine.arm(EQUAL);
      if (!armed.ok) throw new Error(armed.error);
      // 7700 to 7696.75 is 3.25 points, $16.25 a contract: 12 for $200
      expect(get("lucid").sent).toEqual(["place buy 12 limit 7700 stop 7696.75 target 7720"]);
      expect(armed.idea.legs[0].stop).toBe(7696.75);
    });

    it("from leg 1's actual fill: legs 2 and 3 rest with the next entry and the shared stop as theirs, and leg 1's stop follows", async () => {
      const { engine, get } = await filled();
      expect(get("tradeify").sent).toEqual(["place buy 12 limit 7696.5 stop 7693.25 target 7720"]);
      expect(get("topstep").sent).toEqual(["place buy 12 limit 7693.25 stop 7690 target 7720"]);
      // Leg 1's stop moves from 7696.75 to leg 2's entry from the fill, 7696.5
      await engine.tick();
      expect(get("lucid").sent.at(-1)).toMatch(/^modify \d+ 7696.5$/);
      expect(engine.list()[0].legs[0].stop).toBe(7696.5);
    });

    it("hands over when a leg is stopped and the next fills at that price, and ends when the last leg reaches the target", async () => {
      const t = await filled();
      // Down to 7696.5: leg 1 and its follower stopped, leg 2 in
      out(t, "lucid", 7696.5);
      out(t, "lucid2", 7696.5);
      t.fill("tradeify", t.get("tradeify").orders.find((o) => o.type === "limit")!.id, 7696.5);
      await t.engine.tick();
      let idea = t.engine.list()[0];
      expect(idea.status).toBe("active");
      expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:closed", "TRADEIFY:filled", "TOPSTEP:resting"]);
      // Leg 2 reaches the target: the trade ends, leg 3's resting entry comes down
      out(t, "tradeify", 7720);
      await t.engine.tick();
      await t.engine.tick();
      idea = t.engine.list()[0];
      expect(idea.events.map((e) => e.text)).toContain("Leg 2 reached the target: closing the rest");
      expect(t.get("topstep").sent.some((x) => x.startsWith("cancel"))).toBe(true);
      expect(idea.status).toBe("closed");
    });

    it("ends the trade when leg 1 reaches the target, leaving nothing resting", async () => {
      const t = await filled();
      out(t, "lucid", 7720);
      out(t, "lucid2", 7720);
      await t.engine.tick();
      await t.engine.tick();
      const idea = t.engine.list()[0];
      expect(idea.events.map((e) => e.text)).toContain("Leg 1 reached the target: closing the rest");
      expect(t.get("tradeify").orders).toEqual([]);
      expect(t.get("topstep").orders).toEqual([]);
    });

    it("ends the trade when a leg is stopped and the next did not fill at its price within a few seconds", async () => {
      const t = await filled();
      out(t, "lucid", 7696.5);
      out(t, "lucid2", 7696.5);
      await t.engine.tick();
      expect(t.engine.list()[0].status).toBe("active");
      t.later(11_000);
      await t.engine.tick();
      const idea = t.engine.list()[0];
      expect(idea.events.map((e) => e.text)).toContain("Leg 1 is out and leg 2 did not fill at its price, so the trade ends");
      expect(t.get("tradeify").orders).toEqual([]);
    });

    it("a shared stop moved past a leg still to go in cancels it, and the leg in keeps the tighter stop (24 Oct 2026)", async () => {
      const t = await filled();
      await t.engine.tick();
      // 7694 is past leg 3's entry (7693.25) but not leg 2's (7696.5)
      expect(await t.engine.reprice(t.engine.list()[0].id, { stop: 7694 })).toEqual({ ok: true });
      const idea = t.engine.list()[0];
      expect(statuses(idea)).toEqual(["LUCID:filled", "LUCID2:filled", "TRADEIFY:resting", "TOPSTEP:cancelled"]);
      // Leg 1 keeps its own, tighter stop at leg 2's entry; leg 2 goes back in with the new shared stop as its own
      expect(idea.legs[0].stop).toBe(7696.5);
      expect(t.get("tradeify").sent.at(-1)).toBe("place buy 16 limit 7696.5 stop 7694 target 7720");
      expect(idea.legs.find((l) => l.accountName === "TRADEIFY")!.stop).toBeUndefined();
    });

    it("break-even: the leg in moves its stop to its own fill and the legs still to go in are cancelled", async () => {
      const t = await filled();
      await t.engine.tick();
      expect(await t.engine.reprice(t.engine.list()[0].id, { stop: 7699.75 }, "be")).toEqual({ ok: true });
      const idea = t.engine.list()[0];
      expect(statuses(idea)).toEqual(["LUCID:filled", "LUCID2:filled", "TRADEIFY:cancelled", "TOPSTEP:cancelled"]);
      expect(t.get("lucid").orders.find((o) => o.type === "stop")!.price).toBe(7699.75);
      expect(idea.legs[0].stop).toBeUndefined();
      expect(idea.moves).toEqual([{ at: expect.any(Number), stop: 7699.75, by: "be" }]);
      // Stopped at break-even: no leg left, so the trade ends
      out(t, "lucid", 7699.75);
      out(t, "lucid2", 7699.75);
      await t.engine.tick();
      await t.engine.tick();
      expect(t.engine.list()[0].status).toBe("closed");
    });
  });

  describe("two legs, leg 2 halfway (2 Nov 2026)", () => {
    const TWO: ArmRequest = { ...LONG, slots: [LONG.slots[0], { primary: "tradeify", followers: [] }, null], placement: HALVES };

    it("places leg 2 halfway from leg 1's actual fill to the stop, and no leg 3", async () => {
      const t = setup();
      const armed = await t.engine.arm(TWO);
      if (!armed.ok) throw new Error(armed.error);
      expect(armed.idea.placement).toEqual(HALVES);
      t.fill("lucid", armed.idea.legs[0].orderId!, 7699.75);
      t.fill("lucid2", armed.idea.legs[1].orderId!, 7699.75);
      await t.engine.tick();
      // Halfway from 7699.75 to 7690 is 7694.875, on the tick 7695 (4.75 points from leg 1's fill, 5 to the stop: 8 for $200)
      expect(t.get("tradeify").sent).toEqual(["place buy 8 limit 7695 stop 7690 target 7720"]);
      expect(t.get("topstep").sent).toEqual([]);
    });

    it("in equal division places leg 1 with leg 2's halfway entry as its stop", async () => {
      const { engine, get } = setup();
      const armed = await engine.arm({ ...TWO, style: "equal" });
      if (!armed.ok) throw new Error(armed.error);
      // 7700 to 7695 is 5 points, $25 a contract: 8 for $200
      expect(get("lucid").sent).toEqual(["place buy 8 limit 7700 stop 7695 target 7720"]);
    });
  });
});

describe("managing a running trade (24 Oct 2026)", () => {
  async function inTrade(request: ArmRequest = LONG) {
    const t = setup();
    const armed = await t.engine.arm(request);
    if (!armed.ok) throw new Error(armed.error);
    t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
    t.fill("lucid2", armed.idea.legs[1].orderId!, 7700);
    await t.engine.tick();
    return { ...t, id: armed.idea.id };
  }

  it("keeps the stop as armed, and every move with who made it", async () => {
    const t = await inTrade();
    await t.engine.reprice(t.id, { target: 7710 }, "target");
    await t.engine.reprice(t.id, { stop: 7700 }, "be");
    const idea = t.engine.list()[0];
    expect(idea.firstStop).toBe(7690);
    expect(idea.moves?.map((m) => m.by)).toEqual(["target", "be"]);
    expect(idea.events.map((e) => e.text)).toContain("Break-even: moved stop to 7700");
  });

  it("break-even in building: every filled leg's stop goes to leg 1's fill and the resting legs past it are cancelled", async () => {
    const t = await inTrade();
    t.fill("tradeify", t.get("tradeify").orders.find((o) => o.entry)!.id, 7696.75);
    await t.engine.tick();
    expect(await t.engine.reprice(t.id, { stop: 7700.25 }, "be")).toEqual({ ok: true });
    expect(t.get("tradeify").orders.find((o) => o.type === "stop")!.price).toBe(7700.25);
    expect(statuses(t.engine.list()[0])).toEqual(["LUCID:filled", "LUCID2:filled", "TRADEIFY:filled", "TOPSTEP:cancelled"]);
  });

  it("a target moved by hand before leg 1 fills is not overwritten by the 1R pin", async () => {
    const t = setup();
    const armed = await t.engine.arm({ ...LONG, targetR: 1, target: 7710 });
    if (!armed.ok) throw new Error(armed.error);
    await t.engine.reprice(armed.idea.id, { target: 7725 }, "target");
    t.fill("lucid", t.get("lucid").orders.find((o) => o.entry)!.id, 7701);
    await t.engine.tick();
    expect(t.engine.list()[0].target).toBe(7725);
  });

  it("moves a resting leg 1: taken down and placed again at the new price, re-sized to the same dollars", async () => {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(await t.engine.moveEntry(armed.idea.id, 7695)).toEqual({ ok: true });
    // 5 points to the stop: $25 a contract, 8 for $200
    expect(t.get("lucid").sent.slice(-2)).toEqual([expect.stringMatching(/^cancel /), "place buy 8 limit 7695 stop 7690 target 7720"]);
    expect(t.get("lucid2").sent.at(-1)).toBe("place buy 8 limit 7695 stop 7690 target 7720");
    const idea = t.engine.list()[0];
    expect(idea.legs[0].entry).toBe(7695);
    expect(idea.moves).toEqual([{ at: expect.any(Number), entry: 7695, by: "hand" }]);
    // Never past the stop, and never once leg 1 is in
    expect(await t.engine.moveEntry(armed.idea.id, 7689)).toEqual({ ok: false, error: "A long's entry must be above its stop." });
    t.fill("lucid", t.get("lucid").orders.find((o) => o.entry)!.id, 7695);
    await t.engine.tick();
    expect((await t.engine.moveEntry(armed.idea.id, 7696)).ok).toBe(false);
  });

  it("refuses to move a market entry", async () => {
    const t = setup();
    const armed = await t.engine.arm({ ...LONG, leaderType: "market" });
    if (!armed.ok) throw new Error(armed.error);
    expect(await t.engine.moveEntry(armed.idea.id, 7695)).toEqual({ ok: false, error: "Only a resting leg 1 can be moved." });
  });

  describe("auto break-even", () => {
    it("moves the stop to leg 1's fill once price reaches the chosen R, on the server, once", async () => {
      const t = await inTrade({ ...LONG, autoBe: { atR: 0.5, ticks: 1 } });
      expect(t.engine.autoBeSymbols()).toEqual(["MES"]);
      // 0.5R of 10 points from 7700 is 7705: 7704.75 does nothing
      expect(t.engine.onPrice("MES", 7704.75)).toBe(false);
      await t.engine.tick();
      expect(t.engine.list()[0].stop).toBe(7690);
      expect(t.engine.onPrice("MES", 7705)).toBe(true);
      await t.engine.tick();
      const idea = t.engine.list()[0];
      // A tick past the fill, on every filled leg
      expect(idea.stop).toBe(7700.25);
      expect(t.get("lucid").orders.find((o) => o.type === "stop")!.price).toBe(7700.25);
      expect(t.get("lucid2").orders.find((o) => o.type === "stop")!.price).toBe(7700.25);
      expect(idea.moves?.at(-1)?.by).toBe("auto");
      expect(idea.autoBe?.doneAt).toBeDefined();
      expect(t.engine.autoBeSymbols()).toEqual([]);
      // The trader's later move stands
      await t.engine.reprice(t.id, { stop: 7698 });
      t.engine.onPrice("MES", 7712);
      await t.engine.tick();
      expect(t.engine.list()[0].stop).toBe(7698);
    });

    it("waits for leg 1 to fill, and can be turned on and off on a running trade", async () => {
      const t = setup();
      const armed = await t.engine.arm(LONG);
      if (!armed.ok) throw new Error(armed.error);
      await t.engine.setAutoBe(armed.idea.id, { atR: 1, ticks: 0 });
      expect(t.engine.onPrice("MES", 7720)).toBe(false);
      t.fill("lucid", armed.idea.legs[0].orderId!, 7700);
      await t.engine.tick();
      await t.engine.setAutoBe(armed.idea.id, null);
      expect(t.engine.onPrice("MES", 7712)).toBe(false);
      await t.engine.setAutoBe(armed.idea.id, { atR: 1, ticks: 0 });
      expect(t.engine.onPrice("MES", 7710)).toBe(true);
      await t.engine.tick();
      expect(t.engine.list()[0].stop).toBe(7700);
    });

    it("in equal division, puts the leg in at its own fill and cancels the legs after it", async () => {
      const t = await inTrade({ ...LONG, style: "equal", autoBe: { atR: 1, ticks: 0 } });
      await t.engine.tick();
      expect(t.engine.onPrice("MES", 7710)).toBe(true);
      await t.engine.tick();
      expect(statuses(t.engine.list()[0])).toEqual(["LUCID:filled", "LUCID2:filled", "TRADEIFY:cancelled", "TOPSTEP:cancelled"]);
      expect(t.get("lucid").orders.find((o) => o.type === "stop")!.price).toBe(7700);
    });
  });

  describe("close at pass (8 Dec 2026)", () => {
    const topstep = propPlan("topstep-50k-standard")!;
    const passAt = topstep.evaluation!.start + topstep.evaluation!.target!;
    const rule = (balance: number) => ({ plan: "topstep-50k-standard", stage: "evaluation" as const, balance, buffer: 25 });

    it("closes the account by itself once the price reaches its pass mark, the trade running on", async () => {
      const t = await inTrade();
      // Lucid is $300 short of its pass: its 4 MES at 7700 reach it a little past 7715
      const set = await t.engine.setPassClose(t.id, "lucid", rule(passAt - 300));
      expect(set.ok).toBe(true);
      const idea = () => t.engine.list()[0];
      expect(t.engine.autoBeSymbols()).toEqual(["MES"]);
      const read = passOfRule(idea(), "lucid", describeSymbol("MES"), idea().passClose!.lucid)!;
      expect(read.price).toBeGreaterThan(7715);
      expect(read.auto).toBe(true);
      expect(idea().events.at(-1)?.text).toContain(`LUCID closes by itself at its pass mark at ${read.price}`);
      expect(t.engine.onPrice("MES", read.price! - 0.25)).toBe(false);
      await t.engine.tick();
      expect(t.get("lucid").sent.filter((x) => x === "flatten")).toEqual([]);
      expect(t.engine.onPrice("MES", read.price!)).toBe(true);
      await t.engine.tick();
      expect(t.get("lucid").sent.at(-1)).toBe("flatten");
      expect(t.get("lucid2").sent.filter((x) => x === "flatten")).toEqual([]);
      expect(idea().passClose!.lucid.doneAt).toBeDefined();
      expect(idea().events.map((e) => e.text)).toEqual(expect.arrayContaining(["LUCID closed at its pass mark; the trade goes on with its other accounts"]));
      expect(t.engine.autoBeSymbols()).toEqual([]);
      // The stand-in broker reports the flatten on the next read: lucid's leg is out, lucid2 leads
      await t.engine.tick();
      expect(statuses(idea())).toEqual(["LUCID:closed", "LUCID2:filled", "TRADEIFY:resting", "TOPSTEP:resting"]);
      expect(idea().legs.map((l) => l.role)).toEqual(["follower", "primary", "primary", "primary"]);
    });

    it("can be switched off, and refuses an account not in the trade", async () => {
      const t = await inTrade();
      expect((await t.engine.setPassClose(t.id, "nobody", rule(passAt))).ok).toBe(false);
      await t.engine.setPassClose(t.id, "lucid", rule(passAt - 300));
      await t.engine.setPassClose(t.id, "lucid", null);
      expect(t.engine.list()[0].passClose).toBeUndefined();
      expect(t.engine.onPrice("MES", 7800)).toBe(false);
    });

    it("ends the trade when the last account in a position reaches its mark (15 Dec 2026)", async () => {
      // An evaluation alone on leg 1, legs 2 and 3 still resting: it gave up here before, and the pass rode on
      const t = await inTrade();
      await t.engine.closeAccount(t.id, "lucid");
      await t.engine.tick();
      expect(closeBlock(t.engine.list()[0], "lucid2")?.kind).toBe("ends");
      expect((await t.engine.setPassClose(t.id, "lucid2", rule(passAt + 50))).ok).toBe(true);
      expect(t.engine.list()[0].events.at(-1)?.text).toMatch(/already there, which ends the trade: no other account is in a position$/);
      expect(t.engine.onPrice("MES", 7701)).toBe(true);
      await t.engine.tick();
      let idea = t.engine.list()[0];
      expect(t.get("lucid2").sent.at(-1)).toBe("flatten");
      expect(t.get("lucid2").sent.filter((x) => x === "flatten")).toHaveLength(1);
      expect(t.get("tradeify").sent.at(-1)).toMatch(/^cancel /);
      expect(t.get("topstep").sent.at(-1)).toMatch(/^cancel /);
      expect(idea.passClose!.lucid2.doneAt).toBeDefined();
      expect(idea.events.map((e) => e.text)).toContain("LUCID2 closed at its pass mark; it was the last account in a position, so the trade ends");
      await t.engine.tick();
      idea = t.engine.list()[0];
      expect(idea.status).toBe("closed");
      expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:closed", "TRADEIFY:cancelled", "TOPSTEP:cancelled"]);
    });

    // 15 Dec 2026, LucidFlex evaluations: past the plain $3,000 target, $514 short of Lucid's $54,558
    it("closes at the firm's typed pass balance, not the plan's plain target, and refuses a mark the consistency rule holds back", async () => {
      const t = await inTrade();
      const flex = { plan: "lucid-50k-flex-dll", stage: "evaluation" as const, buffer: 25 };
      expect((await t.engine.setPassClose(t.id, "lucid", { ...flex, balance: 54_044, passAt: 54_558, today: 0 })).ok).toBe(true);
      const idea = () => t.engine.list()[0];
      const read = passOfRule(idea(), "lucid", describeSymbol("MES"), idea().passClose!.lucid)!;
      // Not "already there": its 4 MES at 7700 need $514 and more, about 27 points
      expect(read.reached).toBe(false);
      expect(read.price).toBeGreaterThan(7725);
      expect(t.engine.onPrice("MES", read.price! - 0.25)).toBe(false);
      await t.engine.tick();
      expect(t.get("lucid").sent.filter((x) => x === "flatten")).toEqual([]);
      expect(t.engine.onPrice("MES", read.price!)).toBe(true);
      await t.engine.tick();
      expect(t.get("lucid").sent.at(-1)).toBe("flatten");
      // $50,993 with $3,585 to go: the win would be over 40% of its profit, so nothing is set
      const held = await t.engine.setPassClose(t.id, "lucid2", { ...flex, balance: 50_993, passAt: 54_578, today: 0 });
      expect(held).toEqual({ ok: false, error: expect.stringContaining("cannot pass in this trade today") });
      expect(idea().passClose?.lucid2).toBeUndefined();
    });

    it("never closes an account alone on leg 1 while another account is in a position: refused up front, and given up on with a word if it comes to that", async () => {
      const t = await inTrade();
      // Ticked while lucid is still in beside it: fine then
      expect((await t.engine.setPassClose(t.id, "lucid2", rule(passAt + 50))).ok).toBe(true);
      // Leg 2 fills, then lucid is closed by hand: lucid2 is alone on leg 1 with tradeify in a position
      const tradeify = t.engine.list()[0].legs[2];
      t.fill("tradeify", tradeify.orderId!, tradeify.entry);
      await t.engine.tick();
      await t.engine.setPassClose(t.id, "lucid2", null);
      await t.engine.closeAccount(t.id, "lucid");
      await t.engine.tick();
      expect(closeBlock(t.engine.list()[0], "lucid2")?.kind).toBe("others");
      // Ticking it now is refused, saying why
      const refused = await t.engine.setPassClose(t.id, "lucid2", rule(passAt + 50));
      expect(refused).toEqual({ ok: false, error: expect.stringContaining("only account still in leg 1 and another account is in a position") });
      expect(t.engine.list()[0].passClose).toBeUndefined();
    });

    it("gives up with a word when an account ticked earlier is alone on leg 1 with another in a position at its mark", async () => {
      const t = await inTrade();
      expect((await t.engine.setPassClose(t.id, "lucid2", rule(passAt - 1000))).ok).toBe(true);
      const tradeify = t.engine.list()[0].legs[2];
      t.fill("tradeify", tradeify.orderId!, tradeify.entry);
      await t.engine.tick();
      await t.engine.closeAccount(t.id, "lucid");
      await t.engine.tick();
      // Its mark comes with the rule still on
      t.engine.list()[0].passClose!.lucid2.balance = passAt + 50;
      expect(t.engine.onPrice("MES", 7701)).toBe(true);
      await t.engine.tick();
      await t.engine.tick();
      await t.engine.tick();
      const idea = t.engine.list()[0];
      expect(idea.passClose!.lucid2.doneAt).toBeDefined();
      expect(t.get("lucid2").sent.filter((x) => x === "flatten")).toEqual([]);
      expect(t.get("tradeify").sent.filter((x) => x === "flatten")).toEqual([]);
      expect(idea.events.at(-1)?.text).toMatch(/^Close at pass gave up on LUCID2: .*only account still in leg 1.*Close it by hand\.$/);
      expect(idea.events.at(-1)?.tone).toBe("bad");
      expect(idea.status).toBe("active");
    });
  });
});

describe("minis where they fit (option C)", () => {
  // A 4-point MES stop: $200 is 10 MES or 1 ES
  const TIGHT: ArmRequest = { ...LONG, stop: 7696, target: 7704, buffer: 50, minis: true };

  it("sends each account's leg as one kind of contract, and the idea remembers which", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(TIGHT);
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.minis).toBe(true);
    expect(get("lucid").sent).toEqual(["place buy 1 ES limit 7700 stop 7696 target 7704"]);
    expect(armed.idea.legs[0].symbol).toBe("ES");
    // Legs 2 and 3 are sized when leg 1 fills, each in what fits then
    fill("lucid", armed.idea.legs[0].orderId!, 7700, get("lucid").orders[0].request);
    fill("lucid2", armed.idea.legs[1].orderId!, 7700, get("lucid2").orders[0].request);
    await engine.tick();
    expect(get("tradeify").sent).toEqual(["place buy 15 limit 7698.75 stop 7696 target 7704"]);
    // 1.25 points: 3 ES ($187.50) over 32 MES ($200), within the buffer and a third of the commissions
    expect(get("topstep").sent).toEqual(["place buy 3 ES limit 7697.25 stop 7696 target 7704"]);
    const idea = engine.list()[0];
    expect(idea.legs.map((l) => l.symbol ?? "MES")).toEqual(["ES", "ES", "MES", "ES"]);
    // The leg's position is read in its own contract: leg 1 is in, not gone flat
    expect(idea.legs[0].status).toBe("filled");
  });

  it("needs every account flat in the mini too", async () => {
    const { engine, get } = setup();
    get("topstep").position = { qty: 1, avgPrice: 7000 };
    get("topstep").positionSymbol = "ES";
    expect(await engine.arm(TIGHT)).toEqual({
      ok: false,
      error: "TOPSTEP already has a ES position or working orders. Risk-Sync needs every account flat in ES first.",
    });
    // Without minis an ES position does not stand in the way
    const plain = await engine.arm({ ...TIGHT, minis: false });
    expect(plain.ok).toBe(true);
  });

  it("flattens and moves each leg in its own contract", async () => {
    const { engine, get, fill } = setup();
    const armed = await engine.arm(TIGHT);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700, get("lucid").orders[0].request);
    fill("lucid2", armed.idea.legs[1].orderId!, 7700, get("lucid2").orders[0].request);
    await engine.tick();
    const moved = await engine.reprice(armed.idea.id, { target: 7706 });
    expect(moved.ok).toBe(true);
    expect(get("lucid").sent.at(-1)).toMatch(/^modify \d+ 7706$/);
    expect(get("lucid").orders.filter((o) => !o.entry).every((o) => o.symbol === "ES")).toBe(true);
    await engine.flatten(armed.idea.id);
    expect(get("lucid").sent).toContain("flatten ES");
    expect(get("lucid").position).toBeNull();
  });
});

// 23 Oct 2026: on a 09:30 trade nothing was read for about 4 minutes after the open, while leg 1 was stopped
// and leg 2 filled and was stopped at the broker
describe("no broker holds the engine up", () => {
  const QUICK: TimeLimits = { readMs: 30, orderMs: 30 };

  it("an account that never answers is shown as not seen, and the others are read and acted on", async () => {
    const { engine, get, fill } = setup(QUICK);
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    get("lucid2").hang = true;
    await engine.tick();
    const idea = engine.list()[0];
    expect(idea.warnings).toEqual([expect.stringMatching(/^Cannot see LUCID2: no answer from LUCID2/)]);
    // Leg 1 filled: legs 2 and 3 went in on their own accounts all the same
    expect(statuses(idea)).toEqual(["LUCID:filled", "LUCID2:resting", "TRADEIFY:resting", "TOPSTEP:resting"]);
    expect(engine.checkedAt()[idea.id]).toBe(1_000_000);
  });

  it("an order the broker does not answer is not called refused, and is taken up once it shows at the broker", async () => {
    const { engine, get, fill } = setup(QUICK);
    get("tradeify").hangPlace = "placed";
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await engine.tick();
    let leg = engine.list()[0].legs[2];
    expect(leg.status).toBe("resting");
    expect(leg.orderId).toBeNull();
    expect(engine.list()[0].events.map((e) => e.text)).toContain(
      "TRADEIFY (leg 2): No answer from the broker in 0 s; it may still have gone through. Watching the account for it.",
    );
    await engine.tick();
    leg = engine.list()[0].legs[2];
    expect(leg.orderId).toBe(get("tradeify").orders.find((o) => o.entry)!.id);
    fill("tradeify", leg.orderId!, leg.entry);
    await engine.tick();
    expect(engine.list()[0].legs[2].status).toBe("filled");
  });

  it("an unanswered order that never shows up is given up after a while", async () => {
    const { engine, get, fill, later } = setup(QUICK);
    get("tradeify").hangPlace = "lost";
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7700);
    await engine.tick();
    later(10_000);
    await engine.tick();
    expect(engine.list()[0].legs[2].status).toBe("resting");
    later(25_000);
    await engine.tick();
    expect(engine.list()[0].legs[2].status).toBe("cancelled");
  });

  it("a leg 1 entry the broker does not answer still arms the trade, and is watched for", async () => {
    const { engine, get } = setup(QUICK);
    get("lucid").hangPlace = "placed";
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    expect(armed.idea.legs[0].status).toBe("resting");
    await engine.tick();
    expect(engine.list()[0].legs[0].orderId).toBe(get("lucid").orders[0].id);
  });

  it("reads accounts of different logins at the same time, those of one Tradovate login one after another", () => {
    expect(loginOf("tradovate:6154901:54865106")).toBe(loginOf("tradovate:6154901:70787464"));
    expect(loginOf("tradovate:6154901:54865106")).not.toBe(loginOf("tradovate:4591245:64443338"));
    expect(loginOf("topstepx:26379336")).toBe("topstepx");
  });

  it("a later pass waits behind the one running rather than queueing up", async () => {
    const { engine, get } = setup(QUICK);
    const armed = await engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    get("lucid").hang = true;
    const first = engine.tick();
    await Promise.resolve();
    // The first is running (held by the account that does not answer): one more waits, and every later tick shares it
    const second = engine.tick();
    expect(engine.tick()).toBe(second);
    expect(engine.tick()).toBe(second);
    await Promise.all([first, second]);
    expect(engine.tick()).not.toBe(second);
  });

  it("a resting leg that filled and was stopped between two reads is closed with its fill, not called cancelled", async () => {
    const { engine, get, fill, later } = setup(QUICK);
    const armed = await engine.arm({ ...LONG, slots: [LONG.slots[0], { primary: "tradeify", followers: [] }, { primary: "topstep", followers: [] }], style: "equal" });
    if (!armed.ok) throw new Error(armed.error);
    fill("lucid", armed.idea.legs[0].orderId!, 7699.75);
    fill("lucid2", armed.idea.legs[1].orderId!, 7699.75);
    await engine.tick();
    later(10_000);
    // Unseen: leg 1 stopped at 7696.5, leg 2 in there and stopped at 7693.25, leg 3 in there
    for (const key of ["lucid", "lucid2"]) {
      const a = get(key);
      a.fills = [
        { id: `${key}-in`, side: "buy", qty: 12, price: 7699.75, time: 1_000_500 },
        { id: `${key}-out`, side: "sell", qty: 12, price: 7696.5, time: 1_004_000 },
      ];
      a.position = null;
      a.orders = [];
    }
    const t = get("tradeify");
    t.fills = [
      { id: "t-in", side: "buy", qty: 12, price: 7696.5, time: 1_004_000 },
      { id: "t-out", side: "sell", qty: 12, price: 7693.25, time: 1_007_000 },
    ];
    t.orders = [];
    fill("topstep", get("topstep").orders.find((o) => o.entry)!.id, 7693.25);
    await engine.tick();
    let idea = engine.list()[0];
    expect(statuses(idea)).toEqual(["LUCID:closed", "LUCID2:closed", "TRADEIFY:closed", "TOPSTEP:filled"]);
    expect(idea.legs[2].fillPrice).toBe(7696.5);
    expect(idea.events.map((e) => e.text)).toContain("TRADEIFY (leg 2) filled at 7696.5 and was out again before this app saw it");
    expect(idea.status).toBe("active");
    await engine.tick();
    idea = engine.list()[0];
    // Its result read from its fills, as any closed leg's: 12 MES down 3.25 points
    expect(idea.legs[2].pnl).toBe(-195);
  });
});

describe("taking part of a Risk-Sync trade off (16 Dec 2026)", () => {
  async function on() {
    const t = setup();
    const armed = await t.engine.arm(LONG);
    if (!armed.ok) throw new Error(armed.error);
    for (const key of ["lucid", "lucid2"]) t.fill(key, t.get(key).orders[0].id, 7700);
    await t.engine.tick();
    return { ...t, id: armed.idea.id, idea: () => t.engine.list()[0] };
  }

  it("takes half off every account in a position, its stop and target cut to what is left, the rest running on", async () => {
    const t = await on();
    expect(await t.engine.scaleOut(t.id, "half")).toEqual({ ok: true });
    for (const key of ["lucid", "lucid2"]) {
      expect(t.get(key).position!.qty).toBe(2);
      expect(t.get(key).orders.filter((o) => !o.entry).map((o) => `${o.type} ${o.qty}`)).toEqual(["stop 2", "limit 2"]);
    }
    expect(t.idea().legs.filter((l) => l.slot === 1).map((l) => [l.contracts, l.scaledOut])).toEqual([[2, 2], [2, 2]]);
    await t.engine.tick();
    expect(t.idea().status).toBe("active");
    // Deeper legs still resting
    expect(t.idea().legs.filter((l) => l.slot > 1).every((l) => l.status === "resting")).toBe(true);
  });

  it("leaves an account on its last contract in, and says when every one is", async () => {
    const t = await on();
    await t.engine.scaleOut(t.id, "half");
    await t.engine.scaleOut(t.id, "half");
    expect(t.get("lucid").position!.qty).toBe(1);
    expect(await t.engine.scaleOut(t.id, "half")).toEqual({ ok: false, error: "Every account holds one contract: Flatten closes them." });
  });

  it("says which account could not be done, the others done", async () => {
    const t = await on();
    t.get("lucid2").unreachable = true;
    const result = await t.engine.scaleOut(t.id, "one");
    expect(result.ok).toBe(false);
    expect(t.get("lucid").position!.qty).toBe(3);
    expect(t.get("lucid2").position!.qty).toBe(4);
  });
});
