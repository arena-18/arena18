import type { AccountRun } from "../practice/prop/account";
import type { BacktestRun } from "./run";

// A morning that changed the account: an evaluation passed, an account failed, or a payout taken. Each ends on a card
// that says what happened in numbers the trader can check, and where to do it for real. Pure, for tests.

export type Milestone =
  | { kind: "passed"; morning: number; daysTraded: number; trades: number; worstDay: number; closestLosses: number | null }
  | { kind: "failed"; morning: number; rule: "max loss" | "daily loss"; dayPnl: number; floor: number; attempt: number; mornings: number }
  | { kind: "payout"; morning: number; toTrader: number; amount: number; number: number; paidSoFar: number };

/** The trades taken in mornings `from` to `to` (both included) */
const tradesIn = (run: BacktestRun, from: number, to: number) => run.mornings.slice(from, to + 1).reduce((n, m) => n + (m.day?.trades ?? 0), 0);

/** The morning the current attempt started on: the first, or the one after the last failure */
function attemptStart(report: AccountRun, morning: number): number {
  for (let i = morning - 1; i >= 0; i--) if (report.steps[i].events.some((e) => e.kind === "failed")) return i + 1;
  return 0;
}

/** What morning `morning` (0 the first) did to the account, the biggest event first; null when it changed nothing */
export function milestoneOf(run: BacktestRun, report: AccountRun, morning: number, risk = run.risk): Milestone | null {
  const step = report.steps[morning];
  if (!step) return null;
  for (const event of step.events) {
    if (event.kind === "failed") {
      const from = attemptStart(report, morning);
      return { kind: "failed", morning, rule: event.rule, dayPnl: step.pnl, floor: step.floor, attempt: step.attempt, mornings: morning - from + 1 };
    }
  }
  for (const event of step.events) {
    if (event.kind === "passed") {
      const from = attemptStart(report, morning);
      const steps = report.steps.slice(from, morning + 1);
      const traded = steps.filter((s) => s.traded);
      const worstDay = traded.length ? Math.min(...traded.map((s) => s.pnl)) : 0;
      // How close it came to failing: the least room above the floor at a day's end, in losses at the run's risk
      const room = steps.map((s) => s.balance - s.floor);
      const closestLosses = room.length && risk > 0 ? Math.floor(Math.min(...room) / risk) : null;
      return { kind: "passed", morning, daysTraded: traded.length, trades: tradesIn(run, from, morning), worstDay, closestLosses };
    }
    if (event.kind === "payout") {
      const number = report.payouts.filter((p) => p.day <= morning).length;
      const paidSoFar = report.payouts.filter((p) => p.day <= morning).reduce((sum, p) => sum + p.toTrader, 0);
      return { kind: "payout", morning, toTrader: event.toTrader, amount: event.amount, number, paidSoFar };
    }
  }
  return null;
}
