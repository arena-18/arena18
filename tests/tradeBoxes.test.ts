import { describe, expect, it } from "vitest";
import { standingText, tradeBoxSpan } from "@/components/chart/tradeBox";
import { replayTradeBoxes } from "@/components/replay/tradeBoxes";
import { inNow, levelsNow } from "@/components/replay/practiceParts";
import { liveTradeBox, openedAt } from "@/components/trade/tradeLines";
import { legKey, outcomesAt, runOrder, type OrderAccount } from "@/lib/backtest/run";
import type { BrokerState } from "@/lib/broker/types";
import { getSymbol, roundToTick } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import type { PracticeOrder } from "@/lib/practice/simulate";
import { HALVES } from "@/lib/risksync/sizing";
import type { OpenTrade } from "@/lib/trading/manageTrade";
import { et } from "./helpers";

// The position box staying up through a trade (5 Dec 2026): a replay's trades as boxes, and the live trade's

const MNQ = getSymbol("MNQ");
const T = et(14, 9, 30);
const minutes = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));
const long = (id: string, at: number, entry: PracticeOrder["entry"] = { kind: "market" }) =>
  runOrder({ id, symbol: "MNQ", side: "long", entry, price: 100, stop: 90, target: 115, targetR: null, at, contracts: 4, risk: 80, planName: "Topstep" });

/** The desk's trade on now, as practiceDesk reads it */
function tradeOf(orders: PracticeOrder[], bars: Bar[], at: number): OpenTrade | null {
  const outcomes = outcomesAt(orders, bars, at, T + 3600, MNQ);
  const held = orders.filter((o) => outcomes.get(o.id)?.status === "open");
  if (!held.length) return null;
  const ins = held.map((o) => inNow(o, outcomes.get(o.id)!, MNQ));
  const qty = ins.reduce((n, x) => n + x.qty, 0);
  const avg = ins.reduce((s, x) => s + x.avg! * x.qty, 0) / qty;
  return { side: "long", qty, avg: roundToTick(avg, MNQ.tickSize / 100), ...levelsNow(held[0], outcomes.get(held[0].id)!, at, MNQ.tickSize), firstStop: held[0].stop };
}

describe("a replay's trades as boxes", () => {
  // In at 100 at 09:31, up to 106 by 09:33
  const bars = minutes([
    [100, 100, 100, 100],
    [100, 101, 99, 100],
    [100, 104, 99, 103],
    [103, 107, 102, 106],
  ]);

  it("keeps the trade on as one box from its fill, with where it stands", () => {
    const orders = [long("o1", T + 60)];
    const at = T + 240;
    const outcomes = outcomesAt(orders, bars, at, T + 3600, MNQ);
    const [box] = replayTradeBoxes({ info: MNQ, orders, outcomes, at, trade: tradeOf(orders, bars, at), price: 106 });
    expect(box).toMatchObject({ status: "open", side: "long", from: T + 60, entry: 100, stop: 90, target: 115, price: 106, title: "LONG 4 MNQ" });
    // 4 MNQ, 6 points at $2: +$48, 0.6 of the 10-point stop
    expect(box.pnl).toBe(48);
    expect(box.r).toBeCloseTo(0.6);
    expect(standingText(box.pnl, box.r)).toBe("+$48.00 · +0.60R");
  });

  it("shows an entry still resting as a waiting box, and a finished trade with its result", () => {
    const waiting = long("o2", T + 60, { kind: "limit", price: 95 });
    const won = long("o3", T + 60);
    const target = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 116, 99, 115],
      [115, 116, 114, 115],
    ]);
    const orders = [waiting, won];
    const at = T + 240;
    const outcomes = outcomesAt(orders, target, at, T + 3600, MNQ);
    const boxes = replayTradeBoxes({ info: MNQ, orders, outcomes, at, trade: null, price: 115 });
    expect(boxes.find((b) => b.key === "wait:o2")).toMatchObject({ status: "waiting", entry: 95, from: T + 60, title: "BUY LMT 4 · waiting", pnl: null });
    expect(boxes.find((b) => b.key === "done:o3")).toMatchObject({ status: "closed", from: T + 60, to: T + 120, entry: 100, price: 115, title: "LONG · Target", pnl: 120, r: 1.5 });
  });

  it("draws a Risk-Sync idea's legs as rungs, waiting until each goes in", () => {
    const accounts: OrderAccount[] = [
      { slot: 1, account: legKey(1), name: "L1", contracts: 4, risk: 80, max: null },
      { slot: 2, account: legKey(2), name: "L2", contracts: 8, risk: 80, max: null },
    ];
    const idea = runOrder({ id: "s1", symbol: "MNQ", side: "long", entry: { kind: "market" }, price: 100, stop: 90, target: 115, targetR: null, at: T + 60, contracts: 4, risk: 80, planName: "L1", accounts, placement: HALVES });
    const orders = [idea];
    const at = T + 240;
    const outcomes = outcomesAt(orders, bars, at, T + 3600, MNQ);
    const [box] = replayTradeBoxes({ info: MNQ, orders, outcomes, at, trade: tradeOf(orders, bars, at), price: 106 });
    // Leg 2 rests halfway to the stop, at 95, not reached
    expect(box.legs).toEqual([{ slot: 2, price: 95, filled: false }]);
  });
});

describe("where a trade's box sits", () => {
  const xOf = (t: number) => (t - T) / 6;
  const lane = { left: 500, right: 688 };
  it("keeps a trade on to the trade lane", () => {
    // On or waiting, it keeps to the lane beside the last candle, however long ago it went in
    expect(tradeBoxSpan({ status: "open", from: T + 600, to: null }, xOf, lane)).toEqual(lane);
    expect(tradeBoxSpan({ status: "waiting", from: T + 4800, to: null }, xOf, lane)).toEqual(lane);
  });
  it("ends a finished one at its exit", () => {
    expect(tradeBoxSpan({ status: "closed", from: T + 600, to: T + 1200 }, xOf, lane)).toEqual({ left: 100, right: 200 });
  });
});

describe("the live trade's box", () => {
  const state = (fills: BrokerState["fills"], qty: number): BrokerState => ({
    accountName: "Paper",
    startingBalance: 50_000,
    realizedPnl: 0,
    positions: qty ? { MNQ: { symbol: "MNQ", qty, avgPrice: 100 } as BrokerState["positions"][string] } : {},
    orders: [],
    fills,
    lastPrices: {},
  });
  const fill = (time: number, side: "buy" | "sell", qty: number) => ({ id: `f${time}`, orderId: "o", symbol: "MNQ", side, qty, price: 100, time: time * 1000 });

  it("starts from the fill that opened the position held now", () => {
    // In and out at 09:31 and 09:40, in again at 09:45 and added to at 09:50
    const fills = [fill(T + 60, "buy", 2), fill(T + 600, "sell", 2), fill(T + 900, "buy", 2), fill(T + 1200, "buy", 1)];
    expect(openedAt(state(fills, 3), "MNQ")).toBe(T + 900);
    expect(openedAt(state(fills.slice(0, 2), 0), "MNQ")).toBeNull();
    // Turned short through flat in one fill: from that fill
    expect(openedAt(state([fill(T + 60, "buy", 2), fill(T + 300, "sell", 5)], -3), "MNQ")).toBe(T + 300);
  });

  it("says where the trade stands", () => {
    const trade: OpenTrade = { side: "long", qty: 3, avg: 100, stop: 100, target: 110, firstStop: 95 };
    const box = liveTradeBox(MNQ, state([fill(T + 900, "buy", 3)], 3), trade, 104)!;
    expect(box).toMatchObject({ from: T + 900, title: "LONG 3 MNQ", entry: 100, stop: 100, target: 110, pnl: 24 });
    expect(box.r).toBeCloseTo(0.8);
    expect(liveTradeBox(MNQ, state([], 3), trade, 104)).toBeNull();
  });
});
