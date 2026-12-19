import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { stepHolding, stepTighter, stopSteps } from "@/lib/risksync/stopSteps";

// Where leg 1's contracts change as its stop moves (29 Oct 2026): an MES account at $200 with the $50 buffer takes the
// count closest to $200 (8 Dec 2026): 3 contracts on a 15.75 point stop ($236.25) and 2 on a 16 point one ($160, as near
// as 3's $240, an even split staying under).

const MES = getSymbol("MES");
const ES = getSymbol("ES");
const base = { market: MES, mini: null, side: "long" as const, entry: 7500, risk: 200, buffer: 50, cap: null };

describe("stopSteps", () => {
  it("finds the furthest stop each count holds to", () => {
    const steps = stopSteps({ ...base, stop: 7484 });
    // 3 MES while three are nearer $200 than two: to 15.75 points
    expect(steps).toContainEqual({ price: 7484.25, contracts: 3, symbol: "MES", risk: 236.25 });
    // 4 MES to 11.25 points ($225), 2 MES to 25 points ($250, the buffer's edge)
    expect(steps).toContainEqual({ price: 7488.75, contracts: 4, symbol: "MES", risk: 225 });
    expect(steps).toContainEqual({ price: 7475, contracts: 2, symbol: "MES", risk: 250 });
  });

  it("says where the count held now ends and how much tighter takes one more", () => {
    const on16 = stopSteps({ ...base, stop: 7484 });
    expect(stepHolding(on16, 7500, 7484)).toMatchObject({ price: 7475, contracts: 2 });
    expect(stepTighter(on16, 7500, 7484)).toMatchObject({ price: 7484.25, contracts: 3 });
    // A tick nearer, three contracts, and four from 11.25 points
    const on15 = stopSteps({ ...base, stop: 7484.25 });
    expect(stepHolding(on15, 7500, 7484.25)).toMatchObject({ price: 7484.25, contracts: 3 });
    expect(stepTighter(on15, 7500, 7484.25)?.contracts).toBe(4);
  });

  it("reads a short's stops above the entry", () => {
    const steps = stopSteps({ ...base, side: "short", stop: 7515 });
    expect(stepHolding(steps, 7500, 7515)).toMatchObject({ price: 7515.75, contracts: 3 });
  });

  it("finds no step while an account is held to its cap", () => {
    const steps = stopSteps({ ...base, stop: 7488, cap: 2 });
    expect(steps.every((s) => s.contracts <= 2)).toBe(true);
    expect(stepTighter(steps, 7500, 7488)).toBeNull();
  });

  it("counts a mini as ten micros", () => {
    const steps = stopSteps({ ...base, mini: ES, stop: 7495 });
    // One ES to 5 points ($250, the top of the buffer, cheaper than 8 MES); past it MES
    expect(steps).toContainEqual({ price: 7495, contracts: 1, symbol: "ES", risk: 250 });
  });

  it("has none for a stop at the entry or no risk", () => {
    expect(stopSteps({ ...base, stop: 7500 })).toEqual([]);
    expect(stopSteps({ ...base, stop: 7484, risk: 0 })).toEqual([]);
  });
});
