import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { armFromBox, armLabels, outcomesOf, winText } from "@/lib/risksync/boxArm";
import type { RiskGroup } from "@/lib/risksync/client";

// The position box in equal division (8 Dec 2026, a user asked whether it made sense): one leg is in at a time, each
// stopped where the next goes in, so a win pays one leg less the legs stopped before it, never every leg added up, and
// leg 1's own stop is drawn where leg 2 goes in

const MNQ = getSymbol("MNQ");
const group: RiskGroup = {
  slots: [
    { primary: "a", followers: [] },
    { primary: "b", followers: [] },
    { primary: "c", followers: [] },
  ],
  riskPerAccount: 200,
  buffer: 50,
  maxContracts: null,
  accounts: {},
};
const box = { side: "long" as const, entry: 23_600, stop: 23_550, target: 23_650, market: false, targetR: 1 };

describe("the box in equal division", () => {
  const equal = armFromBox(MNQ, { ...group, style: "equal" }, box, 23_610, {});

  it("pays one leg at the target less the legs stopped before it, and loses every leg stopped in turn", () => {
    const o = outcomesOf(equal.sizing, "equal");
    const [l1, l2, l3] = [1, 2, 3].map((slot) => equal.sizing.legs.find((l) => l.slot === slot)!);
    expect(o.equal).toBe(true);
    expect(o.loss).toBeCloseTo(l1.risk + l2.risk + l3.risk);
    const wins = [l1.reward, l2.reward - l1.risk, l3.reward - l1.risk - l2.risk];
    expect(o.winLow).toBeCloseTo(Math.min(...wins));
    expect(o.winHigh).toBeCloseTo(Math.max(...wins));
    // Nowhere near every leg's reward added up
    expect(o.winHigh).toBeLessThan(l1.reward + l2.reward + l3.reward - 1_000);
    // One amount when every leg is sized as close to its risk (+$600 here, 6 MNQ a leg), else the range
    expect(winText(o)).toMatch(/^\+\$[\d,]+( to \+\$[\d,]+)?$/);
  });

  it("tags the box with the win's range and the loss, and draws leg 2 and 3 where the leg before is stopped", () => {
    const labels = armLabels(MNQ, equal);
    expect(labels.target).toMatch(/^TP · \+\$[\d,]+( to \+\$[\d,]+)?$/);
    expect(labels.stop).toMatch(/^SL · −\$[\d,]+ in all$/);
    expect(labels.legs.map((l) => l.slot)).toEqual([2, 3]);
    expect(labels.legs[0].text).toMatch(/^L2 \d+ · 23,58\d\.\d\d · [\d.]+R$/);
    expect(labels.legs[1].text).toMatch(/^L3 /);
    // Each leg's own R at the target, against its own stop: leg 1's is the box's R over a third of the way
    const r = (slot: number) => {
      const leg = equal.sizing.legs.find((l) => l.slot === slot)!;
      return Number((Math.abs(box.target - leg.entry) / Math.abs(leg.entry - leg.stop)).toFixed(1));
    };
    expect(labels.entry.endsWith(` · ${r(1)}R`)).toBe(true);
    expect(labels.legs[0].text).toContain(` · ${r(2)}R`);
    expect(r(1)).toBeGreaterThan(Math.abs(box.target - box.entry) / Math.abs(box.entry - box.stop) + 1);
    // Leg 1's own stop is leg 2's entry
    expect(equal.sizing.legs.find((l) => l.slot === 1)!.stop).toBe(labels.legs[0].price);
  });

  it("keeps building's labels: every leg filled, and rungs without stops", () => {
    const building = armFromBox(MNQ, group, box, 23_610, {});
    const o = outcomesOf(building.sizing, undefined);
    expect(o.equal).toBe(false);
    expect(o.winHigh).toBeCloseTo(building.sizing.legs.reduce((s, l) => s + l.reward, 0));
    const labels = armLabels(MNQ, building);
    expect(labels.target).toMatch(/ if all fill$/);
    expect(labels.stop).toMatch(/ · 3 legs$/);
    expect(labels.legs.every((l) => !l.text.includes("SL"))).toBe(true);
  });
});
