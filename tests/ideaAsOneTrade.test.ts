import { describe, expect, it } from "vitest";
import { syncBoxLabels } from "@/components/replay/practiceParts";
import { replayTradeBoxes } from "@/components/replay/tradeBoxes";
import { ideaOf, legKey, outcomesAt, runOrder, tradeResults, type BacktestRun, type OrderAccount } from "@/lib/backtest/run";
import { runTrades } from "@/lib/backtest/report";
import { ideasFromRuns } from "@/lib/journal/ideas";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { HALVES } from "@/lib/risksync/sizing";
import { et } from "./helpers";

// A Risk-Sync idea read as a whole (5 Dec 2026, a user: show the idea's R, its legs on demand): one trade from leg 1's
// fill to where the idea ended, in R of its first stop, whatever its legs did

const MNQ = getSymbol("MNQ");
const T = et(14, 9, 30);
const minutes = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));

const accounts: OrderAccount[] = [
  { slot: 1, account: legKey(1), name: "L1", contracts: 4, risk: 300, max: null },
  { slot: 2, account: legKey(2), name: "L2", contracts: 4, risk: 300, max: null },
];
// Long at market from 100, the stop 70 and target 130 (1R): in equal division leg 2 rests halfway, at 85, which is also
// where leg 1 is stopped
const equal = runOrder({
  id: "e1",
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  price: 100,
  stop: 70,
  target: 130,
  targetR: null,
  at: T + 60,
  contracts: 4,
  risk: 300,
  planName: "L1",
  accounts,
  placement: HALVES,
  style: "equal",
});
// Down to 84 (leg 1 out at 85, leg 2 in there), then up through the target
const bars = minutes([
  [100, 100, 100, 100],
  [100, 101, 99, 100],
  [100, 100, 84, 86],
  [86, 131, 86, 130],
]);

describe("an equal division idea won by leg 2", () => {
  const [result] = tradeResults([equal], bars, T + 3600, "MNQ");

  it("is saved as the won idea it was, not leg 1's loss", () => {
    expect(result.legs?.map((l) => [l.slot, l.exit, Math.sign(l.pnl)])).toEqual([
      [1, 85, -1],
      [2, 130, 1],
    ]);
    // In at 100, out at 130 against the stop at 70: +1R
    expect(result.r).toBe(1);
    expect(result.exit).toBe(130);
  });

  it("reads results saved before with leg 1's own R as the idea", () => {
    const old = { ...result, r: -1, exit: 85 };
    expect(ideaOf(old, equal)).toEqual({ r: 1, exit: 130, pnl: Math.round(result.legs!.reduce((s, l) => s + l.pnl, 0) * 100) / 100 });
    // Without its order the saved R stands
    expect(ideaOf(old, undefined).r).toBe(-1);
  });

  it("counts so in a run's stats and the journal, every leg's dollars with it", () => {
    const run = {
      id: "r1",
      symbol: "MNQ",
      planId: "topstep-50k-standard",
      start: "evaluation",
      risk: 300,
      createdAt: 0,
      startDate: "2026-09-14",
      mornings: [{ date: "2026-09-14", orders: [equal], day: null, results: [{ ...result, r: -1, exit: 85 }] }],
      current: null,
    } as unknown as BacktestRun;
    const legsPnl = Math.round(result.legs!.reduce((s, l) => s + l.pnl, 0) * 100) / 100;
    expect(runTrades(run).map((t) => [t.r, t.pnl])).toEqual([[1, legsPnl]]);
    expect(ideasFromRuns([run], () => "L1").map((i) => [i.r, i.exit, i.pnl])).toEqual([[1, 130, legsPnl]]);
  });

  it("is drawn finished on the chart in R, its accounts' dollars left off", () => {
    const outcomes = outcomesAt([equal], bars, T + 240, T + 3600, MNQ);
    const [box] = replayTradeBoxes({ info: MNQ, orders: [equal], outcomes, at: T + 240, trade: null, price: 130 });
    expect(box).toMatchObject({ status: "closed", entry: 100, price: 130, r: 1, pnl: null, title: "LONG · Target" });
    // Leg 2's entry and what each leg made at its own stop: leg 1 out at 85 (−1R), leg 2 in at 85 to 130 over 15 (+3R)
    expect(box.legs).toEqual([{ slot: 2, price: 85, filled: true, r: 3 }]);
    expect(box.leadR).toBe(-1);
  });

  it("names leg 1's own R when it won alone, leg 2 never in", () => {
    // Straight up to the target: leg 1 in at 100, its stop at leg 2's entry (85), out at 130, +2R; leg 2 never fills
    const up = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 131, 99, 130],
    ]);
    const outcomes = outcomesAt([equal], up, T + 180, T + 3600, MNQ);
    const [box] = replayTradeBoxes({ info: MNQ, orders: [equal], outcomes, at: T + 180, trade: null, price: 130 });
    expect(box).toMatchObject({ status: "closed", r: 1, leadR: 2 });
    expect(box.legs).toEqual([{ slot: 2, price: 85, filled: false, r: null }]);
  });
});

describe("planning a Risk-Sync box", () => {
  it("labels its stop and target as the idea, −1R and its R", () => {
    const labels = syncBoxLabels(
      MNQ,
      { side: "long", entry: 100, stop: 70, target: 145, market: true } as Parameters<typeof syncBoxLabels>[1],
      [
        { slot: 1, name: "L1", price: 100, stop: 85, contracts: 4 },
        { slot: 2, name: "L2", price: 85, stop: 70, contracts: 4 },
      ],
      "MKT",
    );
    expect(labels.stop).toBe("SL · −1.00R · 2 legs");
    expect(labels.target).toBe("TP · +1.50R");
    // Leg 1's own R: 45 points to the target over 15 to its stop at leg 2's entry
    expect(labels.entry).toBe("L1 BUY MKT 4 · 100.00 · 3R");
  });
});
