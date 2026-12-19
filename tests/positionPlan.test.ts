import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import {
  catchRs,
  clampTargetR,
  moveHandle,
  newPlan,
  planStats,
  restingEntry,
  shiftPlan,
  sizeForRisk,
  pinnedTarget,
  targetAtR,
  type PositionPlan,
} from "@/lib/trading/positionPlan";

const MES = getSymbol("MES");
const NQ = getSymbol("NQ");
const CL = getSymbol("CL");

describe("position plan", () => {
  it("starts with the stop where asked and the target at 2R", () => {
    expect(newPlan(MES, "long", 7731.3, 16)).toEqual({ side: "long", entry: 7731.25, stop: 7727.25, target: 7739.25 });
    expect(newPlan(MES, "short", 7731.25, 16)).toEqual({ side: "short", entry: 7731.25, stop: 7735.25, target: 7723.25 });
  });

  it("works out risk, reward and R:R in dollars", () => {
    const plan: PositionPlan = { side: "long", entry: 7731.25, stop: 7727.25, target: 7739.25 };
    // 16 ticks x $1.25 = $20 a contract at risk, 32 ticks = $40 reward
    expect(planStats(MES, plan, 3)).toEqual({
      stopTicks: 16,
      targetTicks: 32,
      riskPerContract: 20,
      rewardPerContract: 40,
      risk: 60,
      reward: 120,
      rr: 2,
      problem: null,
    });
  });

  it("sizes to the dollar risk, rounding down", () => {
    const plan: PositionPlan = { side: "short", entry: 20000, stop: 20012.5, target: 19975 };
    // 50 ticks x $5 = $250 a contract
    expect(sizeForRisk(NQ, plan, 1000)).toBe(4);
    expect(sizeForRisk(NQ, plan, 999)).toBe(3);
    expect(sizeForRisk(NQ, plan, 200)).toBe(0);
    expect(planStats(NQ, plan, 0).problem).toBe("The risk is too small for one contract at this stop.");
    // 4 ticks x $1.25 = $5, so $200 is exactly 40
    expect(sizeForRisk(MES, { side: "long", entry: 100, stop: 99, target: 102 }, 200)).toBe(40);
  });

  it("keeps the stop and target on their own side of the entry while dragging", () => {
    const long: PositionPlan = { side: "long", entry: 100, stop: 98, target: 104 };
    expect(moveHandle(MES, long, "stop", 101)).toEqual({ ...long, stop: 99.75 });
    expect(moveHandle(MES, long, "target", 97)).toEqual({ ...long, target: 100.25 });
    expect(moveHandle(MES, long, "entry", 110)).toEqual({ ...long, entry: 103.75 });
    expect(moveHandle(MES, long, "entry", 101.1)).toEqual({ ...long, entry: 101 });

    const short: PositionPlan = { side: "short", entry: 100, stop: 102, target: 96 };
    expect(moveHandle(MES, short, "stop", 90)).toEqual({ ...short, stop: 100.25 });
    expect(moveHandle(MES, short, "target", 120)).toEqual({ ...short, target: 99.75 });
    expect(moveHandle(MES, short, "entry", 50)).toEqual({ ...short, entry: 96.25 });
  });

  it("stays on the tick for contracts with decimal ticks", () => {
    const plan: PositionPlan = { side: "long", entry: 65.4, stop: 65.1, target: 66 };
    expect(moveHandle(CL, plan, "stop", 65.43)).toEqual({ ...plan, stop: 65.39 });
    expect(shiftPlan(CL, plan, 0.123)).toEqual({ side: "long", entry: 65.52, stop: 65.22, target: 66.12 });
  });

  it("flags a plan the market has moved through", () => {
    const plan: PositionPlan = { side: "long", entry: 7726, stop: 7727.25, target: 7739.25 };
    expect(planStats(MES, plan, 1).problem).toBe("The stop must be below the entry.");
  });

  it("enters with a limit when price must come back, a stop when it must break out", () => {
    const long: PositionPlan = { side: "long", entry: 100, stop: 98, target: 104 };
    expect(restingEntry(long, 101)).toEqual({ side: "buy", type: "limit" });
    expect(restingEntry(long, 99)).toEqual({ side: "buy", type: "stop" });
    const short: PositionPlan = { side: "short", entry: 100, stop: 102, target: 96 };
    expect(restingEntry(short, 99)).toEqual({ side: "sell", type: "limit" });
    expect(restingEntry(short, 101)).toEqual({ side: "sell", type: "stop" });
  });
});

describe("1R on a position box", () => {
  it("is the stop's distance again past the entry, either way, on the tick", () => {
    expect(targetAtR(7868.25, 7861.75, 1, 0.25)).toBe(7874.75);
    expect(targetAtR(23659.25, 23676, 1, 0.25)).toBe(23642.5);
    expect(targetAtR(100, 99, 2, 0.25)).toBe(102);
    // A tick of 0.1, with no float dust
    expect(targetAtR(100.1, 99.9, 1, 0.1)).toBeCloseTo(100.3);
  });
});

describe("a target pinned at any R", () => {
  it("takes quarter steps from 0.25R to 10R, as the arm route does", () => {
    expect(clampTargetR(4.5)).toBe(4.5);
    expect(clampTargetR(4.3)).toBe(4.25);
    expect(clampTargetR(0)).toBe(0.25);
    expect(clampTargetR(12)).toBe(10);
  });

  it("catches 1R, the R new boxes start at and the box's own pin, once each", () => {
    expect(catchRs(1)).toEqual([1]);
    expect(catchRs(1.5)).toEqual([1, 1.5]);
    expect(catchRs(1.5, 3)).toEqual([1, 1.5, 3]);
    expect(catchRs(2, 2)).toEqual([1, 2]);
  });
});

describe("a box with its target pinned at 1R", () => {
  it("keeps its target 1R from the entry as it is now, and leaves an unpinned one alone", () => {
    const box = { side: "long" as const, entry: 100, stop: 98, target: 102, targetR: 1 };
    // Taken at market with the price now at 100.5
    expect(pinnedTarget(box, 100.5, 0.25).target).toBe(103);
    expect(pinnedTarget({ ...box, targetR: undefined }, 100.5, 0.25).target).toBe(102);
    expect(pinnedTarget({ ...box, side: "short" as const, stop: 102, target: 98 }, 99.5, 0.25).target).toBe(97);
  });
});
