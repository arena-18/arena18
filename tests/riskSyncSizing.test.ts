import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { bufferedContracts, HALVES, inMarketContracts, isEven, legEntries, sizeRiskSync, sizesText, sizeText, sizeWithMinis, type Slot } from "@/lib/risksync/sizing";

const MES = getSymbol("MES");
const three = (a: string, b: string, c: string): Slot[] => [
  { primary: a, followers: [] },
  { primary: b, followers: [] },
  { primary: c, followers: [] },
];

describe("Risk-Sync sizing", () => {
  it("matches the copier documentation's worked example", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "short",
      entry1: 7764,
      stop: 7775.75,
      target: 7753.25,
      riskPerAccount: 176.25,
      buffer: 50,
      slots: three("lucid", "tradeify", "topstep"),
    });
    expect(sizing.ok).toBe(true);
    expect(sizing.legs.map((l) => [l.slot, l.account, l.entry, l.contracts, l.risk])).toEqual([
      [1, "lucid", 7764, 3, 176.25],
      [2, "tradeify", 7768, 5, 193.75],
      [3, "topstep", 7771.75, 9, 180],
    ]);
  });

  it("puts legs 2 and 3 at even thirds toward the stop, on the tick", () => {
    expect(legEntries(7700, 7690, 0.25)).toEqual([7700, 7696.75, 7693.25]);
    expect(legEntries(7764, 7775.75, 0.25)).toEqual([7764, 7768, 7771.75]);
  });

  it("takes the count closest to the risk, never past risk + buffer", () => {
    // $38.75 a contract: 5 is $193.75, nearer $176.25 than 4 ($155) and inside the buffer
    expect(bufferedContracts(176.25, 38.75, 50)).toBe(5);
    expect(bufferedContracts(176.25, 38.75, 0)).toBe(4);
    // An exact fit stays put
    expect(bufferedContracts(176.25, 58.75, 50)).toBe(3);
    // $48 a contract on $200: 4 ($192) is nearer than 5 ($240), though 5 is inside the buffer
    expect(bufferedContracts(200, 48, 50)).toBe(4);
    // $120 on $200: 2 ($240) is nearer than 1 ($120)
    expect(bufferedContracts(200, 120, 50)).toBe(2);
    // Too little for one: one only when it stays within the buffer
    expect(bufferedContracts(200, 240, 50)).toBe(1);
    expect(bufferedContracts(200, 260, 50)).toBe(0);
  });

  it("gives followers the same entry and size as their leg", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7690,
      target: 7720,
      riskPerAccount: 200,
      buffer: 0,
      slots: [
        { primary: "a", followers: ["a2"] },
        { primary: "b", followers: [] },
        null,
      ],
    });
    expect(sizing.legs.map((l) => [l.account, l.role, l.entry, l.contracts, l.rr])).toEqual([
      ["a", "primary", 7700, 4, 2],
      ["a2", "follower", 7700, 4, 2],
      ["b", "primary", 7696.75, 5, 3.44],
    ]);
  });

  it("refuses a stop typed with a missing decimal, a wrong-side target, and a missing leader", () => {
    const base = { info: MES, side: "long" as const, entry1: 7700, riskPerAccount: 200, buffer: 0 };
    expect(sizeRiskSync({ ...base, stop: 770, target: null, slots: three("a", "b", "c") }).flags[0].message).toMatch(
      /Stop 770 is .* from the entry/,
    );
    expect(sizeRiskSync({ ...base, stop: 7690, target: 7680, slots: three("a", "b", "c") }).ok).toBe(false);
    expect(sizeRiskSync({ ...base, stop: 7690, target: null, slots: [null, null, null] }).flags[0].message).toBe(
      "Choose the account for leg 1.",
    );
  });

  it("refuses the same account twice, and a budget too small for one contract", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7690,
      target: null,
      riskPerAccount: 20,
      buffer: 0,
      slots: three("a", "a", "c"),
    });
    expect(sizing.ok).toBe(false);
    expect(sizing.flags.map((f) => f.message)).toContain("The same account is in the group twice.");
    expect(sizing.flags.map((f) => f.message)).toContain("Leg 1 · a: $20.00 is not enough for one contract ($50.00 each).");
  });

  it("warns when the stop is too close for the legs to step deeper", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7699.75,
      target: null,
      riskPerAccount: 200,
      buffer: 0,
      slots: three("a", "b", "c"),
    });
    expect(sizing.flags.some((f) => f.level === "warn" && /not deeper/.test(f.message))).toBe(true);
  });
  it("lets one account risk its own dollars while the rest use the group's", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7690,
      target: 7720,
      riskPerAccount: 200,
      buffer: 0,
      slots: three("lucid", "tradeify", "topstep"),
      limits: { accounts: { topstep: { risk: 500 } } },
    });
    // Leg 3 at 7693.25: $16.25 a contract, so $500 buys 30 and $200 would have bought 12
    expect(sizing.legs.map((l) => [l.account, l.contracts, l.budget, l.risk])).toEqual([
      ["lucid", 4, 200, 200],
      ["tradeify", 5, 200, 168.75],
      ["topstep", 30, 500, 487.5],
    ]);
  });

  it("holds an account to its contract limit and says what that does to its risk", () => {
    const sizing = sizeRiskSync({
      info: MES,
      side: "long",
      entry1: 7700,
      stop: 7690,
      target: 7720,
      riskPerAccount: 200,
      buffer: 0,
      slots: three("lucid", "tradeify", "topstep"),
      limits: { maxContracts: 10, accounts: { tradeify: { maxContracts: 3 } } },
      nameOf: (account) => account.toUpperCase(),
    });
    expect(sizing.legs.map((l) => [l.account, l.contracts, l.capped])).toEqual([
      ["lucid", 4, false],
      ["tradeify", 3, true],
      ["topstep", 10, true],
    ]);
    expect(sizing.ok).toBe(true);
    expect(sizing.flags.map((f) => f.message)).toEqual([
      "Leg 2 · TRADEIFY: held to its limit of 3 contracts, so it risks $101.25, not $200.00.",
      "Leg 3 · TOPSTEP: held to its limit of 10 contracts, so it risks $162.50, not $200.00.",
    ]);
  });
});

describe("Risk-Sync sizing by risk style", () => {
  const info = MES;
  const base = {
    info,
    side: "long" as const,
    entry1: 7700,
    stop: 7690,
    target: 7720,
    riskPerAccount: 200,
    buffer: 0,
    slots: [
      { primary: "a", followers: [] },
      { primary: "b", followers: [] },
      { primary: "c", followers: [] },
    ],
  };

  it("decreasing gives every leg leg 1's contracts, so the deeper legs risk less", () => {
    const sized = sizeRiskSync({ ...base, style: "decreasing" });
    expect(sized.legs.map((l) => l.contracts)).toEqual([4, 4, 4]);
    // 4 contracts over 10, 6.75 and 3.25 points at $5
    expect(sized.legs.map((l) => l.risk)).toEqual([200, 135, 65]);
    expect(sized.legs.every((l) => l.stop === 7690)).toBe(true);
  });

  it("equal division stops each leg at the next leg's entry and sizes it over its own part", () => {
    const sized = sizeRiskSync({ ...base, style: "equal" });
    expect(sized.legs.map((l) => l.stop)).toEqual([7696.75, 7693.25, 7690]);
    // 3.25, 3.5 and 3.25 points: 12, 11 and 12 contracts for $200
    expect(sized.legs.map((l) => l.contracts)).toEqual([12, 11, 12]);
    expect(sized.legs[0].rr).toBeCloseTo(20 / 3.25, 2);
    // With leg 3 left out, leg 2 takes the shared stop
    const two = sizeRiskSync({ ...base, style: "equal", slots: [base.slots[0], base.slots[1], null] });
    expect(two.legs.map((l) => l.stop)).toEqual([7696.75, 7690]);
  });
});

describe("minis where they fit (option C, 19 Oct 2026)", () => {
  const ES = { symbol: "ES", ratio: 10 };
  // MES is $5 a point, ES $50: each account $200, up to $250 with the buffer
  const at = (points: number, cap: number | null = null) => sizeWithMinis(points * 5, 200, 50, cap, ES);

  it("takes the mini when it fits the risk within the buffer and costs less in commissions", () => {
    // 4 points: 10 MES or 1 ES, both $200
    expect(at(4)).toEqual({ contracts: 1, capped: false, mini: "ES" });
    // 4.5 points: 1 ES ($225) over 9 MES ($202.50): within $50 of the risk, a third of the commissions
    expect(at(4.5)).toEqual({ contracts: 1, capped: false, mini: "ES" });
    // 1.25 points: 3 ES ($187.50, nearer $200 than 4 ES's $250) over 32 MES ($200)
    expect(at(1.25)).toEqual({ contracts: 3, capped: false, mini: "ES" });
    // 3 points: 1 ES ($150) is $50 under, still within the buffer, over 13 MES ($195)
    expect(at(3)).toEqual({ contracts: 1, capped: false, mini: "ES" });
    // 2 points: 20 MES or 2 ES
    expect(at(2)).toEqual({ contracts: 2, capped: false, mini: "ES" });
  });

  it("stays in micros when the mini would pass risk + buffer, or fall short of risk − buffer", () => {
    // 6 points: 7 MES ($210); 1 ES would be $300
    expect(at(6)).toEqual({ contracts: 7, capped: false, mini: null });
    // 3.2 points: 1 ES ($160) less than $200 − $30 with a $30 buffer; 12 MES ($192)
    expect(sizeWithMinis(16, 200, 30, null, ES)).toEqual({ contracts: 12, capped: false, mini: null });
    // No mini to use: micros as before
    expect(sizeWithMinis(20, 200, 50, null, null)).toEqual({ contracts: 10, capped: false, mini: null });
  });

  it("keeps micros where a mini saves nothing in commissions", () => {
    // 2.5 points on a $40 risk: 3 MES ($37.50), a mini $125 is past risk + buffer anyway; on $100 with $50: 8 MES or 1 ES
    // ($125): one ES costs 3.5 micros' commissions, less than 8
    expect(sizeWithMinis(12.5, 100, 50, null, ES)).toEqual({ contracts: 1, capped: false, mini: "ES" });
    // 30 points on $500: 3 MES ($450) or 1 ES ($1,500, too much)
    expect(sizeWithMinis(150, 500, 100, null, ES)).toEqual({ contracts: 3, capped: false, mini: null });
  });

  it("holds the minis to a tenth of a cap counted in micros (the firm's lots)", () => {
    // 1 point: 40 MES held to 30; 3 ES, the same 30 MES of risk
    expect(at(1, 30)).toEqual({ contracts: 3, capped: true, mini: "ES" });
  });

  it("sizes each account's leg as one kind, and counts it back in micros", () => {
    const sized = sizeRiskSync({
      info: MES,
      mini: getSymbol("ES"),
      side: "long",
      entry1: 7700,
      stop: 7696,
      target: 7704,
      riskPerAccount: 200,
      buffer: 50,
      slots: three("a", "c", "d"),
    });
    expect(sized.legs.map((l) => [l.account, l.entry, sizeText(l), l.risk])).toEqual([
      ["a", 7700, "1 ES", 200],
      // 2.75 points: 15 MES ($206.25); 1 ES ($137.50) is less, 2 ($275) too much
      ["c", 7698.75, "15", 206.25],
      // 1.25 points: 3 ES ($187.50) over 32 MES ($200): within the buffer, a third of the commissions
      ["d", 7697.25, "3 ES", 187.5],
    ]);
    expect(sized.legs.map((l) => inMarketContracts(MES, l))).toEqual([10, 15, 30]);
  });
});

describe("two legs, leg 2 halfway (2 Nov 2026)", () => {
  const two: (Slot | null)[] = [{ primary: "a", followers: [] }, { primary: "b", followers: [] }, null];
  const base = { info: MES, side: "long" as const, entry1: 7700, stop: 7690, target: 7720, riskPerAccount: 200, buffer: 0, slots: two, placement: HALVES };

  it("puts leg 2 halfway between leg 1's entry and the stop, with no leg 3", () => {
    const sized = sizeRiskSync(base);
    expect(sized.ok).toBe(true);
    // Leg 1 over 10 points ($50 a contract): 4; leg 2 at 7695, over 5 ($25): 8
    expect(sized.legs.map((l) => [l.slot, l.entry, l.contracts, l.stop])).toEqual([
      [1, 7700, 4, 7690],
      [2, 7695, 8, 7690],
    ]);
  });

  it("in equal division stops leg 1 at leg 2's halfway entry, each over its own half", () => {
    const sized = sizeRiskSync({ ...base, style: "equal" });
    expect(sized.legs.map((l) => [l.slot, l.entry, l.contracts, l.stop])).toEqual([
      [1, 7700, 8, 7695],
      [2, 7695, 8, 7690],
    ]);
  });

  it("reads halves as even on two legs and not on three", () => {
    expect(isEven(HALVES, 2)).toBe(true);
    expect(isEven(undefined, 2)).toBe(false);
    expect(isEven(HALVES, 3)).toBe(false);
    expect(isEven(undefined, 3)).toBe(true);
  });
});

describe("sizesText (8 Dec 2026)", () => {
  it("adds legs up by kind, the market's own as a bare count when alone", () => {
    expect(sizesText(MES, [{ contracts: 3 }, { contracts: 4 }])).toBe("7");
    expect(sizesText(MES, [{ contracts: 2, symbol: "ES" }, { contracts: 1, symbol: "ES" }])).toBe("3 ES");
    expect(sizesText(MES, [{ contracts: 2, symbol: "ES" }, { contracts: 4 }])).toBe("2 ES + 4 MES");
  });
});
