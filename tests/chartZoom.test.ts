import { describe, expect, it } from "vitest";
import { withZoom, zoomOf, type ChartZoom } from "@/lib/chartZoom";

const none: ChartZoom = { byTimeframe: {} };

describe("each timeframe's own zoom", () => {
  it("keeps a zoom for its timeframe alone, on every chart", () => {
    const state = withZoom(withZoom(none, "1m", 0, { px: 11.234 }), "1h", 0, { px: 5 });
    expect(zoomOf(state, "1m", 0)).toEqual({ px: 11.23 });
    expect(zoomOf(state, "1m", 2)).toEqual({ px: 11.23 });
    expect(zoomOf(state, "1h", 0)).toEqual({ px: 5 });
    expect(zoomOf(state, "5m", 0)).toEqual({});
  });

  it("keeps a price stretch for the chart it was made on, each let go on its own", () => {
    const state = withZoom(withZoom(none, "5m", 0, { px: 8 }), "5m", 1, { fill: 0.4 });
    expect(zoomOf(state, "5m", 1)).toEqual({ px: 8, fill: 0.4 });
    expect(zoomOf(state, "5m", 0)).toEqual({ px: 8 });
    const plain = withZoom(state, "5m", 1, { fill: null });
    expect(zoomOf(plain, "5m", 1)).toEqual({ px: 8 });
    expect(withZoom(plain, "5m", 0, { px: null })).toEqual(none);
  });

  it("holds both to what can be read, and takes a full height as the plain fit", () => {
    expect(zoomOf(withZoom(none, "1m", 0, { px: 0.2, fill: 0.01 }), "1m", 0)).toEqual({ px: 1.5, fill: 0.12 });
    expect(withZoom(none, "1m", 0, { fill: 1.4 })).toEqual(none);
    expect(zoomOf({ byTimeframe: { "1m": { px: Number.NaN } } }, "1m", 0)).toEqual({});
  });
});
