import type { BrakeStep } from "../../trading/roomBrake";
import { runPolicy } from "./account";
import { groupReport, reportRun, type Growth, type ReportedAccount, type RunAccountInput, type RunMorning } from "./report";

// A prop run as a business (25 Oct 2026: prop firms trip accounts even with winning strategies, the accounts
// were still growing in number, "how can we visualize the overall performance and health of the prop business"): the
// money in and out, every account's life (evaluation, funded, its payouts, a trip), funded accounts against those held,
// what an evaluation bought earns, the room each funded account has now, and the run's payouts read again under each
// cushion. The count of accounts held only rises in a growing run (a payout buys one, a trip starts a new evaluation),
// so the funded accounts are its health.

/** An account's state on a morning: not yet bought, in an evaluation, funded, funded and braked near its floor, or tripped */
export type LaneMark = "" | "e" | "f" | "b" | "x";

export interface Lane {
  key: string;
  name: string;
  firm: string;
  slot?: number;
  startDay: number;
  /** By morning */
  marks: LaneMark[];
  payouts: { day: number; toTrader: number }[];
  paid: number;
  spent: number;
}

export interface FundedRoom {
  key: string;
  name: string;
  firm: string;
  balance: number;
  floor: number;
  /** Dollars above the floor, and in full losses */
  room: number;
  losses: number;
}

export interface BusinessReport {
  paid: number;
  spent: number;
  net: number;
  /** Paid to the trader for each dollar spent; null with nothing spent */
  multiple: number | null;
  payouts: number;
  /** Evaluations bought, first ones and resets */
  evaluations: number;
  passes: number;
  /** Trips of funded accounts and failed evaluations */
  fundedTrips: number;
  evalFails: number;
  /** Funded accounts after the last morning, the most at once, and accounts held */
  fundedNow: number;
  fundedPeak: number;
  held: number;
  /** By morning */
  fundedCurve: number[];
  heldCurve: number[];
  paidCurve: number[];
  spentCurve: number[];
  /** Mornings an evaluation took to pass, on average; null with none passed */
  toPass: number | null;
  /** Mornings an account stayed funded, on average over its funded stretches (those still going counted to now) */
  fundedLife: number | null;
  /** Paid for each evaluation bought, and for every 20 mornings an account was funded (about a month) */
  perEvaluation: number | null;
  perFundedMonth: number | null;
  /** Each funded account's room now, fewest losses first */
  room: FundedRoom[];
  lanes: Lane[];
}

const failedOn = (a: ReportedAccount, day: number) => a.run.steps[day]?.events.some((e) => e.kind === "failed") ?? false;
/** The morning an account took its last allowed payout (no longer held after it), or null */
const doneOn = (a: ReportedAccount) => a.run.steps.find((s) => s.events.some((e) => e.kind === "done"))?.day ?? null;

/** A run's accounts read as a business; `loss` is a full loss in dollars (the run's risk and buffer) */
export function businessReport(accounts: readonly ReportedAccount[], mornings: readonly RunMorning[], loss: number): BusinessReport {
  const g = groupReport(accounts, mornings);
  const last = mornings.length - 1;
  const lanes: Lane[] = accounts.map((a) => ({
    key: a.key,
    name: a.name,
    firm: a.rules.firm,
    ...(a.slot ? { slot: a.slot } : {}),
    startDay: a.startDay,
    marks: mornings.map((m): LaneMark => {
      const step = a.run.steps[m.day];
      const done = doneOn(a);
      if (!step || m.day < a.startDay || (done !== null && m.day > done)) return "";
      if (failedOn(a, m.day)) return "x";
      return step.stage === "funded" ? (step.braked ? "b" : "f") : "e";
    }),
    payouts: a.run.payouts.map((p) => ({ day: p.day, toTrader: p.toTrader })),
    paid: Math.round(a.run.payouts.reduce((s, p) => s + p.toTrader, 0) * 100) / 100,
    spent: a.spend.reduce((s, x) => s + x.amount, 0),
  }));
  const fundedCurve = mornings.map((m) => lanes.filter((l) => l.marks[m.day] === "f" || l.marks[m.day] === "b").length);
  let fundedTrips = 0;
  let evalFails = 0;
  const toPass: number[] = [];
  const lives: number[] = [];
  for (const a of accounts) {
    let attemptStart = a.startDay;
    let funded = 0;
    const done = doneOn(a);
    for (const step of a.run.steps) {
      if (step.day < a.startDay || (done !== null && step.day > done)) continue;
      if (step.stage === "funded") funded += 1;
      if (step.events.some((e) => e.kind === "failed")) {
        if (step.stage === "funded") fundedTrips += 1;
        else evalFails += 1;
        attemptStart = step.day + 1;
      }
      if (step.events.some((e) => e.kind === "passed")) toPass.push(step.day - attemptStart + 1);
      // A funded stretch ends with a trip, or the account finished its payouts
      if (funded && (step.stage !== "funded" || step.events.some((e) => e.kind === "failed" || e.kind === "done"))) {
        lives.push(funded);
        funded = 0;
      }
    }
    if (funded) lives.push(funded);
  }
  const fundedMornings = fundedCurve.reduce((s, n) => s + n, 0);
  const mean = (list: number[]) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
  const room: FundedRoom[] =
    last < 0
      ? []
      : accounts
          .filter((a) => a.run.steps[last]?.stage === "funded" && !failedOn(a, last) && a.startDay <= last)
          .map((a) => {
            const step = a.run.steps[last];
            const space = Math.round((step.balance - step.floor) * 100) / 100;
            return { key: a.key, name: a.name, firm: a.rules.firm, balance: step.balance, floor: step.floor, room: space, losses: loss > 0 ? space / loss : 0 };
          })
          .sort((x, y) => x.room - y.room);
  const evaluations = accounts.reduce((s, a) => s + a.spend.length, 0);
  return {
    paid: g.paid,
    spent: g.spent,
    net: Math.round((g.paid - g.spent) * 100) / 100,
    multiple: g.spent > 0 ? g.paid / g.spent : null,
    payouts: g.payouts,
    evaluations,
    passes: g.passes,
    fundedTrips,
    evalFails,
    fundedNow: last < 0 ? 0 : fundedCurve[last],
    fundedPeak: Math.max(0, ...fundedCurve),
    held: g.heldCurve[last] ?? accounts.length,
    fundedCurve,
    heldCurve: g.heldCurve,
    paidCurve: g.paidCurve,
    spentCurve: g.spentCurve,
    toPass: mean(toPass),
    fundedLife: mean(lives),
    perEvaluation: evaluations ? g.paid / evaluations : null,
    perFundedMonth: fundedMornings ? (g.paid / fundedMornings) * 20 : null,
    room,
    lanes,
  };
}

export interface PolicyRow {
  paid: number;
  spent: number;
  net: number;
  payouts: number;
  fundedTrips: number;
  fundedNow: number;
  /** Dollars above the floors of the funded accounts after the last morning */
  left: number;
}

/** The run read again under a cushion (full losses) and a room brake: what it paid, spent, tripped and kept */
function policyRow(accounts: readonly RunAccountInput[], mornings: readonly RunMorning[], growth: Growth | null, loss: number, cushion: number, brake: readonly BrakeStep[]): PolicyRow {
  const report = businessReport(reportRun(accounts, mornings, growth, runPolicy(cushion, brake, loss)), mornings, loss);
  return {
    paid: report.paid,
    spent: report.spent,
    net: report.net,
    payouts: report.payouts,
    fundedTrips: report.fundedTrips,
    fundedNow: report.fundedNow,
    left: Math.round(report.room.reduce((s, r) => s + r.room, 0)),
  };
}

/** The run's mornings read again under each cushion (full losses; 0 the most as soon as allowed), with its room brake */
export function cushionRows(
  accounts: readonly RunAccountInput[],
  mornings: readonly RunMorning[],
  growth: Growth | null,
  loss: number,
  choices: readonly number[],
  brake: readonly BrakeStep[] = [],
): (PolicyRow & { losses: number })[] {
  return choices.map((losses) => ({ losses, ...policyRow(accounts, mornings, growth, loss, losses, brake) }));
}

/** The run's mornings read again under each room brake, with its cushion */
export function brakeRows<T extends { steps: readonly BrakeStep[] }>(
  accounts: readonly RunAccountInput[],
  mornings: readonly RunMorning[],
  growth: Growth | null,
  loss: number,
  cushion: number,
  choices: readonly T[],
): (PolicyRow & { choice: T })[] {
  return choices.map((choice) => ({ choice, ...policyRow(accounts, mornings, growth, loss, cushion, choice.steps) }));
}
