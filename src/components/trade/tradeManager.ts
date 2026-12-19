"use client";

import { useEffect, useRef } from "react";
import type { BrokerState, Order } from "@/lib/broker/types";
import type { Bar } from "@/lib/market/types";
import { closeHalfQty, trailByR, trailBySwing, type SplitTarget, type TrailRule } from "@/lib/trading/scaling";
import { getSymbol, pnlForMove, type SymbolInfo } from "@/lib/market/symbols";
import { tradeDay } from "@/lib/market/time";
import { createPersistentStore } from "@/lib/persistentStore";
import { currentAccountKey, currentBroker, PAPER } from "@/lib/broker/activeAccount";
import { LiveBroker } from "@/lib/broker/liveBroker";
import type { Broker } from "@/lib/broker/types";
import { getRuntime } from "@/lib/runtime";
import { TRADE_HEADER } from "@/lib/trading/live";
import {
  autoBreakEvenDue,
  dayStartFor,
  DEFAULT_LOSS_LIMIT,
  type AutoBreakEven,
  type DayStart,
  type OpenTrade,
  type TradePlan,
} from "@/lib/trading/manageTrade";

// Trades as trade management sees them: what each was placed with, break-even moved by itself, and the day's result
// against its loss limit. The paper account runs in the browser, so its auto break-even and trail work while this page
// is open. A real account's run on the server (src/server/trading/keeper.ts), as stops must never depend on a browser:
// its plan goes with the order, is kept there, and the page reads it back (BrokerState.managed) and sends changes.

export { tradePlans } from "@/lib/trading/tradePlans";
import { tradePlans } from "@/lib/trading/tradePlans";

interface ManageSettings {
  /** Auto break-even new trades start with */
  autoBe: AutoBreakEven | null;
  /** The trail new trades start with; off when absent */
  trail?: TrailRule;
  lossLimit: number;
  day: DayStart | null;
}

export const manageSettings = createPersistentStore<ManageSettings>("sinktrades.trade.manage.v1", { autoBe: null, lossLimit: DEFAULT_LOSS_LIMIT, day: null });

export const balanceOf = (state: BrokerState) => state.startingBalance + state.realizedPnl;

/** The open position in a market with its working stop and target, or null when flat */
export function openTradeOf(info: SymbolInfo, state: BrokerState, plan: TradePlan | undefined): OpenTrade | null {
  const position = state.positions[info.symbol];
  if (!position || position.qty === 0) return null;
  const side = position.qty > 0 ? "long" : "short";
  const guards = state.orders.filter((o) => o.symbol === info.symbol && o.status === "working" && o.role !== "entry");
  // Of several (an add's beside the trade's, a split target) the ones nearest the price: those fill first
  const d = side === "long" ? 1 : -1;
  const near = (role: "stop-loss" | "take-profit", way: 1 | -1) =>
    guards.flatMap((o) => (o.role === role && o.price !== undefined ? [o.price] : [])).sort((a, b) => way * d * (a - b))[0] ?? null;
  const stop = near("stop-loss", -1);
  const target = near("take-profit", 1);
  return { side, qty: Math.abs(position.qty), avg: position.avgPrice, stop, target, firstStop: plan && plan.side === side ? plan.firstStop : null };
}

/** The day's closed result so far */
export function todayOf(state: BrokerState, day: DayStart | null): number {
  return day && day.day === tradeDay(Date.now() / 1000) ? balanceOf(state) - day.balance : 0;
}

/** Moves each order to a level, stopping at the first refused */
async function moveEach(broker: Broker, orders: readonly Order[], level: number): Promise<string | null> {
  for (const order of orders) {
    const result = await broker.modifyOrder(order.id, { price: level });
    if (!result.ok) return result.error;
  }
  return null;
}

/** A market's working stops or targets; those at one price are one level, however many orders hold it */
const guardsOf = (state: BrokerState, symbol: string, role: "stop-loss" | "take-profit") => state.orders.filter((o) => o.symbol === symbol && o.status === "working" && o.role === role);

/** Moves the position's stop, every order holding it, or adds one when it has none */
export async function moveStop(symbol: string, state: BrokerState, level: number, broker: Broker = currentBroker()): Promise<string | null> {
  const stops = guardsOf(state, symbol, "stop-loss");
  if (stops.length) return moveEach(broker, stops, level);
  const result = await broker.addProtection(symbol, { stopPrice: level });
  return result.ok ? null : result.error;
}

/** Moves the position's target, or adds one when it has none */
export async function moveTarget(symbol: string, state: BrokerState, level: number): Promise<string | null> {
  const broker = currentBroker();
  const targets = guardsOf(state, symbol, "take-profit");
  // A split target's nearer part moves by itself; an add's target at the same price goes with the trade's
  if (targets.length) {
    const near = openTargetOf(state, symbol, targets);
    return moveEach(broker, targets.filter((o) => o.price === near), level);
  }
  const result = await broker.addProtection(symbol, { targetPrice: level });
  return result.ok ? null : result.error;
}

/** The nearest of the targets to the price */
function openTargetOf(state: BrokerState, symbol: string, targets: readonly Order[]): number | undefined {
  const d = (state.positions[symbol]?.qty ?? 0) >= 0 ? 1 : -1;
  return targets.flatMap((o) => (o.price === undefined ? [] : [o.price])).sort((a, b) => d * (a - b))[0];
}

/** Contracts closed at market, half of the position (rounded down) or so many; its stop and targets shrink to what is left */
export async function takeOff(symbol: string, state: BrokerState, part: "half" | number): Promise<string | null> {
  const position = state.positions[symbol];
  if (!position || position.qty === 0) return "No position";
  const held = Math.abs(position.qty);
  const qty = part === "half" ? closeHalfQty(held) : part;
  if (qty === null || qty >= held) return held === 1 ? "One contract: use Flatten" : "That is all of it: use Flatten";
  const broker = currentBroker();
  const result = broker.reduce ? await broker.reduce(symbol, qty) : await broker.placeOrder({ symbol, side: position.qty > 0 ? "sell" : "buy", qty, type: "market" });
  return result.ok ? null : result.error;
}

/** The target replaced by two: half at 1R, the rest left to run */
export async function splitTargetNow(symbol: string, state: BrokerState, split: SplitTarget): Promise<string | null> {
  const broker = currentBroker();
  if (broker.splitTarget) {
    const result = await broker.splitTarget(symbol, split.first, split.runner);
    return result.ok ? null : result.error;
  }
  for (const o of state.orders.filter((o) => o.symbol === symbol && o.status === "working" && o.role === "take-profit")) await broker.cancelOrder(o.id);
  const first = await broker.addProtection(symbol, { targetPrice: split.first.price, qty: split.first.qty });
  if (!first.ok) return first.error;
  const runner = await broker.addProtection(symbol, { targetPrice: split.runner.price, qty: split.runner.qty });
  return runner.ok ? null : runner.error;
}

export function setTrail(symbol: string, trail: TrailRule): void {
  manageSettings.set((s) => ({ ...s, trail }));
  patchPlan(symbol, { trail });
}

/** The best price each trade has seen since this page opened, for the 1R trail; kept in memory, not saved */
const bests = new Map<string, number>();

/** Break-even done: auto break-even does not move it again. `paper` for the paper keeper's own, whatever is traded now */
export function markBreakEven(symbol: string, paper = false): void {
  if (paper) tradePlans.set((plans) => (plans[symbol] ? { ...plans, [symbol]: { ...plans[symbol], beDone: true } } : plans));
  else patchPlan(symbol, { beDone: true });
}

/** Posts to the server's keeper (the trade route's "manage") */
async function postManage(body: Record<string, unknown>): Promise<void> {
  try {
    await fetch("/api/trade/manage", { method: "POST", headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" }, body: JSON.stringify(body) });
  } catch {
    // Sent again with the next change
  }
}

/** The day's loss limit as last sent; the server refuses a real account's new trades past it */
let sentLimit: number | null = null;
function sendLossLimit(): void {
  const limit = manageSettings.get().lossLimit;
  if (limit === sentLimit) return;
  sentLimit = limit;
  void postManage({ lossLimit: limit });
}

if (typeof window !== "undefined") {
  manageSettings.subscribe(sendLossLimit);
  queueMicrotask(sendLossLimit);
}

/**
 * A change to the trade's plan from the trade bar. Paper's is kept in this page by market; a real account's is the
 * server's, which the page reads back.
 */
export function patchPlan(symbol: string, patch: Partial<Pick<TradePlan, "autoBe" | "trail" | "beDone" | "firstStop">>): void {
  if (currentAccountKey() !== PAPER) {
    const broker = currentBroker();
    if (broker instanceof LiveBroker) void broker.patchPlan(symbol, patch);
    return;
  }
  tradePlans.set((p) => (p[symbol] ? { ...p, [symbol]: { ...p[symbol], ...patch } } : p));
}

/** The open position's result now: dollars, and R where it has one */
export function openResult(info: SymbolInfo, trade: OpenTrade, price: number): number {
  return pnlForMove(info, trade.side, trade.avg, price, trade.qty);
}

/** A plan no open window holds a trade for is dropped once it is this old */
const PLAN_KEPT_MS = 24 * 3_600_000;

/**
 * Keeps the books while the app is open: the day's start rolled at 18:00 ET, plans dropped once their trade is over,
 * and break-even moved by itself where a trade asked for it.
 */
export function useTradeKeeper(state: BrokerState, barsOf?: (symbol: string) => readonly Bar[] | null): void {
  const moving = useRef(new Set<string>());
  /** Markets this window has held a trade or a resting entry in */
  const held = useRef(new Set<string>());

  useEffect(() => {
    const day = tradeDay(Date.now() / 1000);
    const settings = manageSettings.get();
    const next = dayStartFor(settings.day, day, balanceOf(state));
    if (next !== settings.day) manageSettings.set((s) => ({ ...s, day: next }));

    const plans = tradePlans.get();
    // By market; anything else (a key from a build that kept real accounts' plans here) is dropped with the over ones
    const over = Object.keys(plans).filter((symbol) => {
      if (symbol.includes("|")) return true;
      const open = state.positions[symbol] && state.positions[symbol].qty !== 0;
      const resting = state.orders.some((o) => o.symbol === symbol && o.status === "working" && o.role === "entry");
      if (open || resting) {
        held.current.add(symbol);
        return false;
      }
      // A window that never held the trade leaves its plan alone: plans are shared by every open window, the paper
      // position is not, and a second window used to take the first one's 1R and auto break-even away (16 Dec 2026)
      return held.current.delete(symbol) || Date.now() - plans[symbol].placedAt > PLAN_KEPT_MS;
    });
    if (over.length) {
      tradePlans.set((p) => {
        const left = { ...p };
        for (const symbol of over) delete left[symbol];
        return left;
      });
    }

    for (const [symbol, plan] of Object.entries(plans)) {
      if (moving.current.has(symbol) || over.includes(symbol)) continue;
      const info = getSymbol(symbol);
      const trade = openTradeOf(info, state, plan);
      const price = state.lastPrices[symbol];
      if (!trade || price === undefined) {
        bests.delete(symbol);
        continue;
      }
      const d = trade.side === "long" ? 1 : -1;
      const best = bests.get(symbol);
      if (best === undefined || d * (price - best) > 0) bests.set(symbol, price);
      // Auto break-even first; then the trail, which only ever tightens the stop
      let level = autoBreakEvenDue(trade, plan, price, info.tickSize);
      if (level === null && plan.trail === "r") level = trailByR(trade, bests.get(symbol)!, price, info.tickSize);
      if (level === null && plan.trail === "swing") {
        const bars = barsOf?.(symbol);
        if (bars) level = trailBySwing(trade, bars, Math.floor(plan.placedAt / 1000), price, info.tickSize);
      }
      if (level === null) continue;
      const breakEven = plan.autoBe !== null && !plan.beDone && level === autoBreakEvenDue(trade, plan, price, info.tickSize);
      moving.current.add(symbol);
      // The paper account's own, whichever account the page is trading now
      void moveStop(symbol, state, level, getRuntime().broker).then((error) => {
        moving.current.delete(symbol);
        if (!error && breakEven) markBreakEven(symbol, true);
      });
    }
  }, [state, barsOf]);
}
