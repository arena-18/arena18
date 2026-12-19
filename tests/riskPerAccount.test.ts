import { describe, expect, it } from "vitest";
import { riskFor } from "@/components/trade/tradeSettings";
import { getSymbol } from "@/lib/market/symbols";
import { armFromBox } from "@/lib/risksync/boxArm";
import type { RiskGroup } from "@/lib/risksync/client";

describe("risk per account", () => {
  it("takes an account's own risk on the Trade page, else the default", () => {
    const settings = { risk: 200, riskByAccount: { "topstepx:2": 400 } };
    expect(riskFor(settings, "topstepx:2")).toBe(400);
    expect(riskFor(settings, "topstepx:3")).toBe(200);
    expect(riskFor(settings, "paper")).toBe(200);
    expect(riskFor({ risk: 150 }, "topstepx:2")).toBe(150);
  });

  it("sizes each Risk-Sync account at its own risk and max", () => {
    const group: RiskGroup = {
      slots: [
        { primary: "a", followers: ["b"] },
        { primary: "", followers: [] },
        { primary: "", followers: [] },
      ],
      riskPerAccount: 200,
      buffer: 0,
      maxContracts: 10,
      accounts: { b: { risk: 400, maxContracts: 6 } },
    };
    const box = { side: "long" as const, entry: 21_000, stop: 20_980, target: 21_020, market: false, targetR: null };
    const { sizing } = armFromBox(getSymbol("MNQ"), group, box, 21_010, { accounts: group.accounts, maxContracts: group.maxContracts });
    // $40 a contract to the stop: a at $200 takes 5, b at $400 would take 10 but is held to its 6
    expect(sizing.legs.map((l) => [l.account, l.contracts, l.capped])).toEqual([
      ["a", 5, false],
      ["b", 6, true],
    ]);
  });
});
