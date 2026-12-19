import { describe, expect, it } from "vitest";
import { closeAccountAsk, passLines } from "@/components/trade/tradeLines";
import { getSymbol } from "@/lib/market/symbols";
import { propPlan } from "@/lib/practice/prop/firms";
import { cleanPassClose, consistencyOf, goalOf, heldText, openAt, passFor, passOfRule, passReads } from "@/lib/risksync/passLine";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

// Where an account in a Risk-Sync trade passes its evaluation (8 Dec 2026): the price its open legs carry its balance to
// the plan's goal, commissions and a buffer included, so the trader can take that account out and let the rest run on

const MNQ = getSymbol("MNQ");
const topstep = propPlan("topstep-50k-standard")!;
const evaluation = { plan: "topstep-50k-standard", stage: "evaluation" as const, floor: null };
const passAt = topstep.evaluation!.start + topstep.evaluation!.target!;
const fee = topstep.commissions.MNQ ?? 0;

const leg = (slot: number, account: string, fillPrice: number | null, contracts = 2, status: IdeaLeg["status"] = "filled"): IdeaLeg => ({
  id: `${account}-${slot}`,
  slot,
  account,
  accountName: account.toUpperCase(),
  role: "primary",
  entry: fillPrice ?? 23_600,
  contracts,
  status,
  orderId: null,
  placedAt: null,
  fillPrice,
  error: null,
});

const idea = (legs: IdeaLeg[], over: Partial<Idea> = {}): Idea =>
  ({
    id: "i1",
    symbol: "MNQ",
    side: "long",
    stop: 23_550,
    target: 23_700,
    riskPerAccount: 200,
    buffer: 0,
    slots: [],
    limits: { accounts: {}, maxContracts: null },
    leaderType: "market",
    createdAt: 0,
    status: "active",
    legs,
    events: [],
    warnings: [],
    ...over,
  }) as Idea;

describe("the goal of a plan", () => {
  it("is the evaluation's target, or the least balance a payout needs once funded", () => {
    expect(goalOf(evaluation)).toEqual({ at: passAt, label: "pass" });
    expect(goalOf({ ...evaluation, stage: "funded" })?.label).toBe("a payout");
    expect(goalOf(null)).toBeNull();
    expect(goalOf({ plan: "no-such-plan", stage: "evaluation" })).toBeNull();
  });
});

describe("the pass price", () => {
  it("is where the account's open legs make what it still needs, commissions and the buffer on top, on the tick", () => {
    // $100 short of the pass; 2 MNQ at $0.50 a tick: ($100 + fees + $25) / $1 a tick, rounded up to the quarter point
    const balance = passAt - 100;
    const read = passFor(idea([leg(1, "a", 23_600)]), "a", MNQ, { balance, setup: evaluation }, 25)!;
    const needed = 100 + fee * 2 + 25;
    expect(read.needed).toBe(Math.round(needed * 100) / 100);
    const ticks = Math.ceil(needed / (MNQ.tickValue * 2));
    expect(read.price).toBe(23_600 + ticks * MNQ.tickSize);
    // Closing there makes at least what it needs
    expect(openAt(idea([leg(1, "a", 23_600)]), "a", MNQ, read.price!)).toBeGreaterThanOrEqual(needed - 1e-9);
    expect(read).toMatchObject({ reached: false, beyondTarget: false, contracts: 2, name: "A", goal: { label: "pass" } });
  });

  it("goes the short's way down, and says when it sits past the trade's target", () => {
    const short = idea([leg(1, "a", 23_600)], { side: "short", stop: 23_650, target: 23_560 });
    const near = passFor(short, "a", MNQ, { balance: passAt - 40, setup: evaluation }, 0)!;
    expect(near.price).toBeLessThan(23_600);
    expect(near.beyondTarget).toBe(false);
    const far = passFor(short, "a", MNQ, { balance: passAt - 500, setup: evaluation }, 0)!;
    expect(far.price).toBeLessThan(23_560);
    expect(far.beyondTarget).toBe(true);
  });

  it("counts the account's filled legs together at their own fills, never a resting one", () => {
    const two = idea([leg(1, "a", 23_600, 2), leg(2, "a", 23_580, 2), leg(3, "a", null, 2, "resting")]);
    const read = passFor(two, "a", MNQ, { balance: passAt - 100, setup: evaluation }, 0)!;
    expect(read.contracts).toBe(4);
    expect(openAt(two, "a", MNQ, read.price!)).toBeGreaterThanOrEqual(read.needed - 1e-9);
    expect(openAt(two, "a", MNQ, read.price! - MNQ.tickSize)).toBeLessThan(read.needed);
  });

  it("is reached once the balance is at the mark with the buffer, and unknown with nothing filled or no plan", () => {
    expect(passFor(idea([leg(1, "a", 23_600)]), "a", MNQ, { balance: passAt + 30, setup: evaluation }, 25)).toMatchObject({ reached: true, price: null });
    expect(passFor(idea([leg(1, "a", null, 2, "resting")]), "a", MNQ, { balance: passAt - 100, setup: evaluation }, 25)).toMatchObject({ reached: false, price: null });
    expect(passFor(idea([leg(1, "a", 23_600)]), "a", MNQ, { balance: null, setup: evaluation }, 25)).toBeNull();
    expect(passFor(idea([leg(1, "a", 23_600)]), "a", MNQ, { balance: passAt - 100, setup: null }, 25)).toBeNull();
    expect(passFor(idea([leg(1, "a", 23_600)]), "b", MNQ, { balance: passAt - 100, setup: evaluation }, 25)).toBeNull();
  });

  it("reads every account in the trade with a goal, and draws a line for each with a price, its × closing that account", () => {
    const three = idea([leg(1, "a", 23_600), leg(1, "b", 23_600), leg(2, "c", 23_580)]);
    const reads = passReads(three, MNQ, (key) => (key === "c" ? null : { balance: key === "a" ? passAt - 100 : passAt + 50, setup: evaluation }), 25);
    expect(reads.map((r) => [r.account, r.reached])).toEqual([
      ["a", false],
      ["b", true],
    ]);
    const lines = passLines(MNQ, reads);
    expect(lines).toEqual([expect.objectContaining({ key: "pass|i1|a", price: reads[0].price, close: "Close this account" })]);
    expect(lines[0].title).toMatch(/^Pass · A · \$\d+(\.\d+)? to go$/);
    // Another market's trade draws nothing here
    expect(passLines(getSymbol("MES"), reads)).toEqual([]);
    expect(closeAccountAsk(reads[0])).toMatchObject({ title: "Close A", action: "Close this account", lines: [["Trade", "Long MNQ"], ["Its contracts", "2 MNQ"], ["The other accounts", "stay in to the target"]] });
  });
});

// 15 Dec 2026, two LucidFlex 50K evaluations as Lucid's dashboard showed them: one at $54,044 passing at $54,558
// (its best day $1,823, 45% of its profit, over the 40%), the other at $50,993 passing at $54,578
describe("the pass mark under a consistency rule", () => {
  const flex = (over: object = {}) => ({ plan: "lucid-50k-flex-dll", stage: "evaluation" as const, floor: null, ...over });
  const fees = (propPlan("lucid-50k-flex-dll")!.commissions.MNQ ?? 0) * 2;
  const trade = idea([leg(1, "a", 23_600)]);

  it("reads Lucid Flex at 40%, an account's own share over it, and none once funded", () => {
    expect(propPlan("lucid-50k-flex")!.evaluation!.consistency).toBe(0.4);
    expect(consistencyOf(flex())).toEqual({ share: 0.4, start: 50_000 });
    expect(consistencyOf(flex({ consistency: 0.5 }))?.share).toBe(0.5);
    expect(consistencyOf(flex({ stage: "funded" }))).toBeNull();
    // LucidDaily's page gives 50%
    expect(propPlan("lucid-50k-daily-eod")!.evaluation!.consistency).toBe(0.5);
  });

  it("takes the firm's typed pass balance as the mark, never one under the plan's own", () => {
    expect(goalOf(flex())).toEqual({ at: 53_000, label: "pass" });
    expect(goalOf(flex({ passAt: 54_558 }))).toEqual({ at: 54_558, label: "pass", typed: true });
    expect(goalOf(flex({ passAt: 52_000 }))).toEqual({ at: 53_000, label: "pass" });
    expect(goalOf(flex({ passAt: null }))).toEqual({ at: 53_000, label: "pass" });
  });

  it("no longer calls an account past the plain target passed: with the typed balance it has $514 to go", () => {
    // Before: read as at its mark, so ticking at mark closed it at once, $514 short
    const plain = passFor(trade, "a", MNQ, { balance: 54_044, setup: flex(), today: 0 }, 25)!;
    expect(plain.reached).toBe(true);
    expect(plain.consistency?.unchecked).toBe(true);
    const typed = passFor(trade, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558 }), today: 0 }, 25)!;
    expect(typed.reached).toBe(false);
    expect(typed.held).toBeUndefined();
    expect(typed.needed).toBe(Math.round((514 + fees + 25) * 100) / 100);
    expect(typed.price).toBeGreaterThan(23_600 + 514 / 4);
    // 40% of its $4,044 leaves today $2,696 before today is the best day
    expect(typed.consistency).toMatchObject({ share: 0.4, room: 2696, today: 0, unchecked: false });
    // The rule the card sends carries the typed balance
    expect(typed.setup).toEqual({ plan: "lucid-50k-flex-dll", stage: "evaluation", passAt: 54_558 });
  });

  it("holds an account that cannot pass in this trade today: the win it needs would be over 40% of its profit", () => {
    const read = passFor(trade, "a", MNQ, { balance: 50_993, setup: flex({ passAt: 54_578 }), today: 0 }, 25)!;
    expect(read).toMatchObject({ held: true, price: null, reached: false });
    // 40% of $993, over the 60% left: about $662 is the most today can make
    expect(read.consistency?.room).toBe(662);
    expect(heldText(read)).toContain("cannot pass in this trade today");
    expect(heldText(read)).toContain("past $662");
    // No line is drawn for it
    expect(passLines(MNQ, [read])).toEqual([]);
  });

  it("counts what was closed earlier today, and holds an account whose day is already over the share", () => {
    // $1,700 made today of $4,044 in all: 42%
    const read = passFor(trade, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558 }), today: 1_700 }, 25)!;
    expect(read.held).toBe(true);
    expect(read.consistency!.room).toBeLessThan(0);
    expect(heldText(read)).toContain("today is already over 40%");
    // $1,000 today leaves about $1,029 of room: the $514 still fits
    const fits = passFor(trade, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558 }), today: 1_000 }, 25)!;
    expect(fits.held).toBeUndefined();
    expect(fits.price).not.toBeNull();
    // With the 50% add-on there is more room
    expect(passFor(trade, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558, consistency: 0.5 }), today: 1_700 }, 25)!.held).toBeUndefined();
  });

  it("says where a full win at the target would move the pass, when it makes today the best day", () => {
    // 2 MNQ to a 100 point target make $400: within the room
    expect(passFor(trade, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558 }), today: 0 }, 25)!.consistency!.targetMovesTo).toBeNull();
    // 20 MNQ make $4,000 less commissions: today would be the best day, and the pass moves to it over 40%
    const big = idea([leg(1, "a", 23_600, 20)]);
    const win = 4_000 - (propPlan("lucid-50k-flex-dll")!.commissions.MNQ ?? 0) * 20;
    expect(passFor(big, "a", MNQ, { balance: 54_044, setup: flex({ passAt: 54_558 }), today: 0 }, 25)!.consistency!.targetMovesTo).toBe(Math.ceil(50_000 + win / 0.4));
  });

  it("leaves a plan with no consistency rule, and a funded account, as before", () => {
    const funded = passFor(trade, "a", MNQ, { balance: 50_100, setup: flex({ stage: "funded" }), today: 5_000 }, 25)!;
    expect(funded.consistency).toBeUndefined();
    expect(funded.held).toBeUndefined();
  });
});

describe("close at pass (part 3)", () => {
  it("takes a rule from a request only with a known plan, a stage and a balance, the buffer defaulting", () => {
    expect(cleanPassClose({ plan: "topstep-50k-standard", stage: "evaluation", balance: 51_000, buffer: 40 })).toEqual({
      plan: "topstep-50k-standard",
      stage: "evaluation",
      balance: 51_000,
      buffer: 40,
    });
    expect(cleanPassClose({ plan: "topstep-50k-standard", stage: "funded", balance: 51_000 })?.buffer).toBe(25);
    expect(cleanPassClose({ plan: "no-such-plan", stage: "evaluation", balance: 51_000 })).toBeNull();
    expect(cleanPassClose({ plan: "topstep-50k-standard", stage: "later", balance: 51_000 })).toBeNull();
    expect(cleanPassClose({ plan: "topstep-50k-standard", stage: "evaluation" })).toBeNull();
    expect(cleanPassClose(null)).toBeNull();
  });

  it("keeps the typed pass balance, the account's consistency share and today's result with the rule, and reads by them", () => {
    const rule = cleanPassClose({ plan: "lucid-50k-flex-dll", stage: "evaluation", balance: 54_044, buffer: 25, passAt: 54_558, consistency: 0.5, today: 300 })!;
    expect(rule).toEqual({ plan: "lucid-50k-flex-dll", stage: "evaluation", balance: 54_044, buffer: 25, passAt: 54_558, consistency: 0.5, today: 300 });
    expect(cleanPassClose({ plan: "lucid-50k-flex-dll", stage: "evaluation", balance: 54_044, passAt: "x", consistency: 4, today: null })).toEqual({ plan: "lucid-50k-flex-dll", stage: "evaluation", balance: 54_044, buffer: 25 });
    const read = passOfRule(idea([leg(1, "a", 23_600)]), "a", MNQ, rule)!;
    expect(read.goal).toEqual({ at: 54_558, label: "pass", typed: true });
    expect(read.reached).toBe(false);
    expect(read.consistency).toMatchObject({ share: 0.5, today: 300 });
  });

  it("reads a rule as the card reads the account, and marks the read as automatic while the rule waits", () => {
    const rule = { plan: "topstep-50k-standard", stage: "evaluation" as const, balance: passAt - 100, buffer: 25 };
    const plain = idea([leg(1, "a", 23_600)]);
    const auto = idea([leg(1, "a", 23_600)], { passClose: { a: rule } });
    const done = idea([leg(1, "a", 23_600)], { passClose: { a: { ...rule, doneAt: 1 } } });
    const byHand = passFor(plain, "a", MNQ, { balance: passAt - 100, setup: evaluation }, 25)!;
    expect(passOfRule(auto, "a", MNQ, rule)!.price).toBe(byHand.price);
    expect(byHand.auto).toBe(false);
    expect(passFor(auto, "a", MNQ, { balance: passAt - 100, setup: evaluation }, 25)!.auto).toBe(true);
    expect(passFor(done, "a", MNQ, { balance: passAt - 100, setup: evaluation }, 25)!.auto).toBe(false);
    expect(byHand.setup).toEqual({ plan: "topstep-50k-standard", stage: "evaluation" });
    expect(byHand.balance).toBe(passAt - 100);
  });
});
