import { describe, expect, it } from "vitest";
import { fitToFill, framedSpacing, FRAMED_PX, LEAST_FRAMED, LEAST_FRAMED_PX, MOST_FRAMED } from "@/components/chart/framing";
import { panelsLayout } from "@/components/chart/htfLayer";

describe("framing the latest candles of a timeframe never zoomed", () => {
  it("draws them at a width that reads, more of them on a wider chart", () => {
    expect(framedSpacing(650, 5000)).toBe(FRAMED_PX);
    expect(650 / framedSpacing(650, 5000)).toBe(100);
  });

  it("keeps enough for context on a small chart, and is no wall of them on a wide one", () => {
    expect(200 / framedSpacing(200, 5000)).toBeCloseTo(LEAST_FRAMED);
    // …but never slivers: a phone shows fewer
    expect(framedSpacing(150, 5000)).toBe(LEAST_FRAMED_PX);
    expect(1800 / framedSpacing(1800, 5000)).toBeCloseTo(MOST_FRAMED);
  });

  it("fills the chart with a market's few candles, never blown up", () => {
    expect(framedSpacing(600, 60)).toBe(10);
    expect(framedSpacing(600, 8)).toBe(14);
  });
});

describe("the higher-timeframe panels' room", () => {
  it("is a share of the chart, whatever the zoom: four panels leave a third chart's candles most of it", () => {
    // 655 px is the large chart of three on a 14\" MacBook; the panels start 56 px past the last candle
    const { unit, px } = panelsLayout(655, 4, 3);
    expect(unit).toBeGreaterThanOrEqual(2);
    expect(56 + px).toBeLessThanOrEqual(655 * 0.4);
  });

  it("never draws them larger than they read, and takes nothing with none", () => {
    expect(panelsLayout(2000, 2, 3).unit).toBe(4);
    expect(panelsLayout(900, 0, 3).px).toBe(0);
  });
});

describe("the price range fitted to the trader's stretch", () => {
  it("has the candles fill that share of the height, centred", () => {
    expect(fitToFill(7820, 7880, 0.5)).toEqual({ min: 7790, max: 7910 });
    const tight = fitToFill(7820, 7880, 0.9);
    expect((7880 - 7820) / (tight.max - tight.min)).toBeCloseTo(0.9);
    expect((tight.min + tight.max) / 2).toBe(7850);
  });
});
