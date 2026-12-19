import { describe, expect, it } from "vitest";
import { stepTimeframe } from "@/lib/market/timeframeSteps";

describe("stepping through the favourite timeframes", () => {
  const favourites = ["5m", "1m", "1h", "15m", "3m", "1D"] as const;
  it("goes one favourite shorter or longer, in order of length", () => {
    expect(stepTimeframe(favourites, "5m", -1)).toBe("3m");
    expect(stepTimeframe(favourites, "5m", 1)).toBe("15m");
    expect(stepTimeframe(favourites, "1h", 1)).toBe("1D");
  });
  it("stops at either end", () => {
    expect(stepTimeframe(favourites, "1m", -1)).toBeNull();
    expect(stepTimeframe(favourites, "1D", 1)).toBeNull();
  });
  it("from a timeframe that is not a favourite, takes the nearest one that way", () => {
    expect(stepTimeframe(favourites, "30m", -1)).toBe("15m");
    expect(stepTimeframe(favourites, "30m", 1)).toBe("1h");
    expect(stepTimeframe(favourites, "4h", 1)).toBe("1D");
  });
});
