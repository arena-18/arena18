import { describe, expect, it } from "vitest";
import { bestShare, cushionPolicy, payoutNow, RECOMMENDED_CUSHION, runAccount, runPolicy } from "@/lib/practice/prop/account";
import type { AccountDay } from "@/lib/practice/prop/day";
import { propPlan } from "@/lib/practice/prop/firms";
import { commissionOf, lotsAt } from "@/lib/practice/prop/rules";
import { groupReport, reportRun } from "@/lib/practice/prop/report";

// Prop accounts through practice mornings by their firm's rules (Topstep and
// Tradeify as read from their help pages on 1 Oct 2026)

const day = (pnl: number, low = Math.min(0, pnl), high = Math.max(0, pnl), turns: Record<string, number> = {}): AccountDay => ({ pnl, r: 0, low, high, trades: 1, lowAt: null, turns });
const days = (...list: (AccountDay | null)[]) => list.map((d, i) => ({ date: `2026-08-${String(i + 3).padStart(2, "0")}`, day: d }));
const TOPSTEP = propPlan("topstep-50k-standard")!;
const TOPSTEP_DLL = propPlan("topstep-50k-standard-dll")!;

describe("a Topstep 50K Combine", () => {
  it("trails its floor by end-of-day balance, locks it at the start, and passes at the target within 55% consistency", () => {
    const run = runAccount(TOPSTEP, "evaluation", days(day(1_000), day(1_200), day(900)));
    expect(run.steps.map((s) => s.floor)).toEqual([49_000, 50_000, 50_000]);
    expect(run.steps[2].events).toEqual([{ kind: "passed" }]);
    // The next morning starts the Express Funded account at $0
    expect([run.stage, run.balance, run.floor, run.lots]).toEqual(["funded", 0, -2_000, 2]);
  });

  it("moves the target up when the best day is over 55% of the profit", () => {
    const run = runAccount(TOPSTEP, "evaluation", days(day(2_000), day(500), day(600), day(600)));
    // $3,100 with a $2,000 best day is 64.5%: not yet; $3,700 is 54%
    expect(run.steps[2].events).toEqual([]);
    expect(run.steps[3].events).toEqual([{ kind: "passed" }]);
    expect(bestShare([2_000, 500, 600, 600])).toBeCloseTo(2_000 / 3_700);
  });

  it("fails when the day's equity touches the floor, even if it came back, and starts a new Combine", () => {
    const run = runAccount(TOPSTEP, "evaluation", days(day(300, -2_000), day(500)));
    expect(run.steps[0].events).toEqual([{ kind: "failed", rule: "max loss", at: null }]);
    expect(run.steps[0].balance).toBe(48_000);
    expect([run.steps[1].attempt, run.steps[1].balance, run.failures]).toEqual([2, 50_500, 1]);
  });

  it("with the daily loss limit, stops the day at -$1,000 without failing", () => {
    const run = runAccount(TOPSTEP_DLL, "evaluation", days(day(-400, -1_100)));
    expect(run.steps[0]).toMatchObject({ pnl: -1_000, balance: 49_000, events: [{ kind: "stopped", at: null }] });
    expect(run.stage).toBe("evaluation");
  });

  it("counts Topstep's commissions on every round turn", () => {
    expect(commissionOf(TOPSTEP, { MNQ: 10, ES: 2 })).toBeCloseTo(10 * 1.22 + 2 * 3.78);
    const run = runAccount(TOPSTEP, "evaluation", days(day(500, 0, 500, { MNQ: 10 })));
    expect(run.steps[0].pnl).toBeCloseTo(500 - 12.2);
  });
});

describe("a Topstep Express Funded account", () => {
  it("pays half the balance after 5 winning days of $150, then sets the floor at $0", () => {
    const run = runAccount(TOPSTEP, "funded", days(day(300), day(300), day(100), day(300), day(300), day(300)));
    // The third day made under $150: the fifth winning day is the sixth morning
    expect(run.payouts).toEqual([{ day: 5, date: "2026-08-08", amount: 800, toTrader: 720 }]);
    expect([run.balance, run.floor]).toEqual([800, 0]);
  });

  it("scales its lots with the balance", () => {
    const xfa = TOPSTEP.funded;
    expect([lotsAt(xfa, 0), lotsAt(xfa, 1_499), lotsAt(xfa, 1_500), lotsAt(xfa, 2_000)]).toEqual([2, 2, 3, 5]);
  });

  it("asks for profit since the last payout before the next", () => {
    const state = { stage: "funded" as const, profit: 1_000, daysTraded: 5, winningDays: 5, dayPnls: [200, 200, 200, 200, 200], cycleStart: 1_000, payoutsTaken: 1 };
    expect(payoutNow(TOPSTEP, state)).toBeNull();
    expect(payoutNow(TOPSTEP, { ...state, profit: 1_100 })).toBe(550);
  });
});

describe("Tradeify", () => {
  const growth = propPlan("tradeify-50k-growth")!;
  const lightning = propPlan("tradeify-50k-lightning")!;

  it("raises a Growth funded account's daily loss limit to $2,000 the day after it reaches $53,000", () => {
    const run = runAccount(growth, "funded", days(day(3_000), day(-500, -1_600)));
    // $1,600 down is past $1,250 but not $2,000: the day stands
    expect(run.steps[1].events).toEqual([]);
    expect(run.steps[1].pnl).toBe(-500);
    const early = runAccount(growth, "funded", days(day(1_000), day(-500, -1_600)));
    expect(early.steps[1]).toMatchObject({ pnl: -1_250, events: [{ kind: "stopped", at: null }] });
  });

  it("locks a funded floor at $50,100 once the balance reaches $52,100", () => {
    const run = runAccount(growth, "funded", days(day(2_100), day(1_000)));
    expect(run.steps.map((s) => s.floor)).toEqual([50_100, 50_100]);
  });

  it("pays Lightning's first payout from $3,000 at 20% consistency, the next after $2,000 more", () => {
    const run = runAccount(lightning, "funded", days(day(550), day(550), day(550), day(550), day(550), day(500), day(600), day(500), day(450), day(450), day(400)));
    // $3,250 after six days, best $550 = 17%: $2,000 paid. Then $2,000 new by the tenth morning, but its best
    // day ($600) is 30% of it, over the second payout's 25%; $400 more makes it 25%
    expect(run.payouts.map((p) => [p.day, p.amount])).toEqual([
      [5, 2_000],
      [10, 2_000],
    ]);
    expect(run.balance).toBe(51_650);
  });
});

describe("Lucid", () => {
  const pro = propPlan("lucid-50k-pro-dll")!;
  const flex = propPlan("lucid-50k-flex")!;

  it("grows LucidPro's daily limit to 60% of the best close once a close passes $52,100 (LucidScale)", () => {
    const run = runAccount(pro, "funded", days(day(2_000), day(2_000), day(-1_000, -2_000)));
    // Best close $4,000: the limit is $2,400, so a $2,000 dip stands
    expect(run.steps[2]).toMatchObject({ pnl: -1_000, events: [] });
    const early = runAccount(pro, "funded", days(day(2_000), day(-500, -1_300)));
    expect(early.steps[1]).toMatchObject({ pnl: -1_200, events: [{ kind: "stopped", at: null }] });
  });

  it("pays LucidPro above its $52,100 buffer once the cycle has $500, the best day at most 40%", () => {
    const run = runAccount(pro, "funded", days(day(1_000), day(1_000), day(700)));
    // $2,700: $600 above the buffer, best day 37%
    expect(run.payouts.map((p) => [p.day, p.amount])).toEqual([[2, 600]]);
    expect([run.balance, run.floor]).toEqual([52_100, 50_100]);
  });

  it("scales a LucidFlex funded account by profit and pays 50% after five $150 days", () => {
    expect([lotsAt(flex.funded, 999), lotsAt(flex.funded, 1_000), lotsAt(flex.funded, 2_000)]).toEqual([2, 3, 4]);
    const run = runAccount(flex, "funded", days(day(200), day(200), day(200), day(200), day(200)));
    expect(run.payouts.map((p) => p.amount)).toEqual([500]);
    expect(run.floor).toBe(50_100);
  });
});

describe("a payout cushion", () => {
  it("takes the most that leaves the cushion above the floor as it will be after the payout, and waits under the firm's least", () => {
    // $1,600 by the sixth morning: the most is half ($800); the floor goes to its $0 lock with the payout
    const six = days(day(300), day(300), day(100), day(300), day(300), day(300));
    expect(runAccount(TOPSTEP, "funded", six, { cushion: 1_000 }).payouts.map((p) => p.amount)).toEqual([600]);
    // $1,500 leaves $100, under Topstep's least ($125): it waits, and takes $400 the morning after another $300
    const waits = runAccount(TOPSTEP, "funded", [...six, ...days(day(300)).map((d) => ({ ...d, date: "2026-08-09" }))], { cushion: 1_500 });
    expect(waits.payouts.map((p) => [p.day, p.amount])).toEqual([[6, 400]]);
    expect(waits.balance - waits.floor).toBe(1_500);
  });

  it("keeps an account that the most at once would have tripped", () => {
    const path = days(day(300), day(300), day(300), day(300), day(300), day(-900, -900));
    const most = runAccount(TOPSTEP, "funded", path);
    expect(most.payouts.map((p) => p.amount)).toEqual([750]);
    expect(most.failures).toBe(1);
    const kept = runAccount(TOPSTEP, "funded", path, cushionPolicy(4, 250));
    expect(kept.payouts.map((p) => p.amount)).toEqual([500]);
    expect([kept.failures, kept.balance, kept.floor]).toEqual([0, 100, 0]);
  });

  it("is 8 full losses unless a run says otherwise, and none at 0", () => {
    expect(RECOMMENDED_CUSHION).toBe(8);
    expect(cushionPolicy(8, 250)).toEqual({ cushion: 2_000 });
    expect(cushionPolicy(0, 250)).toBeNull();
  });
});

describe("a room brake", () => {
  const half4 = runPolicy(0, [{ under: 4, scale: 0.5 }], 250);

  it("counts a funded account's morning at half while it has under 4 full losses of room, and at full once it has them", () => {
    // $2,000 of room to start (8 losses); $1,100 down leaves $900 (3.6 losses): the next morning counts at half
    const run = runAccount(TOPSTEP, "funded", days(day(-1_100), day(400), day(-400), day(800)), half4);
    expect(run.steps.map((s) => [s.pnl, s.braked ?? 1])).toEqual([
      [-1_100, 1],
      [200, 0.5],
      // $1,100 of room (4.4 losses): in full; $700 after it, so half again
      [-400, 1],
      [400, 0.5],
    ]);
    expect(runAccount(TOPSTEP, "funded", days(day(-1_100), day(1_000), day(400)), half4).steps.map((s) => s.braked ?? 1)).toEqual([1, 0.5, 1]);
  });

  it("leaves an evaluation alone and takes no cushion without one", () => {
    const run = runAccount(TOPSTEP, "evaluation", days(day(-1_500), day(400)), half4);
    expect(run.steps.map((s) => s.braked ?? 1)).toEqual([1, 1]);
    expect(half4).toEqual({ cushion: 0, brake: { loss: 250, steps: [{ under: 4, scale: 0.5 }] } });
    expect(runPolicy(0, [], 250)).toBeNull();
  });
});

describe("a growing run", () => {
  const mornings = (n: number, pnl: number) =>
    Array.from({ length: n }, (_, i) => ({ day: i, date: `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, "0")}`, accounts: { a: day(pnl) } }));

  it("buys an evaluation for the leg the morning after each payout, trading as the leg does", () => {
    const run = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "funded", slot: 1 }], mornings(12, 300), { evalCost: 90 });
    // The Express account pays after five $300 days (morning 5), so a Combine is bought for morning 6, and again after morning 10
    const added = run.filter((a) => a.startDay > 0);
    expect(added.map((a) => [a.startDay, a.slot, a.name])).toEqual([
      [5, 1, "L1 #2 · Topstep"],
      [10, 1, "L1 #3 · Topstep"],
    ]);
    // It trades only from when it was bought: $300 a day for 7 mornings
    expect(added[0].run.balance).toBe(52_100);
    expect(added[0].spend).toEqual([{ day: 5, amount: 90 }]);
    const report = groupReport(run, mornings(12, 300));
    expect(report.spent).toBe(180);
    expect(report.heldCurve[report.heldCurve.length - 1]).toBe(3);
  });

  it("with every account on leg 1, buys from each account's payouts an evaluation that trades as that account", () => {
    // Lucid first in the list, losing; Topstep second, paying after five $300 days
    const both = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ day: i, date: `2026-01-${String(i + 1).padStart(2, "0")}`, accounts: { b: day(-50), a: day(300) } }));
    const run = reportRun(
      [
        { key: "b", name: "L1 · Lucid", plan: "lucid-50k-flex", start: "funded", slot: 1 },
        { key: "a", name: "L1 · Topstep", plan: "topstep-50k-standard", start: "funded", slot: 1 },
      ],
      both(12),
      { evalCost: 90 },
    );
    const added = run.filter((x) => x.startDay > 0);
    expect(added.map((x) => [x.key, x.plan, x.startDay])).toEqual([
      ["a#1", "topstep-50k-standard", 5],
      ["a#2", "topstep-50k-standard", 10],
    ]);
    // Topstep's $300 days, not the first account's losing ones
    expect(added[0].run.balance).toBe(52_100);
  });

  it("stops buying at the firm's cap of funded accounts", () => {
    const run = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "funded", slot: 1 }], mornings(120, 400), { evalCost: 90 });
    for (let d = 0; d < 120; d++) {
      const funded = run.filter((a) => a.startDay <= d && a.run.steps[d]?.stage === "funded").length;
      expect(funded).toBeLessThanOrEqual(5);
    }
    expect(run.length).toBeGreaterThan(3);
  });

  it("counts a bought evaluation at the evaluation's risk while its lead trades funded (20 Nov 2026)", () => {
    const policy = runPolicy(0, [], 250, { evaluation: 400, funded: 200 });
    expect(policy).toEqual({ cushion: 0, stageRisk: { evaluation: 400, funded: 200 } });
    const run = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "funded", slot: 1 }], mornings(12, 300), { evalCost: 90 }, policy);
    const lead = run.find((a) => a.key === "a")!;
    const bought = run.filter((a) => a.startDay > 0)[0];
    // The lead's own mornings as traded, at its funded risk
    expect(lead.run.steps[0].pnl).toBe(300);
    // The Combine bought on morning 5 copies a $200 trade at $400: twice the dollars
    expect(bought.startDay).toBe(5);
    expect(bought.run.steps[5].stage).toBe("evaluation");
    expect(bought.run.steps[5].pnl).toBe(600);
  });

  it("buys an evaluation the morning after one passes, with onPass (21 Nov 2026)", () => {
    const days = mornings(8, 1_000);
    const without = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "evaluation", slot: 1 }], days, { evalCost: 90 });
    const passed = without[0].run.steps.find((s) => s.events.some((e) => e.kind === "passed"))!.day;
    // Without it, nothing is bought the morning after the pass (a later payout still buys one)
    expect(without.filter((a) => a.startDay === passed + 1)).toEqual([]);
    const run = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "evaluation", slot: 1 }], days, { evalCost: 90, onPass: true });
    const bought = run.filter((a) => a.startDay > 0);
    expect(bought[0].startDay).toBe(passed + 1);
    expect(bought[0].slot).toBe(1);
    expect(bought[0].spend[0]).toEqual({ day: passed + 1, amount: 90 });
    // A pass on the latest morning played buys one held for the next, before it is played
    const latest = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "evaluation", slot: 1 }], days.slice(0, passed + 1), { evalCost: 90, onPass: true });
    const held = latest.filter((a) => a.startDay > 0);
    expect(held.map((a) => [a.startDay, a.run.stage, a.run.balance])).toEqual([[passed + 1, "evaluation", 50_000]]);
  });

  it("buys at the next firm with room once the leg's firm is full, with overflow (28 Nov 2026)", () => {
    // Five Topstep accounts held: Topstep's cap. A's payout on morning 5 buys nothing at Topstep
    const five = ["a", "b", "c", "d", "e"].map((key) => ({ key, name: key.toUpperCase(), plan: "topstep-50k-standard", start: "funded" as const, slot: 1 }));
    expect(reportRun(five, mornings(8, 300), { evalCost: 90 }).filter((a) => a.startDay > 0)).toEqual([]);
    const run = reportRun(five, mornings(8, 300), { evalCost: 90, overflow: true });
    const bought = run.filter((a) => a.startDay > 0);
    // Lucid is next in the firms' order; the run holds no Lucid account, so it is bought on the Lucid Flex plan
    expect(bought.map((a) => [a.startDay, a.slot, a.name, a.plan, a.key])).toEqual([[5, 1, "L1 #6 · Lucid", "lucid-50k-flex", "a#1"]]);
    // It trades as A does, from the morning it was bought
    expect(bought[0].run.steps[5].traded).toBe(true);
    expect(bought[0].spend[0]).toEqual({ day: 5, amount: 90 });
  });

  it("overflows only to a firm no other leg uses", () => {
    // L1 holds Topstep's five; L2 is at Lucid, so L1's next goes to Tradeify, leaving Lucid's room to L2
    const five = ["a", "b", "c", "d", "e"].map((key) => ({ key, name: key.toUpperCase(), plan: "topstep-50k-standard", start: "funded" as const, slot: 1 }));
    const legs = [...five, { key: "z", name: "Z", plan: "lucid-50k-flex", start: "funded" as const, slot: 2 }];
    const bought = reportRun(legs, mornings(8, 300), { evalCost: 90, overflow: true }).filter((a) => a.startDay > 0 && a.slot === 1);
    expect(bought.map((a) => [a.name, a.plan])).toEqual([["L1 #6 · Tradeify", "tradeify-50k-select-flex"]]);
    // With Tradeify full too, nothing more for L1: Lucid is L2's
    const tradeify = ["t1", "t2", "t3", "t4", "t5"].map((key) => ({ key, name: key, plan: "tradeify-50k-select-flex", start: "funded" as const, slot: 1 }));
    const full = reportRun([...legs, ...tradeify], mornings(8, 300), { evalCost: 90, overflow: true }).filter((a) => a.startDay > 0 && a.slot === 1);
    expect(full).toEqual([]);
  });

  it("spends nothing without growth", () => {
    const run = reportRun([{ key: "a", name: "A", plan: "topstep-50k-standard", start: "evaluation", slot: 1 }], mornings(5, 300));
    expect(groupReport(run, mornings(5, 300)).spent).toBe(0);
  });
});
