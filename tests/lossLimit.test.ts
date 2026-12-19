import { describe, expect, it } from "vitest";
import { DEFAULT_LOSS_LIMIT, dayResult, limitHits, limitRefusal, limitWords, lossLimitOf } from "@/lib/risksync/lossLimit";
import { applySetupTo, setupOf, type RiskGroup } from "@/lib/risksync/client";

// Each account's loss limit a day (25 Oct 2026)

describe("an account's loss limit", () => {
  it("is its own, else the group's, else $450", () => {
    expect(lossLimitOf(undefined, "a")).toBe(DEFAULT_LOSS_LIMIT);
    expect(lossLimitOf({ lossLimit: 400 }, "a")).toBe(400);
    expect(lossLimitOf({ lossLimit: 400, accounts: { a: { lossLimit: 300 } } }, "a")).toBe(300);
    expect(lossLimitOf({ lossLimit: 400, accounts: { a: { risk: 100 } } }, "a")).toBe(400);
  });

  it("reads the day's result from the balance against the day's first", () => {
    expect(dayResult(49_538, 50_000)).toBe(-462);
    expect(dayResult(null, 50_000)).toBeNull();
    expect(dayResult(50_000, undefined)).toBeNull();
  });

  it("names the accounts at or past their limit, an unknown day never counted", () => {
    const hits = limitHits(
      [
        { key: "a", name: "Tradeify ·0001", today: -212, slot: 1 },
        { key: "b", name: "Lucid ·5521", today: -462, slot: 2 },
        { key: "c", name: "Topstep ·1234", today: -450, slot: 3 },
        { key: "d", name: "Topstep ·9", today: null, slot: 3 },
      ],
      { lossLimit: 450 },
    );
    expect(hits.map((h) => h.key)).toEqual(["b", "c"]);
    expect(limitWords(hits[0])).toBe("Lucid ·5521 (L2) is down $462.00 today, past its $450 loss limit");
    expect(limitWords(hits[1])).toBe("Topstep ·1234 (L3) is down $450.00 today, at its $450 loss limit");
    expect(limitRefusal([hits[0]])).toBe("Lucid ·5521 (L2) is down $462.00 today, past its $450 loss limit: no more trades on it until the 18:00 open. Nothing was sent.");
  });
});

describe("a saved setup", () => {
  it("never keeps or changes a loss limit, so applying one is no way round it", () => {
    const empty = { primary: "", followers: [] };
    const group: RiskGroup = {
      slots: [{ primary: "a", followers: [] }, empty, empty],
      riskPerAccount: 200,
      buffer: 50,
      maxContracts: null,
      accounts: { a: { risk: 150, lossLimit: 300 } },
      lossLimit: 400,
    };
    expect(setupOf(group).accounts).toEqual({ a: { risk: 150 } });
    const setup = { id: "s", name: "Payout", group: { ...setupOf(group), accounts: { a: { risk: 250 }, b: { maxContracts: 5 } } } };
    const applied = applySetupTo(group, setup);
    expect(applied.accounts).toEqual({ a: { risk: 250, lossLimit: 300 }, b: { maxContracts: 5 } });
    expect(applied.lossLimit).toBe(400);
  });
});
