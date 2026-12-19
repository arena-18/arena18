import { describe, expect, it } from "vitest";
import { keepView, viewFor } from "@/components/chart/keptView";

// Bars a minute apart from t = 0: a logical position's moment and back
const momentOf = (logical: number) => (logical + 0.5) * 60;
const logicalOf = (moment: number) => moment / 60 - 0.5;

describe("the view carried to another market", () => {
  it("keeps the zoom and the last candle's place at the latest candles", () => {
    // 1,000 candles, 80 in view, the chart's 12 bars of room past the last
    const kept = keepView({ from: 919.5, to: 1011 }, 1000, 12, momentOf);
    expect(kept).toEqual({ kind: "latest", shown: 79.5, past: 0 });
    // The next market has two candles fewer and the same room
    expect(viewFor(kept!, 998, 12, logicalOf)).toEqual({ from: 917.5, to: 1009 });
  });

  it("keeps a last candle dragged to the middle where it was, whatever the next market's room", () => {
    const kept = keepView({ from: 900, to: 1049 }, 1000, 12, momentOf)!;
    expect(kept).toEqual({ kind: "latest", shown: 99, past: 38 });
    expect(viewFor(kept, 1000, 20, logicalOf)).toEqual({ from: 900, to: 1057 });
  });

  it("keeps the same stretch of time back in history", () => {
    const kept = keepView({ from: 300, to: 420 }, 1000, 12, momentOf)!;
    expect(kept.kind).toBe("span");
    // The next market's candles start 10 minutes later, so the same moments sit 10 candles earlier
    const range = viewFor(kept, 990, 12, (moment) => logicalOf(moment) - 10)!;
    expect(range.from).toBeCloseTo(290);
    expect(range.to).toBeCloseTo(410);
  });

  it("keeps nothing with no view or no candles, and shows nothing it cannot", () => {
    expect(keepView(null, 1000, 12, momentOf)).toBeNull();
    expect(keepView({ from: 0, to: 10 }, 0, 12, momentOf)).toBeNull();
    const kept = keepView({ from: 300, to: 420 }, 1000, 12, momentOf)!;
    expect(viewFor(kept, 0, 12, logicalOf)).toBeNull();
    // A stretch wholly before the next market's first candle
    expect(viewFor(kept, 500, 12, (moment) => logicalOf(moment) - 2000)).toBeNull();
    expect(viewFor(kept, 500, 12, () => Number.NaN)).toBeNull();
  });
});

describe("the view carried to another timeframe", () => {
  it("carries nothing at the latest candles: the timeframe frames them at its own zoom", () => {
    expect(keepView({ from: 919.5, to: 1011 }, 1000, 12, momentOf, "moment")).toBeNull();
  });

  it("keeps the moment in the middle of the view back in history, at that timeframe's own zoom", () => {
    const kept = keepView({ from: 300, to: 420 }, 1000, 12, momentOf, "moment")!;
    expect(kept).toEqual({ kind: "moment", middle: momentOf(360) });
    // On 5m the same moment is a fifth as many candles in
    const range = viewFor(kept, 200, 12, (moment) => moment / 300 - 0.5, 70)!;
    expect((range.from + range.to) / 2).toBeCloseTo(momentOf(360) / 300 - 0.5);
    expect(range.to - range.from).toBeCloseTo(70);
  });
});

describe("a centred view that would run past the last candle", () => {
  it("ends at the last candle and the room instead, the zoom kept", async () => {
    const { endAtLatest } = await import("@/components/chart/keptView");
    expect(endAtLatest({ from: 150, to: 270 }, 200, 12)).toEqual({ range: { from: 91, to: 211 }, clamped: true });
    expect(endAtLatest({ from: 20, to: 140 }, 200, 12)).toEqual({ range: { from: 20, to: 140 }, clamped: false });
  });
});
