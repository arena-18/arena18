import { describe, expect, it } from "vitest";
import { aggregateBars } from "@/lib/market/aggregate";
import { groupContaining, newGroupName, PRESET_GROUPS, sessionChange } from "@/lib/market/marketGroup";
import { SYMBOLS } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";

// Monday 28 Sep 2026, 17:50 ET (21:50 UTC): the last minutes of one session, then the 18:00 open of the next
const MONDAY_1750 = Date.UTC(2026, 8, 28, 21, 50) / 1000;

function minutes(): Bar[] {
  const bars: Bar[] = [];
  // 16:50 to 16:59 at 100 up to 109, then 18:00 to 18:29 opening at 110 and rising a point a minute
  for (let i = 0; i < 10; i++) bars.push({ time: MONDAY_1750 - 3600 + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1 });
  for (let i = 0; i < 30; i++) bars.push({ time: MONDAY_1750 + 600 + i * 60, open: 110 + i, high: 111 + i, low: 109 + i, close: 111 + i, volume: 1 });
  return bars;
}

describe("a market group", () => {
  it("puts each market in its group, the one last used first where it is in two", () => {
    const group = (symbol: string, last: string | null = null) => groupContaining(PRESET_GROUPS, symbol, last)?.name ?? null;
    expect(group("MES")).toBe("Index micros");
    expect(group("RTY")).toBe("Index minis");
    expect(group("CL")).toBe("Energy");
    expect(group("RB")).toBe("Energy");
    expect(group("RB", "Micro crude")).toBe("Micro crude");
    expect(group("MCL", "Energy")).toBe("Micro crude");
    expect(group("MGC")).toBe("Micro gold");
    expect(groupContaining([{ name: "Mine", symbols: ["GC"] }], "NQ", null)).toBeNull();
    // Every standard group's markets are charted here, and none has more than keys 1-4 reach
    for (const g of PRESET_GROUPS) {
      expect(g.symbols.length).toBeLessThanOrEqual(4);
      for (const symbol of g.symbols) expect(SYMBOLS.some((s) => s.symbol === symbol)).toBe(true);
    }
  });

  it("names a new group so it does not clash", () => {
    expect(newGroupName(PRESET_GROUPS)).toBe("My group");
    expect(newGroupName([...PRESET_GROUPS, { name: "My group", symbols: [] }])).toBe("My group 2");
  });

  it("measures each market's move since the 18:00 ET open, on any timeframe", () => {
    const ones = minutes();
    // 18:29 closes at 140, against the 18:00 open at 110
    expect(sessionChange(ones, "1m", null)).toBeCloseTo(140 / 110 - 1, 10);
    expect(sessionChange(aggregateBars(ones, "15m"), "15m", null)).toBeCloseTo(140 / 110 - 1, 10);
    expect(sessionChange(aggregateBars(ones, "1D"), "1D", null)).toBeCloseTo(140 / 110 - 1, 10);
    // Before 18:00 it is the session before: 109 against its first bar here, which opened at 100
    expect(sessionChange(ones.slice(0, 10), "1m", null)).toBeCloseTo(0.09, 10);
  });

  it("measures at a replay's moment", () => {
    // 18:05: bars through 18:04, which closed at 115
    expect(sessionChange(minutes(), "1m", MONDAY_1750 + 900)).toBeCloseTo(115 / 110 - 1, 10);
    expect(sessionChange([], "1m", null)).toBeNull();
  });
});

describe("the markets added for the groups", () => {
  it("count money by CME's tick values", async () => {
    const { getSymbol, pnlForMove } = await import("@/lib/market/symbols");
    // RTY: 0.10 points = $5.00, so a point is $50
    expect(pnlForMove(getSymbol("RTY"), "long", 2650, 2651, 1)).toBe(50);
    // MCL: 100 barrels, $0.01 = $1.00, so a dollar is $100
    expect(pnlForMove(getSymbol("MCL"), "short", 71.5, 70.5, 2)).toBe(200);
    // RB and HO: 42,000 gallons, $0.0001 = $4.20, so a cent a gallon is $420
    expect(pnlForMove(getSymbol("RB"), "long", 2.0512, 2.0612, 1)).toBe(420);
    expect(pnlForMove(getSymbol("HO"), "short", 2.3501, 2.3526, 3)).toBe(-315);
  });
});
