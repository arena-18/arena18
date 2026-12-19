import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { practiceIdea } from "@/lib/practice/practiceIdea";
import { simulate, type PracticeOrder } from "@/lib/practice/simulate";
import {
  autoBeTrigger,
  breakEvenBlock,
  breakEvenStop,
  cleanAutoBe,
  dragReadout,
  dragSnaps,
  rAt,
  targetAtRFor,
  targetBlock,
} from "@/lib/risksync/manage";
import type { Idea } from "@/lib/risksync/types";
import { et } from "./helpers";

// Managing a running Risk-Sync trade (24 Oct 2026): break-even, targets at R and the drag readout, read the same for
// live and practice trades (a practice trade is drawn and handled as an Idea)

const MNQ = getSymbol("MNQ");
const T = et(25, 9, 30);
const bars = [
  { time: T, open: 100, high: 101, low: 99.5, close: 100.5, volume: 1 },
  { time: T + 60, open: 100.5, high: 97.5, low: 96.9, close: 97.2, volume: 1 },
];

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
    entry: 100,
    accounts: [
      { slot: 1, account: "a", name: "A", role: "primary", contracts: 10 },
      { slot: 2, account: "c", name: "C", role: "primary", contracts: 20 },
      { slot: 3, account: "d", name: "D", role: "primary", contracts: 12 },
    ],
  },
  ...change,
});

/** The trade as the chart has it after `minutes` of the bars */
const ideaAt = (o: PracticeOrder, minutes: number): Idea => practiceIdea(o, simulate(o, bars.slice(0, minutes), T + minutes * 60, MNQ.tickSize), MNQ, T + minutes * 60)!;

describe("break-even", () => {
  it("is leg 1's fill in building, a tick or two past if asked", () => {
    const idea = ideaAt(order(), 1);
    expect(breakEvenStop(idea, MNQ.tickSize)).toEqual({ stop: 100, slot: 1 });
    expect(breakEvenStop(idea, MNQ.tickSize, 2)).toEqual({ stop: 100.5, slot: 1 });
  });

  it("is the fill of the leg in now in equal division", () => {
    // Down to 96.9: leg 1 stopped at leg 2's entry (98), leg 2 in there, leg 3 resting at 96
    const idea = ideaAt(order({ style: "equal" }), 2);
    expect(breakEvenStop(idea, MNQ.tickSize)).toEqual({ stop: 98, slot: 2 });
  });

  it("can't be set before leg 1 is in, with the price under it, or once the stop is there", () => {
    const resting = ideaAt(order({ entry: { kind: "limit", price: 99 } }), 1);
    expect(breakEvenStop(resting, MNQ.tickSize)).toEqual({ error: "Leg 1 isn't in yet" });
    const idea = ideaAt(order(), 1);
    const be = breakEvenStop(idea, MNQ.tickSize);
    expect(breakEvenBlock(idea, be, 99.75)).toBe("Price is under it");
    expect(breakEvenBlock(idea, be, 100.5)).toBeNull();
    expect(breakEvenBlock({ ...idea, stop: 100 }, be, 100.5)).toBe("The stop is already there");
  });
});

describe("targets at R and the auto break-even trigger", () => {
  it("are measured from leg 1's fill against the stop as armed, so they hold once the stop has moved", () => {
    const idea = { ...ideaAt(order(), 1), stop: 100 };
    expect(targetAtRFor(idea, 1, MNQ.tickSize)).toBe(106);
    expect(targetAtRFor(idea, 2, MNQ.tickSize)).toBe(112);
    expect(targetBlock(idea, 106, 100.5)).toBeNull();
    expect(targetBlock(idea, 106, 106.25)).toBe("Price is past it");
    expect(autoBeTrigger(idea, { atR: 0.5, ticks: 0 })).toBe(103);
    expect(rAt(idea, 97)).toBe(-0.5);
  });

  it("keeps only the auto break-even choices offered", () => {
    expect(cleanAutoBe({ atR: 0.5, ticks: 1 })).toEqual({ atR: 0.5, ticks: 1 });
    expect(cleanAutoBe({ atR: 3, ticks: 1 })).toBeUndefined();
    expect(cleanAutoBe({ atR: 1, ticks: 9 })).toEqual({ atR: 1, ticks: 0 });
  });
});

describe("a level being dragged", () => {
  it("snaps the stop to break-even and the target to 1R and 2R", () => {
    const idea = ideaAt(order(), 1);
    expect(dragSnaps(idea, "stop", MNQ.tickSize)).toEqual([{ price: 100, name: "BE" }]);
    expect(dragSnaps(idea, "target", MNQ.tickSize).map((s) => s.price)).toEqual([106, 112]);
  });

  it("says what it becomes: R, dollars across every account and ticks from the fill", () => {
    const idea = ideaAt(order(), 1);
    expect(dragReadout(idea, "stop", 100, MNQ, "RS")).toBe("RS SL 100.00 · BE · $0 · 0t");
    // Leg 1's 10 MNQ 3 points at $2 ($60), and leg 2 at 98 going in for its $200 against the new stop; leg 3 at 96 never
    expect(dragReadout(idea, "stop", 97, MNQ, "RS")).toBe("RS SL 97.00 · -0.50R · -$260.00 · 12t");
    expect(dragReadout(idea, "target", 106, MNQ, "RS")).toMatch(/^RS TP 106\.00 · 1R · \+\$[\d,.]+ · 24t$/);
  });
});
