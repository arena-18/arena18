import { pnlForMove, type SymbolInfo } from "../market/symbols";
import { accountLimits, inMarketContracts } from "./sizing";
import type { Idea } from "./types";

/**
 * Where a running trade stands at a price, for stamping a thought: the
 * filled accounts' open dollars, and its open R as the journal counts R
 * (each leg the average of its accounts' P&L over the risk they planned,
 * the legs added up). Null before anything has filled or without a price.
 */
export function openState(idea: Idea, info: SymbolInfo, market: number | null): { openPnl: number | null; openR: number | null } {
  const filled = idea.legs.filter((l) => l.status === "filled" && l.fillPrice !== null);
  if (market === null || filled.length === 0) return { openPnl: null, openR: null };
  let pnl = 0;
  const bySlot = new Map<number, number[]>();
  for (const leg of filled) {
    const open = pnlForMove(info, idea.side, leg.fillPrice!, market, inMarketContracts(info, leg));
    pnl += open;
    const { risk } = accountLimits(idea.limits, leg.account, idea.riskPerAccount);
    bySlot.set(leg.slot, [...(bySlot.get(leg.slot) ?? []), risk > 0 ? open / risk : 0]);
  }
  let r = 0;
  for (const values of bySlot.values()) r += values.reduce((sum, v) => sum + v, 0) / values.length;
  return { openPnl: Math.round(pnl * 100) / 100, openR: Math.round(r * 100) / 100 };
}
