import { describe, expect, it } from "vitest";
import { buildIdeas } from "@/lib/journal/entries";
import { daySummary, todayTradeDate } from "@/lib/journal/days";
import type { SinkLeg, SinkTrade } from "@/lib/journal/sink";

const leg = (pnl: number): SinkLeg => ({ slot: 1, account: null, accountSource: "none", triggered: true, result: pnl > 0 ? "W" : "L", pnl });
const trade = (id: string, date: string, side: "long" | "short", pnl: number, extra: Partial<SinkTrade> = {}): SinkTrade => ({
  id,
  origin: "import",
  paper: false,
  date,
  entryTime: null,
  exitTime: null,
  symbol: "MES",
  side,
  riskPerEntry: 200,
  pnlBasis: "planned",
  legs: [leg(pnl)],
  setup: "",
  tags: [],
  notes: "",
  rating: null,
  ...extra,
});

describe("the trading day", () => {
  const ideas = buildIdeas(
    [],
    [
      trade("a", "2026-09-30", "long", 400, { mistakes: ["Early exit"] }),
      trade("b", "2026-09-30", "short", -200, {
        thoughts: [{ id: "t", at: 0, text: "", mood: "FOMO", phase: "during", price: null, openPnl: null, openR: null }],
      }),
      trade("c", "2026-09-29", "long", 200),
    ],
    "live",
  );

  it("adds up the day's trades, with the moods and mistakes on them", () => {
    expect(daySummary(ideas, "2026-09-30")).toEqual({
      trades: 2,
      wins: 1,
      losses: 1,
      pnl: 200,
      r: 1,
      moods: ["FOMO"],
      mistakes: ["Early exit"],
      withBias: null,
    });
  });

  it("counts the trades taken in the day's bias", () => {
    expect(daySummary(ideas, "2026-09-30", "long").withBias).toEqual({ taken: 1, of: 2 });
    expect(daySummary(ideas, "2026-09-30", "neutral").withBias).toBeNull();
  });

  it("rolls to the next trade date at the 18:00 New York open", () => {
    expect(todayTradeDate(Date.UTC(2026, 8, 30, 21, 59))).toBe("2026-09-30"); // 17:59 ET
    expect(todayTradeDate(Date.UTC(2026, 8, 30, 22, 0))).toBe("2026-10-01"); // 18:00 ET
  });
});
