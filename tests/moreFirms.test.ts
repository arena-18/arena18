import { describe, expect, it } from "vitest";
import { runAccount } from "@/lib/practice/prop/account";
import type { AccountDay } from "@/lib/practice/prop/day";
import { firmLimits, FIRMS, PROP_PLANS, propPlan } from "@/lib/practice/prop/firms";

// Take Profit Trader and Tradeday, as read from their own pages on 10 Dec 2026 (tpt.ts, tradeday.ts)

const day = (pnl: number, low = Math.min(0, pnl), high = Math.max(0, pnl)): AccountDay => ({ pnl, r: 0, low, high, trades: 1, lowAt: null, turns: {} });
const days = (...list: (AccountDay | null)[]) => list.map((d, i) => ({ date: `2026-08-${String(i + 3).padStart(2, "0")}`, day: d }));
const plan = (id: string) => {
  const found = propPlan(id);
  if (!found) throw new Error(id);
  return found;
};

describe("the firms added on 10 Dec 2026", () => {
  it("are offered with the first three, every plan under a firm in the list", () => {
    expect(FIRMS).toEqual(["Topstep", "Lucid", "Tradeify", "Take Profit Trader", "Tradeday", "FundedNext"]);
    expect(PROP_PLANS.every((p) => (FIRMS as readonly string[]).includes(p.firm))).toBe(true);
    expect(new Set(PROP_PLANS.map((p) => p.id)).size).toBe(PROP_PLANS.length);
    expect(firmLimits("Tradeday")).toEqual({ funded: 5, total: 10 });
    expect(firmLimits("Take Profit Trader")).toEqual({ funded: 5, total: null });
  });
});

describe("a Take Profit Trader 50K", () => {
  it("passes a Test at $3,000 after 3 days with the best day at most half the profit", () => {
    const run = runAccount(plan("tpt-50k-classic"), "evaluation", days(day(1_400), day(1_000), day(700)));
    expect(run.steps[2].events).toEqual([{ kind: "passed" }]);
    // Two days are not enough, whatever they made
    const quick = runAccount(plan("tpt-50k-classic"), "evaluation", days(day(1_500), day(1_500)));
    expect(quick.steps[1].events).toEqual([]);
  });

  it("on the EOD plan, a day at its $1,000 limit fails the account under the start and only stops the day above it", () => {
    const eod = plan("tpt-50k-eod");
    const hard = runAccount(eod, "evaluation", days(day(400), day(-1_000, -1_000)));
    expect(hard.steps[1].events[0]).toMatchObject({ kind: "failed", rule: "daily loss" });
    const soft = runAccount(eod, "evaluation", days(day(1_200), day(-1_000, -1_000)));
    expect(soft.steps[1].events[0]).toMatchObject({ kind: "stopped" });
    expect(soft.steps[1].balance).toBeCloseTo(50_200, 0);
  });

  it("pays a PRO account only its profit above the $2,000 buffer, at 80%, and nothing as small as the wallet's fee", () => {
    const pro = plan("tpt-50k-eod");
    const small = runAccount(pro, "funded", days(day(900), day(900), day(400)));
    // $2,200: $200 above the buffer, under the $250 this app waits for
    expect(small.payouts).toEqual([]);
    const run = runAccount(pro, "funded", days(day(900), day(900), day(900)));
    expect(run.payouts[0]).toMatchObject({ amount: 700, toTrader: 560 });
  });
});

describe("a FundedNext Futures 50K", () => {
  it("passes Rapid Pro at $3,000 with its floor trailing the day's close to $50,100", () => {
    const run = runAccount(plan("fundednext-50k-rapid-pro"), "evaluation", days(day(1_500), day(900), day(700)));
    expect(run.steps.map((s) => s.floor)).toEqual([49_500, 50_100, 50_100]);
    expect(run.steps[2].events).toEqual([{ kind: "passed" }]);
  });

  it("fails Flex at its $1,500 maximum loss, and only stops a Rapid Daily day at $1,000", () => {
    const flex = runAccount(plan("fundednext-50k-flex"), "evaluation", days(day(-1_500, -1_500)));
    expect(flex.steps[0].events[0]).toMatchObject({ kind: "failed", rule: "max loss" });
    const daily = runAccount(plan("fundednext-50k-rapid-daily"), "evaluation", days(day(-1_000, -1_200)));
    expect(daily.steps[0].events[0]).toMatchObject({ kind: "stopped" });
    expect(daily.steps[0].balance).toBe(49_000);
  });

  it("pays Rapid Daily its profit above the $52,100 buffer, up to $1,000, at 90%", () => {
    const run = runAccount(plan("fundednext-50k-rapid-daily"), "funded", days(day(900), day(900), day(900)));
    expect(run.payouts[0]).toMatchObject({ amount: 600, toTrader: 540 });
  });
});

describe("a Tradeday 50K", () => {
  it("passes Quick Pay only after 5 days with no day over 30% of the profit", () => {
    const quick = plan("tradeday-50k-quickpay-eod");
    const lumpy = runAccount(quick, "evaluation", days(day(1_500), day(500), day(500), day(300), day(300)));
    // $3,100 with a $1,500 best day is 48%
    expect(lumpy.steps[4].events).toEqual([]);
    const even = runAccount(quick, "evaluation", days(day(700), day(700), day(700), day(500), day(500)));
    expect(even.steps[4].events).toEqual([{ kind: "passed" }]);
    expect(even.steps[3].events).toEqual([]);
  });

  it("pays Quick Pay from the first winning day at 50/50, and Fast Pass half the profit up to $1,500 after 5 winning days", () => {
    const quick = runAccount(plan("tradeday-50k-quickpay-eod"), "funded", days(day(600)));
    expect(quick.payouts[0]).toMatchObject({ amount: 600, toTrader: 300 });
    const fast = runAccount(plan("tradeday-50k-fastpass"), "funded", days(day(800), day(800), day(800), day(800), day(800)));
    expect(fast.payouts[0]).toMatchObject({ amount: 1_500, toTrader: 1_200 });
    // Its contracts start at 2 and grow with the profit
    expect(runAccount(plan("tradeday-50k-fastpass"), "funded", days(day(100))).lots).toBe(2);
  });
});
