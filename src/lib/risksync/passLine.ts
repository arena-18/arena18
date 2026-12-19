import { propPlan } from "../practice/prop/firms";
import { pnlForMove, roundToTick, type SymbolInfo } from "../market/symbols";
import { goalBalance, type HealthSetup } from "../trading/health";
import { inMarketContracts } from "./sizing";
import type { Idea, IdeaLeg, PassClose } from "./types";

// Where an account in a Risk-Sync trade passes its evaluation (8 Dec 2026, a user: an account over its pass mark
// mid-trade can be taken out while the other accounts run on to the target). The price at which the account's open P&L,
// less the commissions its contracts cost and a buffer the trader sets, carries its balance to the plan's goal: the
// evaluation's profit target, or for a funded account the least balance a payout needs. A reading of the balance alone:
// firms judge a pass on the closed balance, mostly at the day's end.
//
// Consistency (15 Dec 2026, seen on two LucidFlex evaluations: one already past the $3,000 target and
// $514 short of the $54,558 Lucid's dashboard asked for, as its best day was over 40% of its profit; the mark read
// "reached" and would have closed it at once). Two things follow from a rule that the best day be at most a share c of
// the profit:
//   - the pass balance is the start plus the larger of the target and the best day over c. The app cannot see the best
//     day (a Tradovate account's fills are only kept from when the app first saw them), so the trader types the balance
//     the firm's dashboard shows (`HealthSetup.passAt`), and the mark is that;
//   - today counts too. With the account's profit P and today's closed result T before this trade, a trade closed for x
//     passes only while T + x <= c (P + x), so x is at most (c P - T) / (1 - c): past that, today is the best day and
//     every dollar more moves the bar a further 1 / c dollars. A mark further than that cannot pass in this trade today,
//     and is said so in place of a price ("held"). The typed balance covers the earlier days, this covers today.
// Read on the balance as the app has it; the firm's own figures, rounding and cushion decide.

/** Dollars past the goal the pass price aims for, so commissions and a tick of slippage never leave it just short */
export const DEFAULT_PASS_BUFFER = 25;

export interface PassGoal {
  at: number;
  label: "pass" | "a payout";
  /** The mark is the firm's typed figure, above the plan's own goal */
  typed?: boolean;
}

/** The plan's goal for the account's stage: the evaluation's target, or the least balance a payout needs */
export type PassSetup = Pick<HealthSetup, "plan" | "stage" | "passAt" | "consistency">;

export function goalOf(setup: PassSetup | null): PassGoal | null {
  const plan = setup ? propPlan(setup.plan) : null;
  if (!plan) return null;
  const made = (plain: number, label: PassGoal["label"]): PassGoal => {
    const at = goalBalance(plain, setup);
    return at > plain ? { at, label, typed: true } : { at, label };
  };
  if (setup!.stage === "funded" || !plan.evaluation) {
    const payout = plan.payout;
    return made(plan.funded.start + Math.max(payout.minProfit, payout.keep + payout.min), "a payout");
  }
  const stage = plan.evaluation;
  return stage.target === null ? null : made(stage.start + stage.target, "pass");
}

/** The consistency share an evaluation must pass within and the balance it started at: null where the plan has none */
export function consistencyOf(setup: PassSetup | null): { share: number; start: number } | null {
  const plan = setup ? propPlan(setup.plan) : null;
  if (!plan?.evaluation || setup!.stage !== "evaluation") return null;
  const own = setup!.consistency;
  const share = typeof own === "number" && own > 0 && own < 1 ? own : plan.evaluation.consistency;
  return share === null || share <= 0 || share >= 1 ? null : { share, start: plan.evaluation.start };
}

/** What the consistency rule says of an account in a trade */
export interface PassConsistency {
  /** 0.4 for 40% */
  share: number;
  /** The most this trade can still make for the account, net, with today within the share; under 0 when today is over it already */
  room: number;
  /** Today's closed result as read; null when it was not known and taken as nothing */
  today: number | null;
  /** No balance was typed from the firm's dashboard, so the best day so far is not counted */
  unchecked: boolean;
  /** The balance a full win at the trade's target would move the pass to, when it makes today the best day; else null */
  targetMovesTo: number | null;
}

export interface PassRead {
  ideaId: string;
  /** The trade it is in, for a line's tag and the confirmation */
  symbol: string;
  side: Idea["side"];
  paper: boolean;
  account: string;
  name: string;
  goal: PassGoal;
  /** Dollars the open legs still have to make, commissions and the buffer included; at or under 0 once reached */
  needed: number;
  /** Where its open legs reach the goal; null once reached, or with nothing filled */
  price: number | null;
  /** Its balance is already at the goal (with the buffer) */
  reached: boolean;
  /** The pass price sits past the trade's target, so the target would close it short */
  beyondTarget: boolean;
  /** The plan has a consistency rule: what it leaves this trade */
  consistency?: PassConsistency;
  /**
   * The consistency rule stands in the way today: making what the mark needs would put today over its share of the
   * profit, so no price passes it in this trade (`price` null, never `reached`), and the engine closes nothing
   */
  held?: boolean;
  /** Its filled contracts, in the trade's market */
  contracts: number;
  /** The plan and balance it was read with, for a close-at-pass rule sent to the engine */
  setup: PassSetup;
  balance: number;
  /** The engine closes it at the mark by itself (`Idea.passClose`, still waiting) */
  auto: boolean;
}

export interface PassAccount {
  balance: number | null;
  setup: PassSetup | null;
  /** The account's closed result today, net; absent or null when not known */
  today?: number | null;
}

/** An account's commissions for its filled legs, at the plan's rates (a symbol the plan does not list counts none) */
function commissionsOf(setup: PassSetup | null, idea: Idea, legs: readonly IdeaLeg[]): number {
  const plan = setup ? propPlan(setup.plan) : null;
  if (!plan) return 0;
  return legs.reduce((sum, leg) => sum + (plan.commissions[leg.symbol ?? idea.symbol] ?? 0) * leg.contracts, 0);
}

/**
 * Where one account in the trade reaches its goal: null when the account has no plan with a goal, or no balance read.
 * Its filled legs count together, each at its own fill; resting and waiting legs do not, as they hold nothing yet.
 */
export function passFor(idea: Idea, account: string, market: SymbolInfo, info: PassAccount, buffer: number): PassRead | null {
  const goal = goalOf(info.setup);
  if (!goal || info.balance === null) return null;
  const own = idea.legs.filter((l) => l.account === account);
  if (!own.length) return null;
  const filled = own.filter((l) => l.status === "filled" && l.fillPrice !== null);
  const fees = commissionsOf(info.setup, idea, filled);
  const needed = Math.round((goal.at - info.balance + fees + buffer) * 100) / 100;
  const contracts = filled.reduce((sum, l) => sum + inMarketContracts(market, l), 0);
  const d = idea.side === "long" ? 1 : -1;
  // The consistency rule: what this trade can still make with today within its share (the header's maths)
  const rule0 = consistencyOf(info.setup);
  let consistency: PassConsistency | undefined;
  if (rule0) {
    const today = typeof info.today === "number" && Number.isFinite(info.today) ? info.today : null;
    const room = Math.round(((rule0.share * (info.balance - rule0.start) - (today ?? 0)) / (1 - rule0.share)) * 100) / 100;
    let targetMovesTo: number | null = null;
    if (idea.target !== null && contracts > 0) {
      const win = filled.reduce((sum, l) => sum + pnlForMove(market, idea.side, l.fillPrice!, idea.target!, inMarketContracts(market, l)), 0) - fees;
      if (win > room + 1e-9) targetMovesTo = Math.ceil(rule0.start + ((today ?? 0) + win) / rule0.share);
    }
    consistency = { share: rule0.share, room, today, unchecked: !goal.typed, targetMovesTo };
  }
  // What the trade has to make net of its commissions to stand at the mark: more than the rule leaves, and it is held
  const held = consistency !== undefined && Math.max(0, needed - fees) > consistency.room + 1e-9;
  const rule = idea.passClose?.[account];
  const base = {
    ideaId: idea.id,
    symbol: idea.symbol,
    side: idea.side,
    paper: idea.paper === true,
    account,
    name: own[0].accountName,
    goal,
    needed,
    contracts,
    setup: { plan: info.setup!.plan, stage: info.setup!.stage, ...(goal.typed ? { passAt: goal.at } : {}), ...(typeof info.setup!.consistency === "number" ? { consistency: info.setup!.consistency } : {}) },
    balance: info.balance,
    auto: rule !== undefined && !rule.doneAt,
    ...(consistency ? { consistency } : {}),
  };
  if (held) return { ...base, price: null, reached: false, beyondTarget: false, held: true };
  if (needed <= 0) return { ...base, price: null, reached: true, beyondTarget: false };
  if (contracts <= 0) return { ...base, price: null, reached: false, beyondTarget: false };
  // Open P&L at a price p is d × (p × Q − Σ fill × q) × tickValue / tick: solved for p, then on the tick the goal's way
  const weighted = filled.reduce((sum, l) => sum + l.fillPrice! * inMarketContracts(market, l), 0) / contracts;
  const raw = weighted + (d * needed * market.tickSize) / (market.tickValue * contracts);
  let price = roundToTick(raw, market.tickSize);
  // Rounding must not leave it short: a tick further the goal's way where it did
  if (d * (price - raw) < -1e-9) price = roundToTick(price + d * market.tickSize, market.tickSize);
  const beyondTarget = idea.target !== null && d * (price - idea.target) > 1e-9;
  return { ...base, price, reached: false, beyondTarget };
}

const dollars = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;

/** Why the consistency rule holds an account's pass back today, in a sentence (the card's hover, the engine's refusal) */
export function heldText(read: Pick<PassRead, "name" | "needed" | "consistency" | "goal">): string {
  const c = read.consistency;
  if (!c) return `${read.name} cannot reach its ${read.goal.label} mark in this trade.`;
  const pct = `${Math.round(c.share * 100)}%`;
  if (c.room <= 0) return `${read.name} cannot pass today: today is already over ${pct} of its profit, and every dollar more moves its pass further. Its stop and target still stand.`;
  return `${read.name} cannot pass in this trade today: it needs ${dollars(read.needed)} more, and past ${dollars(c.room)} today would be over ${pct} of its profit, which moves its pass further. Its stop and target still stand.`;
}

/** Every account in the trade with a goal, in leg order */
export function passReads(idea: Idea, market: SymbolInfo, lookup: (account: string) => PassAccount | null, buffer: number): PassRead[] {
  const out: PassRead[] = [];
  for (const account of [...new Set(idea.legs.map((l) => l.account))]) {
    const info = lookup(account);
    const read = info ? passFor(idea, account, market, info, buffer) : null;
    if (read) out.push(read);
  }
  return out;
}

/** A close-at-pass rule from a request: the plan, stage, balance and buffer, or nothing when any is missing */
export function cleanPassClose(value: unknown): PassClose | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { plan?: unknown; stage?: unknown; balance?: unknown; buffer?: unknown; passAt?: unknown; consistency?: unknown; today?: unknown };
  if (typeof raw.plan !== "string" || !propPlan(raw.plan)) return null;
  if (raw.stage !== "evaluation" && raw.stage !== "funded") return null;
  if (typeof raw.balance !== "number" || !Number.isFinite(raw.balance)) return null;
  const buffer = typeof raw.buffer === "number" && Number.isFinite(raw.buffer) && raw.buffer >= 0 ? raw.buffer : DEFAULT_PASS_BUFFER;
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  return {
    plan: raw.plan,
    stage: raw.stage,
    balance: raw.balance,
    buffer,
    ...(num(raw.passAt) && raw.passAt > 0 ? { passAt: raw.passAt } : {}),
    ...(num(raw.consistency) && raw.consistency > 0 && raw.consistency < 1 ? { consistency: raw.consistency } : {}),
    ...(num(raw.today) ? { today: raw.today } : {}),
  };
}

/** Where a close-at-pass rule closes the account now, from the idea's own fills: the engine's read of it */
export function passOfRule(idea: Idea, account: string, market: SymbolInfo, rule: PassClose): PassRead | null {
  return passFor(idea, account, market, { balance: rule.balance, setup: { plan: rule.plan, stage: rule.stage, passAt: rule.passAt, consistency: rule.consistency }, today: rule.today }, rule.buffer);
}

/** What the account's open legs would make at a price, for a card's hover */
export function openAt(idea: Idea, account: string, market: SymbolInfo, price: number): number {
  return idea.legs
    .filter((l) => l.account === account && l.status === "filled" && l.fillPrice !== null)
    .reduce((sum, l) => sum + pnlForMove(market, idea.side, l.fillPrice!, price, inMarketContracts(market, l)), 0);
}

// ── Taking one account out of a running trade ──

const holding = (l: Pick<IdeaLeg, "status">): boolean => l.status === "filled" || l.status === "resting";

/**
 * What stands in the way of closing one account alone, the trade going on without it (15 Dec 2026, the trader asked
 * whether close at pass takes out only its account: it does, but the card offered the tick box for an account alone on
 * leg 1, which the engine then refused at the mark). Leg 1 going flat ends the whole trade, so:
 *   - "ends": the account is the last one in leg 1 (or in the trade) and no other account is in a position. Closing it
 *     is ending the trade: nobody else loses a position, only entries still resting are cancelled. Close at pass does
 *     that; the Close button leaves it to Flatten.
 *   - "others": it is the last one in leg 1 while another account is in a position on a later leg, which would be
 *     closed with it. Never done by itself.
 * Null when it can be taken out and the rest run on.
 */
export type CloseBlock = { kind: "missing" | "out" | "ends" | "others"; text: string };

export function closeBlock(idea: Pick<Idea, "legs">, account: string): CloseBlock | null {
  const own = idea.legs.filter((l) => l.account === account);
  if (!own.length) return { kind: "missing", text: "That account is not in this trade." };
  const name = own[0].accountName;
  if (!own.some((l) => holding(l) || l.status === "waiting")) return { kind: "out", text: `${name} is already out.` };
  const others = idea.legs.filter((l) => l.account !== account && holding(l));
  const inPosition = others.some((l) => l.status === "filled");
  if (!others.length) return { kind: "ends", text: `${name} is the only account still in: use Flatten to close the trade.` };
  if (own.some((l) => l.slot === 1 && holding(l)) && !others.some((l) => l.slot === 1)) {
    return { kind: inPosition ? "others" : "ends", text: `${name} is the only account still in leg 1, so closing it would end the trade: use Flatten.` };
  }
  return null;
}
