import { describe, expect, it } from "vitest";
import { copyFirms, daysOf, isCopyRun, isRiskSync, legKey, placementOf, RUN_ACCOUNT, runCopies, runLegs, runOrder, standings, tradeResults, type BacktestRun, type OrderAccount } from "@/lib/backtest/run";
import { legStats, runAccounts } from "@/lib/backtest/report";
import { HALVES, THIRDS } from "@/lib/risksync/sizing";
import type { Bar } from "@/lib/market/types";
import { et } from "./helpers";

// A Risk-Sync backtest (5 Dec 2026): one prop account a leg, each trade one idea across them

const T = et(14, 9, 30);
const minutes = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));

const run = (change: Partial<BacktestRun> = {}): BacktestRun => ({
  id: "r1",
  symbol: "MNQ",
  planId: "topstep-50k-standard",
  start: "evaluation",
  risk: 300,
  createdAt: 0,
  startDate: "2026-09-02",
  mornings: [],
  current: null,
  legs: [
    { planId: "topstep-50k-standard", start: "evaluation" },
    { planId: "topstep-50k-standard", start: "funded" },
    { planId: "topstep-50k-standard", start: "evaluation" },
  ],
  ...change,
});

// MNQ long at market from 100, the stop 70 and target 115: legs 2 and 3 rest at 90 and 80 (thirds), each account $300
const accounts: OrderAccount[] = [
  { slot: 1, account: legKey(1), name: "L1", contracts: 5, risk: 300, max: null },
  { slot: 2, account: legKey(2), name: "L2", contracts: 7, risk: 300, max: null },
  { slot: 3, account: legKey(3), name: "L3", contracts: 10, risk: 300, max: 10 },
];
const idea = runOrder({
  id: "o1",
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  price: 100,
  stop: 70,
  target: 115,
  targetR: null,
  at: T + 60,
  contracts: 5,
  risk: 300,
  planName: "L1",
  accounts,
  placement: THIRDS,
});

// In at 100, down through 90 (leg 2 in) but not 80, then up through the target
const bars = minutes([
  [100, 100, 100, 100],
  [100, 101, 99, 100],
  [100, 100, 89, 92],
  [92, 116, 92, 115],
]);

describe("a Risk-Sync backtest", () => {
  it("names leg 1's account as a run of one account does", () => {
    expect(legKey(1)).toBe(RUN_ACCOUNT);
    expect(runLegs(run()).map((l) => [l.slot, l.key, l.start])).toEqual([
      [1, "sim", "evaluation"],
      [2, "sim2", "funded"],
      [3, "sim3", "evaluation"],
    ]);
    expect(runLegs(run({ legs: undefined })).map((l) => l.key)).toEqual(["sim"]);
    expect(placementOf(run())).toEqual(THIRDS);
    expect(placementOf(run({ legs: run().legs!.slice(0, 2) }))).toEqual(HALVES);
  });

  it("places one idea on every leg's account, each with its own risk and limit", () => {
    expect(idea.riskSync?.accounts.map((a) => [a.slot, a.account, a.contracts])).toEqual([
      [1, "sim", 5],
      [2, "sim2", 7],
      [3, "sim3", 10],
    ]);
    expect(idea.riskSync?.limits.accounts?.sim3).toEqual({ risk: 300, maxContracts: 10 });
    expect(idea.placement).toEqual(THIRDS);
  });

  it("counts each leg into its own account's day, legs that never filled into none", () => {
    const days = daysOf([idea], bars, T + 240, T + 3600, "MNQ");
    // Leg 1: 5 MNQ from 100 to 115, 60 ticks at $0.50 each; leg 2: 7 sized again at its fill (90 to the stop 70: $40 a
    // contract, 7 for $300) from 90 to 115
    expect(days.sim?.pnl).toBe(150);
    expect(days.sim2?.pnl).toBe(350);
    expect(days.sim3).toBeUndefined();
  });

  it("keeps each leg's part of the trade for the results", () => {
    const [result] = tradeResults([idea], bars, T + 3600, "MNQ");
    expect(result).toMatchObject({ contracts: 5, fill: 100, exit: 115, pnl: 150 });
    // Each with when it filled and went out and the stop it went in on, for a share card of one leg (15 Dec 2026)
    expect(result.legs).toEqual([
      { slot: 1, contracts: 5, fill: 100, exit: 115, pnl: 150, r: 0.5, fillTime: T + 60, exitTime: T + 180, stop: 70 },
      { slot: 2, contracts: 7, fill: 90, exit: 115, pnl: 350, r: 1.167, fillTime: T + 120, exitTime: T + 180, stop: 70 },
    ]);
  });

  it("runs each leg's account through its firm's rules and reports them by leg", () => {
    const days = daysOf([idea], bars, T + 3600, T + 3600, "MNQ");
    const [result] = tradeResults([idea], bars, T + 3600, "MNQ");
    const played = run({ mornings: [{ date: "2026-09-02", orders: [idea], day: days.sim ?? null, days, results: [result] }] });
    const all = standings(played);
    expect(all.map((a) => [a.slot, a.report.stage])).toEqual([
      [1, "evaluation"],
      [2, "funded"],
      [3, "evaluation"],
    ]);
    expect(all[0].report.steps[0].pnl).toBeLessThan(150);
    expect(all[1].report.steps[0].pnl).toBeGreaterThan(300);
    expect(all[2].report.steps[0].traded).toBe(false);
    expect(runAccounts(played).map((a) => a.name)).toEqual(["L1 · Topstep", "L2 · Topstep", "L3 · Topstep"]);
    expect(legStats(played).map((l) => [l.slot, l.fills, l.ideas, l.pnl])).toEqual([
      [1, 1, 1, 150],
      [2, 1, 1, 350],
      [3, 0, 1, 0],
    ]);
  });

  it("trades a leg's copy accounts as the leg, each at its own stage's risk by its own firm's rules (14 Dec 2026)", () => {
    const days = daysOf([idea], bars, T + 3600, T + 3600, "MNQ");
    const [result] = tradeResults([idea], bars, T + 3600, "MNQ");
    const mornings = [{ date: "2026-09-02", orders: [idea], day: days.sim ?? null, days, results: [result] }];
    // Leg 1 funded at Topstep with a Lucid evaluation copying it; evaluations risk half what funded accounts do
    const copied = run({
      legs: [
        { planId: "topstep-50k-standard", start: "funded", copies: [{ planId: "lucid-50k-flex", start: "evaluation" }] },
        { planId: "topstep-50k-standard", start: "funded" },
      ],
      evalRisk: 150,
      mornings,
    });
    expect(runCopies(copied)).toEqual([{ slot: 1, key: `${legKey(1)}~c1`, planId: "lucid-50k-flex", start: "evaluation", copyOf: legKey(1) }]);
    const all = runAccounts(copied);
    expect(all.map((a) => [a.name, a.slot, a.run.stage])).toEqual([
      ["L1 · Topstep", 1, "funded"],
      ["L1 · Lucid #2", 1, "evaluation"],
      ["L2 · Topstep", 2, "funded"],
    ]);
    const lead = all[0].run.steps[0];
    const copy = all[1].run.steps[0];
    expect(copy.traded).toBe(true);
    // The same trade at half the risk, before each firm's own fees
    expect(copy.pnl).toBeGreaterThan(0);
    expect(copy.pnl).toBeLessThan(lead.pnl);
    expect(copy.pnl).toBeGreaterThan(lead.pnl * 0.4);
    // The leg is counted once in its own figures
    expect(legStats(copied).map((l) => [l.slot, l.fills])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    // A run with no copies has none
    expect(runCopies(run())).toEqual([]);
  });

  it("copies one account's trades to others with no Risk-Sync: one leg and its copies (15 Dec 2026)", () => {
    // The trade as a run of one account takes it: no legs to the order
    const plain = runOrder({ id: "o1", symbol: "MNQ", side: "long", entry: { kind: "market" }, price: 100, stop: 70, target: 115, targetR: null, at: T + 60, contracts: 5, risk: 300, planName: "Topstep" });
    const days = daysOf([plain], bars, T + 3600, T + 3600, "MNQ");
    const [result] = tradeResults([plain], bars, T + 3600, "MNQ");
    const copied = run({
      legs: [{ planId: "topstep-50k-standard", start: "funded", copies: [{ planId: "lucid-50k-flex", start: "funded" }, { planId: "lucid-50k-flex", start: "evaluation" }] }],
      planId: "topstep-50k-standard",
      start: "funded",
      evalRisk: 150,
      mornings: [{ date: "2026-09-02", orders: [plain], day: days.sim ?? null, results: [result] }],
    });
    expect(isRiskSync(copied)).toBe(false);
    expect(isCopyRun(copied)).toBe(true);
    expect(copyFirms(copied)).toBe("Topstep, Lucid ×2");
    expect(runLegs(copied).map((l) => [l.slot, l.key, l.planId])).toEqual([[1, legKey(1), "topstep-50k-standard"]]);
    expect(runCopies(copied).map((c) => [c.key, c.copyOf])).toEqual([
      [`${legKey(1)}~c1`, legKey(1)],
      [`${legKey(1)}~c2`, legKey(1)],
    ]);
    const all = runAccounts(copied);
    // Named by firm, no leg; each took the trade, the evaluation at its own (smaller) risk
    expect(all.map((a) => [a.name, a.run.stage])).toEqual([
      ["Topstep", "funded"],
      ["Lucid", "funded"],
      ["Lucid #2", "evaluation"],
    ]);
    expect(all.every((a) => a.run.steps[0].traded)).toBe(true);
    expect(all[2].run.steps[0].pnl).toBeLessThan(all[1].run.steps[0].pnl);
    expect(legStats(copied)).toEqual([]);
  });

  it("leaves a run of one account as it was", () => {
    expect(legStats(run({ legs: undefined }))).toEqual([]);
    const single = runOrder({ id: "o2", symbol: "MNQ", side: "long", entry: { kind: "market" }, price: 100, stop: 90, target: 110, targetR: null, at: T + 60, contracts: 3, risk: 200, planName: "Topstep" });
    expect(single.riskSync?.accounts).toEqual([{ slot: 1, account: "sim", name: "Topstep", role: "primary", contracts: 3 }]);
    expect(single.riskSync?.limits).toEqual({});
  });
});
