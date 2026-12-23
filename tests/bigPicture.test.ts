import { describe, expect, it } from "vitest";
import { aboutWhen, exampleHundred,  nextMilestone, reachedBy, runReminder, runsText } from "@/lib/journal/bigPicture";
import { factsOf } from "@/lib/journal/facts";
import type { Idea, IdeaNote } from "@/lib/journal/ideas";

// The next milestone, and the hundred trades a losing run sits in (23 Dec 2026)

const DAY = 86_400;
const T = Date.UTC(2026, 11, 7, 14, 45) / 1000; // Monday
const trade = (date: string, r: number, id = date): Idea => {
  const at = Date.parse(`${date}T14:45:00Z`) / 1000;
  return { id, source: "live", where: "Live", symbol: "MNQ", side: "long", contracts: 1, entryTime: at, exitTime: at + 600, entry: 100, exit: 101, pnl: r * 200, r, date, pictures: "p" };
};
/** One a weekday from Monday 7 Dec 2026 */
const daily = (rs: number[], notes: Record<string, IdeaNote> = {}) => {
  const dates: string[] = [];
  for (let at = T; dates.length < rs.length; at += DAY) if (new Date(at * 1000).getUTCDay() % 6) dates.push(new Date(at * 1000).toISOString().slice(0, 10));
  return factsOf(rs.map((r, i) => trade(dates[i], r)), notes);
};

describe("an example hundred", () => {
  it("has the win rate asked for, the run to expect, and ends where the sums say", () => {
    for (const [win, usual] of [[0.5, 6], [0.6, 4], [0.7, 3]] as const) {
      const one = exampleHundred(win, 1.5);
      expect(one.won).toHaveLength(100);
      expect(one.won.filter(Boolean)).toHaveLength(win * 100);
      expect(one.most).toBe(usual);
      expect(one.line[99]).toBeCloseTo(win * 100 * 1.5 - (1 - win) * 100);
      expect(exampleHundred(win, 1.5)).toEqual(one);
    }
  });

  it("marks each run of four or more where it sits", () => {
    const { won, runs } = exampleHundred(0.5, 1.5, 3);
    for (const r of runs) {
      expect(r.length).toBeGreaterThanOrEqual(4);
      expect(won.slice(r.from, r.from + r.length).some(Boolean)).toBe(false);
      expect(won[r.from - 1] ?? true).toBe(true);
      expect(won[r.from + r.length] ?? true).toBe(true);
    }
    const count = won.map((w) => (w ? "W" : "L")).join("").split("W").filter((s) => s.length >= 4).length;
    expect(runs).toHaveLength(count);
    expect(exampleHundred(0.5, 1.5, 4).won).not.toEqual(won);
  });

  it("says its runs in words", () => {
    expect([[4], [4, 6], [4, 5, 6], [4, 4, 5, 7], [4, 4, 4, 4]].map(runsText)).toEqual(["4 losses in a row", "4 and 6 losses in a row", "4, 5 and 6 losses in a row", "4 losing runs of 4 to 7", "4 losing runs of 4"]);
  });
});

describe("the next milestone", () => {
  it("goes 20, 50, 100, then none", () => {
    expect([0, 9, 20, 49, 50, 99, 100].map(nextMilestone)).toEqual([20, 20, 50, 50, 100, 100, null]);
  });

  it("is reached at the pace traded, weekdays only", () => {
    // Nine in nine weekdays, 7 to 17 Dec: eleven more weekdays on is Friday 1 Jan
    expect(reachedBy(daily(Array(9).fill(1)), 20, "2026-12-17")).toBe("2027-01-01");
    // The same nine with four weekdays off since: slower
    expect(reachedBy(daily(Array(9).fill(1)), 20, "2026-12-23")! > "2027-01-08").toBe(true);
    expect(reachedBy(daily([1, 1, 1]), 20, "2026-12-09")).toBeNull();
  });

  it("is said roughly", () => {
    expect(["2027-01-05", "2027-01-14", "2027-01-29"].map(aboutWhen)).toEqual(["early January", "mid-January", "late January"]);
  });
});

describe("the reminder on the Trade page", () => {
  const ten = [1.5, -1, 1.5, 1.5, -1, 1.5, 1.5, -1];
  it("speaks up in a run of two or more, and goes with a win", () => {
    expect(runReminder(daily(ten))).toBeNull();
    expect(runReminder(daily([...ten, -1]))).toMatch(/^2 losses in a row is normal/);
    expect(runReminder(daily([...ten, -1, 1.5]))).toBeNull();
  });

  it("does not call a broken plan or a rare run normal", () => {
    const facts = daily([...ten, -1]);
    const last = facts[facts.length - 1].idea.id;
    expect(runReminder(daily([...ten, -1], { [last]: { kept: false } }))).toBeNull();
    expect(runReminder(daily([...Array(25).fill(1.5), ...Array(8).fill(-1)]))).toBeNull();
  });
});
