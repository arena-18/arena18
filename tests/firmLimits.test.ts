import { describe, expect, it } from "vitest";
import { firmLimit, mirrorLiveLimits, standInAccount, withFirmLimits } from "../src/lib/risksync/firmLimits";
import { accountLimits } from "../src/lib/risksync/sizing";

// Topstep's limits as its help centre gives them (29 Sep 2026): Combine
// 5 / 10 / 15 lots, Express Funded Scaling Plan from 2 lots, micros 10 per lot.
const combine50 = { key: "topstepx:1", venue: "topstepx" as const, name: "50KTC-SKU-V2-DLL-10000-1" };
const combine150 = { key: "topstepx:2", venue: "topstepx" as const, name: "150KTC-SKU-V2-DLL-10000-2" };
const express = { key: "topstepx:3", venue: "topstepx" as const, name: "EXPRESS-V2-CT-DLL-10000-3" };
const tradovate = { key: "tradovate:1000:1", venue: "tradovate" as const, name: "FTDFYSLX10000000001" };
const unknown = { key: "tradovate:1000:9", venue: "tradovate" as const, name: "SOMEFIRM-50K-9" };

describe("firm limits", () => {
  it("gives a Topstep Combine its lots, counting micros ten to a lot", () => {
    expect(firmLimit(combine50, "MES")?.contracts).toBe(50);
    expect(firmLimit(combine50, "ES")?.contracts).toBe(5);
    expect(firmLimit(combine150, "MNQ")?.contracts).toBe(150);
    expect(firmLimit(combine50, "MES")?.reason).toContain("5 lots = 50 MES");
  });

  it("gives an Express Funded account the Scaling Plan's lowest level", () => {
    expect(firmLimit(express, "MNQ")?.contracts).toBe(20);
    expect(firmLimit(express, "NQ")?.contracts).toBe(2);
  });

  it("knows nothing about other firms, names or symbols", () => {
    expect(firmLimit(unknown, "MES")).toBeNull();
    expect(firmLimit({ venue: "topstepx", name: "PRAC-V2-1" }, "MES")).toBeNull();
    expect(firmLimit({ venue: "topstepx", name: "75KTC-1" }, "MES")).toBeNull();
    expect(firmLimit(combine50, "SIL")).toBeNull();
  });

  it("fills in firm limits but never over a Max the trader typed", () => {
    const limits = withFirmLimits(
      { maxContracts: 10, accounts: { [express.key]: { maxContracts: 50 }, [combine50.key]: { risk: 500 } } },
      [combine50, express, unknown],
      "MES",
    );
    expect(accountLimits(limits, combine50.key, 200)).toEqual({ risk: 500, cap: 50 });
    expect(accountLimits(limits, express.key, 200)).toEqual({ risk: 200, cap: 50 });
    // An account of a plan this app does not know keeps the group's default
    expect(accountLimits(limits, unknown.key, 200)).toEqual({ risk: 200, cap: 10 });
  });
});

// Lucid and Tradeify (19 Oct 2026), from each account's plan and stage, as their help pages gave them that day
describe("Lucid and Tradeify limits", () => {
  const lucidEval = { key: "tradovate:2:1", venue: "tradovate" as const, name: "LFE01010000000011", balance: 50_400 };
  const lucidFunded = { key: "tradovate:2:2", venue: "tradovate" as const, name: "LFF01010000000002", balance: 51_200 };
  const growth = { key: "tradovate:3:1", venue: "tradovate" as const, name: "TDFYG10000005529", balance: 49_000 };

  it("gives an evaluation its full size from the first trade, in every market", () => {
    expect(firmLimit(lucidEval, "MES")?.contracts).toBe(40);
    expect(firmLimit(lucidEval, "ES")?.contracts).toBe(4);
    expect(firmLimit(lucidEval, "MNQ")?.contracts).toBe(40);
    expect(firmLimit(lucidEval, "MCL")?.contracts).toBe(40);
    expect(firmLimit(lucidEval, "CL")?.contracts).toBe(4);
    expect(firmLimit(growth, "MYM")?.contracts).toBe(40);
    expect(firmLimit(growth, "RTY")?.contracts).toBe(4);
  });

  it("scales a funded account by its profit at the start of the day", () => {
    // Lucid Flex funded: 2 lots under $1,000 profit, 3 to $2,000, then 4
    expect(firmLimit(lucidFunded, "MES")?.contracts).toBe(30);
    expect(firmLimit({ ...lucidFunded, balance: 52_100 }, "MES")?.contracts).toBe(40);
    expect(firmLimit({ ...lucidFunded, balance: 50_500 }, "MES")?.contracts).toBe(20);
    // A win today that crosses $2,000 does not lift it until tomorrow: today's opening balance is what counts
    expect(firmLimit({ ...lucidFunded, balance: 52_100 }, "MES", null, 51_200)?.contracts).toBe(30);
    // Tradeify Select funded: 2 lots, 3 from $1,500, 4 from $2,000
    expect(firmLimit({ ...tradovate, balance: 51_600 }, "MNQ")?.contracts).toBe(30);
    expect(firmLimit({ ...tradovate, balance: 52_000 }, "NQ")?.contracts).toBe(4);
    // With no balance read, the lowest tier
    expect(firmLimit(tradovate, "MES")?.contracts).toBe(20);
  });

  it("takes the plan the trader set on the Health page over the guess from the name", () => {
    const set = firmLimit(lucidEval, "MES", { plan: "lucid-50k-flex", stage: "funded", floor: null });
    expect(set?.contracts).toBe(20);
    expect(set?.reason).not.toContain("Guessed");
    expect(firmLimit(lucidEval, "MES")?.reason).toContain("Guessed from its name");
  });

  it("fills them in for the arm card, a Max typed still winning", () => {
    const limits = withFirmLimits({ maxContracts: 10, accounts: { [growth.key]: { maxContracts: 25 } } }, [lucidEval, growth], "MES");
    expect(accountLimits(limits, lucidEval.key, 200)).toEqual({ risk: 200, cap: 40 });
    expect(accountLimits(limits, growth.key, 200)).toEqual({ risk: 200, cap: 25 });
  });
});

describe("paper accounts with the live legs' limits", () => {
  const paper = [
    { primary: "paper:1", followers: [] },
    { primary: "paper:2", followers: ["paper:4"] },
    { primary: "paper:3", followers: [] },
  ];
  const live = [
    { primary: "tradovate:lucid", followers: ["tradovate:lucid2"] },
    { primary: "topstepx:1", followers: [] },
    { primary: "", followers: [] },
  ];

  it("gives each paper account its live leg lead's max, keeping a Max typed for it", () => {
    const liveLimits = { maxContracts: 10, accounts: { "tradovate:lucid": { maxContracts: 40 }, "topstepx:1": { maxContracts: 50 } } };
    const { limits, from } = mirrorLiveLimits(paper, { maxContracts: 10, accounts: { "paper:4": { maxContracts: 7 } } }, live, liveLimits);
    expect(limits.accounts).toEqual({
      "paper:1": { maxContracts: 40 },
      "paper:2": { maxContracts: 50 },
      "paper:4": { maxContracts: 7 },
    });
    expect(from).toEqual({ "paper:1": "tradovate:lucid", "paper:2": "topstepx:1" });
    // A leg the live group leaves out keeps the paper group's own default
    expect(limits.accounts?.["paper:3"]).toBeUndefined();
  });

  it("takes the live default where the lead has no limit, and reads a signed-out account from its last name", () => {
    const { limits } = mirrorLiveLimits(paper, {}, live, { maxContracts: 10, accounts: {} });
    expect(limits.accounts?.["paper:1"]).toEqual({ maxContracts: 10 });
    expect(standInAccount("tradovate:9", "LFF0506")).toEqual({ key: "tradovate:9", venue: "tradovate", name: "LFF0506" });
    expect(standInAccount("paper:1", "Paper 1")).toBeNull();
  });
});

describe("a plan set on the Accounts page (8 Dec 2026)", () => {
  const combine = { plan: "topstep-50k-standard", stage: "evaluation" as const, floor: null };
  const express = { plan: "topstep-50k-standard", stage: "funded" as const, floor: null };

  it("sizes a paper account as its plan: a 50K Combine's 5 lots", () => {
    expect(firmLimit({ venue: "paper", name: "Paper 1", balance: 0 }, "MNQ", combine)?.contracts).toBe(50);
    expect(firmLimit({ venue: "paper", name: "Paper 1", balance: 0 }, "NQ", combine)?.contracts).toBe(5);
    // No plan: the group's max, as before
    expect(firmLimit({ venue: "paper", name: "Paper 1" }, "MNQ")).toBeNull();
  });

  it("scales a Topstep Express account with its profit, read from the day's opening balance", () => {
    // An Express account starts at a $0 balance
    const account = { venue: "topstepx" as const, name: "EXPRESS-V2-CT-1", balance: 2_500 };
    // $2,500 up at the open: 5 lots
    expect(firmLimit(account, "MES", express, 2_500)?.contracts).toBe(50);
    // Crossing $1,500 today does not count until tomorrow: 2 lots from a $1,200 open
    expect(firmLimit(account, "MES", express, 1_200)?.contracts).toBe(20);
  });

  it("lets a Max typed on the account win", () => {
    const filled = withFirmLimits({ accounts: { "paper:1": { maxContracts: 12 } }, maxContracts: 10 }, [{ key: "paper:1", venue: "paper", name: "Paper 1" }], "MNQ", { "Paper 1": combine });
    expect(filled.accounts?.["paper:1"]?.maxContracts).toBe(12);
  });
});
