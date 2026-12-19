import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { openState } from "@/lib/risksync/thoughts";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

const MES = getSymbol("MES");
const leg = (slot: number, account: string, extra: Partial<IdeaLeg>): IdeaLeg => ({
  id: `${slot}-${account}`,
  slot,
  account,
  accountName: account,
  role: "primary",
  entry: 7700,
  contracts: 4,
  status: "filled",
  orderId: "1",
  placedAt: 0,
  fillPrice: 7700,
  error: null,
  ...extra,
});
const idea = (legs: IdeaLeg[]): Idea => ({
  id: "rs",
  symbol: "MES",
  side: "long",
  stop: 7690,
  target: 7720,
  riskPerAccount: 200,
  buffer: 0,
  slots: [],
  limits: { accounts: { b: { risk: 100 } } },
  leaderType: "limit",
  createdAt: 0,
  status: "active",
  legs,
  events: [],
  warnings: [],
});

describe("where a trade stands when a thought is written", () => {
  it("adds the filled accounts' dollars, and counts R as the journal does", () => {
    // Leg 1: 4 MES up 5 points is $100 on $200 (0.5R). Leg 2 on two accounts: $50 on $200 and $50 on $100, averaging 0.375R
    const state = openState(
      idea([
        leg(1, "a", {}),
        leg(2, "a2", { contracts: 2, fillPrice: 7700 }),
        leg(2, "b", { contracts: 2, fillPrice: 7700, role: "follower" }),
        leg(3, "c", { status: "resting", fillPrice: null }),
      ]),
      MES,
      7705,
    );
    expect(state).toEqual({ openPnl: 200, openR: 0.88 });
  });

  it("is blank before anything fills or without a price", () => {
    expect(openState(idea([leg(1, "a", { status: "resting", fillPrice: null })]), MES, 7705)).toEqual({ openPnl: null, openR: null });
    expect(openState(idea([leg(1, "a", {})]), MES, null)).toEqual({ openPnl: null, openR: null });
  });
});
