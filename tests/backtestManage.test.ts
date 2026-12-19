import { describe, expect, it } from "vitest";
import { closePart, contractsOf, setTrail, splitAtR, trailAt, withTrails } from "@/lib/backtest/manage";
import { outcomesAt, runOrder } from "@/lib/backtest/run";
import { getSymbol, pnlForMove } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { rewindCost, rewindOrders } from "@/lib/practice/rewind";
import { simulate } from "@/lib/practice/simulate";

const info = getSymbol("MNQ");
const T0 = 1_780_000_200; // a whole minute

/** One-minute bars from a list of [open, high, low, close] */
const bars = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T0 + i * 60, open, high, low, close, volume: 10 }));

const long = (contracts: number, patch: { stop?: number; target?: number } = {}) =>
  runOrder({
    id: "a",
    symbol: "MNQ",
    side: "long",
    entry: { kind: "market" },
    price: 100,
    stop: patch.stop ?? 90,
    target: patch.target ?? 130,
    targetR: null,
    at: T0,
    contracts,
    risk: 200,
    planName: "Test",
  });

describe("managing a backtest trade", () => {
  // In at 100 on the first minute's open, up a point a minute
  const minutes = bars(Array.from({ length: 30 }, (_, i) => [100 + i, 100.5 + i, 99.5 + i, 100 + i + 1] as [number, number, number, number]));

  it("closes part of a trade at a moment and keeps the rest on", () => {
    const at = T0 + 5 * 60;
    const orders = closePart([long(4)], "a", 2, at);
    expect(orders.map((o) => [o.id, contractsOf(o)])).toEqual([
      ["a", 2],
      ["a~1", 2],
    ]);
    const out = outcomesAt(orders, minutes, T0 + 20 * 60, T0 + 30 * 60, info);
    const part = out.get("a~1")!;
    expect(part.status).toBe("closed");
    expect(part.exitReason).toBe("flat");
    expect(out.get("a")!.status).toBe("open");
    // The part fills with the trade: same fill, its own exit
    expect(part.legs[0].fill).toBe(out.get("a")!.legs[0].fill);
    // Nothing more than it holds can be closed this way
    expect(closePart([long(1)], "a", 1, at).map((o) => o.id)).toEqual(["a"]);
  });

  it("rewinding before a part was closed puts its contracts back", () => {
    const orders = closePart([long(4)], "a", 2, T0 + 5 * 60);
    const back = rewindOrders(orders, T0 + 4 * 60);
    expect(back.map((o) => [o.id, contractsOf(o)])).toEqual([["a", 4]]);
    expect(rewindCost(orders, T0 + 4 * 60)).toEqual({ trades: 0, changes: 1 });
    expect(rewindOrders(orders, T0 + 6 * 60).map((o) => o.id)).toEqual(["a", "a~1"]);
  });

  it("takes half off at 1R and lets the rest run to its own target", () => {
    const orders = splitAtR([long(3)], "a", { first: { qty: 2, price: 110 }, runner: { qty: 1, price: 120 } }, T0 + 60);
    const out = outcomesAt(orders, minutes, T0 + 29 * 60, T0 + 30 * 60, info);
    const first = out.get("a~1")!;
    const runner = out.get("a")!;
    expect(first.exitReason).toBe("target");
    expect(first.legs[0].exit).toBe(110);
    expect(runner.legs[0].exit).toBe(120);
    expect(contractsOf(orders[0]) + contractsOf(orders[1])).toBe(3);
  });

  it("trails the stop 1R behind the best price from +1R, minute by minute", () => {
    const at = T0 + 60;
    const order = setTrail(long(1), "r", "1m", at);
    expect(trailAt(order, at - 60)).toBe("off");
    expect(trailAt(order, at)).toBe("r");
    const trailed = withTrails(order, minutes, T0 + 25 * 60, info.tickSize);
    const stops = (trailed.moves ?? []).map((m) => m.stop);
    // Nothing until the trade is 10 points (1R) up; then each stop 10 behind the best high
    expect(stops.length).toBeGreaterThan(5);
    expect(stops.every((s, i) => i === 0 || s! > stops[i - 1]!)).toBe(true);
    const first = trailed.moves![0];
    const bestThen = minutes[(first.at - T0) / 60 - 1].high;
    expect(first.stop).toBeCloseTo(bestThen - 10, 6);
    // Played out: a drop after the run stops it out above the entry
    const drop = bars([...minutes.map((b) => [b.open, b.high, b.low, b.close] as [number, number, number, number]), [130, 130, 110, 111]]);
    const out = outcomesAt([order], drop, T0 + 31 * 60, T0 + 40 * 60, info).get("a")!;
    expect(out.exitReason).toBe("stop");
    expect(out.legs[0].exit!).toBeGreaterThan(100);
    expect(pnlForMove(info, "long", out.legs[0].fill!, out.legs[0].exit!, 1)).toBeGreaterThan(0);
  });

  it("a trade with no trail plays as before", () => {
    const order = long(1);
    expect(withTrails(order, minutes, T0 + 20 * 60, info.tickSize)).toBe(order);
    const off = setTrail(order, "off", "5m", T0 + 60);
    expect(withTrails(off, minutes, T0 + 20 * 60, info.tickSize)).toBe(off);
    expect(simulate(off, minutes, T0 + 20 * 60, info.tickSize).status).toBe("open");
  });

  it("rewinding before a trail was switched on takes it off", () => {
    const order = setTrail(long(1), "r", "1m", T0 + 5 * 60);
    expect(rewindOrders([order], T0 + 4 * 60)[0].trails).toBeUndefined();
    expect(rewindCost([order], T0 + 4 * 60)).toEqual({ trades: 0, changes: 1 });
  });
});

describe("closing contracts across an entry and its adds", () => {
  it("takes the newest first, closing a whole trade before splitting the next", async () => {
    const { closeQty } = await import("@/lib/backtest/manage");
    const a = long(2);
    const b = { ...long(1), id: "b" };
    const next = closeQty([a, b], ["a", "b"], 2, T0 + 120);
    expect(next.find((o) => o.id === "b")!.flattenedAt).toBe(T0 + 120);
    expect(next.map((o) => [o.id, contractsOf(o), o.flattenedAt ?? null])).toEqual([
      ["a", 1, null],
      ["a~1", 1, T0 + 120],
      ["b", 1, T0 + 120],
    ]);
  });
});
