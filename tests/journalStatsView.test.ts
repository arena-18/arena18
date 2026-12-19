import { describe, expect, it } from "vitest";
import type { Idea } from "@/lib/journal/ideas";
import { halfHourOf, inRange, journalStats, wholeTrades } from "@/lib/journal/journalStats";
import { backtestPictures, paperPictures } from "@/lib/journal/tradePictures";

// The journal's Stats tab (4 Dec 2026)

/** Thu 3 Dec 2026, 09:45 New York (EST, UTC−5) */
const T = Date.UTC(2026, 11, 3, 14, 45) / 1000;

const idea = (id: string, r: number | null, change: Partial<Idea> = {}): Idea => ({
  id,
  source: "paper",
  where: "Paper",
  symbol: "MNQ",
  side: "long",
  contracts: 1,
  entryTime: T,
  exitTime: T + 600,
  entry: 100,
  exit: 101,
  pnl: (r ?? 0.5) * 100,
  r,
  date: "2026-12-03",
  pictures: paperPictures("MNQ", T * 1000),
  ...change,
});

describe("the journal's stats", () => {
  it("reads win rate, R a trade, profit factor and the worst run of losses", () => {
    const s = journalStats(
      [
        idea("a", 1, { exitTime: T + 1 }),
        idea("b", -1, { exitTime: T + 2 }),
        idea("c", -1, { exitTime: T + 3 }),
        idea("d", 2, { exitTime: T + 4 }),
        idea("e", 0.02, { exitTime: T + 5 }),
      ],
      {},
    );
    expect(s.all).toMatchObject({ trades: 5, withR: 5, wins: 2, losses: 2, winRate: 0.5, totalR: 1.02, avgR: 0.2 });
    expect([s.avgWinR, s.avgLossR, s.profitFactor, s.bestR, s.worstR, s.worstStreak]).toEqual([1.5, -1, 1.5, 2, -1, 2]);
    expect(s.curve.map((p) => p.r)).toEqual([1, 0, -1, 1, 1.02]);
  });

  it("reads the same figures in dollars when asked, a trade with no stop included (15 Dec 2026)", () => {
    const s = journalStats([idea("a", 1, { exitTime: T + 1 }), idea("b", -1, { exitTime: T + 2 }), idea("c", null, { pnl: -40, exitTime: T + 3 })], { a: { kept: true } }, true);
    expect(s.all).toMatchObject({ trades: 3, withR: 3, wins: 1, losses: 2, totalR: -40, avgR: -13.33, pnl: -40 });
    expect([s.avgWinR, s.avgLossR, s.profitFactor, s.bestR, s.worstR]).toEqual([100, -70, 0.71, 100, -100]);
    expect(s.curve.map((p) => p.r)).toEqual([100, 0, -40]);
    expect(s.plan.kept).toMatchObject({ trades: 1, avgR: 100 });
    expect(s.bySide[0].line.totalR).toBe(-40);
  });

  it("counts a trade with no stop in the dollars and the trade count, not in R", () => {
    const s = journalStats([idea("a", 1), idea("b", null, { pnl: -40 })], {});
    expect(s.all).toMatchObject({ trades: 2, withR: 1, totalR: 1, avgR: 1, pnl: 60, wins: 1, losses: 1 });
  });

  it("sets trades kept by the plan beside those that broke it", () => {
    const s = journalStats([idea("a", 1), idea("b", -1), idea("c", -2), idea("d", 0.5)], { a: { kept: true }, b: { kept: true }, c: { kept: false } });
    expect(s.plan.kept).toMatchObject({ trades: 2, avgR: 0 });
    expect(s.plan.broken).toMatchObject({ trades: 1, avgR: -2 });
    expect(s.plan.unanswered.trades).toBe(1);
  });

  it("puts a trade split in parts together, whichever part ended first", () => {
    const parts = wholeTrades([idea("half", 0.5, { partOf: "t", exitTime: T + 60 }), idea("t", 1, { exitTime: T + 900 })]);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ id: "t", r: 1.5, exitTime: T + 900, contracts: 2 });
  });

  it("cuts trades by half hour from the evening open, weekday, market and side", () => {
    const s = journalStats(
      [idea("a", 1), idea("b", -1, { entryTime: T - 15 * 3600, date: "2026-12-03" }), idea("c", 1, { symbol: "MES", side: "short", date: "2026-12-04" })],
      {},
    );
    expect(halfHourOf(T)).toBe("09:30");
    // 18:45 the evening before sorts first: the trading day opens at 18:00
    expect(s.byTime.map((r) => r.key)).toEqual(["18:30", "09:30"]);
    expect(s.byWeekday.map((r) => r.label)).toEqual(["Thu", "Fri"]);
    expect(s.bySymbol.map((r) => [r.key, r.line.trades])).toEqual([
      ["MES", 1],
      ["MNQ", 2],
    ]);
    expect(s.bySide.map((r) => r.label)).toEqual(["Long", "Short"]);
  });

  it("takes a range ending at the newest trade date", () => {
    const list = [idea("a", 1, { date: "2026-12-03" }), idea("b", 1, { date: "2026-11-20" }), idea("c", 1, { date: "2026-10-01" })];
    expect(inRange(list, "all", "2026-12-03")).toHaveLength(3);
    expect(inRange(list, "month", "2026-12-03").map((i) => i.id)).toEqual(["a"]);
    expect(inRange(list, "30d", "2026-12-03").map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("a trade's pictures", () => {
  it("are kept under what both moments know: a paper position's market and open time, a backtest order's id", () => {
    expect(paperPictures("MNQ", 1796400000000)).toBe("paper-MNQ-1796400000000");
    expect(backtestPictures("order-1")).toBe("bt-order-1");
  });
});
