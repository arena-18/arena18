import { describe, expect, it } from "vitest";
import { describeSymbol, pnlForMove } from "@/lib/market/symbols";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";
import { viewIdea } from "@/lib/risksync/view";

const MES = describeSymbol("MES");

const leg = (slot: number, status: IdeaLeg["status"], entry: number, contracts: number, extra: Partial<IdeaLeg> = {}): IdeaLeg => ({
  id: `leg-${slot}-${extra.account ?? "a"}`,
  slot,
  account: `acct${slot}`,
  accountName: `Account ${slot}`,
  role: "primary",
  entry,
  contracts,
  status,
  orderId: null,
  placedAt: null,
  fillPrice: status === "filled" ? entry : null,
  error: null,
  ...extra,
});

const idea = (legs: IdeaLeg[]): Idea => ({
  id: "rs-1",
  symbol: "MES",
  side: "long",
  stop: 7690,
  target: 7720,
  riskPerAccount: 200,
  buffer: 0,
  slots: [],
  limits: {},
  leaderType: "limit",
  createdAt: 0,
  status: "active",
  legs,
  events: [],
  warnings: [],
});

describe("a running Risk-Sync trade on the chart", () => {
  it("gives each leg its size, dollars and R, and the whole trade's", () => {
    const view = viewIdea(idea([leg(1, "filled", 7700, 4), leg(2, "resting", 7696.75, 6), leg(3, "resting", 7693.25, 12)]), MES);
    expect(view.legs.map((l) => [l.slot, l.state, l.contracts, l.risk, l.reward])).toEqual([
      [1, "filled", [4], 200, 400],
      [2, "resting", [6], 202.5, 697.5],
      [3, "resting", [12], 195, 1605],
    ]);
    expect(view.legs.map((l) => l.rr?.toFixed(2))).toEqual(["2.00", "3.44", "8.23"]);
    expect(view.risk).toBe(597.5);
    expect(view.reward).toBe(2702.5);
    expect(view.rr?.toFixed(2)).toBe("4.52");
  });

  it("follows a dragged stop the way the engine would: filled legs keep size, unfilled ones are sized again", () => {
    const trade = idea([leg(1, "filled", 7700, 4), leg(2, "resting", 7696.75, 6), leg(3, "resting", 7693.25, 12)]);
    const view = viewIdea(trade, MES, { stop: 7695 });
    // Leg 3's entry is below the new stop, so it would be cancelled
    expect(view.legs.map((l) => [l.slot, l.contracts])).toEqual([
      [1, [4]],
      [2, [22]],
    ]);
    expect(view.legs[0].risk).toBe(-pnlForMove(MES, "long", 7700, 7695, 4));
    // $200 at $8.75 a contract is 22 whole contracts
    expect(view.legs[1].risk).toBe(192.5);
  });

  it("moves legs waiting on leg 1 to thirds of the new distance", () => {
    const trade = idea([leg(1, "resting", 7700, 4), leg(2, "waiting", 7696.75, 6), leg(3, "waiting", 7693.25, 12)]);
    trade.status = "armed";
    const view = viewIdea(trade, MES, { stop: 7685 });
    expect(view.legs.map((l) => l.entry)).toEqual([7700, 7695, 7690]);
  });

  it("counts followers in their leg, each from its own fill", () => {
    const trade = idea([
      leg(1, "filled", 7700, 4),
      leg(1, "filled", 7700, 10, { account: "follower", role: "follower", fillPrice: 7700.25 }),
    ]);
    const view = viewIdea(trade, MES);
    expect(view.legs[0].contracts).toEqual([4, 10]);
    expect(view.legs[0].risk).toBe(200 + 512.5);
  });

  it("leaves out legs that are finished, and R when there is no target", () => {
    const trade = idea([leg(1, "filled", 7700, 4), leg(2, "cancelled", 7696.75, 6)]);
    trade.target = null;
    const view = viewIdea(trade, MES);
    expect(view.legs.map((l) => l.slot)).toEqual([1]);
    expect(view.legs[0].rr).toBeNull();
    expect(view.reward).toBeNull();
    expect(view.rr).toBeNull();
  });

  it("draws legs waiting on leg 1 at the trader's placement", () => {
    const trade = idea([leg(1, "resting", 7700, 4), leg(2, "waiting", 7695, 8), leg(3, "waiting", 7692, 20)]);
    trade.status = "armed";
    trade.placement = [0.5, 0.8];
    expect(viewIdea(trade, MES).legs.map((l) => l.entry)).toEqual([7700, 7695, 7692]);
    expect(viewIdea(trade, MES, { stop: 7680 }).legs.map((l) => l.entry)).toEqual([7700, 7690, 7684]);
  });
});

