import type { Timeframe } from "@/lib/market/types";
import type { LiveOrderRequest } from "@/lib/trading/live";
import type { KeptPlan } from "@/lib/trading/liveKeeper";
import { TradingError, type AccountHandle } from ".";

// Server only. Checks on what a page sends with a real account's order: the plan the keeper acts on, and a stop or
// target added to a position that has none.

/** The plan a page sent with an order, checked field by field: the keeper acts on it */
export function planFrom(value: unknown, account: string, symbol: string): KeptPlan | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (p.side !== "long" && p.side !== "short") return null;
  const autoBe = p.autoBe as { at?: unknown; ticks?: unknown } | null | undefined;
  return {
    account,
    symbol,
    side: p.side,
    firstStop: typeof p.firstStop === "number" && Number.isFinite(p.firstStop) ? p.firstStop : null,
    autoBe:
      autoBe && (autoBe.at === 0.5 || autoBe.at === 1) && (autoBe.ticks === 0 || autoBe.ticks === 1 || autoBe.ticks === 2)
        ? { at: autoBe.at, ticks: autoBe.ticks }
        : null,
    beDone: p.beDone === true,
    trail: p.trail === "r" || p.trail === "swing" ? p.trail : "off",
    timeframe: (typeof p.timeframe === "string" && /^\d+[mhDW]$/.test(p.timeframe) ? p.timeframe : "5m") as Timeframe,
    placedAt: Date.now(),
    seenOpen: false,
    exits: [],
    best: null,
  };
}

/**
 * A stop or target added to a position that has none: only on the exit side, for no more than the position, with no
 * bracket of its own. It takes risk off, so the day's loss limit does not stop it.
 */
export async function checkProtect(account: AccountHandle, order: LiveOrderRequest): Promise<void> {
  const { position } = await account.state(order.symbol, true);
  if (!position) throw new TradingError("There is no position to protect.");
  const exit = position.qty > 0 ? "sell" : "buy";
  if (order.side !== exit) throw new TradingError(`A ${position.qty > 0 ? "long" : "short"}'s stop or target ${exit === "sell" ? "sells" : "buys"}.`);
  if (order.qty > Math.abs(position.qty)) throw new TradingError(`The position is ${Math.abs(position.qty)}; a stop or target cannot be larger.`);
  if (order.type === "market" || order.stopPrice !== undefined || order.targetPrice !== undefined) throw new TradingError("A stop or target is one stop or limit order.");
}


/** A change to a kept plan sent from the trade bar, checked field by field */
export function patchFrom(value: unknown): Partial<Pick<KeptPlan, "autoBe" | "trail" | "beDone" | "firstStop">> {
  if (!value || typeof value !== "object") return {};
  const p = value as Record<string, unknown>;
  const patch: Partial<Pick<KeptPlan, "autoBe" | "trail" | "beDone" | "firstStop">> = {};
  if ("autoBe" in p) {
    const full = planFrom({ side: "long", autoBe: p.autoBe }, "", "");
    patch.autoBe = full?.autoBe ?? null;
  }
  if (p.trail === "off" || p.trail === "r" || p.trail === "swing") patch.trail = p.trail;
  if (p.beDone === true) patch.beDone = true;
  if (typeof p.firstStop === "number" && Number.isFinite(p.firstStop)) patch.firstStop = p.firstStop;
  return patch;
}
