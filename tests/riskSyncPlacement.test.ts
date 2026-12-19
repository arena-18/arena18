import { describe, expect, it } from "vitest";
import { describeSymbol } from "@/lib/market/symbols";
import { clampPlacement, isThirds, legEntries, sizeRiskSync, THIRDS } from "@/lib/risksync/sizing";

const MES = describeSymbol("MES");

describe("placing legs 2 and 3 before arming", () => {
  it("puts them at thirds by default, or where the trader placed them, on the tick", () => {
    expect(legEntries(7700, 7690, 0.25)).toEqual([7700, 7696.75, 7693.25]);
    expect(legEntries(7700, 7690, 0.25, THIRDS)).toEqual([7700, 7696.75, 7693.25]);
    // A level at 7695 for leg 2 and one at 7692 for leg 3
    expect(legEntries(7700, 7690, 0.25, [0.5, 0.8])).toEqual([7700, 7695, 7692]);
    // Measured from leg 1's actual fill, so a fill away from its price moves them with it
    expect(legEntries(7701, 7690, 0.25, [0.5, 0.8])).toEqual([7701, 7695.5, 7692.25]);
  });

  it("keeps them in order, off leg 1 and clear of the stop", () => {
    expect(clampPlacement([0.5, 0.8])).toEqual([0.5, 0.8]);
    expect(clampPlacement([0.01, 0.6])).toEqual([0.05, 0.6]);
    expect(clampPlacement([0.4, 0.99])).toEqual([0.4, 0.9]);
    // Leg 2 dragged past leg 3 pushes leg 3 on; leg 3 dragged above leg 2 pushes leg 2 back
    expect(clampPlacement([0.7, 0.72], 2)).toEqual([0.7, 0.75]);
    expect(clampPlacement([0.5, 0.48], 3)).toEqual([0.43, 0.48]);
    // Leg 2 dragged to the deepest point leaves room for leg 3 before the limit
    expect(clampPlacement([0.95, 0.9], 2)).toEqual([0.85, 0.9]);
    expect(isThirds(undefined)).toBe(true);
    expect(isThirds([0.5, 0.8])).toBe(false);
  });

  it("sizes each leg for its placed entry, still to the same dollars", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7690,
      target: 7720,
      riskPerAccount: 200,
      buffer: 0,
      slots: [{ primary: "a", followers: [] }, { primary: "b", followers: [] }, { primary: "c", followers: [] }],
      placement: [0.5, 0.8],
    });
    expect(sizing.legs.map((l) => [l.entry, l.contracts, l.risk])).toEqual([
      [7700, 4, 200],
      [7695, 8, 200],
      [7692, 20, 200],
    ]);
  });
});
