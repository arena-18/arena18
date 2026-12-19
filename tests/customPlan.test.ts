import { describe, expect, it } from "vitest";
import { runAccount } from "@/lib/practice/prop/account";
import type { AccountDay } from "@/lib/practice/prop/day";
import { blankCustomPlan, buildCustomPlan, checkCustomPlan, type CustomPlanInput } from "@/lib/practice/prop/customPlan";
import { firmLimits, planGroups, propPlan, setOwnPlans } from "@/lib/practice/prop/firms";

// A plan the trader types in runs through the same engine as the firms' own

const day = (pnl: number, low = Math.min(0, pnl), high = Math.max(0, pnl), turns: Record<string, number> = {}): AccountDay => ({ pnl, r: 0, low, high, trades: 1, lowAt: null, turns });
const days = (...list: (AccountDay | null)[]) => list.map((d, i) => ({ date: `2026-08-${String(i + 3).padStart(2, "0")}`, day: d }));
const mine = (change: Partial<CustomPlanInput> = {}): CustomPlanInput => ({ ...blankCustomPlan("t1"), firm: "Apex", ...change });

describe("a plan the trader types in", () => {
  it("needs a firm's name and sensible numbers before it can run", () => {
    expect(checkCustomPlan(blankCustomPlan("t1"))).toEqual(["Name the firm."]);
    expect(checkCustomPlan(mine())).toEqual([]);
    expect(checkCustomPlan(mine({ maxLoss: 0 }))).toEqual(["The maximum loss must be above $0."]);
    expect(checkCustomPlan(mine({ maxLoss: 60_000 }))).toEqual(["The maximum loss must be smaller than the account."]);
    expect(checkCustomPlan(mine({ consistency: 140 }))).toEqual(["The consistency rule is a percent from 1 to 100."]);
    expect(checkCustomPlan(mine({ maxPayout: 100 }))).toEqual(["The largest payout cannot be under the smallest."]);
  });

  it("passes at its target with the floor trailing the end-of-day balance to its lock", () => {
    const plan = buildCustomPlan(mine());
    const run = runAccount(plan, "evaluation", days(day(1_000), day(1_200), day(900)));
    expect(run.steps.map((s) => s.floor)).toEqual([49_000, 50_000, 50_000]);
    expect(run.steps[2].events).toEqual([{ kind: "passed" }]);
    expect(run.stage).toBe("funded");
  });

  it("fails at its maximum loss, and at a daily limit set to fail", () => {
    const eod = runAccount(buildCustomPlan(mine()), "evaluation", days(day(300, -2_000)));
    expect(eod.steps[0].events).toEqual([{ kind: "failed", rule: "max loss", at: null }]);
    const daily = runAccount(buildCustomPlan(mine({ dailyLoss: 1_000, dailyBreach: "fail" })), "evaluation", days(day(-1_000, -1_000)));
    expect(daily.steps[0].events[0]).toMatchObject({ kind: "failed", rule: "daily loss" });
  });

  it("holds a static floor where it started and holds a pass back for consistency", () => {
    const fixed = runAccount(buildCustomPlan(mine({ trail: "static" })), "evaluation", days(day(1_500), day(500)));
    expect(fixed.steps.map((s) => s.floor)).toEqual([48_000, 48_000]);
    const run = runAccount(buildCustomPlan(mine({ consistency: 50 })), "evaluation", days(day(2_400), day(700), day(1_800)));
    // $3,100 with a $2,400 best day is 77%: not yet; $4,900 is 49%
    expect(run.steps[1].events).toEqual([]);
    expect(run.steps[2].events).toEqual([{ kind: "passed" }]);
  });

  it("pays out after its winning days, above its buffer, within its cap and at its split", () => {
    const plan = buildCustomPlan(mine({ target: null, winningDays: 3, winningDay: 200, buffer: 2_100, maxPayout: 1_500, split: 80 }));
    expect(plan.evaluation).toBeNull();
    const run = runAccount(plan, "funded", days(day(900), day(900), day(900), day(900)));
    // Three winning days by the third morning: $2,700 less the $2,100 buffer is $600
    expect(run.payouts[0]).toMatchObject({ amount: 600, toTrader: 480 });
  });

  it("takes its fees by contract size", () => {
    const run = runAccount(buildCustomPlan(mine({ feeMicro: 1, feeMini: 4 })), "evaluation", days(day(500, 0, 500, { MNQ: 6, ES: 2 })));
    expect(run.steps[0].balance).toBe(50_000 + 500 - 6 - 8);
  });

  it("is found by its id beside the firms' plans, and listed under Your plans", () => {
    const plan = buildCustomPlan(mine());
    setOwnPlans(() => [plan]);
    expect(propPlan(plan.id)).toBe(plan);
    expect(propPlan("topstep-50k-standard")?.firm).toBe("Topstep");
    expect(planGroups().map((g) => g.label)).toEqual(["Topstep", "Lucid", "Tradeify", "Take Profit Trader", "Tradeday", "FundedNext", "Your plans"]);
    expect(firmLimits("Apex")).toEqual({ funded: 5, total: null });
    setOwnPlans(() => []);
    expect(propPlan(plan.id)).toBeNull();
  });
});
