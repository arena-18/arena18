import { describe, expect, it } from "vitest";
import { showsFrame, tradeFrame, TRADE_FRAME_PAD } from "@/components/chart/framing";
import { oneRLevel } from "@/components/chart/positionBox";
import { newBox, startingStop } from "@/lib/trading/boxDrag";
import { sizeForRisk } from "@/lib/trading/positionPlan";
import { getSymbol } from "@/lib/market/symbols";

const MNQ = getSymbol("MNQ");
const CL = getSymbol("CL");

describe("a new box's stop starts where the risk can afford it", () => {
  it("keeps the chart's usual distance when a contract fits it", () => {
    // 40 MNQ points is $80 a contract: within $200
    expect(startingStop(MNQ, 40, 200)).toBe(40);
  });

  it("comes in to the furthest stop one contract fits (a 5m chart at the open: 283 points)", () => {
    const away = startingStop(MNQ, 283, 200);
    expect(away).toBe(100);
    const box = newBox(MNQ, "long", 25000, away, 0, 1.5);
    expect(sizeForRisk(MNQ, box, 200)).toBe(1);
    // As it was: no contract, so the card opened on "The risk is too small"
    expect(sizeForRisk(MNQ, newBox(MNQ, "long", 25000, 283, 0, 1.5), 200)).toBe(0);
  });

  it("works in each market's own tick", () => {
    // Crude: $10 a tick, so $200 is 20 ticks of 0.01
    expect(startingStop(CL, 0.6, 200)).toBeCloseTo(0.2, 6);
  });

  it("leaves the usual distance with no risk to go by, or one too small for any box", () => {
    expect(startingStop(MNQ, 283, null)).toBe(283);
    expect(startingStop(MNQ, 283, 0)).toBe(283);
    // $1 is two ticks of MNQ: tighter than a box can be drawn
    expect(startingStop(MNQ, 283, 1)).toBe(283);
  });
});

describe("the prices framed on a trade", () => {
  it("runs from its lowest level to its highest with room on both sides", () => {
    const frame = tradeFrame([25000, 24980, 25030]);
    expect(frame).toEqual({ from: 24980 - 50 * TRADE_FRAME_PAD, to: 25030 + 50 * TRADE_FRAME_PAD });
  });

  it("takes in the price now and passes over levels a trade has not got", () => {
    expect(tradeFrame([25000, null, 25030, 24990, undefined])).toEqual({ from: 24990 - 40 * TRADE_FRAME_PAD, to: 25030 + 40 * TRADE_FRAME_PAD });
  });

  it("has nothing to frame with one level, or none", () => {
    expect(tradeFrame([25000])).toBeNull();
    expect(tradeFrame([25000, 25000])).toBeNull();
    expect(tradeFrame([])).toBeNull();
  });

  it("knows a scale already showing the frame, so the key puts the fit back", () => {
    const frame = { from: 100, to: 200 };
    expect(showsFrame({ from: 100.5, to: 199.2 }, frame)).toBe(true);
    expect(showsFrame({ from: 80, to: 240 }, frame)).toBe(false);
    expect(showsFrame(null, frame)).toBe(false);
  });
});

describe("the 1R tick", () => {
  it("marks 1R on the way to a further target, long and short", () => {
    expect(oneRLevel(100, 90, 115)).toBe(110);
    expect(oneRLevel(100, 110, 70)).toBe(90);
  });

  it("is left out when the target is at or near 1R, or a level is missing", () => {
    expect(oneRLevel(100, 90, 110)).toBeNull();
    expect(oneRLevel(100, 90, 111)).toBeNull();
    expect(oneRLevel(100, null, 115)).toBeNull();
    expect(oneRLevel(100, 90, null)).toBeNull();
  });

  it("is left out when the stop is on the target's side of the entry", () => {
    expect(oneRLevel(100, 102, 115)).toBeNull();
  });
});
