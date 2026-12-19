import { describe, expect, it } from "vitest";
import type { Idea, IdeaPart } from "@/lib/journal/ideas";
import { shiftWeek, weekCurve, weekScopes, weekSummary } from "@/lib/journal/weekCard";
import { WEEK_STYLES, weekLabel, weekNumber, weekStyleOf } from "@/components/journal/weekCardPaint";

const part = (slot: number, account: string, pnl: number, role: "leg" | "copy" = "leg"): IdeaPart => ({ slot, role, account, name: account.toUpperCase(), contracts: 1, entry: 1, exit: 1, pnl, risk: 200 });
const idea = (id: string, date: string, r: number | null, parts: IdeaPart[], extra: Partial<Idea> = {}): Idea => ({
  id, source: "live", where: "Risk-Sync", symbol: "MES", side: "short", contracts: 1,
  entryTime: Date.parse(`${date}T15:00:00Z`) / 1000, exitTime: Date.parse(`${date}T15:30:00Z`) / 1000,
  entry: 1, exit: 1, pnl: parts.reduce((s, p) => s + p.pnl, 0), r, date, pictures: id, parts, ...extra,
});

// The trader's week shape: L1 on a, L2 on b, the copier's copy of L1 on c
const ideas = [
  idea("mon", "2026-12-07", 1.5, [part(1, "a", 300), part(1, "c", 297, "copy")]),
  idea("thu", "2026-12-10", 0.5, [part(1, "a", -200), part(2, "b", 460), part(1, "c", -198, "copy")]),
  idea("fri", "2026-12-11", -1.01, [part(1, "a", -202), part(2, "b", -202), part(1, "c", -198, "copy")]),
  idea("last", "2026-12-04", 1.5, [part(1, "a", 300)]),
];

describe("the week card", () => {
  it("offers everyone, each leg and each account", () => {
    const s = weekScopes(ideas, "2026-12-07");
    expect(s.map((x) => x.label)).toEqual(["All accounts", "L1", "L2", "A", "C", "B"]);
    expect(s[1].names).toEqual(["A", "C"]);
  });

  it("reads everyone as the ideas, in R", () => {
    const w = weekSummary(ideas, "2026-12-07", { kind: "all" });
    expect(w.entries.map((e) => e.id)).toEqual(["mon", "thu", "fri"]);
    expect(w.r).toBe(0.99);
    expect(w.hasR).toBe(true);
    expect(w.days.map((d) => d.entries.length)).toEqual([1, 0, 0, 1, 1]);
    expect([w.won, w.green, w.red, w.traded]).toEqual([2, 2, 1, 3]);
  });

  it("reads a leg as its accounts' dollars over what they risked", () => {
    const l2 = weekSummary(ideas, "2026-12-07", { kind: "leg", slot: 2 });
    expect(l2.entries.map((e) => [e.id, e.usd, e.r])).toEqual([["thu", 460, 2.3], ["fri", -202, -1.01]]);
    const l1 = weekSummary(ideas, "2026-12-07", { kind: "leg", slot: 1 });
    expect(l1.entries[0]).toMatchObject({ usd: 597, r: 1.49 });
    expect(weekCurve(l1, "usd")).toEqual([0, 597, 597, 597, 199, -201]);
  });

  it("falls back to dollars when a trade has no R", () => {
    const trip = idea("trip", "2026-12-08", null, [], { pnl: 1059.36, account: "a", where: "A" });
    const all = weekSummary([...ideas, trip], "2026-12-07", { kind: "all" });
    expect(all.hasR).toBe(false);
    const a = weekSummary([...ideas, trip], "2026-12-07", { kind: "account", account: "a" });
    expect(a.entries.map((e) => e.id)).toEqual(["mon", "trip", "thu", "fri"]);
    expect(a.usd).toBe(957.36);
    expect(shiftWeek("2026-12-07", -1)).toBe("2026-11-30");
  });

  it("names a week by its dates and its number in the year", () => {
    expect(weekLabel("2026-12-14")).toBe("Dec 14–18");
    expect(weekLabel("2026-11-30")).toBe("Nov 30–Dec 4");
    expect(weekNumber("2026-12-14")).toBe(51);
    // The week holding the year's first Thursday is week 1, so a week can belong to the year before or after
    expect(weekNumber("2025-12-29")).toBe(1);
    expect(weekNumber("2026-12-28")).toBe(53);
    expect(weekNumber("2027-01-04")).toBe(1);
  });

  it("reads a saved style, and anything else as the Scoreboard", () => {
    expect(WEEK_STYLES.map((s) => s.key)).toEqual(["scoreboard", "volt", "paper", "fight", "bars", "split"]);
    expect(weekStyleOf("bars")).toBe("bars");
    expect(weekStyleOf(undefined)).toBe("scoreboard");
    expect(weekStyleOf("neon")).toBe("scoreboard");
  });
});
