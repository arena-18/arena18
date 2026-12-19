import { describe, expect, it } from "vitest";
import type { LiveOrder } from "@/lib/trading/live";
import { ENTRY_GRACE_MS, keeperStep, mergePlan, wantsPrice, widensStop, type KeptPlan } from "@/lib/trading/liveKeeper";

const TICK = 0.25;
const NOW = 1_800_000_000_000;

const plan = (over: Partial<KeptPlan> = {}): KeptPlan => ({
  account: "topstepx:1",
  symbol: "MES",
  side: "long",
  firstStop: 4990,
  autoBe: { at: 1, ticks: 0 },
  beDone: false,
  trail: "off",
  timeframe: "5m",
  placedAt: NOW - 60_000,
  seenOpen: false,
  exits: [],
  best: null,
  ...over,
});

const order = (id: string, side: "buy" | "sell", type: LiveOrder["type"], price: number, waiting = false): LiveOrder => ({ id, side, qty: 2, type, price, waiting });
const held = (qty: number, avgPrice = 5000) => ({ position: { qty, avgPrice }, orders: [order("s", "sell", "stop", 4990), order("t", "sell", "limit", 5020)] });

describe("the server's keeper for a real account's trade", () => {
  it("keeps a resting entry, and drops a plan whose entry never came once the grace is over", () => {
    const resting = { position: null, orders: [order("e", "buy", "limit", 4995), order("e:stop", "sell", "stop", 4985, true)] };
    expect(keeperStep(plan({ placedAt: NOW - 10 * ENTRY_GRACE_MS }), resting, 5000, TICK, NOW).plan).not.toBeNull();
    // A market order a moment ago: its fill may not show yet
    expect(keeperStep(plan({ placedAt: NOW - 1_000 }), { position: null, orders: [] }, 5000, TICK, NOW).plan).not.toBeNull();
    expect(keeperStep(plan({ placedAt: NOW - ENTRY_GRACE_MS - 1 }), { position: null, orders: [] }, 5000, TICK, NOW).plan).toBeNull();
  });

  it("remembers the stop and target working against the open position", () => {
    const step = keeperStep(plan(), held(2), 5002, TICK, NOW);
    expect(step.plan).toMatchObject({ seenOpen: true, exits: ["s", "t"], best: 5002 });
    expect(step.actions).toEqual([]);
  });

  it("moves the stop to break-even once price is 1R its way, and not before", () => {
    expect(keeperStep(plan(), held(2), 5009.75, TICK, NOW).actions).toEqual([]);
    expect(keeperStep(plan(), held(2), 5010, TICK, NOW).actions).toEqual([{ kind: "stop", orderId: "s", level: 5000, why: "be" }]);
    // Done once, by hand or by itself: never again
    expect(keeperStep(plan({ beDone: true }), held(2), 5010, TICK, NOW).actions).toEqual([]);
  });

  it("break-even on a short goes above, rounded toward the trade from an average between ticks", () => {
    const short = plan({ side: "short", firstStop: 5010 });
    const state = { position: { qty: -3, avgPrice: 5000.1 }, orders: [order("s", "buy", "stop", 5010), order("t", "buy", "limit", 4980)] };
    expect(keeperStep(short, state, 4990, TICK, NOW).actions).toEqual([{ kind: "stop", orderId: "s", level: 5000, why: "be" }]);
  });

  it("trails 1R behind the best price from +1R, only ever tightening", () => {
    const trailing = plan({ autoBe: null, trail: "r", seenOpen: true, best: 5014 });
    const first = keeperStep(trailing, held(2), 5013, TICK, NOW);
    expect(first.actions).toEqual([{ kind: "stop", orderId: "s", level: 5004, why: "trail" }]);
    // Price coming back does not loosen it
    const state = { ...held(2), orders: [order("s", "sell", "stop", 5004), order("t", "sell", "limit", 5020)] };
    expect(keeperStep({ ...trailing, best: 5014 }, state, 5008, TICK, NOW).actions).toEqual([]);
  });

  it("asks for a fresh read before acting on a flat account, then cancels what the trade left working", () => {
    const open = plan({ seenOpen: true, exits: ["s", "t"] });
    const left = { position: null, orders: [order("s", "sell", "stop", 4990), order("other", "buy", "limit", 4900)] };
    const pushed = keeperStep(open, left, 5000, TICK, NOW);
    expect(pushed).toMatchObject({ plan: open, actions: [], confirmFlat: true });
    const fresh = keeperStep(open, left, 5000, TICK, NOW, null, true);
    // Only the trade's own stop; another order the trader rests is not touched
    expect(fresh).toEqual({ plan: null, actions: [{ kind: "cancel", orderIds: ["s"] }] });
    expect(keeperStep(open, { position: null, orders: [] }, 5000, TICK, NOW, null, true)).toEqual({ plan: null, actions: [] });
  });

  it("cuts a stop left larger than the position, once the broker itself confirms it (16 Dec 2026)", () => {
    const state = { position: { qty: 1, avgPrice: 5000 }, orders: held(2).orders };
    expect(keeperStep(plan({ seenOpen: true }), state, 5002, TICK, NOW)).toMatchObject({ actions: [], confirmFit: true });
    const fresh = keeperStep(plan({ seenOpen: true }), state, 5002, TICK, NOW, null, true);
    expect(fresh.actions).toEqual([{ kind: "fit" }]);
    expect(fresh.plan).toMatchObject({ cut: true });
    // Its own entry still filling: the stop is for all of it
    const filling = { ...state, orders: [...state.orders, order("e", "buy", "limit", 5000)] };
    expect(keeperStep(plan({ seenOpen: true }), filling, 5002, TICK, NOW).confirmFit).toBeUndefined();
    // An add resting is not that
    expect(keeperStep(plan({ seenOpen: true, adds: ["e"] }), filling, 5002, TICK, NOW).confirmFit).toBe(true);
  });

  it("covers contracts that came in after its stop was cut", () => {
    const state = { position: { qty: 3, avgPrice: 5000 }, orders: held(2).orders };
    expect(keeperStep(plan({ seenOpen: true, cut: true }), state, 5002, TICK, NOW, null, true).actions).toEqual([{ kind: "fit" }]);
    expect(keeperStep(plan({ seenOpen: true }), state, 5002, TICK, NOW, null, true).actions).toEqual([]);
  });

  it("joins an add's stop and target to the trade's, and moves every stop together after", () => {
    const orders = [order("s", "sell", "stop", 4990), order("t", "sell", "limit", 5020), order("s2", "sell", "stop", 4989.5), order("t2", "sell", "limit", 5019.5)];
    const state = { position: { qty: 4, avgPrice: 5000 }, orders };
    const joined = keeperStep(plan({ seenOpen: true, join: { qty: 4, target: 5020 } }), state, 5002, TICK, NOW);
    expect(joined.actions).toEqual([
      { kind: "stop", orderId: "s2", level: 4990, why: "join" },
      { kind: "stop", orderId: "t2", level: 5020, why: "join" },
    ]);
    const aligned = { ...state, orders: [orders[0], orders[1], order("s2", "sell", "stop", 4990), order("t2", "sell", "limit", 5020)] };
    expect(keeperStep(joined.plan!, aligned, 5002, TICK, NOW).plan!.join).toBeNull();
    expect(keeperStep(plan({ seenOpen: true }), aligned, 5010, TICK, NOW).actions).toEqual([
      { kind: "stop", orderId: "s", level: 5000, why: "be" },
      { kind: "stop", orderId: "s2", level: 5000, why: "be" },
    ]);
  });

  it("takes a resting add down with the trade it was for", () => {
    const left = { position: null, orders: [order("a", "buy", "limit", 4995)] };
    expect(keeperStep(plan({ seenOpen: true, adds: ["a"] }), left, 5000, TICK, NOW, null, true)).toEqual({ plan: null, actions: [{ kind: "cancel", orderIds: ["a"] }] });
  });

  it("lets go of a trade the account has turned the other way, touching nothing", () => {
    const step = keeperStep(plan({ seenOpen: true, exits: ["s"] }), { position: { qty: -1, avgPrice: 4995 }, orders: [order("s", "sell", "stop", 4990)] }, 4995, TICK, NOW);
    expect(step).toEqual({ plan: null, actions: [] });
  });

  it("does nothing without a price or a stop to move", () => {
    expect(keeperStep(plan(), held(2), null, TICK, NOW).actions).toEqual([]);
    expect(keeperStep(plan(), { position: { qty: 2, avgPrice: 5000 }, orders: [] }, 5010, TICK, NOW).actions).toEqual([]);
  });

  it("listens to the market only while break-even is to come or a trail is on", () => {
    expect(wantsPrice(plan())).toBe(true);
    expect(wantsPrice(plan({ beDone: true }))).toBe(false);
    expect(wantsPrice(plan({ autoBe: null, trail: "swing" }))).toBe(true);
    expect(wantsPrice(plan({ firstStop: null }))).toBe(false);
  });

  it("keeps what the server has seen when a page sends the plan again", () => {
    const kept = plan({ beDone: true, seenOpen: true, exits: ["s"], best: 5012 });
    const merged = mergePlan(kept, plan({ trail: "r", placedAt: NOW }));
    expect(merged).toMatchObject({ beDone: true, seenOpen: true, exits: ["s"], best: 5012, trail: "r", placedAt: kept.placedAt });
    expect(mergePlan(kept, plan({ side: "short" })).seenOpen).toBe(false);
  });

  it("calls a stop moved further from the price risk added", () => {
    expect(widensStop("long", 4990, 4985)).toBe(true);
    expect(widensStop("long", 4990, 4995)).toBe(false);
    expect(widensStop("short", 5010, 5015)).toBe(true);
    expect(widensStop("short", 5010, 5005)).toBe(false);
    expect(widensStop("long", null, 4985)).toBe(false);
  });
});
