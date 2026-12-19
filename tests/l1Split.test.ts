import { describe, expect, it } from "vitest";
import { bestL1, fullKeys, groupL1, l1Split, l1StartR, laneOf, onL1, withChosen } from "@/lib/practice/prop/l1";
import { statIdeas, type StatMorning, type StatTrade } from "@/lib/practice/prop/runStats";
import type { PracticeOrder } from "@/lib/practice/simulate";

// A prop run with every account on leg 1, its stops at leg 2's entry and one account kept at the invalidation (29 Oct 2026)

const box = { entry: 100, stop: 94, targetR: 1.5 };

describe("leg 1's stops at leg 2's entry", () => {
  it("puts every account's stop a third of the way, its target where the box's is in R of that stop", () => {
    expect(l1Split({ tight: true }, ["a", "b", "c"], box, 100, 0.25)).toEqual({ stop: 98, targetR: 4.5, accounts: ["a", "b", "c"], full: null });
    // Where leg 2 is dragged to on the box
    expect(l1Split({ tight: true }, ["a", "b"], { ...box, legs: [0.5, 0.75] }, 100, 0.25)?.stop).toBe(97);
    // A free target stays a price: no R to pin
    expect(l1Split({ tight: true }, ["a"], { entry: 100, stop: 94 }, 100, 0.25)).toEqual({ stop: 98, accounts: ["a"], full: null });
  });

  it("keeps one account at the box's stop with a target of its own", () => {
    const split = l1Split({ tight: true, full: { account: "b", targetR: 4 } }, ["a", "b", "c"], box, 100, 0.25);
    expect(split?.accounts).toEqual(["a", "c"]);
    expect(split?.full).toEqual({ accounts: ["b"], targetR: 4, target: 124 });
    // Without stops at leg 2's entry the others keep the box's stop and target
    expect(l1Split({ tight: false, full: { account: "b", targetR: 4 } }, ["a", "b"], box, 100, 0.25)).toEqual({
      stop: 94,
      targetR: 1.5,
      accounts: ["a"],
      full: { accounts: ["b"], targetR: 4, target: 124 },
    });
    // Its only account, or one not in leg 1, is not split off
    expect(l1Split({ tight: false, full: { account: "a", targetR: 4 } }, ["a"], box, 100, 0.25)).toBeNull();
    expect(l1Split({ tight: true, full: { account: "z", targetR: 4 } }, ["a", "b"], box, 100, 0.25)?.full).toBeNull();
    expect(l1Split(null, ["a"], box, 100, 0.25)).toBeNull();
  });

  it("keeps several accounts at the box's stop, one at least on the tight stop (2 Nov 2026)", () => {
    // The trader's ask: two at the invalidation, one at leg 2's entry
    const split = l1Split({ tight: true, full: { accounts: ["b", "c"], targetR: 3 } }, ["a", "b", "c"], box, 100, 0.25);
    expect(split?.accounts).toEqual(["a"]);
    expect(split?.full).toEqual({ accounts: ["b", "c"], targetR: 3, target: 118 });
    // Every account picked: the last picked stays on the tight stop
    expect(l1Split({ tight: true, full: { accounts: ["a", "b"], targetR: 3 } }, ["a", "b"], box, 100, 0.25)).toMatchObject({ accounts: ["b"], full: { accounts: ["a"] } });
    // A setup saved with one account reads as before
    expect(fullKeys({ account: "b", targetR: 4 })).toEqual(["b"]);
    expect(fullKeys(undefined)).toEqual([]);
    // Accounts left out of a run's chosen ones are left out of its invalidation
    expect(withChosen({ tight: true, full: { accounts: ["b", "c"], targetR: 3 } }, ["a", "c"])).toEqual({ tight: true, full: { accounts: ["c"], targetR: 3 } });
    expect(withChosen({ tight: true, full: { accounts: ["b"], targetR: 3 } }, ["a"])).toEqual({ tight: true });
  });

  it("starts new runs on the study's best: stops at leg 2's entry, 1.5R, Topstep at the invalidation at 3R", () => {
    const accounts = [
      { key: "tradovate:1:2", plan: "tradeify-50k-growth" },
      { key: "topstepx:9", plan: "topstep-50k-standard" },
      { key: "tradovate:3:4", plan: "lucid-50k-flex" },
    ];
    expect(bestL1(accounts)).toEqual({ tight: true, targetR: 1.5, full: { accounts: ["topstepx:9"], targetR: 3 } });
    // No Topstep account, or only one account: no one kept at the invalidation
    expect(bestL1([accounts[0], accounts[2]])).toEqual({ tight: true, targetR: 1.5 });
    expect(bestL1([accounts[1]])).toEqual({ tight: true, targetR: 1.5 });
    // A run's boxes start at its own R, 1.5R until one is picked
    expect(l1StartR(null)).toBe(1.5);
    expect(l1StartR({ tight: true, targetR: 2 })).toBe(2);
  });

  it("counts the account kept at the invalidation in the money, not as an idea of its own", () => {
    const at = Date.parse("2026-09-21T13:45:00Z") / 1000;
    const order = (id: string, wide = false): PracticeOrder => ({ id, symbol: "MES", side: "long", entry: { kind: "limit", price: 100 }, stop: 94, target: 106, placement: [1 / 3, 2 / 3], at, ...(wide ? { wide: true } : {}) });
    const trade = (id: string): StatTrade => ({ id, symbol: "MES", side: "long", entry: "limit", at, exitTime: at + 1800, r: 1, exitReason: "target", uncertain: false, legs: [{ slot: 1, fill: 100, exit: 106, r: 1 }] });
    const morning: StatMorning = { day: 0, date: "2026-09-21", weekday: "Mon", orders: [order("pt-1"), order("pt-1-full", true)], trades: [trade("pt-1"), trade("pt-1-full")] };
    expect(statIdeas([morning]).map((i) => i.id)).toEqual(["pt-1"]);
  });
});

describe("a Risk-Sync group with every account on leg 1 (29 Oct 2026, the default live and paper)", () => {
  const slots = [
    { primary: "tradovate:1:2", followers: ["tradovate:1:3"] },
    { primary: "topstepx:9", followers: ["topstepx:10"] },
    { primary: "tradovate:5:6", followers: [] },
  ];
  it("is on unless set to its legs, and reads the best setup for its accounts until it has its own", () => {
    expect(onL1({})).toBe(true);
    expect(onL1({ structure: "legs" })).toBe(false);
    expect(groupL1({ slots })).toEqual({ tight: true, targetR: 1.5, full: { accounts: ["topstepx:9"], targetR: 3 } });
    expect(groupL1({ slots, structure: "legs" })).toBeNull();
    expect(groupL1({ slots, l1: { tight: false } })).toEqual({ tight: false });
  });
  it("keeps a paper group's stand-in for the live group's account at the invalidation", () => {
    const paper = [{ primary: "paper:1", followers: [] }, { primary: "paper:2", followers: [] }, { primary: "", followers: [] }];
    expect(groupL1({ slots: paper }, ["paper:2"])).toEqual({ tight: true, targetR: 1.5, full: { accounts: ["paper:2"], targetR: 3 } });
    expect(groupL1({ slots: paper }, [])).toEqual({ tight: true, targetR: 1.5 });
    // Not one of the group's accounts: none kept there
    expect(groupL1({ slots: paper }, ["paper:9"])).toEqual({ tight: true, targetR: 1.5 });
  });
});

// Where an account sits as the Health page, its payouts and the journal sort accounts (29 Oct 2026)
describe("an account's lane", () => {
  const slots = [
    { primary: "tradovate:1", followers: ["tradovate:2"] },
    { primary: "topstepx:3", followers: [] },
    { primary: "tradovate:4", followers: [] },
  ];

  it("puts every account on leg 1 with the group on L1, the first Topstep account at the invalidation", () => {
    expect(laneOf({ slots }, "tradovate:4")).toEqual({ leg: 1, full: false });
    expect(laneOf({ slots }, "topstepx:3")).toEqual({ leg: 1, full: true });
    expect(laneOf({ slots, l1: { tight: true } }, "topstepx:3")).toEqual({ leg: 1, full: false });
    const two = { slots, l1: { tight: true, full: { accounts: ["topstepx:3", "tradovate:4"], targetR: 3 } } };
    expect(laneOf(two, "tradovate:4")).toEqual({ leg: 1, full: true });
    expect(laneOf(two, "tradovate:1")).toEqual({ leg: 1, full: false });
  });

  it("keeps the legs for a group on its legs, and none outside the group", () => {
    expect(laneOf({ slots, structure: "legs" }, "tradovate:4")).toEqual({ leg: 3, full: false });
    expect(laneOf({ slots }, "topstepx:9")).toEqual({ leg: null, full: false });
    expect(laneOf({ slots }, null)).toEqual({ leg: null, full: false });
  });
});
