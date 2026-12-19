import { describe, expect, it } from "vitest";
import { listRuns, playedWhen, staleRuns, type RunRow } from "@/lib/practice/prop/runList";

// The Prop runs tab's one list of runs (7 Nov 2026)
const NOW = Date.UTC(2026, 10, 7, 17);
const DAY = 86_400_000;
const row = (id: string, change: Partial<RunRow> = {}): RunRow => ({ id, name: id, symbol: "MNQ", createdAt: NOW - 40 * DAY, lastPlayed: null, mornings: 0, score: 0, archived: false, ...change });

const rows = [
  row("old", { lastPlayed: NOW - 30 * DAY, mornings: 40, score: 5000 }),
  row("new", { lastPlayed: NOW - DAY, mornings: 3, score: -200 }),
  row("unplayed", { createdAt: NOW - 2 * DAY }),
  row("away", { lastPlayed: NOW - 3 * DAY, mornings: 10, score: 9000, archived: true, symbol: "MES" }),
];

describe("the run list", () => {
  it("puts runs worked on lately first, a run never played by when it was made, and leaves archived ones out", () => {
    expect(listRuns(rows, "recent").map((r) => r.id)).toEqual(["new", "unplayed", "old"]);
  });
  it("ranks played runs by score, archived ones only in their own view", () => {
    expect(listRuns(rows, "best").map((r) => r.id)).toEqual(["old", "new"]);
    expect(listRuns(rows, "archived").map((r) => r.id)).toEqual(["away"]);
  });
  it("finds by name or market", () => {
    expect(listRuns(rows, "archived", "mes").map((r) => r.id)).toEqual(["away"]);
    expect(listRuns(rows, "recent", "NEW").map((r) => r.id)).toEqual(["new"]);
  });
  it("offers to put away runs left two weeks, never the one open", () => {
    expect(staleRuns(rows, NOW, null).map((r) => r.id)).toEqual(["old"]);
    expect(staleRuns(rows, NOW, "old")).toEqual([]);
  });
  it("says when a run was last played on the New York clock", () => {
    expect(playedWhen(null, NOW)).toBe("Not started");
    expect(playedWhen(NOW - 3600_000, NOW)).toBe("Today");
    expect(playedWhen(NOW - DAY, NOW)).toBe("Yesterday");
    expect(playedWhen(NOW - 3 * DAY, NOW)).toBe("3 days ago");
    expect(playedWhen(NOW - 30 * DAY, NOW)).toBe("Oct 8");
  });
});
