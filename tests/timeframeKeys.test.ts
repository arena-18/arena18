import { describe, expect, it } from "vitest";
import { keyFor, keysOf, resetKeys, setKey, type TimeframeChoices } from "@/lib/market/timeframeChoices";

const bar: TimeframeChoices = { favourites: ["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"], custom: [] };

describe("the timeframe keys, 5 to 0, - and =, then O and P", () => {
  it("are the first ten favourites until set", () => {
    expect(keysOf(bar)).toEqual(["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"]);
    expect(keysOf({ favourites: ["5m", "1h"], custom: [] })).toEqual(["5m", "1h", null, null, null, null, null, null, null, null]);
    expect(keyFor(bar, "1m")).toBe("5");
    expect(keyFor(bar, "30m")).toBe("0");
    expect(keyFor(bar, "1h")).toBe("-");
    expect(keyFor(bar, "4h")).toBe("=");
    expect(keyFor(bar, "1D")).toBe("O");
    expect(keyFor(bar, "1W")).toBe("P");
    expect(keyFor(bar, "2h")).toBeNull();
  });

  it("take the trader's own, one key at a time, the others staying as they read", () => {
    const set = setKey(setKey(bar, 8, "2h"), 9, "90m");
    expect(keysOf(set)).toEqual(["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "2h", "90m"]);
    expect(keyFor(set, "90m")).toBe("P");
    expect(keysOf(setKey(set, 1, null))).toEqual(["1m", null, "3m", "5m", "15m", "30m", "1h", "4h", "2h", "90m"]);
    expect(setKey(bar, 10, "1h")).toBe(bar);
  });

  it("follow the bar again once reset, and read saved data it cannot draw as no key", () => {
    expect(keysOf(resetKeys(setKey(bar, 0, "4h")))).toEqual(keysOf(bar));
    // Keys saved when there were fewer: those added since have none until set
    expect(keysOf({ ...bar, keys: ["1h", "nonsense" as never, null] })).toEqual(["1h", null, null, null, null, null, null, null, null, null]);
  });
});
