import { describe, expect, it } from "vitest";
import { accountDays, ideaDays, ideaSummary } from "@/lib/practice/prop/runCalendar";
import type { ReportedAccount } from "@/lib/practice/prop/report";
import type { StatIdea } from "@/lib/practice/prop/runStats";

const idea = (date: string, oneR: number | null, day = 0): StatIdea => ({ date, oneR, day }) as StatIdea;

describe("a prop run's calendar", () => {
  it("counts each idea once in R as one trade, whatever its accounts made", () => {
    const days = ideaDays([idea("2026-10-05", -1), idea("2026-10-05", 1.5), idea("2026-10-06", -1), idea("2026-10-06", null)]);
    expect(days.get("2026-10-05")).toMatchObject({ r: 0.5, trades: 2, wins: 1, losses: 1 });
    // The idea with no order kept is left out, not counted as nothing
    expect(days.get("2026-10-06")).toMatchObject({ r: -1, trades: 1, losses: 1 });
  });

  it("reads one account in its own dollars, only the mornings it traded", () => {
    const account = {
      run: {
        steps: [
          { day: 0, date: "2026-10-05", traded: true, pnl: -212.4, r: -1 },
          { day: 1, date: "2026-10-06", traded: false, pnl: 0, r: 0 },
          { day: 2, date: "2026-10-07", traded: true, pnl: 180, r: 0.9 },
        ],
      },
    } as unknown as ReportedAccount;
    const days = accountDays(account, (day) => day + 1);
    expect([...days.keys()]).toEqual(["2026-10-05", "2026-10-07"]);
    expect(days.get("2026-10-05")).toMatchObject({ pnl: -212.4, trades: 1, losses: 1 });
    expect(days.get("2026-10-07")).toMatchObject({ pnl: 180, trades: 3, wins: 1 });
  });

  it("adds the ideas up by morning in R for the stat cards", () => {
    const sum = ideaSummary([idea("a", -1, 0), idea("a", 1.5, 0), idea("b", -1, 2), idea("b", null, 2)], [0, 1, 2]);
    expect(sum).toMatchObject({ total: -0.5, ideas: 3, won: 1, traded: 2, green: 1, best: 0.5, worst: -1 });
    // A morning with no idea carries the total on
    expect(sum.curve).toEqual([0.5, 0.5, -0.5]);
  });
});
