import { describe, expect, it } from "vitest";
import { ideasFromJournal, ideasFromRuns, inDollars, monthDays, outcomeOf, rText, tally, tradeDate, weekStart, type Idea } from "@/lib/journal/ideas";
import type { JournalTrade } from "@/lib/journal/store";
import type { BacktestRun } from "@/lib/backtest/run";
import { et } from "./helpers";

const paper = (change: Partial<JournalTrade> = {}): JournalTrade => ({
  id: "p1",
  source: "paper",
  symbol: "MNQ",
  side: "long",
  qty: 2,
  entryTime: et(14, 9, 45) * 1000,
  exitTime: et(14, 10, 5) * 1000,
  entryPrice: 100,
  exitPrice: 115,
  pnl: 60,
  setup: "",
  tags: [],
  notes: "",
  rating: null,
  fills: [],
  stop: 90,
  ...change,
});

const idea = (id: string, date: string, r: number | null, pnl = (r ?? 0) * 200): Idea => ({
  id,
  pictures: `paper-MNQ-${id}`,
  source: "paper",
  where: "Paper",
  symbol: "MNQ",
  side: "long",
  contracts: 1,
  entryTime: 0,
  exitTime: 0,
  entry: 0,
  exit: 0,
  pnl,
  r,
  date,
});

describe("the journal's trades", () => {
  it("reads a paper trade in R of the stop it went in with", () => {
    const [trade] = ideasFromJournal([paper()]);
    expect(trade).toMatchObject({ r: 1.5, pnl: 60, date: "2026-09-14", source: "paper" });
    expect(ideasFromJournal([paper({ side: "short", entryPrice: 100, exitPrice: 104, stop: 108 })])[0].r).toBe(-0.5);
    expect(ideasFromJournal([paper({ stop: undefined })])[0].r).toBeNull();
    expect(ideasFromJournal([paper({ fees: 3 })])[0].pnl).toBe(57);
  });

  it("reads a backtest's trades from its finished mornings", () => {
    const run = {
      id: "r",
      symbol: "MES",
      mornings: [
        { date: "2026-09-02", orders: [], day: null, results: [{ id: "t1", side: "short", contracts: 3, fillTime: 1, exitTime: 2, fill: 10, exit: 9, pnl: 15, r: 1, reason: "target" }] },
        { date: "2026-09-03", orders: [], day: null },
      ],
    } as unknown as BacktestRun;
    expect(ideasFromRuns([run], () => "Topstep · MES")).toEqual([
      expect.objectContaining({ id: "t1", source: "backtest", where: "Topstep · MES", symbol: "MES", date: "2026-09-02", r: 1 }),
    ]);
  });

  it("keeps a backtest idea's legs as trades of their own where the run kept their times (15 Dec 2026)", () => {
    const legs = [
      { slot: 1, contracts: 5, fill: 100, exit: 115, pnl: 150, r: 0.5, fillTime: 60, exitTime: 180, stop: 90 },
      { slot: 2, contracts: 7, fill: 90, exit: 115, pnl: 350, r: 1.167, fillTime: 120, exitTime: 180, stop: 70 },
    ];
    const result = { id: "t1", side: "long", contracts: 5, fillTime: 60, exitTime: 180, fill: 100, exit: 115, pnl: 150, r: 0.5, reason: "target", legs };
    const order = { id: "t1", stop: 70, target: 115, targetR: null };
    const run = { id: "r", symbol: "MNQ", mornings: [{ date: "2026-09-02", orders: [order], day: null, results: [result] }] } as unknown as BacktestRun;
    const [idea] = ideasFromRuns([run], () => "Risk-Sync");
    expect(idea.legs).toEqual([
      { slot: 1, entryTime: 60, exitTime: 180, entry: 100, exit: 115, stop: 90, target: 115, contracts: 5, pnl: 150, r: 1.5 },
      { slot: 2, entryTime: 120, exitTime: 180, entry: 90, exit: 115, stop: 70, target: 115, contracts: 7, pnl: 350, r: 1.25 },
    ]);
    // A run played before the times were kept has none to show
    const old = { ...run, mornings: [{ ...run.mornings[0], results: [{ ...result, legs: legs.map(({ fillTime: _f, exitTime: _e, stop: _s, ...l }) => l) }] }] } as unknown as BacktestRun;
    expect(ideasFromRuns([old], () => "Risk-Sync")[0].legs).toBeUndefined();
  });

  it("counts the 18:00 open as the next trade date", () => {
    expect(tradeDate(et(14, 17, 59))).toBe("2026-09-14");
    expect(tradeDate(et(14, 18, 0))).toBe("2026-09-15");
  });

  it("calls a trade within 0.05R level", () => {
    expect(outcomeOf({ r: 1, pnl: 200 })).toBe("win");
    expect(outcomeOf({ r: -0.04, pnl: -8 })).toBe("flat");
    expect(outcomeOf({ r: null, pnl: -8 })).toBe("loss");
  });
});

describe("weeks and months", () => {
  it("adds up R and the plan kept, leaving trades without R to their dollars", () => {
    const t = tally([idea("a", "2026-09-14", 1.5), idea("b", "2026-09-14", -1), idea("c", "2026-09-15", null, 40)], { a: { kept: true }, b: { kept: false } });
    expect(t).toEqual({ count: 3, r: 0.5, withoutR: 1, pnlWithoutR: 40, pnl: 140, answered: 2, kept: 1, broken: 1 });
  });

  it("reads a tally in dollars when asked, every trade by its dollars (15 Dec 2026)", () => {
    const t = tally([idea("a", "2026-09-14", 1.5), idea("b", "2026-09-14", -1), idea("c", "2026-09-15", null, 40)], { a: { kept: true } });
    expect(inDollars(t)).toMatchObject({ count: 3, withoutR: 3, pnlWithoutR: 140, pnl: 140, answered: 1, kept: 1 });
  });

  it("starts weeks on Monday and lays a month out in whole weeks of weekdays", () => {
    expect(weekStart("2026-09-17")).toBe("2026-09-14");
    expect(weekStart("2026-09-14")).toBe("2026-09-14");
    const weeks = monthDays([idea("a", "2026-09-14", 1)], {}, 2026, 8);
    // September 2026 starts on a Tuesday: the first week begins Monday 31 Aug
    expect(weeks[0][0]).toMatchObject({ date: "2026-08-31", inMonth: false });
    expect(weeks.flat().find((d) => d.date === "2026-09-14")?.tally.r).toBe(1);
    expect(weeks.at(-1)![0].date).toBe("2026-09-28");
    expect(rText(-1)).toBe("−1.00R");
  });
});
