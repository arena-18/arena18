import { formatPrice, roundToTick, type SymbolInfo } from "@/lib/market/symbols";
import { createPersistentStore } from "@/lib/persistentStore";
import { moveHandle, targetAtR } from "@/lib/trading/positionPlan";

// The practice entry panel (24 Oct 2026, Limit by default, the entry "super clear and less clutter"): a plain order (side, Limit / Market / Stop,
// entry, stop and target) said in one line and placed with one button. The strategy readings (GXV, AFYZ's Flow, the
// like-this line, the triad, Garrett's and XYJ's notes, the kind chips, the tags and the prep at a session's start)
// sit behind one switch, off unless turned on. The trade is armed as it always was (the Risk-Sync card's practice arm).

export type PracticeOrderType = "limit" | "market" | "stop";

/** Strategy tools on the practice panel: off when absent */
export const practiceTools = createPersistentStore<{ on: boolean }>("sinktrades.practice.tools.v1", { on: false });

const TYPE_WORD: Record<PracticeOrderType, string> = { limit: "limit", market: "market", stop: "stop" };
const TYPE_TAG: Record<PracticeOrderType, string> = { limit: "LMT", market: "MKT", stop: "STP" };

/** Whole dollars, as the line reads: "$200", "$1,250" */
export const dollars = (value: number) => `$${Math.round(Math.abs(value)).toLocaleString("en-US")}`;

/** "1R target", "1.6R target", "no target": a pinned target by its pin, else what it pays against the stop */
export function targetWords(order: { entry: number; stop: number; target: number | null; targetR?: number }): string {
  if (order.target === null) return "no target";
  if (order.targetR) return `${order.targetR}R target`;
  const risk = Math.abs(order.entry - order.stop);
  if (risk <= 0) return "target";
  const r = Math.abs(order.target - order.entry) / risk;
  return `${Number(r.toFixed(2))}R target`;
}

/** "Buy 3 MNQ limit 27,431.75 · risk $200 · 1R target": the order as it goes in, for one account's leg 1 */
export function orderLine(
  info: SymbolInfo,
  order: { side: "long" | "short"; type: PracticeOrderType; contracts: number; entry: number; stop: number; target: number | null; targetR?: number; risk: number; capped?: boolean },
): string {
  const verb = order.side === "long" ? "Buy" : "Sell";
  const at = order.type === "market" ? "market" : `${TYPE_WORD[order.type]} ${formatPrice(order.entry, info)}`;
  // Held to the account's contract limit, so it risks less than planned
  const max = order.capped ? " (max)" : "";
  return `${verb} ${order.contracts} ${info.symbol}${max} ${at} · risk ${dollars(order.risk)} · ${targetWords(order)}`;
}

/** The button: "Buy limit 27,431.75", "Sell market" */
export function actionText(info: SymbolInfo, side: "long" | "short", type: PracticeOrderType, entry: number): string {
  const verb = side === "long" ? "Buy" : "Sell";
  return type === "market" ? `${verb} market` : `${verb} ${TYPE_WORD[type]} ${formatPrice(entry, info)}`;
}

/** The box's entry tag on the chart, the order as it will rest: "BUY LMT 3 · 27,431.75", "SELL MKT 2" */
export function boxOrderLabel(info: SymbolInfo, side: "long" | "short", type: PracticeOrderType, contracts: number, entry: number): string {
  const head = `${side === "long" ? "BUY" : "SELL"} ${TYPE_TAG[type]} ${contracts}`;
  return type === "market" ? head : `${head} · ${formatPrice(entry, info)}`;
}

/**
 * Said under the order when it would not rest: a buy limit above the price (or a sell limit below it) is marketable
 * and fills at once, as at a broker, and so does a stop already through; null when it rests
 */
export function fillsAtOnce(side: "long" | "short", type: PracticeOrderType, entry: number, price: number | null): string | null {
  if (type === "market" || price === null) return null;
  const long = side === "long";
  // A buy limit (or sell stop) waits below the price; a buy stop (or sell limit) above it
  const below = (long && type === "limit") || (!long && type === "stop");
  if (below ? entry < price : entry > price) return null;
  if (entry === price) return null;
  return `${below ? "Above" : "Below"} the price: this ${long ? "buy" : "sell"} ${type} fills at once`;
}

export interface BoxLevels {
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  targetR?: number;
}

/**
 * A level typed in the panel, kept on its side of the entry as a drag keeps it (`moveHandle`); a pinned target follows
 * the entry and stop at its R, and typing the target unpins it. `pin` puts the target on the R given in `price` (1R when
 * none; any R since 28 Oct 2026) and pins it there.
 */
export function setLevel(info: SymbolInfo, box: BoxLevels, level: "entry" | "stop" | "target" | "pin", price = 0): BoxLevels {
  const tick = info.tickSize;
  if (level === "pin") {
    const r = price > 0 ? price : 1;
    return { ...box, targetR: r, target: targetAtR(box.entry, box.stop, r, tick) };
  }
  if (!Number.isFinite(price) || price <= 0) return box;
  const at = roundToTick(price, tick);
  const dir = box.side === "long" ? 1 : -1;
  if (level === "target") {
    const moved = moveHandle(info, box, "target", at);
    const { targetR: _pin, ...rest } = box;
    void _pin;
    return { ...rest, target: moved.target };
  }
  if (box.targetR) {
    // Pinned: the target follows, so the entry and stop only keep a tick apart
    const entry = level === "entry" ? (dir * (at - box.stop) >= tick ? at : box.entry) : box.entry;
    const stop = level === "stop" ? (dir * (entry - at) >= tick ? at : box.stop) : box.stop;
    return { ...box, entry, stop, target: targetAtR(entry, stop, box.targetR, tick) };
  }
  const moved = moveHandle(info, box, level, at);
  return { ...box, entry: moved.entry, stop: moved.stop, target: moved.target };
}
