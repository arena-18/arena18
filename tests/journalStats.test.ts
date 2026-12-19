import { describe, expect, it } from "vitest";
import { computeStats, equityCurve } from "@/lib/journal/stats";
import type { JournalTrade } from "@/lib/journal/store";

function trade(pnl: number, exitTime: number): JournalTrade {
  return {
    id: `t${exitTime}`,
    source: "manual",
    symbol: "NQ",
    side: "long",
    qty: 1,
    entryTime: exitTime - 60_000,
    exitTime,
    entryPrice: 20000,
    exitPrice: 20000 + pnl / 20,
    pnl,
    setup: "",
    tags: [],
    notes: "",
    rating: null,
    fills: [],
  };
}

describe("journal stats", () => {
  it("summarises wins and losses", () => {
    const stats = computeStats([trade(300, 1), trade(-100, 2), trade(100, 3), trade(0, 4)]);
    expect(stats).toMatchObject({
      trades: 4,
      netPnl: 300,
      wins: 2,
      losses: 1,
      avgWin: 200,
      avgLoss: -100,
      profitFactor: 4,
      best: 300,
      worst: -100,
    });
    expect(stats.winRate).toBeCloseTo(2 / 3);
  });

  it("returns nulls rather than zeros when there is nothing to measure", () => {
    expect(computeStats([])).toMatchObject({ trades: 0, netPnl: 0, winRate: null, profitFactor: null });
  });

  it("accumulates equity in exit order", () => {
    const curve = equityCurve([trade(100, 3), trade(-50, 1), trade(25, 2)]);
    expect(curve.map((p) => p.equity)).toEqual([-50, -25, 75]);
  });
});
