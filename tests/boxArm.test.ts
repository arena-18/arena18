import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { armFromBox, armLabels } from "@/lib/risksync/boxArm";
import type { RiskGroup } from "@/lib/risksync/client";

const MNQ = getSymbol("MNQ");
const group: RiskGroup = {
  slots: [
    { primary: "a", followers: ["b"] },
    { primary: "c", followers: [] },
    { primary: "d", followers: [] },
  ],
  riskPerAccount: 200,
  buffer: 50,
  maxContracts: 10,
  accounts: {},
};
const box = { side: "long" as const, entry: 21_000, stop: 20_980, target: 21_020, market: false, targetR: 1 };

describe("Risk-Sync from the Trade page's box", () => {
  it("arms the box across the group's legs at thirds, leg 1 resting by where it sits", () => {
    const { request, sizing } = armFromBox(MNQ, group, box, 21_010, { maxContracts: 10 });
    expect(request).toMatchObject({ symbol: "MNQ", side: "long", leaderType: "limit", entry: 21_000, stop: 20_980, placement: [1 / 3, 2 / 3], targetR: 1 });
    expect(sizing.ok).toBe(true);
    expect(sizing.legs.map((l) => [l.slot, l.account])).toEqual([
      [1, "a"],
      [1, "b"],
      [2, "c"],
      [3, "d"],
    ]);
    // $200 on a 20-point stop at $2 a point: 5 MNQ each on leg 1
    expect(sizing.legs[0].contracts).toBe(5);
    expect(armFromBox(MNQ, group, box, 20_990, {}).request.leaderType).toBe("stop");
    expect(armFromBox(MNQ, group, { ...box, market: true }, 21_005, {}).request.leaderType).toBe("market");
  });

  it("puts leg 2 halfway and leaves leg 3 out on two legs", () => {
    const { request, sizing } = armFromBox(MNQ, { ...group, legs: 2 }, box, null, {});
    expect(request.placement).toEqual([0.5, 0.75]);
    expect(request.slots[2]).toBeNull();
    expect(sizing.legs.some((l) => l.slot === 3)).toBe(false);
  });

  it("labels the box with leg 1's contracts across its accounts", () => {
    const labels = armLabels(MNQ, armFromBox(MNQ, group, box, 21_010, {}));
    expect(labels.entry).toMatch(/^L1 BUY LMT 10 · [\d.]+R$/);
    expect(labels.stop).toMatch(/^SL · −\$\d/);
  });

  it("labels a trade every account takes as one like any order: no RS, no leg (15 Dec 2026)", () => {
    const one: RiskGroup = { ...group, slots: [{ primary: "a", followers: ["b"] }, { primary: "", followers: [] }, { primary: "", followers: [] }] };
    const labels = armLabels(MNQ, armFromBox(MNQ, one, box, 21_010, {}));
    expect(labels.entry).toMatch(/^BUY LMT 10 · 21,000\.00 · [\d.]+R$/);
    expect(labels.stop).toMatch(/^SL · −\$[\d,.]+$/);
    expect(labels.target).toMatch(/^TP · \+\$[\d,.]+$/);
    expect(labels.legs).toEqual([]);
  });
});
