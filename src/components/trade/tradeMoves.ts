import type { SymbolInfo } from "@/lib/market/symbols";
import { breakEvenBlock, breakEvenStop as ideaBreakEven, rAt as ideaR, targetAtRFor, targetBlock as ideaTargetBlock } from "@/lib/risksync/manage";
import type { Idea } from "@/lib/risksync/types";
import { breakEvenStop, stopBlock, targetAt, targetBlock, type OpenTrade } from "@/lib/trading/manageTrade";

// The moves a trade is managed with, each with why it cannot be made now: the order strip's buttons and the keys read
// the same, for one account's trade and for an idea running across several.

export interface Move {
  level: number | null;
  block: string | null;
}

export interface TradeMoves {
  be: Move;
  be1: Move;
  r1: Move;
  r2: Move;
}

export function tradeMoves(info: SymbolInfo, trade: OpenTrade, price: number | null): TradeMoves {
  const tick = info.tickSize;
  const be = breakEvenStop(trade, tick, 0);
  const be1 = breakEvenStop(trade, tick, 1);
  const r1 = targetAt(trade, 1, tick);
  const r2 = targetAt(trade, 2, tick);
  return {
    be: { level: be, block: stopBlock(trade, be, price) },
    be1: { level: be1, block: stopBlock(trade, be1, price) },
    r1: { level: r1, block: targetBlock(trade, r1, price) },
    r2: { level: r2, block: targetBlock(trade, r2, price) },
  };
}

/** The same for a Risk-Sync (or copied) idea: the engine makes each on every account */
export function ideaMoves(info: SymbolInfo, idea: Idea, price: number | null): TradeMoves {
  const tick = info.tickSize;
  const stop = (ticks: number): Move => {
    const be = ideaBreakEven(idea, tick, ticks);
    return { level: "error" in be ? null : be.stop, block: breakEvenBlock(idea, be, price) };
  };
  const target = (r: number): Move => {
    const level = targetAtRFor(idea, r, tick);
    return { level, block: ideaTargetBlock(idea, level, price) };
  };
  return { be: stop(0), be1: stop(1), r1: target(1), r2: target(2) };
}

export { ideaR };
