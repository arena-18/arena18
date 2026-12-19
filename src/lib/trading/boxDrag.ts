import type { PositionBox } from "@/components/chart/positionBox";
import type { SymbolInfo } from "../market/symbols";
import { pnlForMove, roundToTick } from "../market/symbols";
import { moveHandle, shiftPlan, targetAtR } from "./positionPlan";

// How the position tool's box changes as a part of it is dragged. Pure, so it is tested without a chart.

export type DragPart = "entry" | "stop" | "target" | "body";

/** The target at the box's pinned R, or the box as it is when nothing is pinned */
export function withPinnedTarget(info: SymbolInfo, box: PositionBox): PositionBox {
  if (box.targetR === null) return box;
  return { ...box, target: targetAtR(box.entry, box.stop, box.targetR, info.tickSize) };
}

/**
 * The box with `part` dragged from where it was pressed (`start`, at `pressPrice`) to `price`.
 * - The entry or the whole box moved takes it off the market: it rests at the price it was moved to.
 * - The stop or entry moved keeps a pinned target at its R.
 * - The target dragged unpins it, unless `catchR` says it was let go on one of the R choices, which pins it there.
 */
export function dragBox(info: SymbolInfo, start: PositionBox, part: DragPart, pressPrice: number, price: number, catchR: number | null = null): PositionBox {
  const plan = { side: start.side, entry: start.entry, stop: start.stop, target: start.target };
  if (part === "body") {
    const moved = shiftPlan(info, plan, price - pressPrice);
    return { ...start, ...moved, market: false };
  }
  if (part === "target") {
    if (catchR !== null) return { ...start, targetR: catchR, target: targetAtR(start.entry, start.stop, catchR, info.tickSize) };
    const moved = moveHandle(info, plan, "target", price);
    return { ...start, target: moved.target, targetR: null };
  }
  const moved = moveHandle(info, plan, part, price);
  const next: PositionBox = { ...start, entry: moved.entry, stop: moved.stop, market: part === "entry" ? false : start.market };
  return withPinnedTarget(info, next);
}

/**
 * How far a new box's stop starts from its entry: the chart's usual distance (tradeChart's `usualStop`), but never past
 * where one contract still fits `risk` dollars (15 Dec 2026: on a 5m chart at the open the usual distance was 283 MNQ
 * points, so a new box said "The risk is too small for one contract" before anything was dragged). With no risk to go
 * by, the usual distance.
 */
export function startingStop(info: SymbolInfo, usual: number, risk: number | null | undefined): number {
  const perTick = pnlForMove(info, "long", 0, info.tickSize, 1);
  if (!risk || !(risk > 0) || !(perTick > 0)) return usual;
  const ticks = Math.floor(risk / perTick + 1e-9);
  // Under four ticks a box cannot be drawn tighter (newBox): left to say the risk is too small
  return ticks < 4 ? usual : Math.min(usual, roundToTick(ticks * info.tickSize, info.tickSize));
}

/** A new box at `price`, its stop `stopDistance` (in price) away and its target pinned at `targetR` */
export function newBox(info: SymbolInfo, side: "long" | "short", price: number, stopDistance: number, from: number, targetR: number): PositionBox {
  const tick = info.tickSize;
  const entry = roundToTick(price, tick);
  const away = Math.max(4 * tick, roundToTick(stopDistance, tick));
  const stop = roundToTick(side === "long" ? entry - away : entry + away, tick);
  return withPinnedTarget(info, { side, entry, stop, target: entry, from, targetR, market: false });
}
