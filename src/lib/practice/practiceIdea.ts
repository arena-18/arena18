import { pnlForMove, type SymbolInfo } from "../market/symbols";
import { accountLimits, legEntries, legStops, pointValue, sizeAccount } from "../risksync/sizing";
import type { Idea, IdeaLeg, LegStatus } from "../risksync/types";
import { entryAt, levelsAt, targetAt, type PracticeOrder, type PracticeOutcome } from "./simulate";

// A practice trade armed from the Risk-Sync card, counted and drawn as a live
// one: each account's dollars from pnlForMove, R as the journal counts it
// (each leg the average of its accounts' P&L over the risk they planned, the
// legs added up), and the running trade as an `Idea`, so the chart draws it
// with the same boxes, tags and trade bar as a live Risk-Sync trade.

type Sized = PracticeOrder & { riskSync: NonNullable<PracticeOrder["riskSync"]> };

/**
 * One account's contracts in a leg: leg 1 as armed (sized again if the stop moved before it filled, or its resting
 * entry was moved, as the engine places it again), legs 2 and 3 at their price against their stop then; decreasing
 * sizes legs 2 and 3 at leg 1's price (`leader`) against the stop
 */
function contractsOf(
  order: Sized,
  slot: number,
  account: string,
  armed: number,
  price: number | null,
  stop: number | null,
  info: SymbolInfo,
  leader: number | null = null,
  entryMoved = false,
): number {
  if (price === null || stop === null) return armed;
  if (slot === 1 && !entryMoved && (stop === order.stop || order.style === "equal")) return armed;
  const from = order.style === "decreasing" && slot > 1 && leader !== null ? leader : price;
  const { risk, cap } = accountLimits(order.riskSync.limits, account, order.riskSync.riskPerAccount);
  return sizeAccount(Math.abs(from - stop) * pointValue(info), risk, order.riskSync.buffer, cap).contracts;
}

/** One account's part of a practice trade: a leg it filled, with its contracts */
export interface AccountLeg {
  account: string;
  name: string;
  slot: number;
  contracts: number;
  fill: number;
  fillTime: number;
  /** Null while still open */
  exit: number | null;
  exitTime: number | null;
  /** The dollars this account planned to risk on it: what one R is */
  risk: number;
}

/** Every account's filled legs of a Risk-Sync practice trade (none for trades taken without the card) */
export function accountLegs(order: PracticeOrder, outcome: PracticeOutcome, info: SymbolInfo): AccountLeg[] {
  if (!order.riskSync) return [];
  const sized = order as Sized;
  return sized.riskSync.accounts.flatMap((member): AccountLeg[] => {
    const leg = outcome.legs[member.slot - 1];
    if (!leg || leg.fill === null || leg.fillTime === null) return [];
    const contracts = contractsOf(sized, member.slot, member.account, member.contracts, leg.price, leg.stopAtFill, info, outcome.legs[0].fill, entryMovedBy(order, leg.fillTime));
    if (contracts < 1) return [];
    const { risk } = accountLimits(sized.riskSync.limits, member.account, sized.riskSync.riskPerAccount);
    return [{ account: member.account, name: member.name, slot: member.slot, contracts, fill: leg.fill, fillTime: leg.fillTime, exit: leg.exit, exitTime: leg.exitTime, risk }];
  });
}

/** One leg's share of a practice trade's money: its accounts' dollars and contracts, and its R as the journal counts it */
export interface PracticeLegMoney {
  slot: number;
  pnl: number;
  r: number;
  contracts: number;
}

/**
 * What a Risk-Sync practice trade made (closed) or stands at (open, at
 * `market`): dollars across every account, and R as the journal counts it,
 * in all and by leg. Null before anything has filled, and for trades taken
 * without the card.
 */
export function practiceMoney(
  order: PracticeOrder,
  outcome: PracticeOutcome,
  info: SymbolInfo,
  market: number | null = null,
): { pnl: number; r: number; legs: PracticeLegMoney[] } | null {
  let pnl = 0;
  let any = false;
  const bySlot = new Map<number, { rs: number[]; pnl: number; contracts: number }>();
  for (const leg of accountLegs(order, outcome, info)) {
    const exit = leg.exit ?? market;
    if (exit === null) continue;
    const made = pnlForMove(info, order.side, leg.fill, exit, leg.contracts);
    pnl += made;
    any = true;
    const slot = bySlot.get(leg.slot) ?? { rs: [], pnl: 0, contracts: 0 };
    slot.rs.push(leg.risk > 0 ? made / leg.risk : 0);
    slot.pnl += made;
    slot.contracts += leg.contracts;
    bySlot.set(leg.slot, slot);
  }
  if (!any) return null;
  const legs = [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([slot, v]) => ({
      slot,
      pnl: Math.round(v.pnl * 100) / 100,
      r: Math.round((v.rs.reduce((sum, x) => sum + x, 0) / v.rs.length) * 1000) / 1000,
      contracts: v.contracts,
    }));
  const r = legs.reduce((sum, leg) => sum + leg.r, 0);
  return { pnl: Math.round(pnl * 100) / 100, r: Math.round(r * 1000) / 1000, legs };
}

/**
 * A Risk-Sync practice trade still on at `at`, as the Risk-Sync engine would
 * have it: armed while leg 1 waits, active once it fills, each account's leg
 * resting, waiting on leg 1, filled or done. Null once it has finished.
 */
export function practiceIdea(order: PracticeOrder, outcome: PracticeOutcome, info: SymbolInfo, at: number): Idea | null {
  if (!order.riskSync || (outcome.status !== "waiting" && outcome.status !== "open")) return null;
  const sized = order as Sized;
  // Auto break-even's move counts as one of the trade's moves, as live keeps it
  // (a move of the trader's in its minute came after it, so stands: first in the list, the sort keeping ties in order)
  const moves = [...(outcome.autoBe ? [outcome.autoBe] : []), ...(order.moves ?? [])].filter((m) => m.at <= at).sort((a, b) => a.at - b.at);
  const { stop } = levelsAt({ ...order, moves }, at);
  const target = targetAt(order, outcome, at, info.tickSize);
  const entry1 = outcome.legs[0].fill ?? entryAt(order, at) ?? sized.riskSync.entry;
  // Before leg 1 is in, legs 2 and 3 are shown where they would go from leg 1's price
  const planned = legEntries(entry1, stop, info.tickSize, order.placement);
  const stops = legStops(planned, stop, sized.riskSync.accounts.map((a) => a.slot), order.style);
  const legs: IdeaLeg[] = sized.riskSync.accounts.map((member) => {
    const leg = outcome.legs[member.slot - 1];
    const status: LegStatus =
      leg.exit !== null ? "closed" : leg.fill !== null ? "filled" : leg.cancelled ? "cancelled" : member.slot === 1 || leg.price !== null ? "resting" : "waiting";
    // A resting leg 1 where it rests now (a move made this minute is not played yet)
    const price = member.slot === 1 && leg.fill === null ? entry1 : (leg.price ?? planned[member.slot - 1]);
    // Its own stop held at the tighter of it and the shared stop, as simulate plays it
    const mine = leg.stopAtFill ?? stops[member.slot - 1];
    const own = order.side === "long" ? Math.max(mine, stop) : Math.min(mine, stop);
    const moved = member.slot === 1 && entryMovedBy(order, leg.fillTime ?? at);
    const contracts =
      status === "filled" || status === "closed"
        ? contractsOf(sized, member.slot, member.account, member.contracts, leg.price, leg.stopAtFill, info, entry1, moved)
        : member.slot === 1 && !moved
          ? member.contracts
          : contractsOf(sized, member.slot, member.account, member.contracts, price, own, info, entry1, moved);
    return {
      id: `${order.id}:${member.slot}:${member.account}`,
      slot: member.slot,
      account: member.account,
      accountName: member.name,
      role: member.role,
      entry: price,
      contracts,
      ...(order.style === "equal" && own !== stop ? { stop: own } : {}),
      status,
      orderId: null,
      placedAt: null,
      fillPrice: leg.fill,
      error: null,
      ...(leg.fillTime !== null ? { filledAt: leg.fillTime * 1000 } : {}),
    };
  });
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    stop,
    target,
    riskPerAccount: sized.riskSync.riskPerAccount,
    buffer: sized.riskSync.buffer,
    slots: [],
    limits: sized.riskSync.limits,
    leaderType: sized.riskSync.leaderType,
    createdAt: order.at * 1000,
    status: outcome.status === "waiting" ? "armed" : "active",
    legs,
    events: [],
    warnings: [],
    placement: order.placement,
    ...(order.style && order.style !== "building" ? { style: order.style } : {}),
    thoughts: order.thoughts ?? [],
    firstStop: order.stop,
    ...(moves.length ? { moves: moves.map((m) => ({ at: m.at * 1000, ...(m.stop !== undefined ? { stop: m.stop } : {}), ...(m.target !== undefined ? { target: m.target } : {}), ...(m.entry !== undefined ? { entry: m.entry } : {}), by: m.by ?? "hand" })) } : {}),
    ...(order.autoBe ? { autoBe: { ...order.autoBe, ...(outcome.autoBeAt !== null && outcome.autoBeAt <= at ? { doneAt: outcome.autoBeAt * 1000 } : {}) } } : {}),
    ...(order.targetR ? { targetR: order.targetR } : {}),
    plan: { ...(order.grade ? { grade: order.grade } : {}), ...(order.thesis ? { thesis: order.thesis } : {}) },
    ...(order.bias !== undefined ? { bias: order.bias } : {}),
  };
}

/** Whether leg 1's resting entry had been moved by `at` (unix seconds) */
function entryMovedBy(order: PracticeOrder, at: number): boolean {
  return order.entry.kind !== "market" && entryAt(order, at) !== order.entry.price;
}
