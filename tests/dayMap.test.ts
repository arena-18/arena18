import { describe, expect, it } from "vitest";
import { averageRange, dayGaps, dayMapIndicator, smtNames, smtPairsOf, tradingDays, weekOpenIndex } from "@/lib/indicators/dayMap";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import type { LabelDrawing, TableOutput } from "@/lib/indicators/types";

// Thursday 3 Dec 2026, 18:00 New York (23:00 UTC) opens Friday 4 Dec's trade date
const THU_1800 = Date.UTC(2026, 11, 3, 23) / 1000;
const HOUR = 3600;

const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close, volume: 100 });

/** Hourly bars over two trading days: Thursday's (from Wednesday 18:00) and Friday's (from Thursday 18:00) */
function twoDays(): Bar[] {
  const bars: Bar[] = [];
  // Thursday's trade date: 18:00 Wed to 17:00 Thu, high 110 at its 5th bar, low 90 at its 10th
  for (let h = 0; h < 23; h++) {
    const t = THU_1800 - 24 * HOUR + h * HOUR;
    const high = h === 4 ? 110 : 101;
    const low = h === 9 ? 90 : 99;
    bars.push(bar(t, 100, high, low, 100));
  }
  // Friday's: 18:00 Thu on, opening at 102, reaching 112 (past PDH) and holding above PDL
  for (let h = 0; h < 8; h++) {
    const t = THU_1800 + h * HOUR;
    bars.push(bar(t, 102, h === 3 ? 112 : 103, 101, 102));
  }
  return bars;
}

describe("Day map", () => {
  it("splits the bars into trading days from 18:00, with their highs and lows", () => {
    const days = tradingDays(twoDays());
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ first: 0, last: 22, high: 110, highAt: 4, low: 90, lowAt: 9 });
    expect(days[1]).toMatchObject({ first: 23, high: 112, low: 101, open: 102 });
  });

  it("averages the complete days' ranges, leaving today and a partly loaded first day out", () => {
    const day = (key: number, high: number, low: number) => ({ key, first: 0, last: 0, high, low, highAt: 0, lowAt: 0, open: 0 });
    // The first day may be cut short by the loaded bars; the last is today
    expect(averageRange([day(1, 5, 4), day(2, 20, 10), day(3, 30, 10), day(4, 99, 0)], 14)).toBe(15);
    expect(averageRange([day(1, 20, 10), day(2, 99, 0)], 14)).toBe(10);
    expect(averageRange([day(1, 20, 10)], 14)).toBeNull();
  });

  it("finds the week's opening bar, Sunday 18:00", () => {
    const sunday1800 = Date.UTC(2026, 10, 29, 23) / 1000;
    const bars = [bar(sunday1800 - 3 * 86400, 1, 1, 1, 1), bar(sunday1800, 5, 6, 4, 5), bar(sunday1800 + 86400, 7, 8, 6, 7)];
    expect(weekOpenIndex(bars, tradingDays(bars))).toBe(1);
  });

  it("finds fair value gaps and where price traded through them", () => {
    const bars = [bar(0, 10, 11, 9, 11), bar(1, 11, 15, 11, 15), bar(2, 15, 16, 13, 16), bar(3, 16, 17, 14, 15), bar(4, 15, 15, 10, 10)];
    // Bar 0's high 11 under bar 2's low 13: a bullish gap 11-13, traded through by bar 4's low
    expect(dayGaps(bars, 0, 0.5)).toEqual([{ bull: true, from: 0, to: 4, top: 13, bottom: 11 }]);
    // Too small to count
    expect(dayGaps(bars, 0, 5)).toEqual([]);
    // A box ends at the first candle back into it, not only one through it
    const touched = [bar(0, 10, 11, 9, 11), bar(1, 11, 15, 11, 15), bar(2, 15, 16, 13, 16), bar(3, 16, 17, 12.5, 15), bar(4, 15, 15, 10, 10)];
    expect(dayGaps(touched, 0, 0.5)[0]).toMatchObject({ from: 0, to: 3 });
  });

  it("reads the Dow against NQ and ES, as his YM chart names them", () => {
    expect(smtPairsOf("YM")).toEqual(["NQ", "ES"]);
    expect(smtPairsOf("MYM")).toEqual(["MNQ", "MES"]);
    expect(smtPairsOf("SI")).toEqual(["GC"]);
  });

  it("names an SMT by the markets that parted ways with this one", () => {
    const smt = {
      dir: 1 as const,
      a: 0,
      b: 5,
      aPrice: 10,
      bPrice: 9,
      ownTook: true,
      took: [{ name: "SI", from: 10, to: 9 }],
      held: [
        { name: "GC", from: 10, to: 11 },
        { name: "XAG", from: 1, to: 2 },
      ],
      voided: false,
    };
    expect(smtNames(smt, "SI")).toBe("GC/XAG");
    expect(smtNames({ ...smt, took: smt.held, held: smt.took }, "SI")).toBe("GC/XAG");
  });

  it("draws the day's levels and says which markets took PDH and PDL", () => {
    const bars = twoDays();
    const pair = bars.map((b) => ({ ...b, high: b.high - 5, low: b.low - 20 }));
    const out = dayMapIndicator.compute(
      {
        bars,
        timeframe: "1h",
        symbol: getSymbol("SI"),
        palette: {
          text: "#000000",
          muted: "#888888",
          background: "#ffffff",
          candleUpBody: "#fff",
          candleUpBorder: "#000",
          candleDownBody: "#000",
          candleDownBorder: "#000",
        },
        related: { GC: pair },
      },
      dayMapIndicator.defaults,
    );
    const names = (out.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label" && d.name === true).map((d) => d.text);
    expect(names).toEqual(expect.arrayContaining(["PDH", "PDL", "D.O."]));
    // Names at one price share a line: here yesterday's middle and the week's open are both 100
    expect(names).toContain("EQ · WO");
    const sweeps = (out.tables ?? []).find((t: TableOutput) => t.position === "top-right")!;
    expect(sweeps.rows[0].map((c) => c.text)).toEqual(["", "SI", "GC"]);
    // SI took PDH (112 past 110), and so did GC (its PDH 105, its high today 107)
    expect(sweeps.rows[1].map((c) => c.text)).toEqual(["PDH", "✓", "✓"]);
    // Neither went under its PDL
    expect(sweeps.rows[2].map((c) => c.text)).toEqual(["PDL", "✗", "✗"]);
    expect((out.tables ?? []).some((t) => t.position === "bottom-center")).toBe(true);
  });
});
