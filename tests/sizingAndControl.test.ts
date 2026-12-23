import { describe, expect, it } from "vitest";
import { controlOf, reachedTarget } from "@/lib/journal/control";
import { factsOf } from "@/lib/journal/facts";
import { ideaFromSink, type Idea, type IdeaNote } from "@/lib/journal/ideas";
import { clampLosses, passOdds, riskOf } from "@/lib/journal/passOdds";
import type { SinkTrade } from "@/lib/journal/sink";
import { propPlan } from "@/lib/practice/prop/firms";

// Evaluations and funded accounts sized apart, what the trader controls, and the first target (22 Dec 2026)

const EVAL = propPlan("topstep-50k-standard")!.evaluation!;

describe("sizing an evaluation", () => {
  it("splits the drawdown into full losses", () => {
    expect(riskOf(EVAL, 5)).toBe(400);
    expect(riskOf(EVAL, 10)).toBe(200);
    expect([clampLosses(0), clampLosses(7.4), clampLosses(99)]).toEqual([2, 7, 40]);
  });

  it("matches a case counted by hand", () => {
    // Two losses to a fixed floor, two wins to pass, even odds: pass first with two wins of the first three
    const fixed = { target: 2000, drawdown: { amount: 2000, trail: "static" as const, lockAt: null } };
    const even = passOdds(fixed, 0.5, 1, 2)!;
    expect(even.pass).toBeCloseTo(0.5, 1);
    expect(even.trades).toBeGreaterThanOrEqual(3);
    // One win passes, one loss fails: the win rate itself, in one trade
    const once = passOdds({ target: 2000, drawdown: { amount: 2000, trail: "static", lockAt: null } }, 0.6, 1, 1)!;
    expect(once.pass).toBeCloseTo(0.6, 1);
    expect(once.trades).toBe(1);
  });

  it("trails the floor behind the best balance and stops it at its lock", () => {
    // The further the floor follows the wins, the fewer pass
    const target = 3000;
    const trailing = passOdds({ target, drawdown: { amount: 2000, trail: "eod", lockAt: null } }, 0.5, 1, 4)!;
    const locked = passOdds({ target, drawdown: { amount: 2000, trail: "eod", lockAt: 0 } }, 0.5, 1, 4)!;
    const fixed = passOdds({ target, drawdown: { amount: 2000, trail: "static", lockAt: null } }, 0.5, 1, 4)!;
    expect(trailing.pass).toBeLessThan(locked.pass);
    expect(locked.pass).toBeLessThan(fixed.pass);
  });

  it("trades speed for the chance to pass", () => {
    const five = passOdds(EVAL, 0.5, 1.5, 5)!;
    const ten = passOdds(EVAL, 0.5, 1.5, 10)!;
    expect(five.pass).toBeGreaterThan(0.62);
    expect(five.pass).toBeLessThan(0.7);
    expect(ten.pass).toBeGreaterThan(five.pass + 0.15);
    expect(ten.trades!).toBeGreaterThan(five.trades! * 2);
    expect(passOdds(EVAL, 0.5, 1.5, 5)).toEqual(five);
    expect(passOdds(propPlan("topstep-50k-standard")!.funded, 0.5, 1.5, 5)).toBeNull();
    expect(passOdds(EVAL, 0, 1.5, 5)).toEqual({ pass: 0, trades: null });
  });
});

const T = Date.UTC(2026, 11, 14, 14, 45) / 1000;
/** `day` 0 is Monday 14 Dec 2026; long from 100, stop 90, target 115 */
const trade = (day: number, exit: number, change: Partial<Idea> = {}): Idea => ({
  id: `${day}-${exit}`,
  source: "live",
  where: "Live",
  symbol: "MNQ",
  side: "long",
  contracts: 1,
  entryTime: T + day * 86_400,
  exitTime: T + day * 86_400 + 600,
  entry: 100,
  exit,
  pnl: exit - 100,
  r: (exit - 100) / 10,
  date: new Date((T + day * 86_400) * 1000).toISOString().slice(0, 10),
  pictures: "p",
  stop: 90,
  target: 115,
  ...change,
});
const read = (ideas: Idea[], notes: Record<string, IdeaNote> = {}) => controlOf(factsOf(ideas, notes));

describe("what the trader controls", () => {
  it("counts the newest week with trades", () => {
    const control = read([trade(-4, 90), trade(0, 115), trade(1, 90), trade(2, 87), trade(3, 106)], { "0-115": { kept: true }, "1-90": { kept: true }, "2-87": { kept: false } })!;
    expect(control.week).toBe("2026-12-14");
    expect([control.plan.yes, control.plan.of]).toEqual([2, 3]);
    // One stopped at 1R, one let run to 1.3R
    expect([control.losses.yes, control.losses.of]).toEqual([1, 2]);
    expect(control.losses.not.map((f) => f.idea.id)).toEqual(["2-87"]);
    // One at its target, one out at 0.6R
    expect([control.targets.yes, control.targets.of]).toEqual([1, 2]);
    expect(read([])).toBeNull();
  });

  it("leaves slippage alone, and what it cannot know out", () => {
    const control = read([trade(0, 89), trade(1, 114.5), trade(2, 110, { firstTarget: null }), trade(3, 110, { id: "none", target: undefined })])!;
    expect([control.losses.yes, control.losses.of]).toEqual([1, 1]);
    expect([control.targets.yes, control.targets.of]).toEqual([1, 1]);
    expect(control.plan.of).toBe(0);
  });

  it("reads a target moved closer against the first one, and a short the other way round", () => {
    const of = (idea: Idea) => reachedTarget(factsOf([idea], {})[0]);
    expect(of(trade(0, 108, { target: 108, firstTarget: 115 }))).toBe(false);
    expect(of(trade(0, 120, { target: 120, firstTarget: 115 }))).toBe(true);
    expect(of(trade(0, 85, { side: "short", stop: 110, target: 85, r: 1.5 }))).toBe(true);
    expect(of(trade(0, 95, { side: "short", stop: 110, target: 85, r: 0.5 }))).toBe(false);
  });

  it("reads a trade closed in parts by its furthest", () => {
    const facts = factsOf([trade(0, 110), trade(0, 115, { id: "rest", partOf: "0-110" })], {});
    expect(facts).toHaveLength(1);
    expect(reachedTarget(facts[0])).toBe(true);
  });
});

describe("a Risk-Sync trade's first target", () => {
  const sink = (change: Partial<SinkTrade>): SinkTrade => ({
    id: "engine-1",
    origin: "engine",
    paper: false,
    date: "2026-12-14",
    entryTime: T * 1000,
    exitTime: T * 1000 + 600_000,
    symbol: "MNQ",
    side: "long",
    riskPerEntry: 200,
    stop: 90,
    target: 108,
    pnlBasis: "fills",
    legs: [{ slot: 1, account: "A", accountSource: "engine", triggered: true, result: "W", pnl: 80, contracts: 1, entry: 100, exit: 108 }],
    setup: "",
    tags: [],
    notes: "",
    rating: null,
    ...change,
  });
  it("goes to the journal, and is unknown where it was moved before it was kept", () => {
    const moves = [{ at: T * 1000 + 1000, target: 108, by: "hand" as const }];
    expect(ideaFromSink(sink({}))!.firstTarget).toBeUndefined();
    expect(ideaFromSink(sink({ firstTarget: 115, moves }))).toMatchObject({ target: 108, firstTarget: 115 });
    expect(ideaFromSink(sink({ moves }))!.firstTarget).toBeNull();
  });
});
