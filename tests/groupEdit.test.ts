import { describe, expect, it } from "vitest";
import type { RiskGroup } from "@/lib/risksync/client";
import { addable, adoptMirror, groupMembers, legOf, legPlace, makeLead, mirrorFromList, mirrorInStep, moveAccount, moveAll, onlyListed, whyMissing } from "@/lib/risksync/groupEdit";
import { applySetupTo, legCountOf, matchesSetup, setupOf, tradedSlots } from "@/lib/risksync/client";

// Moving accounts between the Risk-Sync legs, as the account setup does

const slots: RiskGroup["slots"] = [
  { primary: "tradeify", followers: [] },
  { primary: "topstep", followers: ["combine"] },
  { primary: "lucid1", followers: ["lucid2", "lucid3"] },
];

describe("moving accounts between legs", () => {
  it("puts an account at the end of another leg, taking it out of its own", () => {
    const moved = moveAccount(slots, "lucid2", 1);
    expect(moved[0]).toEqual({ primary: "tradeify", followers: ["lucid2"] });
    expect(moved[2]).toEqual({ primary: "lucid1", followers: ["lucid3"] });
    expect(legOf(moved, "lucid2")).toBe(1);
  });

  it("hands a leg's lead to the next account when its lead leaves, and empties a leg left with none", () => {
    const moved = moveAccount(slots, "lucid1", 1);
    expect(moved[2]).toEqual({ primary: "lucid2", followers: ["lucid3"] });
    const out = moveAccount(slots, "tradeify", null);
    expect(out[0]).toEqual({ primary: "", followers: [] });
    expect(legOf(out, "tradeify")).toBeNull();
  });

  it("makes an account its leg's lead, and moves a whole firm's accounts in one go", () => {
    expect(makeLead(slots, "lucid3")[2]).toEqual({ primary: "lucid3", followers: ["lucid1", "lucid2"] });
    const payout = moveAll(slots, ["lucid1", "lucid2", "lucid3"], 1);
    expect(payout[0]).toEqual({ primary: "tradeify", followers: ["lucid1", "lucid2", "lucid3"] });
    expect(payout[2]).toEqual({ primary: "", followers: [] });
    expect(groupMembers(payout).sort()).toEqual(groupMembers(slots).sort());
  });

  it("knows the group is laid out as a saved setup, whatever empty settings it carries", () => {
    const group: RiskGroup = { slots, riskPerAccount: 200, buffer: 50, maxContracts: 10, accounts: { topstep: {} } };
    const setup = { id: "s", name: "Normal", group: setupOf({ ...group, accounts: {} }) };
    expect(matchesSetup(group, setup)).toBe(true);
    expect(matchesSetup({ ...group, style: "equal" }, setup)).toBe(false);
    expect(matchesSetup({ ...group, slots: moveAccount(slots, "lucid1", 1) }, setup)).toBe(false);
  });

  it("two legs (2 Nov 2026): leg 3's accounts sit out of the slots armed, and a setup keeps the leg count", () => {
    const group: RiskGroup = { slots, riskPerAccount: 200, buffer: 50, maxContracts: 10, accounts: {}, legs: 2 };
    expect(legCountOf(group)).toBe(2);
    expect(legCountOf({ ...group, legs: undefined })).toBe(3);
    // No account in leg 3 (a prop run on two accounts) is two legs, leg 2 halfway
    expect(legCountOf({ ...group, legs: undefined, slots: [slots[0], slots[1], { primary: "", followers: [] }] })).toBe(2);
    expect(tradedSlots(group).map((s) => s?.primary ?? null)).toEqual(["tradeify", "topstep", null]);
    expect(tradedSlots({ ...group, legs: undefined }).map((s) => s?.primary ?? null)).toEqual(["tradeify", "topstep", "lucid1"]);
    const setup = { id: "s", name: "Two", group: setupOf(group) };
    expect(setup.group.legs).toBe(2);
    expect(matchesSetup({ ...group, legs: undefined }, setup)).toBe(false);
    const three = { id: "t", name: "Three", group: setupOf({ ...group, legs: undefined }) };
    expect(applySetupTo(group, three).legs).toBeUndefined();
    expect(applySetupTo({ ...group, legs: undefined }, setup).legs).toBe(2);
  });
});

describe("why a group account is missing", () => {
  it("tells a Tradovate login signed out from an account its signed-in login no longer lists", () => {
    expect(whyMissing("tradovate:1000001:20000001", [])).toBe("signed-out");
    expect(whyMissing("tradovate:1000001:20000001", ["1000001"])).toBe("not-listed");
    expect(whyMissing("tradovate:1000001:20000001", ["999"])).toBe("signed-out");
    expect(whyMissing("topstepx:30000001", [])).toBe("not-listed");
  });

  it("sizes a trade on the accounts that can trade now, a leg's next account leading where its lead is out (14 Dec 2026)", () => {
    const legs: RiskGroup["slots"] = [
      { primary: "topstepx:1", followers: ["topstepx:2"] },
      { primary: "topstepx:3", followers: [] },
      { primary: "", followers: [] },
    ];
    expect(onlyListed(legs, (key) => key !== "topstepx:1")).toEqual([
      { primary: "topstepx:2", followers: [] },
      { primary: "topstepx:3", followers: [] },
      { primary: "", followers: [] },
    ]);
    expect(onlyListed(legs, (key) => key !== "topstepx:3")[1]).toEqual({ primary: "", followers: [] });
    expect(onlyListed(legs, () => true)).toEqual(legs);
  });
});

describe("the legs as the one place accounts copy (15 Dec 2026)", () => {
  const slots = [
    { primary: "a", followers: ["b"] },
    { primary: "c", followers: [] },
    { primary: "", followers: [] },
  ] as RiskGroup["slots"];

  it("says where each leg goes in", () => {
    expect(legPlace(1, 2)).toBe("at your entry");
    expect(legPlace(2, 2)).toBe("halfway to the stop");
    expect(legPlace(2, 3)).toBe("a third of the way to the stop");
    expect(legPlace(3, 3)).toBe("two thirds of the way to the stop");
  });

  it("offers a leg the accounts on no leg first, then those it would move from another", () => {
    expect(addable(slots, ["a", "b", "c", "d"], 1)).toEqual([
      { key: "d", from: null },
      { key: "c", from: 2 },
    ]);
    expect(addable(slots, ["a", "b", "c", "d"], 3).map((a) => a.key)).toEqual(["d", "a", "b", "c"]);
  });

  it("drives the mirror from the list: leg 1's first account leads, the rest follow at their dollars over its", () => {
    const group = { slots, accounts: { a: { risk: 200 }, b: { risk: 400, maxContracts: 40 } }, riskPerAccount: 300, maxContracts: 10 };
    expect(mirrorFromList(group, null)).toEqual({ leader: "a", followers: [{ key: "b", ratio: 2, max: 40, on: true }] });
    // Its own max, else the one the mirror already had, else the group's
    const plain = { ...group, accounts: { a: { risk: 200 } } };
    expect(mirrorFromList(plain, { followers: [{ key: "b", ratio: 1, max: 7, on: true }] }).followers).toEqual([{ key: "b", ratio: 1.5, max: 7, on: true }]);
    expect(mirrorFromList(plain, null).followers[0].max).toBe(10);
    // Held to what the mirror allows, and nothing with no lead
    expect(mirrorFromList({ ...group, accounts: { a: { risk: 10 }, b: { risk: 1000 } } }, null).followers[0].ratio).toBe(20);
    expect(mirrorFromList({ ...group, slots: [{ primary: "", followers: [] }, slots[1], slots[2]] as RiskGroup["slots"] }, null)).toEqual({ leader: null, followers: [] });
  });

  it("knows when the running mirror is what the list asks for", () => {
    const want = { leader: "a", followers: [{ key: "b", ratio: 2, max: 40, on: true }] };
    expect(mirrorInStep(want, { on: true, ...want })).toBe(true);
    expect(mirrorInStep(want, { on: false, ...want })).toBe(false);
    expect(mirrorInStep(want, { on: true, leader: "a", followers: [{ key: "b", ratio: 1, max: 40, on: true }] })).toBe(false);
  });

  it("takes a mirror set up before onto the list: its leader leads leg 1, its followers copy there", () => {
    const old = { leader: "a", followers: [{ key: "d", ratio: 1, max: 10, on: true }, { key: "e", ratio: 1, max: 10, on: false }] };
    expect(adoptMirror(slots, old)![0]).toEqual({ primary: "a", followers: ["b", "d"] });
    // A leader on no leg yet leads leg 1; one on leg 2 cannot be taken on
    expect(adoptMirror(slots, { ...old, leader: "z" })![0]).toEqual({ primary: "z", followers: ["a", "b", "d"] });
    expect(adoptMirror(slots, { ...old, leader: "c" })).toBeNull();
  });
});
