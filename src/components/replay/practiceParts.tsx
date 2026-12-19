"use client";

import { legRTag, practiceIdeaR } from "@/lib/risksync/ideaR";
import { NewsWarning } from "@/components/chart/NewsParts";
import type { BoxLabels, PositionBox } from "@/components/chart/positionBox";
import type { OrderLine } from "@/components/chart/tradeChart";
import { signedDollars } from "@/components/trade/tradeLines";
import { formatMoney } from "@/lib/journal/stats";
import { formatPrice, pnlForMove, type SymbolInfo } from "@/lib/market/symbols";
import { accountLegs, practiceMoney } from "@/lib/practice/practiceIdea";
import { levelsAt, targetAt, type PracticeOrder, type PracticeOutcome } from "@/lib/practice/simulate";
import { planStats, rName, TARGET_R_CHOICES } from "@/lib/trading/positionPlan";

// Practice trades on a replay, shared by the Backtest page's mornings and the Trade page's rewind: their order lines,
// the box's labels and panel, and the list of trades with how each stands at the replay's moment.

/** The trade's stop and target in force at `at`, auto break-even's move included */
export function levelsNow(order: PracticeOrder, outcome: PracticeOutcome, at: number, tick: number) {
  const moves = [...(order.moves ?? []), ...(outcome.autoBe ? [outcome.autoBe] : [])].sort((a, b) => a.at - b.at);
  const withAuto = { ...order, moves };
  return { stop: levelsAt(withAuto, at).stop, target: targetAt(withAuto, outcome, at, tick) };
}

export const cancelled = (order: PracticeOrder, outcome: PracticeOutcome) =>
  outcome.status === "cancelled" || (outcome.status === "waiting" && order.flattenedAt !== undefined);

/** A Risk-Sync idea: one trade on several legs' accounts (a Risk-Sync backtest), each leg in on its own */
export const isSyncOrder = (order: PracticeOrder): boolean => (order.riskSync?.accounts.length ?? 0) > 1;

/** A trade's contracts in now and their average fill: leg 1's account, or a Risk-Sync idea's every leg still in */
export function inNow(order: PracticeOrder, outcome: PracticeOutcome, info: SymbolInfo): { qty: number; avg: number | null } {
  if (!isSyncOrder(order)) return { qty: order.riskSync?.accounts[0]?.contracts ?? 0, avg: outcome.legs[0].fill };
  const open = accountLegs(order, outcome, info).filter((leg) => leg.exit === null);
  const qty = open.reduce((n, leg) => n + leg.contracts, 0);
  return { qty, avg: qty ? open.reduce((sum, leg) => sum + leg.fill * leg.contracts, 0) / qty : outcome.legs[0].fill };
}

/** A leg of a Risk-Sync box as planned: its account, where it goes in, its stop, and its contracts there */
export interface PlannedLeg {
  slot: 1 | 2 | 3;
  name: string;
  price: number;
  stop: number;
  contracts: number;
}

/**
 * The trades' lines on the chart, as the live page draws a position: the trades in (an entry, its adds and parts) as one
 * position line at their average fill, their stops and targets one line a price; a resting entry its own lines.
 */
export function linesOf(info: SymbolInfo, orders: readonly PracticeOrder[], outcomes: Map<string, PracticeOutcome>, at: number): OrderLine[] {
  const lines: OrderLine[] = [];
  const held: { order: PracticeOrder; outcome: PracticeOutcome; qty: number; avg: number }[] = [];
  for (const order of orders) {
    const outcome = outcomes.get(order.id);
    if (!outcome || cancelled(order, outcome) || outcome.status === "closed") continue;
    const qty = order.riskSync?.accounts[0]?.contracts ?? 0;
    if (outcome.status === "open" && outcome.legs[0].fill !== null) {
      const now = inNow(order, outcome, info);
      held.push({ order, outcome, qty: now.qty, avg: now.avg ?? outcome.legs[0].fill });
      // A Risk-Sync idea's legs still resting, each where it waits
      if (isSyncOrder(order)) {
        for (const leg of outcome.legs) {
          const member = order.riskSync!.accounts.find((a) => a.slot === leg.slot);
          if (leg.slot === 1 || !member || leg.price === null || leg.fill !== null || leg.cancelled) continue;
          lines.push({ key: `${order.id}:l${leg.slot}`, price: leg.price, title: `L${leg.slot} ${order.side === "long" ? "BUY" : "SELL"} ${member.contracts}`, tone: "muted" });
        }
      }
      continue;
    }
    const { stop, target } = levelsNow(order, outcome, at, info.tickSize);
    if (order.entry.kind !== "market") {
      lines.push({
        key: `${order.id}:entry`,
        price: order.entry.price,
        title: `${isSyncOrder(order) ? "L1 " : ""}${order.side === "long" ? "BUY" : "SELL"} ${order.entry.kind === "limit" ? "LMT" : "STP"} ${qty}`,
        tone: "muted",
        drag: { snaps: [] },
        close: "Cancel",
      });
    }
    lines.push({ key: `${order.id}:stop`, price: stop, title: `SL ${qty}`, tone: "loss", waiting: true, drag: { snaps: [] } });
    lines.push({ key: `${order.id}:target`, price: target, title: `TP ${qty}`, tone: "gain", waiting: true, drag: { snaps: [] } });
  }
  if (held.length) {
    const side = held[0].order.side;
    const qty = held.reduce((n, h) => n + h.qty, 0);
    const avg = qty ? held.reduce((sum, h) => sum + h.avg * h.qty, 0) / qty : held[0].avg;
    const pnl = held.reduce((sum, h) => (h.outcome.price === null ? sum : sum + pnlForMove(info, side, h.avg, h.outcome.price, h.qty)), 0);
    // A Risk-Sync idea reads as one trade in R (ideaR.ts), not every leg's dollars added up
    const idea = held.find((h) => isSyncOrder(h.order));
    const ideaR = idea ? practiceIdeaR(idea.outcome, idea.order) : null;
    const standing = idea ? (ideaR === null ? "" : ` · ${rWords(ideaR)}`) : ` · ${signedDollars(pnl)}`;
    lines.push({ key: `${held[0].order.id}:pos`, price: avg, title: `${side.toUpperCase()} ${qty}${standing}`, tone: "text", close: "Flatten" });
    // One line a price: an add's stop joins the trade's, half at 1R has its own target
    const byLevel = new Map<string, OrderLine>();
    const sums = new Map<string, { qty: number; pnl: number }>();
    // What each is worth there, as the live page's tags say it: R while one entry is held, dollars always
    const only = held.length === 1 && !idea ? held[0] : null;
    const risked = only ? Math.abs(only.avg - only.order.stop) : 0;
    for (const h of held) {
      const { stop, target } = levelsNow(h.order, h.outcome, at, info.tickSize);
      for (const [part, level, tone] of [
        ["stop", stop, "loss"],
        ["target", target, "gain"],
      ] as const) {
        const key = `${part}|${level}`;
        const line = byLevel.get(key);
        const sum = sums.get(key) ?? { qty: 0, pnl: 0 };
        sum.qty += h.qty;
        sum.pnl += pnlForMove(info, side, h.avg, level, h.qty);
        sums.set(key, sum);
        const r = only && risked > 0 ? ` · ${rWords(((side === "long" ? 1 : -1) * (level - only.avg)) / risked)}` : "";
        const worth = idea ? "" : `${r} · ${signedDollars(sum.pnl)}`;
        byLevel.set(key, { key: line?.key ?? `${h.order.id}:${part}`, price: level, title: `${part === "stop" ? "SL" : "TP"} ${sum.qty}${worth}`, tone, drag: { snaps: [] } });
      }
    }
    lines.push(...byLevel.values());
  }
  return lines;
}

export function boxLabels(info: SymbolInfo, box: PositionBox, qty: number, kind: string): BoxLabels {
  const stats = planStats(info, box, qty);
  const dollars = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
  return {
    entry: `${box.side === "long" ? "BUY" : "SELL"} ${kind}${qty > 0 ? ` ${qty}` : ""} · ${formatPrice(box.entry, info)}`,
    stop: `SL · −${dollars(stats.risk)}`,
    target: `TP · +${dollars(stats.reward)} · ${Number(stats.rr.toFixed(2))}R`,
  };
}

/**
 * A Risk-Sync box's labels: leg 1's order, and the stop and target as the idea as one trade, −1R and its R (5 Dec 2026,
 * a user: the idea as a whole, legs on demand). Every leg's dollars as if all fill are the panel's, under the box.
 */
export function syncBoxLabels(info: SymbolInfo, box: PositionBox, legs: readonly PlannedLeg[], kind: string): BoxLabels {
  const first = legs.find((l) => l.slot === 1);
  const lead = first?.contracts ?? 0;
  const r = Math.abs(box.target - box.entry) / Math.max(info.tickSize, Math.abs(box.entry - box.stop));
  return {
    // Leg 1's own R at the target, against its own stop (12 Dec 2026, asked for): 2R on a 1R box in equal division on two legs
    entry: `L1 ${box.side === "long" ? "BUY" : "SELL"} ${kind} ${lead} · ${formatPrice(box.entry, info)}${first ? legRTag(first.price, first.stop, box.target) : ""}`,
    stop: `SL · −1.00R · ${legs.length} legs`,
    target: `TP · ${rWords(r)}`,
  };
}

/** "+0.62R", "−1.00R" */
export const rWords = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;

/** What a Risk-Sync box risks and makes over every leg, were all of them to fill */
export function syncTotals(info: SymbolInfo, box: PositionBox, legs: readonly PlannedLeg[]): { risk: number; reward: number } {
  let risk = 0;
  let reward = 0;
  for (const leg of legs) {
    risk += Math.abs(pnlForMove(info, box.side, leg.price, leg.stop, leg.contracts));
    reward += Math.max(0, pnlForMove(info, box.side, leg.price, box.target, leg.contracts));
  }
  return { risk, reward };
}

export function BoxPanel(props: {
  info: SymbolInfo;
  box: PositionBox;
  qty: number;
  max: number;
  kind: "market" | "limit" | "stop";
  risk: number;
  onMarket(market: boolean): void;
  onTargetR(r: number): void;
  onPlace(): void;
  onRemove(): void;
  /** Why it cannot be placed, in place of the plan's own (an add with no room left in the risk) */
  problem?: string | null;
  /** A Risk-Sync box's legs: each account's contracts where its leg goes in */
  legs?: readonly PlannedLeg[];
  /** The replay's moment, for red news due (NewsParts.tsx) */
  at?: number;
}) {
  const { info, box, qty, max, kind, legs } = props;
  const planned = planStats(info, box, qty);
  const totals = legs ? syncTotals(info, box, legs) : null;
  const stats = { ...planned, ...(totals ?? {}), problem: props.problem ?? planned.problem };
  const price = (v: number) => formatPrice(v, info);
  const verb = box.side === "long" ? "Buy" : "Sell";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <span className="text-base font-semibold">
          {box.side === "long" ? "Long" : "Short"} {legs ? "" : `${qty} `}
          {info.symbol}
          {legs ? <span className="text-xs font-normal text-muted"> · Risk-Sync, {legs.length} legs</span> : qty === max && <span className="text-xs font-normal text-muted"> (max)</span>}
        </span>
        <button type="button" onClick={props.onRemove} className="text-xs text-muted hover:text-text" title="Esc or Delete">
          Remove
        </button>
      </div>
      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label="Entry">
        <button
          type="button"
          aria-pressed={!box.market}
          onClick={() => props.onMarket(false)}
          className={`py-1.5 ${!box.market ? "bg-surface-2 font-semibold" : "text-muted"}`}
        >
          At the box
        </button>
        <button
          type="button"
          aria-pressed={box.market}
          onClick={() => props.onMarket(true)}
          className={`py-1.5 ${box.market ? "bg-surface-2 font-semibold" : "text-muted"}`}
        >
          Market
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">Entry</dt>
        <dd className="tabular text-right font-mono">{price(box.entry)}</dd>
        <dt className="text-muted">Stop</dt>
        <dd className="tabular text-right font-mono">
          {price(box.stop)} · {stats.stopTicks}t
        </dd>
        <dt className="text-muted">Target</dt>
        <dd className="tabular text-right font-mono">
          {price(box.target)} · {stats.targetTicks}t
        </dd>
      </dl>
      {legs && (
        <table className="w-full text-xs" aria-label="Legs">
          <tbody>
            {legs.map((leg) => (
              <tr key={leg.slot} className={leg.contracts < 1 ? "text-muted" : ""}>
                <td className="py-0.5 pr-2 font-mono text-muted">L{leg.slot}</td>
                <td className="max-w-[110px] truncate py-0.5 pr-2">{leg.name.replace(/^L\d · /, "")}</td>
                <td className="tabular py-0.5 pr-2 text-right font-mono">{leg.contracts}</td>
                <td className="tabular py-0.5 pr-2 text-right font-mono text-muted">{price(leg.price)}</td>
                <td className="tabular py-0.5 text-right font-mono" title={`Leg ${leg.slot}'s own R at the target, against its stop at ${price(leg.stop)}`}>
                  {legRTag(leg.price, leg.stop, box.target).replace(" · ", "")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex items-center gap-1" role="group" aria-label="Target">
        <span className="mr-1 text-xs text-muted">Target</span>
        {TARGET_R_CHOICES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={box.targetR === r}
            onClick={() => props.onTargetR(r)}
            className={`rounded-md px-2 py-0.5 font-mono text-xs ${box.targetR === r ? "bg-accent text-accent-text" : "border border-line text-muted"}`}
          >
            {rName(r)}
          </button>
        ))}
      </div>
      <div className="tabular font-mono text-xs">
        <span className="text-loss">Risk {formatMoney(stats.risk)}</span>
        <span className="text-muted">{legs ? " if every leg fills · " : ` of ${formatMoney(props.risk)} · `}</span>
        <span className="text-gain">Reward {formatMoney(stats.reward)}</span>
      </div>
      {stats.problem && <p className="text-xs text-loss">{stats.problem}</p>}
      {props.at !== undefined && <NewsWarning at={props.at} />}
      <button
        type="button"
        disabled={!!stats.problem}
        onClick={props.onPlace}
        title="Enter"
        className={`rounded-lg py-2.5 font-semibold disabled:opacity-40 ${box.side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
      >
        {legs ? `${verb} ${info.symbol} · L1 ${qty}` : `${verb} ${qty} ${info.symbol}`} {kind === "market" ? "at market" : `${kind} ${price(box.entry)}`}
      </button>
    </div>
  );
}

export function TradesToday({
  info,
  orders,
  outcomes,
  onCancel,
  title = "This morning",
}: {
  info: SymbolInfo;
  orders: PracticeOrder[];
  outcomes: Map<string, PracticeOutcome>;
  onCancel(id: string): void;
  title?: string;
}) {
  if (!orders.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted">{title}</h2>
      {orders.map((order) => {
        const outcome = outcomes.get(order.id);
        if (!outcome) return null;
        const sync = isSyncOrder(order);
        const qty = order.riskSync?.accounts[0]?.contracts ?? 0;
        const fill = outcome.legs[0].fill;
        const exit = outcome.legs[0].exit ?? outcome.price;
        const pnl = sync
          ? (practiceMoney(order, outcome, info, outcome.price)?.pnl ?? null)
          : fill !== null && exit !== null
            ? pnlForMove(info, order.side, fill, exit, qty)
            : null;
        const legsIn = sync ? outcome.legs.filter((l) => l.fill !== null).length : 0;
        // A Risk-Sync idea as one trade in R; every leg's dollars on hover
        const ideaR = sync ? practiceIdeaR(outcome, order) : null;
        const state = cancelled(order, outcome)
          ? "cancelled"
          : outcome.status === "waiting"
            ? "waiting"
            : outcome.status === "open"
              ? "open"
              : outcome.exitReason === "target"
                ? "target"
                : outcome.exitReason === "stop"
                  ? "stopped"
                  : "closed";
        return (
          <div key={order.id} className="flex items-center gap-2 text-xs">
            <span className="flex-1">
              {order.side === "long" ? "Long" : "Short"} {sync ? `L1 ${qty}` : qty}
              {fill !== null && ` @ ${formatPrice(fill, info)}`} <span className="text-muted">· {state}{legsIn > 1 ? ` · ${legsIn} legs in` : ""}</span>
            </span>
            {sync
              ? ideaR !== null && (
                  <span className={`tabular font-mono ${ideaR >= 0 ? "text-gain" : "text-loss"}`} title={pnl === null ? undefined : `${formatMoney(pnl, true)} across every leg's account`}>
                    {rWords(ideaR)}
                  </span>
                )
              : pnl !== null && <span className={`tabular font-mono ${pnl >= 0 ? "text-gain" : "text-loss"}`}>{formatMoney(pnl, true)}</span>}
            {state === "waiting" && (
              <button type="button" onClick={() => onCancel(order.id)} className="text-muted hover:text-text">
                Cancel
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
