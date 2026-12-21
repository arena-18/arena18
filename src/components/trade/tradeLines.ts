import type { FillMark, LineSaid, OrderLine, TradePath } from "@/components/chart/tradeChart";
import type { BrokerState, Order } from "@/lib/broker/types";
import { formatMoney } from "@/lib/journal/stats";
import { formatPrice, pnlForMove, roundToTick, type SymbolInfo } from "@/lib/market/symbols";
import { readExecutions } from "@/lib/trading/executions";
import { breakEvenStop, rAt, targetAt, type OpenTrade } from "@/lib/trading/manageTrade";
import type { TradeBox } from "@/components/chart/tradeBox";
import { targetAtR } from "@/lib/trading/positionPlan";
import type { PriceChoice } from "./PriceMenu";
import type { PassRead } from "@/lib/risksync/passLine";
import type { LiveAsk } from "./ConfirmLive";
import type { Idea } from "@/lib/risksync/types";
import { ideaResult, isLive, oneTrade } from "@/lib/risksync/ideaGroups";
import { inMarketContracts } from "@/lib/risksync/sizing";
import { fatesShort, keepLegsStop, stopFates, type LegFate } from "@/lib/risksync/stopFates";

// What the Trade page puts on its chart for the account: a line and tag for the position and each working order, the
// fills and finished trades, what a dragged line says, and the choices for a price picked on the chart.

/** Dollars with a sign, the minus the same one R is written with; no cents from $100, so a tag stays short */
export const signedDollars = (value: number) => (Math.abs(value) >= 100 ? formatMoney(Math.round(value), true).replace(/\.00$/, "") : formatMoney(value, true)).replace("-", "−");
const rText = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;

/** What a level is worth to the open trade, as a tag says it: "−1.00R · −$198" */
export function worth(info: SymbolInfo, trade: OpenTrade, level: number, qty: number): string {
  const r = rAt(trade, level);
  const dollars = signedDollars(pnlForMove(info, trade.side, trade.avg, level, qty));
  return r === null ? dollars : `${rText(r)} · ${dollars}`;
}

/** A pass line's key on the chart: the trade and the account (an account key holds ":", so "|" parts them) */
export const PASS_KEY = "pass|";
export const passKey = (read: PassRead): string => `${PASS_KEY}${read.ideaId}|${read.account}`;

/**
 * Where each account in a running Risk-Sync trade passes its evaluation (or reaches a payout), as a line on the chart
 * (8 Dec 2026): tagged with the account and what it still has to make, its × closing that account alone
 */
export function passLines(info: SymbolInfo, reads: readonly PassRead[]): OrderLine[] {
  return reads
    .filter((r) => r.price !== null && r.symbol === info.symbol)
    .map((r) => ({
      key: passKey(r),
      price: r.price!,
      title: `${r.goal.label === "pass" ? "Pass" : "Payout"} · ${r.name} · ${formatMoney(r.needed)} to go${r.auto ? " · auto" : ""}`,
      tone: "text" as const,
      close: "Close this account",
    }));
}

/** The question before one account is closed out of a live trade, the others running on */
export function closeAccountAsk(read: PassRead): LiveAsk {
  return {
    title: `Close ${read.name}`,
    lines: [
      ["Trade", `${read.side === "long" ? "Long" : "Short"} ${read.symbol}`],
      ["Its contracts", `${read.contracts} ${read.symbol}`],
      ["The other accounts", "stay in to the target"],
    ],
    action: "Close this account",
    tone: "warn",
  };
}

/** The question before the engine is told to close one account at its pass mark by itself (live trades) */
export function closeAtPassAsk(read: PassRead, info: SymbolInfo, ends = false): LiveAsk {
  return {
    title: `Close ${read.name} at its ${read.goal.label} mark`,
    lines: [
      ["Trade", `${read.side === "long" ? "Long" : "Short"} ${read.symbol}`],
      ["Closes at", read.price === null ? (read.reached ? "once a price comes in: it is already there" : "where its legs reach the mark, once they fill") : formatPrice(read.price, info)],
      ["Read as", `balance ${formatMoney(read.balance)}, ${formatMoney(read.needed)} to go with commissions and the buffer`],
      ...(read.goal.typed ? ([["The mark", `the firm's figure you typed, ${formatMoney(read.goal.at)}`]] as [string, string][]) : []),
      ...(read.consistency?.unchecked
        ? ([["Consistency", `not checked: this plan needs its best day within ${Math.round(read.consistency.share * 100)}% of its profit. Type the firm's pass balance on the Accounts page first, or this may close it short`]] as [string, string][])
        : []),
      ends ? ["The trade", "ends with it: no other account is in a position, and entries still resting are cancelled"] : ["The other accounts", "stay in to the target"],
      ["Works", "on the server, with no browser open"],
    ],
    action: "Close it at the mark",
    tone: "warn",
  };
}

/** Stops at one price, or targets, as one order of their size: an add's stop beside the trade's is one level to the trader */
export function oneLevel(orders: readonly Order[]): Order[] {
  const out: Order[] = [];
  for (const o of orders) {
    const same = o.role === "entry" || o.waiting ? undefined : out.find((x) => x.role === o.role && x.price === o.price && !x.waiting);
    if (same) out[out.indexOf(same)] = { ...same, qty: same.qty + o.qty };
    else out.push(o);
  }
  return out;
}

/**
 * The account's position and working orders in this market, as lines on the chart, each tagged with what it is worth.
 * A position with no stop, or no target, gets a faint handle to drag one into place (`stopDistance` away to start).
 */
export function orderLines(info: SymbolInfo, state: BrokerState, trade: OpenTrade | null, stopDistance: number): OrderLine[] {
  const tick = info.tickSize;
  const stopSnaps = trade ? [{ price: breakEvenStop(trade, tick), name: "BE" }, { price: breakEvenStop(trade, tick, 1), name: "BE +1t" }] : [];
  const targetSnaps = trade
    ? [1, 2, 3].flatMap((r) => {
        const price = targetAt(trade, r, tick);
        return price === null ? [] : [{ price, name: `${r}R` }];
      })
    : [];
  const lines: OrderLine[] = [];
  const position = state.positions[info.symbol];
  const last = state.lastPrices[info.symbol];
  if (position && position.qty !== 0 && trade) {
    const open = last === undefined ? "" : ` · ${worth(info, trade, last, trade.qty)}`;
    lines.push({ key: "position", price: position.avgPrice, title: `${trade.side.toUpperCase()} ${trade.qty}${open}`, tone: "text", close: "Flatten" });
    // Nothing protecting it, or nothing to take it off: a handle to drag one in, on the right side of the price
    const d = trade.side === "long" ? 1 : -1;
    const away = Math.max(4 * tick, stopDistance);
    if (trade.stop === null) {
      const first = trade.firstStop;
      const fits = (level: number) => last === undefined || d * (last - level) > 0;
      const price = first !== null && fits(first) ? first : roundToTick((last ?? trade.avg) - d * away, tick);
      lines.push({ key: "add:sl", price, title: "No stop · drag to add one", tone: "loss", ghost: true, drag: { snaps: stopSnaps } });
    }
    if (trade.target === null) {
      const oneR = targetAt(trade, 1, tick);
      const fits = (level: number) => last === undefined || d * (level - last) > 0;
      const price = oneR !== null && fits(oneR) ? oneR : roundToTick((last ?? trade.avg) + d * away, tick);
      lines.push({ key: "add:tp", price, title: "Drag to add a target", tone: "gain", ghost: true, drag: { snaps: targetSnaps } });
    }
  }
  for (const o of oneLevel(state.orders.filter((o) => o.symbol === info.symbol && o.status === "working"))) {
    if (o.price === undefined) continue;
    if (o.role === "stop-loss") lines.push({ key: o.id, price: o.price, title: `SL ${o.qty}${trade ? ` · ${worth(info, trade, o.price, o.qty)}` : ""}`, tone: "loss", drag: { snaps: stopSnaps } });
    else if (o.role === "take-profit") {
      lines.push({ key: o.id, price: o.price, title: `TP ${o.qty}${trade ? ` · ${worth(info, trade, o.price, o.qty)}` : ""}`, tone: "gain", drag: { snaps: targetSnaps }, close: "Remove the target" });
    } else {
      const kind = o.type === "limit" ? "LMT" : "STP";
      const side = o.side === "buy" ? "long" : "short";
      lines.push({ key: o.id, price: o.price, title: `${o.side === "buy" ? "BUY" : "SELL"} ${kind} ${o.qty}`, tone: "muted", drag: { snaps: [] }, close: "Cancel" });
      const stop = o.bracket?.stopPrice;
      const money = (level: number) => signedDollars(pnlForMove(info, side, o.price!, level, o.qty));
      if (stop !== undefined) lines.push({ key: `${o.id}:sl`, price: stop, title: `SL ${o.qty} · ${money(stop)}`, tone: "loss", waiting: true, drag: { snaps: [] } });
      const target = o.bracket?.targetPrice;
      if (target !== undefined) {
        const snaps = stop === undefined ? [] : [1, 2, 3].map((r) => ({ price: targetAtR(o.price!, stop, r, tick), name: `${r}R` }));
        const r = stop === undefined || stop === o.price ? "" : ` · ${Number((Math.abs(target - o.price) / Math.abs(o.price - stop)).toFixed(2))}R`;
        lines.push({ key: `${o.id}:tp`, price: target, title: `TP ${o.qty} · ${money(target)}${r}`, tone: "gain", waiting: true, drag: { snaps } });
      }
    }
  }
  return lines;
}

/** The account's fills in this market as marks, and its finished trades as lines from entry to exit */
export function executionMarks(info: SymbolInfo, state: BrokerState): { fills: FillMark[]; paths: TradePath[] } {
  const { executions, trades } = readExecutions(state.fills.filter((f) => f.symbol === info.symbol), info);
  return {
    fills: executions.map((e) => ({ time: Math.floor(e.time / 1000), price: e.price, side: e.side })),
    paths: trades.map((t) => ({ fromTime: Math.floor(t.entryTime / 1000), fromPrice: t.entryPrice, toTime: Math.floor(t.exitTime / 1000), toPrice: t.exitPrice, won: t.pnl >= 0 })),
  };
}

/** What a working order's line says while dragged: its price, the level it caught, and R and dollars for a trade's stop or target */
export function dragTitle(info: SymbolInfo, state: BrokerState, trade: OpenTrade | null, key: string, at: number, snap: string | null): string {
  const priceText = formatPrice(at, info);
  const [id, part] = key.split(":");
  const order = state.orders.find((o) => o.id === id);
  const adding = id === "add";
  const name = part === "sl" || order?.role === "stop-loss" ? "SL" : part === "tp" || order?.role === "take-profit" ? "TP" : order?.side === "buy" ? "BUY" : "SELL";
  const bits = [`${name} ${priceText}`];
  if (snap) bits.push(snap);
  if (trade && (adding || (!part && order && order.role !== "entry"))) {
    const r = rAt(trade, at);
    if (r !== null) bits.push(`${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);
    bits.push(signedDollars(pnlForMove(info, trade.side, trade.avg, at, trade.qty)));
  }
  return bits.join(" · ");
}

/** What can be done at a price picked on the chart: an order resting there each way, and the open trade's stop or target moved to it */
export function priceChoices(info: SymbolInfo, at: number, last: number | null, trade: OpenTrade | null): PriceChoice[] {
  const below = last === null || at <= last;
  // In a trade, only an add its way: the other way would close or turn it, which Flatten and Reverse do
  const choices: PriceChoice[] = [
    { kind: "long" as const, label: below ? "Buy limit" : "Buy stop", hint: "Long from here" },
    { kind: "short" as const, label: below ? "Sell stop" : "Sell limit", hint: "Short from here" },
  ]
    .filter((c) => !trade || c.kind === trade.side)
    .map((c) => (trade ? { ...c, label: `Add: ${c.label.toLowerCase()}`, hint: "Within your risk" } : c));
  if (trade && last !== null) {
    const d = trade.side === "long" ? 1 : -1;
    // A stop sits on the losing side of the price, a target on the winning side
    if (d * (last - at) > 0) choices.push({ kind: "stop", label: trade.stop === null ? "Add the stop here" : "Move the stop here", hint: worth(info, trade, at, trade.qty) });
    else if (d * (at - last) > 0) choices.push({ kind: "target", label: trade.target === null ? "Add the target here" : "Move the target here", hint: worth(info, trade, at, trade.qty) });
  }
  choices.push({ kind: "alert", label: "Alert here", hint: last === null ? "When price crosses" : at > last ? "When price rises to it" : "When price falls to it" });
  return choices;
}

/**
 * When the position held now was opened (unix seconds): the last fill that took the market from flat to in, reading the
 * account's fills in order; null where its fills do not say (a position opened before they were read)
 */
export function openedAt(state: BrokerState, symbol: string): number | null {
  const fills = state.fills.filter((f) => f.symbol === symbol).sort((a, b) => a.time - b.time);
  let net = 0;
  let opened: number | null = null;
  for (const f of fills) {
    const was = net;
    net += f.side === "buy" ? f.qty : -f.qty;
    if (was === 0 && net !== 0) opened = f.time;
    // Through flat to the other side in one fill: opened again there
    else if (Math.sign(was) !== Math.sign(net) && net !== 0) opened = f.time;
    if (net === 0) opened = null;
  }
  const held = state.positions[symbol]?.qty ?? 0;
  return opened !== null && Math.sign(net) === Math.sign(held) && held !== 0 ? Math.floor(opened / 1000) : null;
}

/** The live trade as a box that stays up while it runs (tradeBox.ts); null with no position or no fill to start it from */
export function liveTradeBox(info: SymbolInfo, state: BrokerState, trade: OpenTrade | null, price: number | null): TradeBox | null {
  if (!trade) return null;
  const from = openedAt(state, info.symbol);
  if (from === null) return null;
  const at = (level: number | null) => (level === null ? null : pnlForMove(info, trade.side, trade.avg, level, trade.qty));
  return {
    key: `live:${info.symbol}`,
    side: trade.side,
    status: "open",
    from,
    to: null,
    entry: trade.avg,
    stop: trade.stop,
    target: trade.target,
    firstStop: trade.firstStop,
    price,
    title: `${trade.side === "long" ? "LONG" : "SHORT"} ${trade.qty} ${info.symbol}`,
    pnl: price === null ? null : Math.round((at(price) ?? 0) * 100) / 100,
    r: price === null ? null : rAt(trade, price),
  };
}

// A running Risk-Sync trade on the chart (11 Dec 2026): the chart drew only the account picked under One account,
// which in Risk-Sync is usually Paper, so a running idea showed nothing. Its legs are read from the engine's own record.

/** A Risk-Sync line's key: the trade, the part ("pos", "sl", "tp", "own" for a leg's own stop, "entry") and a leg's slot */
export const RS_KEY = "rs|";
export type RiskSyncPart = "pos" | "sl" | "tp" | "own" | "entry";
export const riskSyncKey = (ideaId: string, part: RiskSyncPart, slot?: number): string => `${RS_KEY}${ideaId}|${part}${slot === undefined ? "" : `|${slot}`}`;
export function readRiskSyncKey(key: string): { ideaId: string; part: RiskSyncPart; slot: number | null } | null {
  if (!key.startsWith(RS_KEY)) return null;
  const [, ideaId, part, slot] = key.split("|");
  return ideaId && part ? { ideaId, part: part as RiskSyncPart, slot: slot === undefined ? null : Number(slot) } : null;
}

/** How near, in pixels, a dragged stop is held at the last place that keeps the legs still to go in */
export const KEEP_REACH_PX = 12;

/** Whether `level` is a tighter stop than `stop` for a trade that way */
export const tighterStop = (side: "long" | "short", stop: number, level: number): boolean => (side === "long" ? level > stop : level < stop);

/**
 * The lines of every running Risk-Sync trade in this market: the legs that are in as one position at their average
 * fill, each stop they rest on (a leg's own stop in equal division, and the trade's shared stop), the target, and the
 * entries still resting. The stop and target drag: the page sends the move to the engine, which moves every account.
 */
export function riskSyncLines(info: SymbolInfo, ideas: readonly Idea[], last: number | null): OrderLine[] {
  const lines: OrderLine[] = [];
  const tick = info.tickSize;
  for (const idea of ideas) {
    if (idea.symbol !== info.symbol || !isLive(idea)) continue;
    // Every account in the one trade (Risk-Sync off): no "RS", no legs named
    const plain = oneTrade(idea.legs);
    const name = plain ? (idea.paper ? "PAPER" : "") : idea.paper ? "RS PAPER" : "RS";
    const named = (rest: string) => (name ? `${name} ${rest}` : rest);
    const size = (legs: readonly Idea["legs"][number][]) => legs.reduce((sum, l) => sum + inMarketContracts(info, l), 0);
    const filled = idea.legs.filter((l) => l.status === "filled" && l.fillPrice !== null);
    const resting = idea.legs.filter((l) => l.status === "resting");
    const qty = size(filled);
    const avg = qty > 0 ? filled.reduce((sum, l) => sum + l.fillPrice! * inMarketContracts(info, l), 0) / qty : null;
    const money = (level: number) => (avg === null ? "" : ` · ${signedDollars(pnlForMove(info, idea.side, avg, level, qty))}`);
    const slots = (legs: readonly Idea["legs"][number][]) => [...new Set(legs.map((l) => l.slot))].sort().map((s) => `L${s}`).join("+");
    const first = idea.legs.find((l) => l.slot === 1 && l.role === "primary");
    const from = first?.fillPrice ?? null;
    const riskStop = idea.firstStop ?? idea.stop;

    if (avg !== null) {
      const open = last === null ? "" : money(last);
      lines.push({ key: riskSyncKey(idea.id, "pos"), price: roundToTick(avg, tick), title: named(`${idea.side.toUpperCase()} ${qty}${plain ? "" : ` · ${slots(filled)}`}${open}`), tone: "text", close: plain ? "Flatten every account" : "Flatten every leg" });
    }
    // Entries still resting, a line a leg
    for (const slot of new Set(resting.map((l) => l.slot))) {
      const legs = resting.filter((l) => l.slot === slot);
      lines.push({ key: riskSyncKey(idea.id, "entry", slot), price: legs[0].entry, title: named(`${plain ? "" : `L${slot} `}${idea.side === "long" ? "BUY" : "SELL"} ${size(legs)} · resting`), tone: "muted" });
    }
    // A leg in on a stop of its own (equal division: the next leg's entry)
    const beSnap = avg === null ? [] : [{ price: roundToTick(avg, tick), name: "BE" }];
    // The last place a stop keeps the legs still to go in: a dragged stop holds there, so one is only cancelled on
    // purpose. A leg's own stop sits on the next leg's entry already, so any move of it cancels that leg: it holds
    // where it is
    const keep = keepLegsStop(idea, tick);
    const keepName = keep ? `keeps L${keep.slot}` : "";
    const own = new Map<number, Idea["legs"][number][]>();
    for (const leg of filled) if (leg.stop !== undefined && leg.stop !== idea.stop) own.set(leg.slot, [...(own.get(leg.slot) ?? []), leg]);
    for (const [slot, legs] of own) {
      const n = size(legs);
      const at = legs[0].stop!;
      const worthAt = signedDollars(legs.reduce((sum, l) => sum + pnlForMove(info, idea.side, l.fillPrice!, at, inMarketContracts(info, l)), 0));
      const hold = keep ? [{ price: at, name: keepName, reach: KEEP_REACH_PX }] : [];
      lines.push({ key: riskSyncKey(idea.id, "own", slot), price: at, title: named(`L${slot} SL ${n} · ${worthAt}`), tone: "loss", drag: { snaps: [...beSnap, ...hold] } });
    }
    // The trade's shared stop: what the legs without a stop of their own rest on, and the last leg's once it is in
    const onShared = filled.filter((l) => l.stop === undefined || l.stop === idea.stop);
    const sharedWorth = onShared.length ? ` ${size(onShared)} · ${signedDollars(onShared.reduce((sum, l) => sum + pnlForMove(info, idea.side, l.fillPrice!, idea.stop, inMarketContracts(info, l)), 0))}` : "";
    const holdShared = keep && tighterStop(idea.side, idea.stop, keep.price) ? [{ price: keep.price, name: keepName, reach: KEEP_REACH_PX }] : [];
    lines.push({ key: riskSyncKey(idea.id, "sl"), price: idea.stop, title: named(`SL${sharedWorth}`), tone: "loss", waiting: onShared.length === 0, drag: { snaps: [...beSnap, ...holdShared] } });
    if (idea.target !== null) {
      const snaps = from === null || from === riskStop ? [] : [1, 1.5, 2, 3].map((r) => ({ price: targetAtR(from, riskStop, r, tick), name: `${r}R` }));
      lines.push({ key: riskSyncKey(idea.id, "tp"), price: idea.target, title: named(`TP${qty > 0 ? ` ${qty}` : ""}${money(idea.target)}`), tone: "gain", waiting: qty === 0, drag: { snaps } });
    }
  }
  return lines;
}

/**
 * Every running Risk-Sync trade in this market as the position tool it was planned on (11 Dec 2026: the position
 * tool and its legs stay in view for the whole trade): from leg 1's entry
 * to the trade's stop and target, since leg 1 went in (or was placed), legs 2 and 3 as rungs across it, solid once in.
 */
export function riskSyncBoxes(info: SymbolInfo, ideas: readonly Idea[], last: number | null): TradeBox[] {
  const boxes: TradeBox[] = [];
  for (const idea of ideas) {
    if (idea.symbol !== info.symbol || !isLive(idea)) continue;
    const first = idea.legs.find((l) => l.slot === 1 && l.role === "primary") ?? idea.legs[0];
    if (!first) continue;
    const inNow = idea.legs.filter((l) => l.status === "filled" && l.fillPrice !== null);
    const everIn = idea.legs.some((l) => l.fillPrice !== null);
    const result = ideaResult(idea, info, last);
    const later = [...new Set(idea.legs.filter((l) => l.slot > 1 && l.status !== "cancelled" && l.status !== "refused").map((l) => l.slot))].sort();
    const qty = inNow.reduce((sum, l) => sum + inMarketContracts(info, l), 0);
    boxes.push({
      key: `rs:${idea.id}`,
      side: idea.side,
      status: everIn ? "open" : "waiting",
      from: Math.floor((first.filledAt ?? first.placedAt ?? idea.createdAt) / 1000),
      to: null,
      entry: first.fillPrice ?? first.entry,
      stop: idea.stop,
      target: idea.target,
      price: last,
      title: `${idea.paper ? "RS PAPER" : "RS"} ${idea.side === "long" ? "LONG" : "SHORT"}${qty > 0 ? ` ${qty}` : ""} ${info.symbol}`,
      pnl: result.dollars === null ? null : Math.round(result.dollars * 100) / 100,
      r: result.r,
      legs: later.map((slot) => {
        const leg = idea.legs.find((l) => l.slot === slot && l.role === "primary") ?? idea.legs.find((l) => l.slot === slot)!;
        return { slot, price: leg.fillPrice ?? leg.entry, filled: leg.fillPrice !== null };
      }),
    });
  }
  return boxes;
}

/**
 * What a Risk-Sync stop line at `at` does to the legs still to go in. A leg's own stop left where it is (on the next
 * leg's entry) moves nothing, so the trade's stop as it stands is what counts there
 */
export function fatesAt(idea: Idea, read: { part: RiskSyncPart; slot: number | null }, at: number): LegFate[] {
  if (read.part === "own") {
    const own = idea.legs.find((l) => l.slot === read.slot && l.stop !== undefined)?.stop;
    if (own !== undefined && Math.abs(own - at) < 1e-9) return stopFates(idea, idea.stop);
  }
  return stopFates(idea, at);
}

/** What a Risk-Sync line's tag says while it is dragged: "RS SL 7,060.00 · BE · −$90.00 · cancels L2" */
export function riskSyncDragTitle(info: SymbolInfo, ideas: readonly Idea[], key: string, at: number, snap: string | null): string | null {
  const read = readRiskSyncKey(key);
  const idea = read && ideas.find((i) => i.id === read.ideaId);
  if (!read || !idea) return null;
  const bits = [`RS ${read.part === "tp" ? "TP" : read.part === "own" ? `L${read.slot} SL` : "SL"} ${formatPrice(at, info)}`];
  if (snap) bits.push(snap);
  // What the legs that level acts on would make there: every leg in for the target, a leg's own for its stop
  const legs = idea.legs.filter((l) => l.status === "filled" && l.fillPrice !== null && (read.part !== "own" || l.slot === read.slot));
  if (legs.length) bits.push(signedDollars(legs.reduce((sum, l) => sum + pnlForMove(info, idea.side, l.fillPrice!, at, inMarketContracts(info, l)), 0)));
  // A stop: what it does to the legs still to go in, unless the level caught already says so
  const fate = read.part === "tp" || read.part === "entry" || read.part === "pos" ? null : fatesShort(fatesAt(idea, read, at));
  if (fate && !snap?.startsWith("keeps")) bits.push(fate);
  return bits.join(" · ");
}

/**
 * What the entries still resting say while a Risk-Sync stop is dragged to `at`: red and "cancels here" once the stop
 * is at or past a leg's entry, "stays" while it is short of it (stopFates.ts)
 */
export function riskSyncDragOthers(info: SymbolInfo, ideas: readonly Idea[], key: string, at: number): LineSaid[] {
  const read = readRiskSyncKey(key);
  const idea = read && ideas.find((i) => i.id === read.ideaId);
  if (!read || !idea || (read.part !== "sl" && read.part !== "own")) return [];
  const plain = oneTrade(idea.legs);
  const name = plain ? (idea.paper ? "PAPER " : "") : idea.paper ? "RS PAPER " : "RS ";
  return fatesAt(idea, read, at).flatMap((f): LineSaid[] => {
    const legs = idea.legs.filter((l) => l.slot === f.slot && l.status === "resting");
    if (!legs.length) return [];
    const size = legs.reduce((sum, l) => sum + inMarketContracts(info, l), 0);
    const order = `${plain ? "" : `L${f.slot} `}${idea.side === "long" ? "BUY" : "SELL"} ${size}`;
    return [{ key: riskSyncKey(idea.id, "entry", f.slot), title: `${name}${order} · ${f.fate === "cancelled" ? "cancels here" : "stays"}`, tone: f.fate === "cancelled" ? "loss" : "muted" }];
  });
}
