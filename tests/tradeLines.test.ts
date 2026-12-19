import { describe, expect, it } from "vitest";
import { dragTitle, executionMarks, orderLines, priceChoices } from "@/components/trade/tradeLines";
import { EMPTY_BROKER_STATE } from "@/lib/broker/paperBroker";
import type { BrokerState, Fill, Order, Position } from "@/lib/broker/types";
import { getSymbol } from "@/lib/market/symbols";
import type { OpenTrade } from "@/lib/trading/manageTrade";

const info = getSymbol("MNQ");

const order = (change: Partial<Order>): Order => ({ id: "o1", symbol: "MNQ", side: "buy", qty: 2, type: "limit", price: 100, role: "entry", status: "working", createdAt: 0, ...change });
const position = (qty: number, avgPrice = 100): Position => ({ symbol: "MNQ", qty, avgPrice, openedAt: 0, entryQty: Math.abs(qty), entryValue: avgPrice * Math.abs(qty), exitQty: 0, exitValue: 0, realized: 0, fills: [] });
const state = (change: Partial<BrokerState>): BrokerState => ({ ...EMPTY_BROKER_STATE, ...change });
const long = (change: Partial<OpenTrade> = {}): OpenTrade => ({ side: "long", qty: 2, avg: 100, stop: 90, target: 115, firstStop: 90, ...change });
const byKey = (lines: ReturnType<typeof orderLines>) => Object.fromEntries(lines.map((l) => [l.key, l]));

describe("the account's lines on the chart", () => {
  it("tags the position and what protects it with R and dollars, with an × where it is safe to close", () => {
    const s = state({
      positions: { MNQ: position(2) },
      lastPrices: { MNQ: 105 },
      orders: [order({ id: "s", side: "sell", type: "stop", price: 90, role: "stop-loss" }), order({ id: "t", side: "sell", price: 115, role: "take-profit" })],
    });
    const lines = byKey(orderLines(info, s, long(), 8));
    // MNQ is $2 a point a contract: 5 points on 2 contracts is $20, half the 10-point stop is 0.5R
    expect(lines.position).toMatchObject({ title: "LONG 2 · +0.50R · +$20.00", close: "Flatten" });
    expect(lines.s.title).toBe("SL 2 · −1.00R · −$40.00");
    // A stop protecting a position has no ×: it is moved, never taken off
    expect(lines.s.close).toBeUndefined();
    expect(lines.t).toMatchObject({ title: "TP 2 · +1.50R · +$60.00", close: "Remove the target" });
    expect(lines["add:sl"]).toBeUndefined();
  });

  it("gives a position with no stop or target a handle to drag one in, on the right side of the price", () => {
    const s = state({ positions: { MNQ: position(2) }, lastPrices: { MNQ: 105 } });
    const lines = byKey(orderLines(info, s, long({ stop: null, target: null }), 8));
    // Where the trade's first stop was, and 1R, while the price has not passed them
    expect(lines["add:sl"]).toMatchObject({ price: 90, ghost: true, tone: "loss" });
    expect(lines["add:tp"]).toMatchObject({ price: 110, ghost: true, tone: "gain" });
    // Price under the first stop: the handle starts the usual distance under the price instead
    const under = byKey(orderLines(info, state({ positions: { MNQ: position(2) }, lastPrices: { MNQ: 88 } }), long({ stop: null }), 8));
    expect(under["add:sl"].price).toBe(80);
  });

  it("shows a resting entry with its stop and target waiting, the entry alone cancellable", () => {
    const s = state({ orders: [order({ bracket: { stopPrice: 90, targetPrice: 120 } })] });
    const lines = byKey(orderLines(info, s, null, 8));
    expect(lines.o1).toMatchObject({ title: "BUY LMT 2", close: "Cancel" });
    expect(lines["o1:sl"]).toMatchObject({ title: "SL 2 · −$40.00", waiting: true });
    expect(lines["o1:tp"]).toMatchObject({ title: "TP 2 · +$80.00 · 2R", waiting: true });
    expect(lines["o1:sl"].close).toBeUndefined();
  });

  it("says what a handle being dragged would be worth", () => {
    const s = state({ positions: { MNQ: position(2) }, lastPrices: { MNQ: 105 } });
    expect(dragTitle(info, s, long({ stop: null }), "add:sl", 95, null)).toBe("SL 95.00 · −0.50R · −$20.00");
    expect(dragTitle(info, s, long({ target: null }), "add:tp", 110, "1R")).toBe("TP 110.00 · 1R · +1.00R · +$40.00");
  });
});

describe("a price picked on the chart", () => {
  it("offers an order resting there each way, named for the side of the price it is on", () => {
    expect(priceChoices(info, 95, 100, null).map((c) => c.label)).toEqual(["Buy limit", "Sell stop", "Alert here"]);
    expect(priceChoices(info, 105, 100, null).map((c) => c.label)).toEqual(["Buy stop", "Sell limit", "Alert here"]);
    expect(priceChoices(info, 105, 100, null).at(-1)).toMatchObject({ kind: "alert", hint: "When price rises to it" });
  });

  it("adds the open trade's stop or target, whichever belongs on that side of the price", () => {
    const below = priceChoices(info, 95, 100, long());
    // Only an add the trade's way, then the stop
    expect(below.map((c) => c.label)).toEqual(["Add: buy limit", "Move the stop here", "Alert here"]);
    expect(below[1]).toMatchObject({ kind: "stop", hint: "−0.50R · −$20.00" });
    const above = priceChoices(info, 110, 100, long({ target: null }));
    expect(above[1]).toMatchObject({ kind: "target", label: "Add the target here", hint: "+1.00R · +$40.00" });
    // A short's stop is above the price
    expect(priceChoices(info, 110, 100, { ...long(), side: "short", stop: 110, firstStop: 110 })[1].kind).toBe("stop");
  });
});

describe("fills and finished trades", () => {
  it("marks this market's fills and joins each finished trade from entry to exit", () => {
    const fill = (id: string, side: "buy" | "sell", price: number, time: number, symbol = "MNQ"): Fill => ({ id, orderId: id, symbol, side, qty: 1, price, time });
    const s = state({ fills: [fill("1", "buy", 100, 60_000), fill("2", "sell", 104, 180_000), fill("3", "buy", 50, 200_000, "MES"), fill("4", "sell", 104, 240_000)] });
    const marks = executionMarks(info, s);
    expect(marks.fills).toEqual([
      { time: 60, price: 100, side: "buy" },
      { time: 180, price: 104, side: "sell" },
      { time: 240, price: 104, side: "sell" },
    ]);
    // The first two are a finished long; the last opened a short still on
    expect(marks.paths).toEqual([{ fromTime: 60, fromPrice: 100, toTime: 180, toPrice: 104, won: true }]);
  });
});
