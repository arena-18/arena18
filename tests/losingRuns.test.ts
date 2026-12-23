import { describe, expect, it } from "vitest";
import { factsOf } from "@/lib/journal/facts";
import type { Idea, IdeaNote } from "@/lib/journal/ideas";
import { losingRun, readModel, runKind, runOdds, runText, stopHabits, usualRun } from "@/lib/journal/losingRuns";
import { modelsOf, tradesOf, type Model } from "@/lib/journal/models";

// The count to a hundred, the losing-run odds and when the trader stops (22 Dec 2026)

const T = Date.UTC(2026, 11, 3, 14, 45) / 1000;
const DAY = 86_400;

/** The nth trade of a day, half an hour apart, ten minutes long */
const trade = (day: number, nth: number, r: number | null, change: Partial<Idea> = {}): Idea => ({
  id: `${day}-${nth}`,
  source: "live",
  where: "Live",
  symbol: "MNQ",
  side: "long",
  contracts: 1,
  entryTime: T + day * DAY + nth * 1800,
  exitTime: T + day * DAY + nth * 1800 + 600,
  entry: 100,
  exit: 101,
  pnl: (r ?? 0) * 200,
  r,
  date: new Date((T + day * DAY) * 1000).toISOString().slice(0, 10),
  pictures: "p",
  ...change,
});
const facts = (ideas: Idea[], notes: Record<string, IdeaNote> = {}) => factsOf(ideas, notes);
const oneADay = (rs: number[]) => rs.map((r, i) => trade(i, 0, r));

describe("the odds of a losing run", () => {
  it("matches every way short stretches can go, counted out", () => {
    for (const [win, length, trades] of [[0.45, 3, 10], [0.6, 2, 8], [0.3, 4, 12]] as const) {
      let seen = 0;
      for (let bits = 0; bits < 2 ** trades; bits++) {
        const row = Array.from({ length: trades }, (_, i) => ((bits >> i) & 1 ? "W" : "L")).join("");
        const wins = row.split("W").length - 1;
        if (row.includes("L".repeat(length))) seen += win ** wins * (1 - win) ** (trades - wins);
      }
      expect(runOdds(win, length, trades)).toBeCloseTo(seen, 10);
    }
  });

  it("is under the shortcut's for long runs, and never leaves 0 to 1", () => {
    expect(Math.round(runOdds(0.45, 8, 100) * 100)).toBe(31);
    expect(Math.round(runOdds(0.45, 10, 100) * 100)).toBe(10);
    expect(Math.round(runOdds(0.7, 4, 100) * 100)).toBe(43);
    expect(runOdds(0.5, 12, 10)).toBe(0);
    expect(runOdds(0, 5, 10)).toBeCloseTo(1);
    expect(runOdds(1, 1, 100)).toBe(0);
  });

  it("names the run to expect", () => {
    expect([0.45, 0.5, 0.6, 0.7].map((w) => usualRun(w, 100))).toEqual([6, 6, 4, 3]);
    expect(usualRun(1, 100)).toBe(0);
  });

  it("tells a usual run from a rare one", () => {
    expect(runKind(2, 0.45, 60)).toBe("usual");
    expect(runKind(8, 0.45, 60)).toBe("long");
    expect(runKind(11, 0.45, 60)).toBe("rare");
    expect(runText(2, 0.45, 60)).toBe("2 in a row. Normal: expect a run of about 6 somewhere in 100 trades.");
    expect(runText(6, 0.45, 60)).toContain("about the run to expect");
    expect(runText(1, 0.45, 60)).toMatch(/^One loss\. Normal/);
    expect(runText(11, 0.45, 60)).toContain("rare");
  });
});

describe("the losing run of the journal's trades", () => {
  it("counts up to the last trade, a level one neither ending it nor adding to it", () => {
    expect(losingRun(facts(oneADay([1, -1, -1, 0.01, -1])))).toEqual({ now: 3, most: 3 });
    expect(losingRun(facts(oneADay([-1, -1, 1])))).toEqual({ now: 0, most: 2 });
    expect(losingRun([])).toEqual({ now: 0, most: 0 });
  });
});

describe("what a model's trades may say", () => {
  it("plans for the low end while there are few", () => {
    const m = readModel(facts(oneADay([1, 1, 1, -1, 1, 1, -1, 1, 1]), { "0-0": { kept: true }, "1-0": { kept: false } }));
    expect(m).toMatchObject({ trades: 9, wins: 7, losses: 2, asked: 2, kept: 1, stage: "early", verdict: null });
    expect(m.range!.map((v) => Math.round(v * 100))).toEqual([50, 92]);
    expect(m.plan).toBe(m.range![0]);
    expect(m.needs).toBeCloseTo(0.5);
  });

  it("uses its own rate from twenty, and gives a verdict only at a hundred", () => {
    const rows = (n: number, everyLoss: number) => facts(oneADay(Array.from({ length: n }, (_, i) => (i % everyLoss === 0 ? -1 : 1))));
    expect(readModel(rows(30, 3))).toMatchObject({ stage: "counting", verdict: null, plan: 20 / 30 });
    expect(readModel(rows(100, 4)).verdict).toBe("works");
    expect(readModel(rows(100, 2)).verdict).toBe("unclear");
    expect(readModel(facts(oneADay(Array.from({ length: 100 }, (_, i) => (i % 4 === 0 ? 1 : -1))))).verdict).toBe("loses");
  });

  it("plans for nothing on the first few, where one loss would mean a win rate near zero", () => {
    expect(readModel(facts(oneADay([-1]))).plan).toBeNull();
    expect(readModel(facts(oneADay([1, -1, 1, 1]))).plan).toBeNull();
    expect(readModel(facts(oneADay([1, -1, 1, 1, 1]))).plan).not.toBeNull();
  });

  it("says nothing with no trades", () => {
    expect(readModel([])).toMatchObject({ trades: 0, rate: null, range: null, plan: null, needs: null, stage: "early", verdict: null });
  });
});

describe("models", () => {
  const all = facts(oneADay([1, -1, 1, -1]));
  const two: Model[] = [
    { id: "a", name: "A", from: 0 },
    { id: "b", name: "B", from: T + 2 * DAY },
  ];
  it("gives each its own trades, every one to somebody", () => {
    expect(tradesOf(all, two, "a").map((f) => f.idea.id)).toEqual(["0-0", "1-0"]);
    expect(tradesOf(all, two, "b").map((f) => f.idea.id)).toEqual(["2-0", "3-0"]);
    expect(tradesOf(all, modelsOf([]), "first")).toHaveLength(4);
    expect(tradesOf(all, two, "gone")).toEqual([]);
  });
});

describe("when the trader stops", () => {
  it("counts each moment the day stood green or red with nothing on", () => {
    // Red then on (a loss), stopped red; green and stopped; red, on to a win that turned it green, stopped
    const h = stopHabits(facts([trade(0, 0, -1), trade(0, 1, -1), trade(1, 0, 1), trade(2, 0, -1), trade(2, 1, 2)]), null);
    expect([h.green.stopped, h.green.wentOn, h.red.stopped, h.red.wentOn]).toEqual([2, 0, 1, 2]);
    expect(h.red.taken.map((f) => f.idea.id)).toEqual(["0-1", "2-1"]);
    expect(h.green.taken).toEqual([]);
    expect(h.ready).toBe(false);
  });

  it("does not call today's last trade a stop", () => {
    const list = facts([trade(0, 0, 1)]);
    expect(stopHabits(list, list[0].idea.date).green.stopped).toBe(0);
    expect(stopHabits(list, "2030-01-01").green.stopped).toBe(1);
  });

  it("leaves out a trade closed while another was on, and counts two closed together once", () => {
    const pair = [trade(0, 0, -1), trade(0, 1, -1, { entryTime: T + 60, exitTime: T + 900 })];
    expect(stopHabits(facts(pair), null).red).toMatchObject({ stopped: 1, wentOn: 0, taken: [] });
    const same = [trade(0, 0, -1), trade(0, 1, -1, { entryTime: T, exitTime: T + 600 })];
    expect(stopHabits(facts(same), null).red).toMatchObject({ stopped: 1, wentOn: 0 });
  });

  it("reads a day in dollars when a trade has no stop to read R from, and is ready at ten of each", () => {
    expect(stopHabits(facts([trade(0, 0, 1), trade(0, 1, null, { pnl: -500 })]), null).red.stopped).toBe(1);
    const many = Array.from({ length: 20 }, (_, i) => trade(i, 0, i % 2 ? 1 : -1));
    expect(stopHabits(facts(many), null).ready).toBe(true);
  });
});
