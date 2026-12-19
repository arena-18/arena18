import { describe, expect, it } from "vitest";
import { LANE_GAP, LANE_PX, laneAt, stackTags, wickCatch } from "@/components/chart/tradeLane";

describe("the trade lane", () => {
  it("sits just past the last candle, the same width on any timeframe", () => {
    expect(laneAt(600, 1400)).toEqual({ left: 600 + LANE_GAP, right: 600 + LANE_GAP + LANE_PX });
  });
  it("sits at the right edge with no room beside the last candle, or none in view", () => {
    expect(laneAt(1390, 1400).right).toBe(1396);
    expect(laneAt(5000, 1400).right).toBe(1396);
    expect(laneAt(null, 1400).right).toBe(1396);
    // Over the candles there: lines and tags alone
    expect(laneAt(1390, 1400).over).toBe(true);
    expect(laneAt(600, 1400).over).toBeUndefined();
  });
  it("takes less than half of a narrow chart", () => {
    const lane = laneAt(50, 300);
    expect(lane.right - lane.left).toBe(126);
  });
});

describe("the lane's tags", () => {
  it("stay on their lines where there is room", () => {
    expect(stackTags([100, 200, 300], 1, 21)).toEqual([100, 200, 300]);
  });
  it("step clear of the entry's, which stays put", () => {
    expect(stackTags([195, 200, 203, 206], 1, 21)).toEqual([179, 200, 221, 242]);
  });
  it("keep a level off the chart at its edge, the rest making room", () => {
    expect(stackTags([-500, 20, 40], 1, 21, 12, 800)).toEqual([12, 33, 54]);
    expect(stackTags([100, 790, 4000], 1, 21, 12, 800)).toEqual([100, 779, 800]);
  });
});

describe("a level dragged over a candle", () => {
  // A pixel a point, upside down as a chart is
  const y = (price: number) => 1000 - price;
  const bar = { high: 120, low: 100 };
  it("puts a stop a tick past the wick", () => {
    expect(wickCatch(bar, y, 905, "stop", "long", 0.25)).toEqual({ price: 99.75, name: "under the low", tip: 100 });
    expect(wickCatch(bar, y, 878, "stop", "short", 0.25)).toEqual({ price: 120.25, name: "over the high", tip: 120 });
  });
  it("puts a target or an entry on it", () => {
    expect(wickCatch(bar, y, 882, "target", "long", 0.25)?.price).toBe(120);
  });
  it("catches nothing away from both tips", () => {
    expect(wickCatch({ high: 200, low: 100 }, y, 850, "stop", "long", 0.25)).toBeNull();
  });
});
