import { describe, expect, it } from "vitest";
import { firstRunDue, riskOf } from "@/lib/firstRun";

describe("first run", () => {
  it("opens by itself only on a fresh install", () => {
    expect(firstRunDue(null, null)).toBe(true);
    // Someone's own settings from before it existed: left alone
    expect(firstRunDue(null, JSON.stringify({ symbol: "MES" }))).toBe(false);
    // Finished or skipped
    expect(firstRunDue(JSON.stringify({ doneAt: 1 }), null)).toBe(false);
    expect(firstRunDue(JSON.stringify({ doneAt: null }), null)).toBe(true);
    expect(firstRunDue("not json", null)).toBe(true);
  });

  it("reads a typed risk as whole dollars within reason", () => {
    expect(riskOf("250")).toBe(250);
    expect(riskOf("$1,200")).toBe(1200);
    expect(riskOf(" 199.6 ")).toBe(200);
    expect(riskOf("5")).toBeNull();
    expect(riskOf("50000")).toBeNull();
    expect(riskOf("abc")).toBeNull();
  });
});
