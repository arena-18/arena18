import { describe, expect, it } from "vitest";
import { coinFlip, cutIdeas, ideaCurves, invStat, legStats, statIdeas, summarize, unfilledIdeas, wilsonRange, worstFall, type StatMorning, type StatTrade } from "@/lib/practice/prop/runStats";
import type { PracticeOrder } from "@/lib/practice/simulate";

/** New York wall clock in EDT to UTC seconds */
const et = (iso: string, h: number, m = 0) => Date.parse(`${iso}T00:00:00Z`) / 1000 + (h + 4) * 3600 + m * 60;

const order = (id: string, change: Partial<PracticeOrder> = {}): PracticeOrder => ({
  id,
  symbol: "MES",
  side: "long",
  entry: { kind: "limit", price: 100 },
  stop: 94,
  target: 106,
  placement: [1 / 3, 2 / 3],
  at: et("2026-09-21", 9, 45),
  ...change,
});

type Legs = [number | null, number | null][];
const trade = (id: string, legs: Legs, change: Partial<StatTrade> = {}): StatTrade => ({
  id,
  symbol: "MES",
  side: "long",
  entry: "limit",
  at: et("2026-09-21", 9, 45),
  exitTime: et("2026-09-21", 10, 30),
  r: 0,
  exitReason: "target",
  uncertain: false,
  legs: legs.map(([fill, exit], i) => ({ slot: i + 1, fill, exit, r: null })),
  ...change,
});
/** Each leg's R at its stop distance, as practice records it */
const withR = (t: StatTrade, rs: (number | null)[]): StatTrade => ({ ...t, legs: t.legs.map((l, i) => ({ ...l, r: rs[i] ?? null })), r: rs.reduce<number>((s, r) => s + (r ?? 0), 0) });

describe("a prop run's statistics", () => {
  it("reads a random walk's chance of the target before the stop", () => {
    expect(coinFlip(100, 94, 106)).toBeCloseTo(0.5);
    expect(coinFlip(98, 94, 106)).toBeCloseTo(1 / 3);
    expect(coinFlip(96, 94, 106)).toBeCloseTo(1 / 6);
    // Short: the stop above, the target below
    expect(coinFlip(100, 106, 94)).toBeCloseTo(0.5);
    // Target on the stop's side: none
    expect(coinFlip(100, 94, 90)).toBeNull();
    const [lo, hi] = wilsonRange(30, 50);
    expect(lo).toBeLessThan(0.6);
    expect(hi).toBeGreaterThan(0.6);
    expect(worstFall([1, -1, -1, -1, 2, -0.5])).toBe(3);
  });

  it("reads each idea as one 1:1 trade, and each leg against its own coin flip, building and equal division", () => {
    const morning: StatMorning = {
      day: 0,
      date: "2026-09-21",
      weekday: "Mon",
      orders: [
        order("won"),
        order("stopped", { at: et("2026-09-21", 10, 15) }),
        order("equal", { style: "equal", targetR: 1, at: et("2026-09-21", 11) }),
        order("never", { at: et("2026-09-21", 11, 30) }),
      ],
      trades: [
        // Leg 1 alone to its target
        withR(trade("won", [[100, 106], [null, null], [null, null]]), [1, null, null]),
        // Every leg in, every leg out at the stop
        withR(trade("stopped", [[100, 94], [98, 94], [96, 94]], { at: et("2026-09-21", 10, 15), exitReason: "stop" }), [-1, -1, -1]),
        // Equal division: leg 1 stopped at leg 2's entry, leg 2 on to the target
        withR(trade("equal", [[100, 98], [98, 106], [null, null]], { at: et("2026-09-21", 11) }), [-1, 4, null]),
      ],
    };
    const ideas = statIdeas([morning]);
    expect(ideas.map((i) => [i.id, i.nth, i.oneR, i.ending])).toEqual([
      ["won", 1, 1, "target"],
      ["stopped", 2, -1, "stop"],
      ["equal", 3, 1, "target"],
    ]);
    expect(ideas.map((i) => i.coin)).toEqual([0.5, 0.5, 0.5]);
    // Building at thirds: 50%, 33%, 17%
    expect(ideas[1].legs.map((l) => l.coin)).toEqual([0.5, expect.closeTo(1 / 3), expect.closeTo(1 / 6)]);
    // Equal division: leg 1 stopped at leg 2's entry (98), leg 2 at leg 3's (96)
    expect(ideas[2].legs.map((l) => l.coin)).toEqual([expect.closeTo(0.25), expect.closeTo(0.2), null]);
    expect(unfilledIdeas([morning])).toBe(1);

    const summary = summarize(ideas, 1, unfilledIdeas([morning]));
    expect([summary.ideas, summary.unfilled, summary.targets, summary.stops, summary.early]).toEqual([3, 1, 2, 1, 0]);
    expect(summary.winRate).toBeCloseTo(2 / 3);
    expect(summary.oneR).toBeCloseTo(1 / 3);
    expect(summary.r).toBe(1 - 3 + 3);
    expect(summary.profitFactor).toBeCloseTo(4 / 3, 2);
    expect(summary.losingWorst).toBe(1);

    const legs = legStats(ideas);
    expect(legs.map((l) => [l.planned, l.filled, l.wins, l.losses])).toEqual([
      [3, 3, 1, 2],
      [3, 2, 1, 1],
      [3, 1, 0, 1],
    ]);
    expect(legs[0].coin).toBeCloseTo((0.5 + 0.5 + 0.25) / 3);
    expect(legs[1].totalR).toBe(3);
    expect(legs[0].recent).toEqual(["L", "L", "W"]);
    expect(legs[1].curve).toEqual([0, -1, 3]);
    expect(ideaCurves(ideas).one).toEqual([1, 0, 1]);
  });

  it("calls a stop moved to break-even an early end, not a loss", () => {
    const morning: StatMorning = {
      day: 0,
      date: "2026-09-21",
      weekday: "Mon",
      orders: [order("be")],
      trades: [withR(trade("be", [[100, 100], [null, null], [null, null]], { exitReason: "stop" }), [0, null, null])],
    };
    const [idea] = statIdeas([morning]);
    expect(idea.ending).toBe("early");
    const summary = summarize([idea], 1, 0);
    expect([summary.winRate, summary.early, summary.losingNow]).toEqual([null, 1, 0]);
  });

  it("cuts ideas by side and the idea of the morning, and takes a replayed style's legs and R", () => {
    const mornings: StatMorning[] = [
      {
        day: 0,
        date: "2026-09-21",
        weekday: "Mon",
        orders: [order("a"), order("b", { side: "short", stop: 106, target: 94, at: et("2026-09-21", 10) })],
        trades: [
          withR(trade("a", [[100, 106], [null, null], [null, null]]), [1, null, null]),
          withR(trade("b", [[100, 106], [102, 106], [104, 106]], { side: "short", exitReason: "stop", at: et("2026-09-21", 10) }), [-1, -1, -1]),
        ],
      },
      {
        day: 1,
        date: "2026-09-22",
        weekday: "Tue",
        orders: [order("c", { at: et("2026-09-22", 9, 40) })],
        trades: [withR(trade("c", [[100, 106], [null, null], [null, null]], { at: et("2026-09-22", 9, 40) }), [1, null, null])],
      },
    ];
    const ideas = statIdeas(mornings);
    expect(cutIdeas(ideas, "side").map((r) => [r.label, r.ideas, r.winRate])).toEqual([
      ["Long", 2, 1],
      ["Short", 1, 0],
    ]);
    expect(cutIdeas(ideas, "nth").map((r) => [r.label, r.ideas])).toEqual([
      ["First of the morning", 2],
      ["Second", 1],
    ]);
    expect(cutIdeas(ideas, "time").map((r) => r.label)).toEqual(["09:30", "10:00"]);
    const summary = summarize(ideas, 3, 0);
    expect([summary.mornings, summary.traded, summary.green, summary.red]).toEqual([3, 2, 1, 1]);
    expect(summary.best).toEqual({ day: 1, r: 1 });

    // Replayed in equal division: its legs and R; "c" could not be replayed, so it is left out
    const replayed = statIdeas(mornings, {
      style: "equal",
      trades: [
        { id: "a", day: 0, r: 3, pnl: 600, legs: [{ slot: 1, r: 3, pnl: 600 }], exitReason: "target", uncertain: false },
        { id: "b", day: 0, r: -3, pnl: -600, legs: [1, 2, 3].map((slot) => ({ slot, r: -1, pnl: -200 })), exitReason: "stop", uncertain: false },
      ],
    });
    expect(replayed.map((i) => [i.id, i.r, i.style, i.oneR])).toEqual([
      ["a", 3, "equal", 1],
      ["b", -3, "equal", -1],
    ]);
    expect(replayed[1].legs.map((l) => l.coin)).toEqual([expect.closeTo(0.25), expect.closeTo(0.2), expect.closeTo(1 / 6)]);
  });

  it("counts the account kept at the invalidation with the idea it was armed beside", () => {
    // 29 Oct 2026: every account on leg 1, stops at L2's entry (98) at 1.5R, one account at the invalidation (94) at 3R. The
    // tight accounts were stopped, the account at the invalidation went on to its target; the run read only the loss
    const sizing = (contracts: number) => ({
      riskPerAccount: 200,
      buffer: 50,
      limits: {},
      leaderType: "market" as const,
      entry: 100,
      accounts: [{ slot: 1 as const, account: "a", name: "A", role: "primary" as const, contracts }],
    });
    const at = et("2026-09-21", 9, 45);
    const morning: StatMorning = {
      day: 0,
      date: "2026-09-21",
      weekday: "Mon",
      orders: [
        order("tight", { stop: 98, target: 103, targetR: 1.5, riskSync: sizing(20) }),
        order("tight-full", { wide: true, target: 118, targetR: 3, riskSync: sizing(6) }),
        // Another morning's split on CL, before the fix: the account at the invalidation went in with no contract
        order("later", { stop: 98, target: 103, targetR: 1.5, at: at + 3600, riskSync: sizing(20) }),
        order("later-full", { wide: true, target: 118, targetR: 3, at: at + 3600, riskSync: sizing(0) }),
      ],
      trades: [
        withR(trade("tight", [[100, 98], [null, null], [null, null]], { exitReason: "stop", pnl: -200 }), [-1, null, null]),
        withR(trade("tight-full", [[100, 118], [null, null], [null, null]], { pnl: 600 }), [3, null, null]),
        withR(trade("later", [[100, 98], [null, null], [null, null]], { at: at + 3600, exitReason: "stop", pnl: -200 }), [-1, null, null]),
        withR(trade("later-full", [[100, 118], [null, null], [null, null]], { at: at + 3600, pnl: 0 }), [0, null, null]),
      ],
    };
    const ideas = statIdeas([morning]);
    // Still two ideas, each a 1:1 loss to its own stop; as traded the first made +2R and $400 with the invalidation's win
    expect(ideas.map((i) => [i.id, i.oneR, i.ending, i.r, i.pnl])).toEqual([
      ["tight", -1, "stop", 2, 400],
      ["later", -1, "stop", -1, -200],
    ]);
    expect(ideas[0].inv).toEqual({ filled: true, noContract: false, r: 3, pnl: 600, ending: "target", coin: 0.25 });
    expect(ideas[1].inv).toMatchObject({ filled: false, noContract: true, r: null });
    const inv = invStat(ideas)!;
    expect([inv.inv, inv.planned, inv.filled, inv.wins, inv.hitRate, inv.totalR, inv.noContract]).toEqual([true, 2, 1, 1, 1, 3, 1]);
    expect(inv.coin).toBeCloseTo(0.25);
    expect(summarize(ideas, 1, 0).r).toBe(1);
    // A run with no account at the invalidation has none
    expect(invStat(statIdeas([{ ...morning, orders: [order("tight")], trades: [morning.trades[0]] }]))).toBeNull();
  });
});
