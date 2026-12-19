import { describe, expect, it } from "vitest";
import { brakeScale, brakeSteps, liveBrake } from "@/lib/trading/roomBrake";

// Risk cut near the floor (trading/roomBrake.ts): the steps, and what the Risk-Sync card suggests for a live account

describe("the room brake", () => {
  it("takes the tightest step a room is under", () => {
    const firm = brakeSteps("firm");
    expect([brakeScale(firm, 7), brakeScale(firm, 5), brakeScale(firm, 2.5)]).toEqual([1, 0.5, 0.25]);
    expect(brakeScale(brakeSteps("off"), 0)).toBe(1);
  });

  it("suggests half a funded account's risk under 4 full losses, and back once it has the room", () => {
    const base = { funded: true, groupRisk: 200, buffer: 50, brakedFrom: null };
    // $800 above the floor at $200 + $50: 3.2 losses
    expect(liveBrake({ ...base, room: 800, risk: 200 })).toEqual({ kind: "cut", losses: 3.2, full: 200, risk: 100, under: 4 });
    // Lowered by hand to $100 already: held, counted against its full risk (the group's)
    expect(liveBrake({ ...base, room: 800, risk: 100 })?.kind).toBe("held");
    // Plenty of room, and a risk lowered by hand for other reasons: nothing said
    expect(liveBrake({ ...base, room: 3_000, risk: 100 })).toBeNull();
    // Cut here from $200: back to $200 once it has 4 losses at $200
    expect(liveBrake({ ...base, room: 1_000, risk: 100, brakedFrom: 200 })).toEqual({ kind: "back", losses: 4, full: 200, risk: 200, under: null });
    expect(liveBrake({ ...base, room: 990, risk: 100, brakedFrom: 200 })?.kind).toBe("held");
    // An account at its own $500 risk: its full risk is its own
    expect(liveBrake({ ...base, room: 2_000, risk: 500 })).toMatchObject({ kind: "cut", full: 500, risk: 250 });
    // Evaluations and unknown floors: nothing
    expect(liveBrake({ ...base, funded: false, room: 100, risk: 200 })).toBeNull();
    expect(liveBrake({ ...base, room: null, risk: 200 })).toBeNull();
  });
});
