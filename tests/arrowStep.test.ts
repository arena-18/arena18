import { describe, expect, it } from "vitest";
import { arrowStep } from "@/components/replay/playback";
import { et } from "./helpers";

describe("the backtest's arrow keys", () => {
  // Monday 14 Sep 2026, 10:07 New York time
  const at = et(14, 10, 7);

  it("step a candle of the chart by default", () => {
    expect(arrowStep(at, "15m", 1, false, "candle")).toBe(et(14, 10, 15));
    expect(arrowStep(at, "15m", -1, false, "candle")).toBe(et(14, 10, 0));
  });

  it("step a minute at a time on a 15m chart when set to", () => {
    expect(arrowStep(at, "15m", 1, false, 1)).toBe(et(14, 10, 8));
    expect(arrowStep(at, "15m", -1, false, 1)).toBe(et(14, 10, 6));
    // Shift: five of them
    expect(arrowStep(at, "15m", 1, true, 1)).toBe(et(14, 10, 12));
  });

  it("step five minutes on the clock", () => {
    expect(arrowStep(at, "1h", 1, false, 5)).toBe(et(14, 10, 10));
    expect(arrowStep(at, "1h", -1, false, 5)).toBe(et(14, 10, 5));
  });
});
