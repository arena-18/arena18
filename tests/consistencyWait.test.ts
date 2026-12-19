import { describe, expect, it } from "vitest";
import { consistencyWait, runAccount } from "@/lib/practice/prop/account";
import type { AccountDay } from "@/lib/practice/prop/day";
import { propPlan, takesLucidAddOn, withLucidAddOn } from "@/lib/practice/prop/firms";
import { hasLucidFlex, planOf, rulesOf } from "@/lib/backtest/run";

const day = (pnl: number): AccountDay => ({ pnl, r: 0, low: Math.min(0, pnl), high: Math.max(0, pnl), trades: 1, lowAt: null, turns: {} });
const days = (...list: AccountDay[]) => list.map((d, i) => ({ date: `2025-11-${String(i + 1).padStart(2, "0")}`, day: d }));
const LUCID = propPlan("lucid-50k-flex")!;

// A LucidFlex evaluation's days as in a backtest that reached $55,208 without passing: a $2,511 day early on
const TRADED = [-405, 2_511, 1_368.25, -310.5, 1_105, -360.5, -384, -405, -374, -400.5, -390, -396, 1_725.5, 1_184, 1_160, -420];

describe("an evaluation waiting on consistency", () => {
  it("names the balance a 40% rule puts the pass at, past the target", () => {
    const run = runAccount(LUCID, "evaluation", days(...TRADED.map(day)));
    expect(run.stage).toBe("evaluation");
    expect(run.balance).toBeCloseTo(55_208.25, 2);
    const wait = consistencyWait(LUCID, run)!;
    expect(wait).toMatchObject({ bestDay: 2_511, limit: 0.4, atTarget: true });
    // $2,511 is 40% of $6,277.50
    expect(wait.passAt).toBeCloseTo(56_277.5, 2);
    expect(wait.share).toBeCloseTo(2_511 / 5_208.25, 3);
  });

  it("says nothing where the rule asks no more than the target, or once passed", () => {
    expect(consistencyWait(LUCID, runAccount(LUCID, "evaluation", days(day(800), day(900))))).toBeNull();
    const passed = runAccount(LUCID, "evaluation", days(day(1_000), day(1_000), day(1_100)));
    expect(passed.stage).toBe("funded");
    expect(consistencyWait(LUCID, passed)).toBeNull();
  });

  it("is read before the target too, as the pass sits above it", () => {
    const wait = consistencyWait(LUCID, runAccount(LUCID, "evaluation", days(day(1_600), day(200))))!;
    expect(wait).toMatchObject({ bestDay: 1_600, atTarget: false, passAt: 54_000 });
  });
});

describe("Lucid's 50% consistency add-on", () => {
  it("passes the same days at 50% where 40% held them", () => {
    const addOn = withLucidAddOn(LUCID, true);
    expect(addOn.evaluation?.consistency).toBe(0.5);
    const run = runAccount(addOn, "evaluation", days(...TRADED.map(day)));
    // At 50% the $2,511 day is within the profit by the 17th day ($5,628.25: 44.6%)
    expect(run.stage).toBe("funded");
    expect(run.steps[run.passedOn!].balance).toBeCloseTo(55_628.25, 2);
  });

  it("changes LucidFlex plans only, and only when on", () => {
    expect(withLucidAddOn(LUCID, false)).toBe(LUCID);
    const topstep = propPlan("topstep-50k-standard")!;
    expect(withLucidAddOn(topstep, true)).toBe(topstep);
    expect(takesLucidAddOn(propPlan("lucid-50k-flex-dll")!)).toBe(true);
    expect(takesLucidAddOn(propPlan("lucid-50k-pro")!)).toBe(false);
  });

  it("is a backtest run's choice, read by every account of it", () => {
    const run = { planId: "topstep-50k-standard", legs: [{ planId: "topstep-50k-standard", start: "evaluation" as const }, { planId: "lucid-50k-flex", start: "evaluation" as const }] };
    expect(hasLucidFlex(run)).toBe(true);
    expect(hasLucidFlex({ planId: "topstep-50k-standard" })).toBe(false);
    expect(rulesOf({ lucidAddOn: true })("lucid-50k-flex")?.evaluation?.consistency).toBe(0.5);
    expect(rulesOf({})("lucid-50k-flex")?.evaluation?.consistency).toBe(0.4);
    expect(planOf({ planId: "lucid-50k-flex", lucidAddOn: true }).evaluation?.consistency).toBe(0.5);
  });
});
