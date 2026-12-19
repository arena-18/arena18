"use client";

import type { BacktestRun } from "@/lib/backtest/run";
import type { Timeframe } from "@/lib/market/types";
import { createPersistentStore } from "@/lib/persistentStore";
import type { PracticeOrder } from "@/lib/practice/simulate";
import type { ArrowStep } from "@/components/replay/playback";

// The backtest runs, kept with the app's saved data, and the 1-minute bars they replay (src/lib/market/minutes.ts).

interface BacktestState {
  runs: BacktestRun[];
  /** The run on screen; null shows the setup */
  open: string | null;
  timeframe: Timeframe;
  /** The charts follow each other's crosshair and view; on when absent */
  sync?: boolean;
  /** Long and Short place at market at once, with no box to confirm */
  oneClick?: boolean;
  /** Playing stops as each candle of the chart worked on closes */
  pauseAtClose?: boolean;
  /**
   * Each minute plays in four 15-second steps along a guessed path through it, so price walks to its high and low rather
   * than the candle appearing whole (13 Dec 2026); on when absent. Fills and results stay on whole minutes
   */
  quarters?: boolean;
  /** What ← and → (and the step buttons) move by: a candle of the chart worked on when absent, or minutes */
  arrowStep?: ArrowStep;
  /** The open run's results are on screen over its charts */
  results?: boolean;
}

export const backtestStore = createPersistentStore<BacktestState>("sinktrades.backtest.v1", { runs: [], open: null, timeframe: "5m" });

export function updateRun(id: string, change: (run: BacktestRun) => BacktestRun): void {
  backtestStore.set((s) => ({ ...s, runs: s.runs.map((r) => (r.id === id ? change(r) : r)) }));
}

/** Changes one of the morning's trades */
export function updateOrder(runId: string, orderId: string, change: (order: PracticeOrder) => PracticeOrder): void {
  updateRun(runId, (r) => (r.current ? { ...r, current: { ...r.current, orders: r.current.orders.map((o) => (o.id === orderId ? change(o) : o)) } } : r));
}

export { minutesOf, useMinutes } from "@/lib/market/minutes";
