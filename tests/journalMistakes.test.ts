import { describe, expect, it } from "vitest";
import { mistakeReport, type Mistake } from "@/lib/journal/mistakes";

const trade = (value: number, ...mistakes: Mistake[]) => ({ value, mistakes });

describe("what mistakes cost", () => {
  const entries = [
    trade(2),
    trade(1),
    trade(0),
    trade(-1, "Moved stop"),
    trade(-2, "Moved stop", "Revenge trade"),
    trade(0.5, "Early exit"),
  ];

  it("compares each mistake's trades with the clean ones, costliest first", () => {
    const report = mistakeReport(entries);
    expect(report.clean).toEqual({ trades: 3, avg: 1 });
    expect(report.tagged).toBe(3);
    // Moved stop: 2 trades at -1.5 average, 2.5 below clean each
    expect(report.mistakes.map((m) => [m.mistake, m.trades, m.avg, m.cost])).toEqual([
      ["Moved stop", 2, -1.5, 5],
      ["Revenge trade", 1, -2, 3],
      ["Early exit", 1, 0.5, 0.5],
    ]);
  });

  it("gives no cost when there are no clean trades to compare with", () => {
    expect(mistakeReport([trade(-1, "Oversized")]).mistakes[0].cost).toBeNull();
    expect(mistakeReport([]).mistakes).toEqual([]);
  });
});
