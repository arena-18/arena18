import type { Day } from "../../journal/entries";
import { riskInStage, runAccount, type AccountRun, type PayoutPolicy } from "./account";
import type { AccountDay } from "./day";
import { firmLimits, FIRMS, propPlan } from "./firms";
import type { PropPlan } from "./rules";

// A prop account run as the Practice page shows it: each account's life
// through the run's mornings (account.ts), and any group of them (all, a
// firm, a Risk-Sync leg, one account) added up by morning, for the growth
// chart, the calendar and the numbers.

export interface RunAccountInput {
  key: string;
  name: string;
  plan: string;
  start: "evaluation" | "funded";
  /** Its Risk-Sync leg when the run started */
  slot?: number;
  /**
   * A copy on the leg (14 Dec 2026, copy trading in a backtest: a funded and an evaluation on leg 1): the account whose
   * days it trades, counted at its own stage's risk, as a bought account is
   */
  copyOf?: string;
}

export interface RunMorning {
  /** 0 the first */
  day: number;
  date: string;
  /** Each account's practice day; accounts not in it did not trade */
  accounts: Readonly<Record<string, AccountDay>>;
}

export interface ReportedAccount extends RunAccountInput {
  plan: string;
  rules: PropPlan;
  run: AccountRun;
  /** The morning it was bought, for an account a growing run added (0 for the run's own) */
  startDay: number;
  /** Dollars spent on it, by morning: its evaluation, and a reset after each failure (a growing run only) */
  spend: { day: number; amount: number }[];
}

/** A run that grows: each payout buys another evaluation for that account's leg, as a follower trading as the leg does */
export interface Growth {
  /** What an evaluation costs, and a new one after a failure, dollars */
  evalCost: number;
  /**
   * Each evaluation passed buys another for its leg from the next morning, as a payout does (21 Nov 2026, a user:
   * "when i pass an eval and get a funded, we go ahead and buy another eval on that leg"); only payouts buy when absent
   */
  onPass?: boolean;
  /**
   * When the leg's firm holds all it allows, the evaluation is bought at the next firm with room (28 Nov 2026:
   * L1 stopped growing at Tradeify's 5): the leg's own firm first, then the firm of the account that bought it, then firms
   * no other leg of the run started at, in `FIRMS` order, never another leg's firm (tried first, a leg that paid sooner took
   * the slots the other grew into and it stopped growing), on the plan the run already uses at that firm, else
   * `OVERFLOW_PLANS`; none when absent
   */
  overflow?: boolean;
}

/** The plan a run buys at a firm it holds no account at, when a full leg overflows there (this app's pick: the 50K Flex plans) */
export const OVERFLOW_PLANS: Record<string, string> = {
  Topstep: "topstep-50k-standard",
  Lucid: "lucid-50k-flex",
  Tradeify: "tradeify-50k-select-flex",
};

/** Each account of a run through its mornings; accounts on a plan this app no longer knows are left out */
export function reportAccounts(
  accounts: readonly RunAccountInput[],
  mornings: readonly RunMorning[],
  payout: PayoutPolicy | null = null,
  /** Each plan's rules as the run's accounts trade it (a backtest's Lucid add-on); the plan as read when absent */
  rulesOf: (planId: string) => PropPlan | null = propPlan,
): ReportedAccount[] {
  const done = new Map<string, ReportedAccount>();
  const report = (account: RunAccountInput): void => {
    const rules = rulesOf(account.plan);
    if (!rules) return;
    const lead = account.copyOf !== undefined ? done.get(account.copyOf) : undefined;
    if (account.copyOf !== undefined && !lead) return;
    const run = runAccount(
      rules,
      account.start,
      mornings.map((m, i) =>
        lead
          ? {
              date: m.date,
              day: m.accounts[lead.key] ?? null,
              // Traded as its lead, at the lead's stage's risk that morning: counted at its own stage's
              ...(payout?.stageRisk && lead.run.steps[i] ? { at: riskInStage(payout.stageRisk, lead.run.steps[i].stage) } : {}),
            }
          : { date: m.date, day: m.accounts[account.key] ?? null },
      ),
      payout,
    );
    done.set(account.key, { ...account, rules, run, startDay: 0, spend: [] });
  };
  // The accounts that trade their own days first, then their copies
  for (const a of accounts) if (a.copyOf === undefined) report(a);
  for (const a of accounts) if (a.copyOf !== undefined) report(a);
  return accounts.flatMap((a) => done.get(a.key) ?? []);
}

/** Whether an account took its last allowed payout before this morning */
const finishedBy = (a: ReportedAccount, day: number) => a.run.steps.slice(0, day).some((s) => s.events.some((e) => e.kind === "done"));

/** Spending on an account: its first evaluation when bought, and a new one the morning after each failure */
function spendOf(run: AccountRun, startDay: number, bought: boolean, cost: number, mornings: number): { day: number; amount: number }[] {
  const out = bought ? [{ day: startDay, amount: cost }] : [];
  for (const step of run.steps) if (step.events.some((e) => e.kind === "failed")) out.push({ day: Math.min(step.day + 1, mornings - 1), amount: cost });
  return out;
}

/**
 * A run's accounts through its mornings; with `growth`, its accounts grow:
 * each payout buys another evaluation on the same plan for that leg, from the
 * next morning, trading as the account whose payout bought it does (the run's
 * own account it came from: in a Risk-Sync run the leg's only one, in a run
 * with every account on leg 1 the one at that firm; a follower with the same
 * contracts, this app's simplification), while the firm
 * allows another (`FIRM_LIMITS`: accounts held, evaluations included, since
 * each is meant to be funded, stay within the funded cap). Spending is counted: each evaluation bought
 * and each failure's new one. `payout` is how the run takes payouts (the most as soon as allowed without one).
 */
export function reportRun(
  accounts: readonly RunAccountInput[],
  mornings: readonly RunMorning[],
  growth: Growth | null = null,
  payout: PayoutPolicy | null = null,
  rulesOf: (planId: string) => PropPlan | null = propPlan,
): ReportedAccount[] {
  const base = reportAccounts(accounts, mornings, payout, rulesOf);
  if (!growth) return base;
  const all = base.map((a) => ({ ...a, spend: spendOf(a.run, 0, a.start === "evaluation", growth.evalCost, mornings.length) }));
  const leader = new Map<number, ReportedAccount>();
  for (const a of all) if (a.slot && !leader.has(a.slot)) leader.set(a.slot, a);
  // The run's own accounts by key: a bought account (`<key>#n`) trades as the one it came from
  const own = new Map(all.map((a) => [a.key, a]));
  // Purchases waiting, earliest first: one for each payout, the morning after it
  const queue: { day: number; from: ReportedAccount }[] = [];
  const enqueue = (a: ReportedAccount) => {
    // Bought the morning after, shown at once: one bought after the latest morning played is held for the next (21 Nov 2026)
    for (const p of a.run.payouts) if (p.day + 1 <= mornings.length) queue.push({ day: p.day + 1, from: a });
    if (!growth.onPass) return;
    for (const step of a.run.steps) {
      if (step.day + 1 <= mornings.length && step.events.some((e) => e.kind === "passed")) queue.push({ day: step.day + 1, from: a });
    }
  };
  all.forEach(enqueue);
  const held = (firm: PropPlan["firm"], day: number) => {
    let funded = 0;
    let total = 0;
    for (const a of all) {
      if (a.rules.firm !== firm || a.startDay > day) continue;
      // Finished (its last payout taken) before this morning: no longer held
      if (finishedBy(a, day)) continue;
      total += 1;
      if ((a.run.steps[day - 1] ?? a.run.steps[day])?.stage === "funded") funded += 1;
    }
    return { funded, total };
  };
  let added = 0;
  while (queue.length) {
    queue.sort((a, b) => a.day - b.day);
    const { day, from } = queue.shift()!;
    const near = from.slot ? (own.get(from.key.split("#")[0]) ?? leader.get(from.slot)) : undefined;
    // A copy's payout buys an account trading as the one it copies, whose days these are
    const lead = near?.copyOf !== undefined ? (own.get(near.copyOf) ?? near) : near;
    if (!lead) continue;
    // Every evaluation held is meant to be funded, so the funded cap counts them too (and a total cap, where a firm has one)
    const hasRoom = (firm: PropPlan["firm"]) => {
      const limits = firmLimits(firm);
      return held(firm, day).total < Math.min(limits.funded, limits.total ?? Infinity);
    };
    const otherLegs = new Set(base.filter((a) => a.slot !== from.slot).map((a) => a.rules.firm));
    const firms = growth.overflow
      ? [...new Set([lead.rules.firm, from.rules.firm, ...FIRMS.filter((f) => OVERFLOW_PLANS[f] !== undefined && !otherLegs.has(f))])]
      : [from.rules.firm];
    const firm = firms.find(hasRoom);
    if (!firm) continue;
    const plan = firm === from.rules.firm ? from.plan : firm === lead.rules.firm ? lead.plan : (all.find((a) => a.rules.firm === firm)?.plan ?? OVERFLOW_PLANS[firm]);
    const rules = plan ? rulesOf(plan) : null;
    if (!rules) continue;
    added += 1;
    const sameLeg = all.filter((a) => a.slot === from.slot).length;
    const run = runAccount(
      rules,
      "evaluation",
      // Traded as its lead, at the lead's stage's risk that morning: counted at its own stage's (evaluations at theirs)
      mornings.map((m, i) => ({
        date: m.date,
        day: i < day ? null : (m.accounts[lead.key] ?? null),
        ...(payout?.stageRisk && lead.run.steps[i] ? { at: riskInStage(payout.stageRisk, lead.run.steps[i].stage) } : {}),
      })),
      payout,
    );
    const account: ReportedAccount = {
      key: `${lead.key}#${added}`,
      name: `L${from.slot} #${sameLeg + 1} · ${rules.firm}`,
      plan,
      start: "evaluation",
      slot: from.slot,
      rules,
      run,
      startDay: day,
      spend: spendOf(run, day, true, growth.evalCost, mornings.length),
    };
    all.push(account);
    enqueue(account);
  }
  return all;
}

export interface GroupReport {
  /** Each morning: the group's P&L as counted by the rules (net of commissions, closed at a limit), and paid out to the trader */
  mornings: { day: number; date: string; pnl: number; paid: number; trades: number }[];
  /** Running totals after each morning */
  pnlCurve: number[];
  paidCurve: number[];
  /** By trade date, for the calendar */
  days: Map<string, Day>;
  net: number;
  paid: number;
  payouts: number;
  passes: number;
  failures: number;
  /** Spent on evaluations (a growing run), running total by morning, and in all */
  spentCurve: number[];
  spent: number;
  /** Accounts held after each morning */
  heldCurve: number[];
  traded: number;
  green: number;
  best: number | null;
  worst: number | null;
}

/** A group of accounts added up by morning */
export function groupReport(accounts: readonly ReportedAccount[], mornings: readonly RunMorning[]): GroupReport {
  const rows = mornings.map((m) => {
    let pnl = 0;
    let paid = 0;
    let trades = 0;
    let r = 0;
    let traded = false;
    for (const account of accounts) {
      const step = account.run.steps[m.day];
      if (!step) continue;
      if (step.traded) {
        traded = true;
        pnl += step.pnl;
        r += step.r;
        trades += m.accounts[account.key]?.trades ?? 0;
      }
      for (const event of step.events) if (event.kind === "payout") paid += event.toTrader;
    }
    return { day: m.day, date: m.date, pnl: Math.round(pnl * 100) / 100, paid, trades, r, traded };
  });
  const days = new Map<string, Day>();
  for (const row of rows) {
    if (!row.traded) continue;
    days.set(row.date, { date: row.date, pnl: row.pnl, r: row.r, trades: row.trades, wins: row.pnl > 0 ? 1 : 0, losses: row.pnl < 0 ? 1 : 0 });
  }
  let pnlSum = 0;
  let paidSum = 0;
  let spentSum = 0;
  const traded = rows.filter((r) => r.traded);
  const spentBy = new Array<number>(mornings.length).fill(0);
  for (const a of accounts) for (const s of a.spend) if (s.day < spentBy.length) spentBy[s.day] += s.amount;
  return {
    spentCurve: spentBy.map((v) => (spentSum += v)),
    spent: spentBy.reduce((sum, v) => sum + v, 0),
    heldCurve: mornings.map((m) => accounts.filter((a) => a.startDay <= m.day && !finishedBy(a, m.day + 1)).length),
    mornings: rows.map(({ day, date, pnl, paid, trades }) => ({ day, date, pnl, paid, trades })),
    pnlCurve: rows.map((r) => (pnlSum += r.pnl)),
    paidCurve: rows.map((r) => (paidSum += r.paid)),
    days,
    net: Math.round(pnlSum * 100) / 100,
    paid: Math.round(paidSum * 100) / 100,
    payouts: accounts.reduce((sum, a) => sum + a.run.payouts.length, 0),
    passes: accounts.reduce((sum, a) => sum + a.run.steps.filter((s) => s.events.some((e) => e.kind === "passed")).length, 0),
    failures: accounts.reduce((sum, a) => sum + a.run.failures, 0),
    traded: traded.length,
    green: traded.filter((r) => r.pnl > 0).length,
    best: traded.length ? Math.max(...traded.map((r) => r.pnl)) : null,
    worst: traded.length ? Math.min(...traded.map((r) => r.pnl)) : null,
  };
}

/** The groups a run's accounts can be looked at by: all, each firm, each Risk-Sync leg, each account */
export function runGroups(accounts: readonly ReportedAccount[]): { key: string; name: string; keys: string[] }[] {
  const groups = [{ key: "all", name: "All accounts", keys: accounts.map((a) => a.key) }];
  const firms = [...new Set(accounts.map((a) => a.rules.firm))];
  if (firms.length > 1) for (const firm of firms) groups.push({ key: `firm:${firm}`, name: firm, keys: accounts.filter((a) => a.rules.firm === firm).map((a) => a.key) });
  const slots = [...new Set(accounts.flatMap((a) => (a.slot ? [a.slot] : [])))].sort();
  if (slots.length > 1) for (const slot of slots) groups.push({ key: `leg:${slot}`, name: `Leg ${slot}`, keys: accounts.filter((a) => a.slot === slot).map((a) => a.key) });
  // One chip per account the run started with, unless it is its leg's only one (that leg's chip shows it); a growing run's added ones are in their leg
  const own = accounts.filter((a) => a.startDay === 0 && !(slots.length > 1 && a.slot && accounts.filter((o) => o.startDay === 0 && o.slot === a.slot).length === 1));
  if (accounts.length > 1) for (const a of own) groups.push({ key: `account:${a.key}`, name: a.name, keys: [a.key] });
  return groups;
}
