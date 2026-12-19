"use client";

import { usePersistentStore } from "@/lib/persistentStore";
import { backtestStore } from "./backtestStore";
import { BacktestRunView } from "./BacktestRunView";
import { BacktestSetup } from "./BacktestSetup";

/** The setup and the runs, or the run being traded */
export function BacktestScreen() {
  const { runs, open } = usePersistentStore(backtestStore);
  const run = runs.find((r) => r.id === open);
  return run ? <BacktestRunView key={run.id} run={run} /> : <BacktestSetup />;
}
