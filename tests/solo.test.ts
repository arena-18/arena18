import { describe, expect, it } from "vitest";
import { lossLeaves, soloGroup } from "@/lib/risksync/solo";
import type { RiskGroup } from "@/lib/risksync/client";

const group: RiskGroup = {
  slots: [
    { primary: "a", followers: ["b"] },
    { primary: "c", followers: [] },
    { primary: "d", followers: [] },
  ],
  riskPerAccount: 200,
  buffer: 50,
  maxContracts: 10,
  accounts: { x: { risk: 150, maxContracts: 5 } },
  style: "equal",
};

describe("one account", () => {
  it("trades leg 1 on that account alone, at its risk, leaving the group's other settings", () => {
    const g = soloGroup(group, "x", 300);
    expect(g.slots[0]).toEqual({ primary: "x", followers: [] });
    expect(g.slots[1].primary).toBe("");
    expect(g.slots[2].primary).toBe("");
    expect(g.riskPerAccount).toBe(300);
    expect(g.accounts.x).toEqual({ risk: 300, maxContracts: 5 });
    expect(g.style).toBe("building");
    expect(group.slots[0].primary).toBe("a");
  });

  it("says what a full loss leaves the account", () => {
    expect(lossLeaves({ room: 1000, dayLeft: 900 }, 200, 50)).toEqual({ room: 750, losses: 4, dayLeft: 650, breaks: false, tight: false });
    expect(lossLeaves({ room: 600, dayLeft: null }, 200, 50)).toMatchObject({ losses: 2, tight: true, breaks: false });
    expect(lossLeaves({ room: 200, dayLeft: null }, 200, 50)).toMatchObject({ room: -50, breaks: true });
    expect(lossLeaves({ room: 2000, dayLeft: 100 }, 200, 50)).toMatchObject({ dayLeft: -150, breaks: true });
    expect(lossLeaves({ room: null, dayLeft: null }, 200, 50)).toMatchObject({ room: null, losses: null, breaks: false, tight: false });
  });
});
