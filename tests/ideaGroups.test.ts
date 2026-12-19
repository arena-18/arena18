import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { groupIdeas, ideaResult, outAt, PAIR_MS } from "@/lib/risksync/ideaGroups";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

// The Risk-Sync card's trades (29 Oct 2026): an idea and the account kept at the invalidation beside it read as one
// trade, running ones first, each part's result in dollars and as one trade in R. The figures are the trader's M2K long
// of that morning: six accounts stopped at L2's entry, one account still in at the invalidation.

const M2K = getSymbol("M2K");
const T = Date.UTC(2026, 9, 29, 13, 46, 4);

const leg = (change: Partial<IdeaLeg>): IdeaLeg => ({
  id: `leg-${change.account ?? "a"}`,
  slot: 1,
  account: "a",
  accountName: "A",
  role: "primary",
  entry: 2865.3,
  contracts: 14,
  status: "filled",
  orderId: "1",
  placedAt: T,
  fillPrice: 2865.3,
  error: null,
  ...change,
});

const idea = (change: Partial<Idea>): Idea => ({
  id: "rs-1",
  symbol: "M2K",
  side: "long",
  stop: 2862.3,
  target: 2879,
  riskPerAccount: 200,
  buffer: 50,
  slots: [{ primary: "a", followers: [] }, null, null],
  limits: {},
  leaderType: "market",
  createdAt: T,
  status: "active",
  legs: [leg({})],
  events: [],
  warnings: [],
  ...change,
});

describe("groupIdeas", () => {
  it("puts the account at the invalidation with the idea armed just before it", () => {
    const tight = idea({ id: "tight", createdAt: T - 1000 });
    const wide = idea({ id: "wide", wide: true, stop: 2856.2, createdAt: T });
    const groups = groupIdeas([wide, tight]);
    expect(groups).toHaveLength(1);
    expect(groups[0].main.id).toBe("tight");
    expect(groups[0].wide?.id).toBe("wide");
  });

  it("keeps it apart from another market, side, paper or a trade armed long before", () => {
    const wide = idea({ id: "wide", wide: true, createdAt: T });
    for (const other of [
      idea({ id: "nq", symbol: "MNQ", createdAt: T - 1000 }),
      idea({ id: "short", side: "short", createdAt: T - 1000 }),
      idea({ id: "paper", paper: true, createdAt: T - 1000 }),
      idea({ id: "early", createdAt: T - PAIR_MS - 1 }),
      idea({ id: "after", createdAt: T + 1000 }),
    ]) {
      const groups = groupIdeas([other, wide]);
      expect(groups.map((g) => [g.main.id, g.wide?.id ?? null])).toContainEqual(["wide", null]);
    }
  });

  it("is running while either part is, and running trades come first, newest first", () => {
    const tight = idea({ id: "tight", status: "closed", createdAt: T - 1000 });
    const wide = idea({ id: "wide", wide: true, createdAt: T });
    const old = idea({ id: "old", status: "closed", createdAt: T - 3_600_000 });
    const newer = idea({ id: "newer", status: "closed", createdAt: T - 60_000 });
    const groups = groupIdeas([old, tight, newer, wide]);
    expect(groups.map((g) => [g.key, g.live])).toEqual([
      ["tight", true],
      ["newer", false],
      ["old", false],
    ]);
  });
});

describe("ideaResult", () => {
  it("reads a finished idea from its fills, R from the lead's exit against the stop as armed", () => {
    const closed = idea({
      status: "closed",
      legs: [
        leg({ account: "a", status: "closed", exitPrice: 2862.2, pnl: -216.5, closedAt: T + 1_480_000 }),
        // One RTY on a Lucid account, out early at its floor
        leg({ account: "l", role: "follower", contracts: 1, symbol: "RTY", fillPrice: 2865.7, status: "closed", exitPrice: 2864.2, pnl: -75, closedAt: T + 650_000 }),
      ],
    });
    const result = ideaResult(closed, M2K, 2870);
    expect(result.dollars).toBeCloseTo(-291.5, 6);
    // 3.0 points of risk from 2865.3, out 3.1 below it
    expect(result.r).toBeCloseTo(-3.1 / 3, 6);
    expect(outAt(closed)).toBe(T + 1_480_000);
  });

  it("has no dollars when a filled leg's result was never read", () => {
    const closed = idea({ status: "closed", legs: [leg({ status: "closed", exitPrice: 2862.3, pnl: null })] });
    expect(ideaResult(closed, M2K, null).dollars).toBeNull();
  });

  it("reads a running idea at the price, a mini leg in the market's contracts", () => {
    const running = idea({
      stop: 2856.2,
      legs: [leg({ fillPrice: 2865.8, contracts: 3 }), leg({ account: "l", role: "follower", contracts: 1, symbol: "RTY", fillPrice: 2865.8 })],
    });
    const result = ideaResult(running, M2K, 2870.6);
    // 4.8 points: 3 M2K at $5 a point, 1 RTY at $50
    expect(result.dollars).toBeCloseTo(4.8 * 5 * 3 + 4.8 * 50, 6);
    expect(result.r).toBeCloseTo(4.8 / 9.6, 6);
    expect(ideaResult(running, M2K, null)).toEqual({ dollars: null, r: null });
  });

  it("has nothing before leg 1 fills", () => {
    const armed = idea({ status: "armed", legs: [leg({ status: "resting", fillPrice: null })] });
    expect(ideaResult(armed, M2K, 2866)).toEqual({ dollars: null, r: null });
  });
});
