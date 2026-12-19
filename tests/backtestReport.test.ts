import { describe, expect, it } from "vitest";
import { boughtAfter, boughtByLeg, outlook, runAccounts, runBusiness, runTrades, tradeCuts, tradeStats } from "@/lib/backtest/report";
import { growthOf, policyOf, riskNow, standing, type BacktestMorning, type BacktestRun, type BacktestTradeResult } from "@/lib/backtest/run";
import type { AccountDay } from "@/lib/practice/prop/day";

const day = (pnl: number): AccountDay => ({ pnl, r: pnl / 200, low: Math.min(0, pnl), high: Math.max(0, pnl), trades: 1, turns: {}, lowAt: null });

/** Weekday trade dates from 1 Sep 2026 */
function dates(n: number): string[] {
  const out: string[] = [];
  let t = Date.parse("2026-09-01T12:00:00Z");
  while (out.length < n) {
    const d = new Date(t).getUTCDay();
    if (d >= 1 && d <= 5) out.push(new Date(t).toISOString().slice(0, 10));
    t += 86_400_000;
  }
  return out;
}

/** A winning run: three of every four days up $300, the fourth down $200 */
const mornings = (n: number): BacktestMorning[] => dates(n).map((date, i) => ({ date, orders: [], day: day(i % 4 === 3 ? -200 : 300) }));

const run = (change: Partial<BacktestRun> = {}): BacktestRun => ({
  id: "r1",
  symbol: "MNQ",
  planId: "topstep-50k-standard",
  start: "evaluation",
  risk: 200,
  createdAt: 0,
  startDate: "2026-09-01",
  mornings: mornings(80),
  current: null,
  ...change,
});

describe("a backtest run's risk by stage", () => {
  it("sizes an evaluation at its own risk and a funded account at the run's", () => {
    const r = run({ evalRisk: 400 });
    expect(riskNow(r, "evaluation")).toBe(400);
    expect(riskNow(r, "funded")).toBe(200);
    expect(riskNow(run(), "evaluation")).toBe(200);
    expect(policyOf(r)?.stageRisk).toEqual({ evaluation: 400, funded: 200 });
    expect(policyOf(run())).toBeNull();
  });

  it("grows: each payout buys another evaluation, which counts its days at its own stage's risk", () => {
    const r = run({ evalRisk: 400, growth: { evalCost: 90 } });
    const accounts = runAccounts(r);
    expect(standing(r).payouts.length).toBeGreaterThan(0);
    expect(accounts.length).toBeGreaterThan(1);
    expect(accounts.map((a) => a.name).slice(0, 2)).toEqual(["Account 1", "Account 2"]);
    const { business } = runBusiness(r);
    expect(business.spent).toBe(90 * (accounts.length - 1 + business.evalFails + business.fundedTrips) + 90);
    expect(business.paid).toBeGreaterThan(0);
    // Without growth the run is one account
    expect(runAccounts(run()).length).toBe(1);
  });

  it("buys a new evaluation the morning after a pass, unless that was turned off", () => {
    const r = run({ evalRisk: 400, growth: { evalCost: 90 } });
    expect(growthOf(r)).toEqual({ evalCost: 90, onPass: true });
    expect(growthOf(run())).toBeNull();
    const passed = standing(r).steps.find((s) => s.events.some((e) => e.kind === "passed"))!;
    // The pass's own evaluation: bought after that morning, trading from the next
    const bought = boughtAfter(r, passed.day);
    expect(bought).toHaveLength(1);
    expect(bought[0]).toMatchObject({ start: "evaluation", startDay: passed.day + 1, name: "Account 2" });
    expect(bought[0].spend[0]).toEqual({ day: passed.day + 1, amount: 90 });
    // Turned off, only payouts buy: nothing after the pass, and fewer accounts in all
    const off = run({ evalRisk: 400, growth: { evalCost: 90, onPass: false } });
    expect(growthOf(off)?.onPass).toBe(false);
    expect(boughtAfter(off, passed.day)).toHaveLength(0);
    // Two mornings on from the pass (before any payout): two accounts with it on, one with it off
    const soon = mornings(passed.day + 3);
    expect(runAccounts({ ...r, mornings: soon })).toHaveLength(2);
    expect(runAccounts({ ...off, mornings: soon })).toHaveLength(1);
    expect(boughtAfter(run(), passed.day)).toEqual([]);
  });

  it("counts a leg's bought accounts, and those funded by now", () => {
    const r = run({ evalRisk: 400, growth: { evalCost: 90 } });
    const leg = boughtByLeg(r).get(1)!;
    expect(leg.bought).toBe(runAccounts(r).length - 1);
    expect(leg.funded).toBe(runAccounts(r).filter((a) => a.startDay > 0 && a.run.stage === "funded").length);
    expect(boughtByLeg(run()).size).toBe(0);
  });
});

describe("a backtest run's trades", () => {
  const result = (id: string, r: number, contracts: number, partOf?: string): BacktestTradeResult => ({
    id,
    side: "long",
    contracts,
    fillTime: Date.parse("2026-09-01T14:00:00Z") / 1000,
    exitTime: Date.parse("2026-09-01T14:30:00Z") / 1000,
    fill: 100,
    exit: 100 + r * 10,
    pnl: r * 10 * 2 * contracts,
    r,
    reason: "target",
    ...(partOf ? { partOf } : {}),
  });

  it("joins a trade's parts into one, weighed by their contracts", () => {
    const m: BacktestMorning = { date: "2026-09-01", orders: [], day: null, results: [result("a", 1.5, 2), result("a~1", 1, 2, "a"), result("b", -1, 4)] };
    const trades = runTrades(run({ mornings: [m] }));
    expect(trades.map((t) => [t.id, t.r, t.contracts])).toEqual([
      ["a", 1.25, 4],
      ["b", -1, 4],
    ]);
    const stats = tradeStats(trades);
    expect(stats.winRate).toBe(0.5);
    expect(stats.totalR).toBe(0.25);
    expect(stats.profitFactor).toBe(1.25);
    expect(stats.worstDrop).toBe(-1);
    expect(tradeCuts(trades).time.map((c) => c.name)).toEqual(["10:00"]);
  });
});

describe("six months ahead", () => {
  it("pays less, and trips more, as the edge is taken away", () => {
    const r = run({ cushion: 8 });
    const full = outlook(r, 0, 300)!;
    const half = outlook(r, 0.5, 300)!;
    const none = outlook(r, 1, 300)!;
    expect(full.bands).toHaveLength(127);
    expect(full.paidMid).toBeGreaterThan(half.paidMid);
    expect(half.paidMid).toBeGreaterThanOrEqual(none.paidMid);
    expect(none.tripped).toBeGreaterThanOrEqual(full.tripped);
    // The same draws every time
    expect(outlook(r, 0, 300)!.paidMid).toBe(full.paidMid);
    expect(outlook(run({ mornings: mornings(5) }), 0)).toBeNull();
  });
});
