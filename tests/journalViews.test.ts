import { describe, expect, it } from "vitest";
import type { Idea } from "@/lib/journal/ideas";
import { accountDays, accountWeek, dayToShow, weekGroups } from "@/lib/journal/journalViews";

const idea = (id: string, date: string, r: number | null, pnl: number, hour = 15): Idea => ({
  id,
  source: "live",
  where: "Risk-Sync",
  symbol: "MES",
  side: "short",
  contracts: 1,
  entryTime: Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`) / 1000,
  exitTime: Date.parse(`${date}T${String(hour).padStart(2, "0")}:30:00Z`) / 1000,
  entry: 1,
  exit: 1,
  pnl,
  r,
  date,
  pictures: id,
});

const ideas = [idea("a", "2026-12-04", 1.5, 597), idea("b", "2026-12-11", -1, -1074), idea("c", "2026-12-11", 0.5, 62, 17), idea("d", "2026-11-25", 1.5, 597)];

describe("the journal's views", () => {
  it("shows the day picked, else the month's newest traded day", () => {
    expect(dayToShow(ideas, 2026, 11, null)).toBe("2026-12-11");
    expect(dayToShow(ideas, 2026, 11, "2026-12-04")).toBe("2026-12-04");
    // A day of another month, or one with no trades, falls back
    expect(dayToShow(ideas, 2026, 11, "2026-11-25")).toBe("2026-12-11");
    expect(dayToShow(ideas, 2026, 9, null)).toBeNull();
  });

  it("sets a week of each account's own dollars beside its month", () => {
    const own: Record<string, Idea[]> = {
      L1: [idea("a1", "2026-12-04", null, 300), idea("b1", "2026-12-11", null, -440), idea("b3", "2026-12-11", null, 40.25)],
      L2: [idea("b2", "2026-12-11", null, -440)],
      none: [idea("x", "2026-10-21", null, 300)],
    };
    const days = accountDays([{ key: "L1", name: "·0271" }, { key: "L2", name: "·3696" }, { key: "none", name: "·0014" }], (k) => own[k]);
    const table = accountWeek(days, "2026-12-07", 2026, 11);
    expect(table.dates).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    // An account that traded in neither the week nor the month has no row
    expect(table.rows.map((r) => r.key)).toEqual(["L1", "L2"]);
    expect(table.rows[0]).toMatchObject({ days: [null, null, null, null, -399.75], week: -399.75, month: -99.75 });
    expect(table).toMatchObject({ days: [null, null, null, null, -839.75], week: -839.75, month: -539.75 });
  });

  it("keeps a week whole across two months", () => {
    const days = accountDays([{ key: "L1", name: "·0271" }], () => [idea("a", "2026-11-30", null, 100), idea("b", "2026-12-01", null, 50)]);
    const table = accountWeek(days, "2026-11-30", 2026, 11);
    expect(table.rows[0]).toMatchObject({ days: [100, 50, null, null, null], week: 150, month: 50 });
  });

  it("groups the ideas by week, newest first", () => {
    const weeks = weekGroups(ideas, {});
    expect(weeks.map((w) => w.start)).toEqual(["2026-12-07", "2026-11-30", "2026-11-23"]);
    expect(weeks[0].ideas.map((i) => i.id)).toEqual(["c", "b"]);
    expect(weeks[0].tally.r).toBe(-0.5);
  });
});
