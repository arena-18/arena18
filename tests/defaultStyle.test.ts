import { describe, expect, it } from "vitest";
import { armFromBox } from "@/lib/risksync/boxArm";
import { paperGroup, riskGroup } from "@/lib/risksync/client";
import { getSymbol } from "@/lib/market/symbols";

// Equal division is the Risk-Sync group's default (8 Dec 2026, a user asked), live and paper: a group saved with no
// style reads it too, so its boxes arm in equal division

describe("equal division by default", () => {
  it("is the live and paper groups' style unless one was picked", () => {
    expect(riskGroup.defaults.style).toBe("equal");
    expect(paperGroup.defaults.style).toBe("equal");
    // How a saved group without a style is read (persistentStore fills what it lacks from the defaults)
    const { style: _drop, ...saved } = paperGroup.defaults;
    expect({ ...paperGroup.defaults, ...saved }.style).toBe("equal");
    expect({ ...paperGroup.defaults, ...saved, style: "building" as const }.style).toBe("building");
  });

  it("arms the paper group's box in equal division", () => {
    const box = { side: "long" as const, entry: 23_600, stop: 23_550, target: 23_650, market: false, targetR: 1 };
    const { request } = armFromBox(getSymbol("MNQ"), paperGroup.defaults, box, 23_610, {});
    expect(request.style).toBe("equal");
  });
});
