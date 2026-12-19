import { describe, expect, it } from "vitest";
import { getSymbol, pnlForMove } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { accountDays } from "@/lib/practice/prop/day";
import { simulate, type PracticeOrder } from "@/lib/practice/simulate";
import { et } from "./helpers";

// Each account's practice day for the prop rules: closed P&L, R, and how far
// its equity went down and up on the way

const MNQ = getSymbol("MNQ");
const T = et(25, 9, 30);
const candles = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));

const order: PracticeOrder = {
  id: "pt-1",
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  stop: 94,
  target: 112,
  placement: [1 / 3, 2 / 3],
  at: T,
  riskSync: {
    riskPerAccount: 200,
    buffer: 0,
    limits: {},
    leaderType: "market",
    entry: 100,
    accounts: [
      { slot: 1, account: "a", name: "A", role: "primary", contracts: 10 },
      { slot: 2, account: "c", name: "C", role: "primary", contracts: 20 },
    ],
  },
};

describe("an account's practice day", () => {
  it("closes at its legs' P&L, and goes as low and as high as its open trades went minute by minute", () => {
    const bars = candles([
      [100, 100.5, 99.8, 100.2],
      [99.5, 99.6, 97.5, 98],
      [98, 113, 98, 112],
    ]);
    const outcomes = new Map([[order.id, simulate(order, bars, T + 180, MNQ.tickSize)]]);
    const days = accountDays([order], outcomes, new Map([["MNQ", bars]]), getSymbol);
    // A: leg 1 from 100 to the 112 target, 10 contracts; its worst minute was the second (low 97.5)
    expect(days.a.pnl).toBeCloseTo(pnlForMove(MNQ, "long", 100, 112, 10));
    expect(days.a.low).toBeCloseTo(pnlForMove(MNQ, "long", 100, 97.5, 10));
    expect(days.a.lowAt).toBe(T + 60);
    expect(days.a.r).toBeCloseTo(240 / 200);
    expect(days.a.trades).toBe(1);
    // C: leg 2 filled at 98 in the second minute (25 contracts against the 94 stop), out at 112
    expect(days.c.pnl).toBeCloseTo(pnlForMove(MNQ, "long", 98, 112, 25));
    expect(days.c.low).toBeCloseTo(pnlForMove(MNQ, "long", 98, 97.5, 25));
    expect(days.c.high).toBeCloseTo(days.c.pnl);
  });

  it("counts a trade still open at the last minute worked out", () => {
    const bars = candles([
      [100, 100.5, 99.8, 100.2],
      [100.2, 101, 100, 101],
    ]);
    const outcomes = new Map([[order.id, simulate(order, bars, T + 120, MNQ.tickSize)]]);
    const days = accountDays([order], outcomes, new Map([["MNQ", bars]]), getSymbol);
    expect(days.a.pnl).toBeCloseTo(pnlForMove(MNQ, "long", 100, 101, 10));
    expect(days.a.high).toBeCloseTo(pnlForMove(MNQ, "long", 100, 101, 10));
    expect(days.c).toBeUndefined();
  });
});
