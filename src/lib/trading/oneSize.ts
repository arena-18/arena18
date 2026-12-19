import { getSymbol, pnlForMove, type SymbolInfo } from "../market/symbols";
import { bufferedContracts, MINI_OF, sizeWithMinis } from "../risksync/sizing";
import type { PositionPlan } from "./positionPlan";

// The One account order card sized as Risk-Sync sizes an account (8 Dec 2026, a user asked for it): the contracts
// closest to the risk, never past risk + buffer, held to the account's firm limit; and where the market's micro or mini
// would fit better (sizeWithMinis: the mini when it lands within the buffer of the risk and costs less in fees, else the
// micros closest to it), that contract named, so the trader can switch the chart to it. The order itself always goes in
// the chart's own market, as its lines, management and the server's keeper all follow that market.

/** The micro of each mini (NQ to MNQ), the other way round from MINI_OF */
export const MICRO_OF: Record<string, string> = Object.fromEntries(Object.entries(MINI_OF).map(([micro, mini]) => [mini, micro]));

/** Dollars one contract loses at the stop */
export function perContractRisk(info: SymbolInfo, plan: PositionPlan): number {
  return -pnlForMove(info, plan.side, plan.entry, plan.stop, 1);
}

/** Contracts in the chart's market: closest to the risk within risk + buffer, held to `cap` (in this market's contracts) */
export function sizeOne(info: SymbolInfo, plan: PositionPlan, risk: number, buffer: number, cap: number | null): { qty: number; capped: boolean } {
  const per = perContractRisk(info, plan);
  if (!(per > 0) || !(risk > 0)) return { qty: 0, capped: false };
  const qty = bufferedContracts(risk, per, Math.max(0, buffer));
  return cap !== null && qty > cap ? { qty: cap, capped: true } : { qty, capped: false };
}

export interface BetterContract {
  symbol: string;
  qty: number;
  /** Dollars it loses at the stop */
  risk: number;
}

/**
 * The micro or mini of this market that fits the risk better, when it is not this one: `microCap` is the account's limit in
 * micros (its firm's lots × 10), or null for none. Null when this market has no micro or mini, or this one is the pick
 */
export function betterContract(info: SymbolInfo, plan: PositionPlan, risk: number, buffer: number, microCap: number | null): BetterContract | null {
  const micro = MINI_OF[info.symbol] ? info.symbol : MICRO_OF[info.symbol];
  const mini = micro ? MINI_OF[micro] : undefined;
  if (!micro || !mini) return null;
  const microInfo = getSymbol(micro);
  const per = perContractRisk(microInfo, plan);
  if (!(per > 0) || !(risk > 0)) return null;
  const ratio = Math.round(perContractRisk(getSymbol(mini), plan) / per);
  const best = sizeWithMinis(per, risk, Math.max(0, buffer), microCap, { symbol: mini, ratio });
  const symbol = best.mini ?? micro;
  if (symbol === info.symbol || best.contracts < 1) return null;
  return { symbol, qty: best.contracts, risk: Math.round(best.contracts * per * (best.mini ? ratio : 1) * 100) / 100 };
}
