import { describe, expect, it } from "vitest";
import { anyAffiliate, FIRM_LINKS, firmHref, firmsFor } from "@/lib/affiliate/firmLinks";
import { milestoneOf } from "@/lib/backtest/milestone";
import { standing, type BacktestMorning, type BacktestRun } from "@/lib/backtest/run";
import type { AccountDay } from "@/lib/practice/prop/day";

const day = (pnl: number, low = Math.min(0, pnl), trades = 1): AccountDay => ({ pnl, r: pnl / 200, low, high: Math.max(0, pnl), trades, turns: {}, lowAt: null });
const morning = (date: string, d: AccountDay | null): BacktestMorning => ({ date, orders: [], day: d });
const run = (mornings: BacktestMorning[]): BacktestRun => ({
  id: "r",
  symbol: "MNQ",
  planId: "topstep-50k-standard",
  start: "evaluation",
  risk: 200,
  createdAt: 0,
  startDate: "2026-09-01",
  mornings,
  current: null,
});

describe("what a backtest morning did to the account", () => {
  it("says when the evaluation passed, how, and how close it came to failing", () => {
    // Topstep's 50K Combine: $3,000 to pass, the best day at most 55% of it, a $2,000 drawdown
    const r = run([
      morning("2026-09-01", day(-600)),
      morning("2026-09-02", day(1_700, -100, 2)),
      morning("2026-09-03", day(1_700)),
      morning("2026-09-04", day(300)),
    ]);
    const report = standing(r);
    expect(milestoneOf(r, report, 0)).toBeNull();
    // $2,800 after three mornings is short of the target; the fourth takes it to $3,100, the best day 55% of it
    expect(milestoneOf(r, report, 2)).toBeNull();
    const passed = milestoneOf(r, report, 3);
    expect(passed).toMatchObject({ kind: "passed", morning: 3, daysTraded: 4, trades: 5, worstDay: -600 });
    // At its lowest, $1,400 above the floor: 7 losses of $200
    expect(passed?.kind === "passed" && passed.closestLosses).toBe(7);
  });

  it("says when and why an account failed, counting only the attempt that failed", () => {
    const r = run([morning("2026-09-01", day(-2_100)), morning("2026-09-02", day(300)), morning("2026-09-03", day(-2_200))]);
    const report = standing(r);
    expect(milestoneOf(r, report, 0)).toMatchObject({ kind: "failed", rule: "max loss", attempt: 1, mornings: 1 });
    expect(milestoneOf(r, report, 2)).toMatchObject({ kind: "failed", rule: "max loss", attempt: 2, mornings: 2 });
  });
});

describe("the firms' links", () => {
  it("puts the run's own firm first and links to its site until an affiliate is set", () => {
    expect(firmsFor("Tradeify").map((l) => l.firm)).toEqual(["Tradeify", "Topstep", "Lucid", "Take Profit Trader", "Tradeday", "FundedNext"]);
    const topstep = FIRM_LINKS.find((l) => l.firm === "Topstep")!;
    expect(firmHref(topstep)).toBe("https://www.topstep.com");
    expect(firmHref({ ...topstep, affiliate: { url: "https://www.topstep.com/?ref=x" } })).toBe("https://www.topstep.com/?ref=x");
  });

  it("claims a commission only where an affiliate is set", () => {
    expect(anyAffiliate(FIRM_LINKS)).toBe(false);
    expect(anyAffiliate([{ firm: "Topstep", url: "https://www.topstep.com", affiliate: { code: "CODE" } }])).toBe(true);
  });
});
