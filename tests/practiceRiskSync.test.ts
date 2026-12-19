import { describe, expect, it } from "vitest";
import { getSymbol, pnlForMove } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { practiceIdea, practiceMoney } from "@/lib/practice/practiceIdea";
import { overpaid, rescored } from "@/lib/practice/overpaid";
import { levelsAt, simulate, type PracticeOrder } from "@/lib/practice/simulate";
import { et } from "./helpers";

// Practice trades armed from the Risk-Sync card: moved like a live trade,
// counted in dollars and R as the journal counts live ones, and drawn as a
// running Risk-Sync trade while on

const MNQ = getSymbol("MNQ");
const T = et(25, 9, 30);
const candles = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));

const order = (change: Partial<PracticeOrder> = {}): PracticeOrder => ({
  id: "pt-1",
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  stop: 94,
  target: 112,
  placement: [1 / 3, 2 / 3],
  at: T,
  riskSync: {
    riskPerAccount: 200,
    buffer: 0,
    limits: {},
    leaderType: "market",
    entry: 100.25,
    accounts: [
      { slot: 1, account: "a", name: "A", role: "primary", contracts: 10 },
      { slot: 1, account: "b", name: "B", role: "follower", contracts: 10 },
      { slot: 2, account: "c", name: "C", role: "primary", contracts: 20 },
      { slot: 3, account: "d", name: "D", role: "primary", contracts: 12 },
    ],
  },
  ...change,
});

describe("moving a practice trade's stop or target", () => {
  it("holds each move from the minute it was made", () => {
    const moved = order({ moves: [{ at: T + 120, stop: 99 }, { at: T + 180, target: 105 }] });
    expect(levelsAt(moved, T + 60)).toEqual({ stop: 94, target: 112 });
    expect(levelsAt(moved, T + 120)).toEqual({ stop: 99, target: 112 });
    expect(levelsAt(moved, T + 240)).toEqual({ stop: 99, target: 105 });
  });

  it("exits at the new stop, cancels the resting legs it is past, and keeps each leg's R at the stop it went in with", () => {
    const bars = candles([
      [100, 101, 99.5, 100.5],
      [100.5, 101, 99, 100.8],
      [100.8, 101, 98.5, 99],
    ]);
    const kept = simulate(order(), bars, T + 180, MNQ.tickSize);
    // Without the move the third minute stops nothing out and fills no leg
    expect(kept.status).toBe("open");
    const moved = simulate(order({ moves: [{ at: T + 120, stop: 99 }] }), bars, T + 180, MNQ.tickSize);
    expect([moved.status, moved.exitReason, moved.legs[0].exit]).toEqual(["closed", "stop", 99]);
    expect(moved.legs[0].stopAtFill).toBe(94);
    expect(moved.legs[0].r).toBeCloseTo(-1 / 6);
    expect([moved.legs[1].cancelled, moved.legs[2].cancelled]).toEqual([true, true]);
  });
});

describe("a Risk-Sync practice trade's money", () => {
  const bars = candles([
    [100, 100.5, 99.8, 100.2],
    [99.5, 99.6, 97.5, 98],
    [98, 113, 98, 112],
  ]);

  it("counts every account's dollars with pnlForMove, legs 2 and 3 sized at their price, and R as the journal does", () => {
    const outcome = simulate(order(), bars, T + 180, MNQ.tickSize);
    expect([outcome.status, outcome.exitReason]).toEqual(["closed", "target"]);
    // Leg 2 at 98 against the 94 stop: $8 a contract, so 25 for $200; leg 3 at 96 never filled
    const c = 25;
    const pnl = 2 * pnlForMove(MNQ, "long", 100, 112, 10) + pnlForMove(MNQ, "long", 98, 112, c);
    const money = practiceMoney(order(), outcome, MNQ)!;
    expect(money.pnl).toBeCloseTo(pnl);
    expect(money.pnl).toBeCloseTo(1180);
    // Leg 1: A and B averaged (240 / 200 each); leg 2: 700 / 200
    expect(money.r).toBeCloseTo(1.2 + 3.5);
    // Each leg's own share, as its tag on the chart reads it
    expect(money.legs.map((l) => [l.slot, l.contracts])).toEqual([
      [1, 20],
      [2, c],
    ]);
    expect(money.legs[0].pnl).toBeCloseTo(2 * pnlForMove(MNQ, "long", 100, 112, 10));
    expect(money.legs[1].r).toBeCloseTo(3.5);
  });

  it("stands open at the last price, and has none before anything fills or without the card", () => {
    const open = simulate(order(), bars, T + 120, MNQ.tickSize);
    expect(practiceMoney(order(), open, MNQ, open.price)!.pnl).toBeCloseTo(2 * pnlForMove(MNQ, "long", 100, 98, 10) + pnlForMove(MNQ, "long", 98, 98, 25));
    expect(practiceMoney(order(), simulate(order(), bars, T, MNQ.tickSize), MNQ, 100)).toBeNull();
    const ticket = { ...order(), riskSync: undefined };
    expect(practiceMoney(ticket, open, MNQ, open.price)).toBeNull();
  });
});

describe("a Risk-Sync practice trade on the chart", () => {
  const bars = candles([
    [100, 100.5, 99.8, 100.2],
    [100.2, 100.5, 99.9, 100.1],
  ]);

  it("is armed at its armed price until leg 1 fills, legs 2 and 3 waiting where they would go", () => {
    const idea = practiceIdea(order(), simulate(order(), bars, T, MNQ.tickSize), MNQ, T)!;
    expect([idea.status, idea.createdAt, idea.stop, idea.target]).toEqual(["armed", T * 1000, 94, 112]);
    expect(idea.legs.map((l) => [l.slot, l.status, l.entry])).toEqual([
      [1, "resting", 100.25],
      [1, "resting", 100.25],
      [2, "waiting", 98.25],
      [3, "waiting", 96],
    ]);
  });

  it("is active once leg 1 fills, legs 2 and 3 resting from the fill and sized against the stop in force", () => {
    const moved = order({ moves: [{ at: T + 60, stop: 95 }] });
    const idea = practiceIdea(moved, simulate(moved, bars, T + 120, MNQ.tickSize), MNQ, T + 120)!;
    expect(idea.status).toBe("active");
    expect(idea.stop).toBe(95);
    expect(idea.legs.map((l) => [l.slot, l.status, l.entry, l.fillPrice])).toEqual([
      [1, "filled", 100, 100],
      [1, "filled", 100, 100],
      [2, "resting", 98, null],
      [3, "resting", 96, null],
    ]);
    // Leg 2 at 98 against the moved 95 stop: $6 a contract, 33 for $200
    expect(idea.legs[2].contracts).toBe(33);
    expect(idea.legs[0].contracts).toBe(10);
  });

  it("is gone once finished, and for trades taken without the card", () => {
    const done = candles([
      [100, 100.5, 99.8, 100.2],
      [100.2, 113, 100, 112],
    ]);
    expect(practiceIdea(order(), simulate(order(), done, T + 120, MNQ.tickSize), MNQ, T + 120)).toBeNull();
    const ticket = { ...order(), riskSync: undefined };
    expect(practiceIdea(ticket, simulate(ticket, bars, T + 60, MNQ.tickSize), MNQ, T + 60)).toBeNull();
  });
});

describe("a practice trade in equal division", () => {
  // Long from 100 (the first minute's open), stop 94, legs 2 and 3 at 98 and 96 (thirds); MNQ is $2 a point
  const equal = (change: Partial<PracticeOrder> = {}) => order({ style: "equal", ...change });

  it("stops each leg at the next leg's entry, the next going in at that price, and shows the stops while it runs", () => {
    const bars = candles([
      [100, 100.5, 99.5, 100],
      [100, 100, 97.5, 97.75],
      [97.75, 99, 97.5, 98.5],
    ]);
    const outcome = simulate(equal(), bars, T + 180, MNQ.tickSize);
    // Leg 1 out at 98 (its own stop), leg 2 in at 98, its stop 96
    expect([outcome.legs[0].exit, outcome.legs[0].r]).toEqual([98, -1]);
    expect([outcome.legs[1].fill, outcome.legs[1].stopAtFill]).toEqual([98, 96]);
    expect(outcome.status).toBe("open");
    const idea = practiceIdea(equal(), outcome, MNQ, T + 180)!;
    expect(idea.style).toBe("equal");
    expect(idea.legs.filter((l) => l.slot === 2).map((l) => l.stop)).toEqual([96]);
    expect(idea.legs.find((l) => l.slot === 3)!.stop).toBeUndefined();
  });

  it("counts the accounts in dollars, each leg sized over its own part", () => {
    const bars = candles([
      [100, 100.5, 99.5, 100],
      [100, 100, 97.5, 97.75],
      [97.75, 112.5, 97.75, 112],
    ]);
    const outcome = simulate(equal(), bars, T + 180, MNQ.tickSize);
    expect(outcome.exitReason).toBe("target");
    const money = practiceMoney(equal(), outcome, MNQ)!;
    // Leg 1 as armed (A and B, 10 each) from 100 to 98: -$40 each; leg 2 (C) $200 over 2 points is 50 contracts, 98 to 112
    const leg2 = pnlForMove(MNQ, "long", 98, 112, 50);
    expect(money.pnl).toBeCloseTo(-40 - 40 + leg2, 2);
  });
});

describe("a practice target pinned at 1R", () => {
  // Armed at 100.25 with the stop at 94 and the target at 1R (106.5); leg 1 goes in at the next minute's open, 100.5
  const pinned = (change: Partial<PracticeOrder> = {}) => order({ target: 106.5, targetR: 1, ...change });
  const bars = candles([
    [100.5, 101, 100.25, 100.75],
    [100.75, 106.6, 100.5, 106.5],
    [106.5, 107, 106.25, 106.75],
  ]);

  it("is set from leg 1's fill, as the engine sets it, and drawn there", () => {
    const outcome = simulate(pinned(), bars, T + 180, MNQ.tickSize);
    // 1R of 100.5 against 94 is 107: the 106.6 high does not reach it, the third minute's 107 does
    expect([outcome.status, outcome.exitReason, outcome.exitTime]).toEqual(["closed", "target", T + 120]);
    expect(outcome.legs[0].exit).toBe(107);
    expect(outcome.legs[0].r).toBeCloseTo(1);
  });

  it("gives way to a target the trader moved, and does nothing when not pinned", () => {
    const moved = pinned({ moves: [{ at: T + 60, target: 106.5 }] });
    expect(simulate(moved, bars, T + 180, MNQ.tickSize).exitTime).toBe(T + 60);
    expect(simulate(order({ target: 106.5 }), bars, T + 180, MNQ.tickSize).exitTime).toBe(T + 60);
  });
});

describe("a practice trade going in and out in one minute", () => {
  // 24 Oct 2026, a prop morning of 3 Jan 2024 on MNQ: a buy limit at 16,598.75, stop 16,586.25, target pinned
  // at 1R (16,611.25); the 09:31 minute opened at 16,618, dipped to 16,597.25 and came back to 16,620.75. Leg 1 was paid
  // the open, 16,618 (1.54R), where it can only have reached its target
  const minute = (rows: [number, number, number, number][]): Bar[] => candles(rows);
  const limit = order({ entry: { kind: "limit", price: 16598.75 }, stop: 16586.25, target: 16611.25, targetR: 1 });
  const bars = minute([
    [16610, 16621.5, 16602, 16618.25],
    [16618, 16620.75, 16597.25, 16617.25],
  ]);

  it("is out at its target, not the minute's open, which came before the fill", () => {
    const out = simulate(limit, bars, T + 600, MNQ.tickSize);
    expect(out.legs[0].fill).toBe(16598.75);
    expect(out.legs[0].exit).toBe(16611.25);
    expect(out.legs[0].r).toBeCloseTo(1, 10);
    expect(out.exitReason).toBe("target");
    expect(out.uncertain).toBe(true);
  });

  it("still takes a gap through the target at the open for a trade on before the minute", () => {
    // In at the first minute's open (market), the next opens past the target: out at that open
    const market = order({ entry: { kind: "market" }, stop: 16590, target: 16612, at: T });
    const gapped = minute([
      [16600, 16605, 16598, 16604],
      [16615, 16616, 16613, 16614],
    ]);
    const out = simulate(market, gapped, T + 600, MNQ.tickSize);
    expect(out.legs[0].exit).toBe(16615);
  });
});

describe("finding and making again practice trades paid past their target", () => {
  const limit = order({ entry: { kind: "limit", price: 16598.75 }, stop: 16586.25, target: 16611.25, targetR: 1 });
  const record = (exit: number) => ({
    exitReason: "target" as const,
    exitTime: T + 60,
    r: 1.54,
    pnl: 308,
    uncertain: true,
    grade: "A" as const,
    legs: [
      { slot: 1, fill: 16598.75, exit, r: 1.54 },
      { slot: 2, fill: null, exit: null, r: null },
      { slot: 3, fill: null, exit: null, r: null },
    ],
  });

  it("finds a trade out past its 1R target, and not one out at it", () => {
    expect(overpaid(limit, record(16618), MNQ.tickSize)).toBe(true);
    expect(overpaid(limit, record(16611.25), MNQ.tickSize)).toBe(false);
    // A target moved by hand is the one it is held to
    expect(overpaid({ ...limit, moves: [{ at: T, target: 16618 }] }, record(16618), MNQ.tickSize)).toBe(false);
  });

  it("takes the replay's exit only where it agrees on the fills and the minute, keeping the grade", () => {
    const fresh = { ...record(16611.25), r: 1, pnl: 200, legs: record(16611.25).legs.map((l) => (l.slot === 1 ? { ...l, r: 1 } : l)) };
    expect(rescored(record(16618), fresh)).toMatchObject({ r: 1, pnl: 200, grade: "A", legs: [{ exit: 16611.25, r: 1 }, {}, {}] });
    expect(rescored(record(16618), { ...fresh, exitTime: T + 120 })).toBeNull();
    expect(rescored(record(16618), { ...fresh, legs: fresh.legs.map((l) => (l.slot === 1 ? { ...l, fill: 16599 } : l)) })).toBeNull();
  });
});

describe("managing a practice trade (24 Oct 2026)", () => {
  // In at 100 (the first minute's open) against a stop at 94: 1R is 6 points
  const ran = candles([
    [100, 101, 99.5, 100.5],
    [100.5, 103.5, 100.2, 103],
    [103, 103.2, 99, 99.5],
  ]);

  it("auto break-even moves the stop to leg 1's fill from the minute after price reaches its R", () => {
    const off = simulate(order(), ran, T + 180, MNQ.tickSize);
    expect(off.status).toBe("open");
    const on = simulate(order({ autoBe: { atR: 0.5, ticks: 0 } }), ran, T + 180, MNQ.tickSize);
    expect(on.autoBeAt).toBe(T + 120);
    expect(on.autoBe).toEqual({ at: T + 120, stop: 100, by: "auto" });
    expect(on.exitReason).toBe("stop");
    expect(on.legs[0].exit).toBe(100);
    expect(on.legs[0].r).toBe(0);
    // Leg 2 at 98 is past the new stop: it never goes in
    expect(on.legs[1].cancelled).toBe(true);
    // A tick past the fill
    expect(simulate(order({ autoBe: { atR: 0.5, ticks: 1 } }), ran, T + 180, MNQ.tickSize).legs[0].exit).toBe(100.25);
  });

  it("does nothing before its R, and a move the trader made after it stands", () => {
    expect(simulate(order({ autoBe: { atR: 1, ticks: 0 } }), ran, T + 180, MNQ.tickSize).autoBeAt).toBeNull();
    const later = simulate(order({ autoBe: { atR: 0.5, ticks: 0 }, moves: [{ at: T + 120, stop: 97 }] }), ran, T + 180, MNQ.tickSize);
    expect(later.status).toBe("open");
  });

  it("does not count the minute a resting leg 1 filled, whose high may have come first", () => {
    const limit = order({ entry: { kind: "limit", price: 100 }, autoBe: { atR: 0.5, ticks: 0 } });
    const bars = candles([
      [101, 103.5, 99.5, 101],
      [101, 102, 99, 99.2],
    ]);
    expect(simulate(limit, bars, T + 120, MNQ.tickSize).autoBeAt).toBeNull();
  });

  it("a resting leg 1 moved by the trader rests at its new price from that minute", () => {
    const limit = order({ entry: { kind: "limit", price: 99 }, moves: [{ at: T + 60, entry: 98 }] });
    const bars = candles([
      [100, 101, 99.5, 100.5],
      [100.5, 101, 99, 99.5],
      [99.5, 99.6, 97.5, 98.5],
    ]);
    const out = simulate(limit, bars, T + 180, MNQ.tickSize);
    expect(out.legs[0].fill).toBe(98);
    expect(out.legs[0].fillTime).toBe(T + 120);
    // Drawn at the moved price while it rests
    expect(practiceIdea(limit, simulate(limit, bars, T + 90, MNQ.tickSize), MNQ, T + 90)!.legs[0].entry).toBe(98);
  });

  it("in equal division, break-even puts the leg in at its fill and cancels the legs after it, ending the trade there", () => {
    const equal = order({ style: "equal", moves: [{ at: T + 120, stop: 100, by: "be" }] });
    const out = simulate(equal, ran, T + 180, MNQ.tickSize);
    expect(out.status).toBe("closed");
    expect(out.legs[0].exit).toBe(100);
    expect(out.legs[1].cancelled && out.legs[2].cancelled).toBe(true);
  });

  it("keeps the stop as taken and every move, auto break-even's included, on the trade drawn", () => {
    const managed = order({ autoBe: { atR: 0.5, ticks: 0 } });
    const idea = practiceIdea(managed, simulate(managed, ran.slice(0, 2), T + 150, MNQ.tickSize), MNQ, T + 150)!;
    expect(idea.firstStop).toBe(94);
    expect(idea.stop).toBe(100);
    expect(idea.moves).toEqual([{ at: (T + 120) * 1000, stop: 100, by: "auto" }]);
    expect(idea.autoBe?.doneAt).toBe((T + 120) * 1000);
  });
});

describe("auto break-even and the trader's move in the same minute", () => {
  it("lets the trader's move stand on the trade drawn, as simulate plays it", () => {
    const bars = candles([
      [100, 101, 99.5, 100.5],
      [100.5, 103.5, 100.2, 103],
      [103, 103.2, 102, 102.5],
    ]);
    const managed = order({ autoBe: { atR: 0.5, ticks: 0 }, moves: [{ at: T + 120, stop: 100.25, by: "be" }] });
    const outcome = simulate(managed, bars, T + 180, MNQ.tickSize);
    expect(outcome.autoBeAt).toBe(T + 120);
    expect(practiceIdea(managed, outcome, MNQ, T + 150)!.stop).toBe(100.25);
  });
});

describe("a practice trade's resting entry moved", () => {
  it("re-sizes leg 1 to the same dollars at its new price, as the engine places it again", () => {
    const limit = order({ entry: { kind: "limit", price: 99 }, riskSync: { ...order().riskSync!, leaderType: "limit", entry: 99 } });
    const bars = candles([[100, 101, 99.5, 100.5]]);
    const before = practiceIdea(limit, simulate(limit, bars, T + 60, MNQ.tickSize), MNQ, T + 60)!;
    // 99 to 94 is 5 points, $10 an MNQ: 20 for $200; moved to 97, 3 points: 33
    expect(before.legs[0].contracts).toBe(10);
    const moved = { ...limit, moves: [{ at: T + 60, entry: 97 }] };
    expect(practiceIdea(moved, simulate(moved, bars, T + 60, MNQ.tickSize), MNQ, T + 60)!.legs[0].contracts).toBe(33);
  });
});

describe("a practice trade with legs that have no account", () => {
  it("never fills them, in building as in equal division (7 Nov 2026: every account on L1 played phantom legs 2 and 3)", () => {
    const one = order({ riskSync: { ...order().riskSync!, accounts: [{ slot: 1, account: "a", name: "A", role: "primary", contracts: 10 }] } });
    // Down through both leg 2's and leg 3's places, then up to the target
    const bars = candles([
      [100, 100.5, 99.75, 100.25],
      [100.25, 100.5, 95, 96],
      [96, 113, 95.5, 112.5],
    ]);
    for (const style of [undefined, "equal"] as const) {
      const out = simulate({ ...one, ...(style ? { style } : {}) }, bars, T + 240, MNQ.tickSize);
      expect(out.legs.filter((l) => l.fill !== null).map((l) => l.slot)).toEqual([1]);
    }
  });
});
