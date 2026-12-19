import { describe, expect, it } from "vitest";
import type { AccountDay } from "@/lib/practice/prop/day";
import { businessReport, cushionRows } from "@/lib/practice/prop/business";
import { reportRun, type RunMorning } from "@/lib/practice/prop/report";

// A prop run read as a business (prop/business.ts): money, lanes, room and cushions

const day = (pnl: number, low = Math.min(0, pnl)): AccountDay => ({ pnl, r: 0, low, high: Math.max(0, pnl), trades: 1, lowAt: null, turns: {} });
const run = (pnls: number[]): RunMorning[] => pnls.map((pnl, i) => ({ day: i, date: `2026-08-${String(i + 3).padStart(2, "0")}`, accounts: { a: day(pnl) } }));
const ACCOUNT = [{ key: "a", name: "L1 · Topstep", plan: "topstep-50k-standard", start: "funded" as const, slot: 1 }];

describe("a prop run as a business", () => {
  // Five $300 mornings pay half ($750, $675 to the trader), then $900 down trips it at the most at once
  const mornings = run([300, 300, 300, 300, 300, -900, 300]);

  it("counts the money, the trips and each account's life", () => {
    const accounts = reportRun(ACCOUNT, mornings, { evalCost: 90 });
    const b = businessReport(accounts, mornings, 250);
    expect([b.paid, b.payouts, b.fundedTrips, b.evalFails]).toEqual([675, 1, 1, 0]);
    // The reset after the trip, and the evaluation the payout bought
    expect([b.spent, b.evaluations, b.net]).toEqual([180, 2, 495]);
    expect(b.multiple).toBeCloseTo(675 / 180);
    const lane = b.lanes.find((l) => l.key === "a")!;
    expect(lane.marks.join("")).toBe("fffffxe");
    expect(lane.payouts).toEqual([{ day: 4, toTrader: 675 }]);
    // Funded for the five mornings and the one it tripped on
    expect(b.fundedLife).toBe(6);
    expect([b.fundedNow, b.fundedPeak]).toEqual([0, 1]);
    expect(b.room).toEqual([]);
  });

  it("reads the run again under each cushion", () => {
    const rows = cushionRows(ACCOUNT, mornings, null, 250, [0, 4]);
    expect(rows.map((r) => [r.losses, r.paid, r.fundedTrips, r.fundedNow])).toEqual([
      [0, 675, 1, 0],
      [4, 450, 0, 1],
    ]);
    // Kept with $1,000 above its $0 floor, $100 after the loss, $400 after the last morning
    expect(rows[1].left).toBe(400);
    const kept = businessReport(reportRun(ACCOUNT, mornings, null, { cushion: 1_000 }), mornings, 250);
    expect(kept.room.map((r) => [r.room, r.losses])).toEqual([[400, 1.6]]);
  });

  it("marks the mornings a room brake counted at a share", () => {
    // Under the 4-loss cushion the payout leaves $1,000 (4 losses); $900 down leaves $100: the last morning braked
    const policy = { cushion: 1_000, brake: { loss: 250, steps: [{ under: 4, scale: 0.5 }] } };
    const b = businessReport(reportRun(ACCOUNT, mornings, null, policy), mornings, 250);
    expect(b.lanes[0].marks.join("")).toBe("ffffffb");
    expect(b.fundedNow).toBe(1);
  });
});
