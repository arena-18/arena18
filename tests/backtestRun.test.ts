import { describe, expect, it } from "vitest";
import { bufferOf, dayOf, eventWords, nextSession, runOrder, standing, startSession, tradeResults, type BacktestRun } from "@/lib/backtest/run";
import { bufferedContracts } from "@/lib/risksync/sizing";
import type { Bar } from "@/lib/market/types";
import type { PracticeSession } from "@/lib/practice/sessions";
import { et } from "./helpers";

const session = (date: string): PracticeSession => ({ preset: "ny", date, weekday: "Mon", start: 0, bell: 0, end: 0 });
const SESSIONS = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"].map(session);

const run = (change: Partial<BacktestRun> = {}): BacktestRun => ({
  id: "r1",
  symbol: "MNQ",
  planId: "topstep-50k-standard",
  start: "evaluation",
  risk: 200,
  createdAt: 0,
  startDate: "2026-09-02",
  mornings: [],
  current: null,
  ...change,
});

// One MNQ morning: in at 100 at 09:31, the stop 90 and target 110
const T = et(14, 9, 30);
const minutes = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * 60, open, high, low, close, volume: 1 }));
const order = (contracts: number) =>
  runOrder({ id: "o1", symbol: "MNQ", side: "long", entry: { kind: "market" }, price: 100, stop: 90, target: 110, targetR: null, at: T + 60, contracts, risk: 200, planName: "Topstep 50K" });

describe("a backtest run", () => {
  it("plays its mornings in order from the start date", () => {
    expect(nextSession(SESSIONS, run())?.date).toBe("2026-09-02");
    expect(nextSession(SESSIONS, run({ mornings: [{ date: "2026-09-02", orders: [], day: null }] }))?.date).toBe("2026-09-03");
    expect(nextSession(SESSIONS, run({ mornings: [{ date: "2026-09-04", orders: [], day: null }] }))).toBeNull();
  });

  it("starts where enough mornings are left after it", () => {
    const many = Array.from({ length: 30 }, (_, i) => session(`2026-08-${String(i + 1).padStart(2, "0")}`));
    expect(startSession(many, 0.999)?.date).toBe("2026-08-15");
    expect(startSession(SESSIONS, 0.7)?.date).toBe("2026-09-01");
    expect(startSession([], 0.5)).toBeNull();
  });

  it("counts a morning's trade into the account's day, in its contracts", () => {
    const bars = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 111, 99, 110],
    ]);
    const day = dayOf([order(10)], bars, T + 180, T + 3600, "MNQ");
    // 10 MNQ from 100 to 110: 40 ticks at $0.50
    expect(day?.pnl).toBe(200);
    expect(day?.trades).toBe(1);
    expect(dayOf([], bars, T + 180, T + 3600, "MNQ")).toBeNull();
  });

  it("keeps each trade's result for the journal once the morning ends", () => {
    const bars = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 111, 99, 110],
    ]);
    const [result] = tradeResults([order(10)], bars, T + 3600, "MNQ");
    expect(result).toMatchObject({ id: "o1", side: "long", contracts: 10, fill: 100, exit: 110, pnl: 200, r: 1, reason: "target" });
  });

  it("plays a trade in another market on that market's own minutes and dollars", () => {
    const mnq = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 111, 99, 110],
    ]);
    // MES the same minute: in at 100, stopped at 90
    const mes = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 101, 89, 90],
    ]);
    const mesTrade = runOrder({ id: "o2", symbol: "MES", side: "long", entry: { kind: "market" }, price: 100, stop: 90, target: 110, targetR: null, at: T + 60, contracts: 4, risk: 200, planName: "Topstep 50K" });
    const by = new Map([
      ["MNQ", mnq],
      ["MES", mes],
    ]);
    // 10 MNQ +40 ticks at $0.50 = +$200; 4 MES −40 ticks at $1.25 = −$200
    expect(dayOf([order(10), mesTrade], by, T + 180, T + 3600, "MNQ")?.pnl).toBe(0);
    const results = tradeResults([order(10), mesTrade], by, T + 3600, "MNQ");
    expect(results.find((r) => r.id === "o1")).toMatchObject({ pnl: 200, reason: "target" });
    expect(results.find((r) => r.id === "o1")?.symbol).toBeUndefined();
    expect(results.find((r) => r.id === "o2")).toMatchObject({ pnl: -200, reason: "stop", symbol: "MES" });
  });

  it("measures a trade still open only on the minutes replayed so far", () => {
    const bars = minutes([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 102, 99, 101],
      // Later candles: a crash the replay has not reached
      [101, 101, 50, 50],
      [50, 50, 40, 40],
    ]);
    const day = dayOf([order(10)], bars, T + 180, T + 3600, "MNQ");
    expect(day?.pnl).toBe(20);
    expect(day?.low).toBeGreaterThanOrEqual(-20);
  });

  it("runs the account through the firm's rules, morning by morning", () => {
    const loss = { pnl: -2_100, r: -1, low: -2_100, high: 0, trades: 1, turns: {}, lowAt: null };
    const report = standing(run({ mornings: [{ date: "2026-09-02", orders: [], day: loss }] }));
    expect(report.failures).toBe(1);
    expect(eventWords(report, 0)[0]).toMatch(/^Failed/);
  });
});

describe("a backtest's buffer", () => {
  it("is $50 unless the run sets its own, so runs from before take it", () => {
    expect(bufferOf({})).toBe(50);
    expect(bufferOf({ buffer: 0 })).toBe(0);
    expect(bufferOf({ buffer: 75 })).toBe(75);
  });

  it("goes with a Risk-Sync idea, so legs 2 and 3 are sized with it at leg 1's fill", () => {
    const base = { id: "o", symbol: "MNQ", side: "long" as const, entry: { kind: "market" as const }, price: 100, stop: 90, target: 110, targetR: null, at: T, contracts: 3, risk: 200, planName: "x" };
    expect(runOrder({ ...base, buffer: 50 }).riskSync?.buffer).toBe(50);
    expect(runOrder(base).riskSync?.buffer).toBe(0);
  });

  it("sizes a trade closest to its risk, never past risk + buffer, as live does", () => {
    // MNQ at $2 a point: a 30-point stop is $60 a contract. $200 → 3 ($180) with no buffer; 3 ($180) is still nearer than 4 ($240)
    expect(bufferedContracts(200, 60, 0)).toBe(3);
    expect(bufferedContracts(200, 60, 50)).toBe(3);
    // A 35.5-point stop, $71 a contract: 2 ($142) with no buffer, 3 ($213) within the $50 buffer and nearer $200
    expect(bufferedContracts(200, 71, 0)).toBe(2);
    expect(bufferedContracts(200, 71, 50)).toBe(3);
    // A stop wider than the risk: none without a buffer, one within it
    expect(bufferedContracts(200, 240, 0)).toBe(0);
    expect(bufferedContracts(200, 240, 50)).toBe(1);
  });
});
