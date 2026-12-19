"use client";

import { legRTag, practiceIdeaR } from "@/lib/risksync/ideaR";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PositionBox } from "@/components/chart/positionBox";
import type { TradeChart } from "@/components/chart/tradeChart";
import { pictureWhen, snapLater } from "@/components/trade/tradePictures";
import { backtestPictures, entryPicture, exitPicture } from "@/lib/journal/tradePictures";
import { OrderStrip, StripChoices, type StripState } from "@/components/trade/OrderStrip";
import type { PriceChoice } from "@/components/trade/PriceMenu";
import { priceChoices, worth } from "@/components/trade/tradeLines";
import { closeQty, setTrail, splitAtR, trailAt } from "@/lib/backtest/manage";
import { practiceMoney } from "@/lib/practice/practiceIdea";
import { outcomesAt, runOrder, type OrderAccount } from "@/lib/backtest/run";
import { legEntries, legStops, pointValue, sizeAccount, THIRDS, type Placement, type RiskStyle } from "@/lib/risksync/sizing";
import { formatMoney } from "@/lib/journal/stats";
import { priceAt } from "@/lib/market/replay";
import { formatPrice, pnlForMove, roundToTick, type SymbolInfo } from "@/lib/market/symbols";
import type { Bar, Timeframe } from "@/lib/market/types";
import type { PracticeMove, PracticeOrder, PracticeOutcome } from "@/lib/practice/simulate";
import { playFillSound } from "@/lib/sound";
import { newBox, startingStop, withPinnedTarget } from "@/lib/trading/boxDrag";
import { tradeMoves, type Move } from "@/components/trade/tradeMoves";
import { AUTO_BE_CHOICES, autoBeName, rAt, type AutoBreakEven, type OpenTrade } from "@/lib/trading/manageTrade";
import { planStats, restingEntry } from "@/lib/trading/positionPlan";
import { sizeOne } from "@/lib/trading/oneSize";
import { addSize, closeHalfQty, splitTarget, TRAIL_CHOICES } from "@/lib/trading/scaling";
import { replayTradeBoxes } from "./tradeBoxes";
import { boxLabels, BoxPanel, cancelled, inNow, isSyncOrder, levelsNow, linesOf, syncBoxLabels, syncTotals, TradesToday, type PlannedLeg } from "./practiceParts";

// Trading on a replay as the Trade page trades live (3 Dec 2026, "trade it as live"): the box, one-click, adding to a
// trade within the risk, the trade bar (break-even, 1R and 2R, half at 1R, close half, the trail, reverse, flatten),
// the right-click price menu, the chart's lines dragged and closed from their tags, its keys, and the fill sounds. Every
// trade is a practice one played out on the replay's minutes (backtest/run.ts, backtest/manage.ts); the Backtest page
// keeps them with its run, the Trade page's rewind nowhere. Shared by both.

export interface DeskInput {
  info: SymbolInfo;
  /** The chart worked on, where the box and the lines go; null while it is another market's */
  chart: TradeChart | null;
  /** Every practice trade of the replay, any market: this market's are traded here */
  orders: readonly PracticeOrder[];
  setOrders(change: (orders: PracticeOrder[]) => PracticeOrder[]): void;
  /** The replay's moment */
  at: number;
  /** This market's minutes the trades play out on */
  minutes: readonly Bar[] | null;
  /** Where a trade still on stops being played */
  end: number;
  /** Dollars a trade risks at its stop */
  risk: number;
  /** Dollars past the risk a trade may take to come closest to it, as the live order card sizes; none when absent */
  buffer?: number;
  targetR: number;
  /** The most contracts the account may hold; none when absent */
  max?: number;
  /** Why nothing may be taken now (the account's state); null when anything may */
  block?: string | null;
  /** The account's name, as the trades are kept */
  planName: string;
  /** The chart's timeframe, which the trail's swings are read on */
  timeframe: Timeframe;
  oneClick: boolean;
  sound: boolean;
  /** The chart pictured for the journal as each trade fills and as it ends (the Backtest page; the rewind keeps nothing) */
  pictures?: boolean;
  /**
   * A Risk-Sync backtest's legs (5 Dec 2026): each trade goes in on every leg's account, leg 1 at the box and legs 2 and
   * 3 resting at `placement` between leg 1's fill and the stop, each sized at its account's risk and contract limit. A
   * leg whose account may not trade now (`block`) is left out. One account when absent.
   */
  legs?: DeskLeg[];
  placement?: Placement;
  style?: RiskStyle;
}

/** One leg's account in a Risk-Sync backtest */
export interface DeskLeg {
  slot: 1 | 2 | 3;
  account: string;
  name: string;
  risk: number;
  max: number | null;
  /** Why this account takes no trade now; null when it may */
  block: string | null;
}

const SYNC_NO_ADDS = "A Risk-Sync idea takes no adds: legs 2 and 3 are its adds";

export interface Desk {
  orders: PracticeOrder[];
  outcomes: Map<string, PracticeOutcome>;
  trade: OpenTrade | null;
  /** The price at the replay's moment */
  price: number | null;
  box: PositionBox | null;
  setBox(change: PositionBox | null | ((box: PositionBox | null) => PositionBox | null)): void;
  note: string | null;
  setNote(note: string | null): void;
  /** Long or Short: a box at the price, or with one-click a market order at once */
  drop(side: "long" | "short"): void;
  /** What a price picked on the chart offers, and doing it */
  choices(price: number): PriceChoice[];
  pick(choice: PriceChoice, price: number): void;
  /** The chart's lines: dragged, and closed from their tags */
  move(key: string, level: number): void;
  close(key: string): void;
  /** What a line says while it is dragged to `level` */
  title(key: string, level: number): string;
  place(): void;
  /** The order strip, for the chart's foot: always there */
  bar: ReactNode;
  /** The panel's own part: Long and Short or the box, the trades and how they stand */
  panel(extra?: { title?: string }): ReactNode;
}

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function usePracticeDesk(d: DeskInput): Desk {
  const { info, chart, at, minutes, end, risk } = d;
  const max = d.max ?? Number.POSITIVE_INFINITY;
  const buffer = Math.max(0, d.buffer ?? 0);
  const [box, setBox] = useState<PositionBox | null>(null);
  // A box is planned in its market: another market worked on starts with none
  useEffect(() => setBox(null), [info.symbol]);
  const [note, setNote] = useState<string | null>(null);
  /** The trader's own number of contracts for this box (− and + on the strip); null for the size the risk gives */
  const [ownQty, setOwnQty] = useState<number | null>(null);
  const boxSide = box?.side ?? null;
  useEffect(() => setOwnQty(null), [boxSide]);
  const orders = useMemo(() => d.orders.filter((o) => o.symbol === info.symbol), [d.orders, info.symbol]);
  const outcomes = useMemo(() => (minutes ? outcomesAt(orders, minutes, at, end, info) : new Map<string, PracticeOutcome>()), [minutes, orders, at, end, info]);

  // The price the replay stands at: the close of the last minute shown, or inside a minute the point its path has reached
  const price = useMemo(() => {
    if (!minutes?.length) return chart?.lastPrice() ?? null;
    return priceAt(minutes, at);
  }, [minutes, at, chart]);

  // The trades in, as one: their contracts, average fill, the stop and target of the first, and its first stop
  const held = orders.filter((o) => {
    const out = outcomes.get(o.id);
    return out?.status === "open" && out.legs[0].fill !== null;
  });
  const syncHeld = held.some(isSyncOrder);
  const trade: OpenTrade | null = useMemo(() => {
    if (!held.length) return null;
    const ins = held.map((o) => inNow(o, outcomes.get(o.id)!, info));
    const qty = ins.reduce((n, x) => n + x.qty, 0);
    const avg = ins.reduce((sum, x, i) => sum + (x.avg ?? outcomes.get(held[i].id)!.legs[0].fill!) * x.qty, 0) / Math.max(1, qty);
    const first = held[0];
    const levels = levelsNow(first, outcomes.get(first.id)!, at, info.tickSize);
    return { side: first.side, qty, avg: roundToTick(avg, info.tickSize / 100), ...levels, firstStop: first.stop };
    // `held` is read from `orders` and `outcomes`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, outcomes, at, info]);
  const heldIds = new Set(held.map((o) => o.id));
  const waitingIds = new Set(
    orders
      .filter((o) => {
        const out = outcomes.get(o.id);
        return out?.status === "waiting" && !cancelled(o, out);
      })
      .map((o) => o.id),
  );

  const change = (ids: Set<string>, edit: (o: PracticeOrder) => PracticeOrder) => d.setOrders((all) => all.map((o) => (ids.has(o.id) ? edit(o) : o)));
  const moveAll = (ids: Set<string>, m: Omit<PracticeMove, "at">) => change(ids, (o) => ({ ...o, moves: [...(o.moves ?? []), { at, ...m }] }));
  const flatten = () => {
    if (!heldIds.size && !waitingIds.size) return;
    change(new Set([...heldIds, ...waitingIds]), (o) => ({ ...o, flattenedAt: at }));
  };

  // A Risk-Sync box's legs: where each goes in, its stop (the next leg's entry in equal division), and its account's contracts
  const sync = (d.legs?.length ?? 0) > 1;
  const planLegs = (b: PositionBox): (PlannedLeg & { leg: DeskLeg })[] => {
    const open = (d.legs ?? []).filter((l) => !l.block);
    const entries = legEntries(b.entry, b.stop, info.tickSize, d.placement ?? THIRDS);
    const stops = legStops(entries, b.stop, open.map((l) => l.slot), d.style);
    return open.map((leg) => {
      const from = d.style === "decreasing" && leg.slot > 1 ? entries[0] : entries[leg.slot - 1];
      const contracts = sizeAccount(Math.abs(from - stops[leg.slot - 1]) * pointValue(info), leg.risk, buffer, leg.max).contracts;
      return { slot: leg.slot, name: leg.name, price: entries[leg.slot - 1], stop: stops[leg.slot - 1], contracts, leg };
    });
  };

  // The box and the lines on the chart worked on
  const sizing = (b: PositionBox): { qty: number; most: number; block: string | null; add: boolean; legs?: (PlannedLeg & { leg: DeskLeg })[] } => {
    if (sync) {
      if (trade) return { qty: 0, most: 0, block: trade.side === b.side ? SYNC_NO_ADDS : null, add: false };
      const legs = planLegs(b);
      const lead = legs.find((l) => l.slot === 1);
      if (!lead) return { qty: 0, most: 0, block: d.legs?.find((l) => l.slot === 1)?.block ?? "Leg 1's account takes no trade now", add: false, legs };
      return { qty: lead.contracts, most: lead.contracts, block: lead.contracts < 1 ? `Too little risk for one contract at that stop on ${lead.name}` : null, add: false, legs };
    }
    if (trade && trade.side === b.side) {
      const add = addSize(info, trade, b.entry, b.stop, risk);
      const most = Math.min(add.qty, Math.max(0, max - trade.qty));
      return { qty: ownQty === null ? most : Math.min(most, ownQty), most, block: add.block, add: true };
    }
    return { qty: Math.min(max, ownQty ?? sizeOne(info, b, risk, buffer, null).qty), most: max, block: null, add: false };
  };
  const boxSize = box ? sizing(box) : null;
  const boxQty = boxSize?.qty ?? 0;
  const boxLegs = boxSize?.legs ?? null;
  const kind = box && price !== null ? (box.market ? "market" : restingEntry(box, price).type) : "limit";
  const kindWord = kind === "market" ? "MKT" : kind === "limit" ? "LMT" : "STP";
  const legsKey = boxLegs ? JSON.stringify([box?.target, ...boxLegs.map((l) => [l.slot, l.price, l.stop, l.contracts])]) : "";
  useEffect(() => {
    if (!chart) return;
    const labels = box ? (boxLegs ? syncBoxLabels(info, box, boxLegs, kindWord) : boxLabels(info, box, boxQty, kindWord)) : null;
    chart.setBox(box, labels && trade && box && trade.side === box.side ? { ...labels, entry: labels.entry.replace(/^(BUY|SELL)/, "ADD") } : labels);
    return () => chart.setBox(null, null);
    // `boxLegs` is read through `legsKey`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, box, boxQty, kind, info, trade, legsKey]);
  useEffect(() => {
    if (!chart) return;
    // A Risk-Sync box shows where legs 2 and 3 would rest, each with its own R at the target ("L2 · 4 · 4R")
    const legLines = (boxLegs ?? [])
      .filter((l) => l.slot > 1)
      .map((l) => ({ key: `box:l${l.slot}`, price: l.price, title: `L${l.slot} · ${l.contracts}${box ? legRTag(l.price, l.stop, box.target) : ""}`, tone: "muted" as const, waiting: true }));
    chart.setOrderLines([...linesOf(info, orders, outcomes, at), ...legLines]);
    return () => chart.setOrderLines([]);
    // `boxLegs` is read through `legsKey`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, info, orders, outcomes, at, legsKey]);

  // The trades as boxes: the one on now with where it stands, an entry still resting, and the day's finished ones
  const tradeBoxes = useMemo(() => replayTradeBoxes({ info, orders, outcomes, at, trade, price }), [info, orders, outcomes, at, trade, price]);
  useEffect(() => {
    if (!chart) return;
    chart.setTradeBoxes(tradeBoxes);
    return () => chart.setTradeBoxes([]);
  }, [chart, tradeBoxes]);

  // A box taken at market follows the replay's price until it is placed
  useEffect(() => {
    if (price === null) return;
    setBox((b) => (b && b.market && b.entry !== price ? withPinnedTarget(info, { ...b, entry: roundToTick(price, info.tickSize) }) : b));
  }, [price, info]);

  // The journal's pictures of each trade, as it fills and as it ends, while the replay plays on (not when going back)
  const pictured = useRef<{ at: number; status: Map<string, string> }>({ at, status: new Map() });
  useEffect(() => {
    const was = pictured.current;
    const now = new Map([...outcomes].map(([id, out]) => [id, out.status]));
    pictured.current = { at, status: now };
    if (!d.pictures || !chart || at <= was.at) return;
    for (const [id, status] of now) {
      const before = was.status.get(id);
      const order = orders.find((o) => o.id === id);
      const lead = outcomes.get(id)?.legs[0];
      // A part split off a trade is pictured with the trade it came from
      if (!order || order.partOf || !lead || order.symbol !== info.symbol) continue;
      const side = order.side === "long" ? "Long" : "Short";
      const contracts = order.riskSync?.accounts[0]?.contracts ?? 0;
      if (before === "waiting" && status === "open" && lead.fill !== null && lead.fillTime !== null) {
        snapLater(
          chart,
          entryPicture(backtestPictures(id)),
          (tf) => `${info.symbol} ${tf} · ${side} ${contracts} in at ${formatPrice(lead.fill!, info)} · ${pictureWhen(lead.fillTime!)}`,
        );
      }
      if (before === "open" && status === "closed" && lead.exit !== null && lead.exitTime !== null) {
        const r = lead.r === null ? "" : ` · ${lead.r >= 0 ? "+" : "−"}${Math.abs(lead.r).toFixed(2)}R`;
        snapLater(
          chart,
          exitPicture(backtestPictures(id)),
          (tf) => `${info.symbol} ${tf} · ${side} ${contracts} out at ${formatPrice(lead.exit!, info)}${r} · ${pictureWhen(lead.exitTime!)}`,
        );
      }
    }
    // Only as the moment or the trades change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomes, at]);

  // A sound as a trade fills or ends while the replay plays on (not when going back)
  const heard = useRef<{ at: number; status: Map<string, string> }>({ at, status: new Map() });
  useEffect(() => {
    const was = heard.current;
    const now = new Map([...outcomes].map(([id, out]) => [id, out.status]));
    heard.current = { at, status: now };
    if (!d.sound || at <= was.at) return;
    for (const [id, status] of now) {
      const before = was.status.get(id);
      const out = outcomes.get(id)!;
      if (before === "waiting" && status === "open") return playFillSound("entry");
      if (before === "open" && status === "closed") {
        const r = out.legs[0].r ?? 0;
        return playFillSound(out.exitReason === "target" || r > 0.05 ? "win" : r < -0.05 ? "loss" : "flat");
      }
    }
    // Only as the moment or the trades change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomes, at]);

  /** A new box at `level`: a trade's way it is an add starting on its stop and target; the other way is refused */
  const boxAt = (side: "long" | "short", level: number): PositionBox | null => {
    const from = chart?.lastTime();
    if (!chart || from == null) return null;
    if (trade && trade.side !== side) {
      setNote(`You're ${trade.side} ${trade.qty}: Reverse or Flatten to go ${side}`);
      return null;
    }
    // Its stop starts no further than one contract fits the risk (leg 1's account's, for a Risk-Sync idea)
    const riskNow = sync ? (d.legs?.find((l) => l.slot === 1)?.risk ?? null) : risk;
    const fresh = newBox(info, side, level, startingStop(info, chart.usualStop(), riskNow), from, d.targetR);
    if (!trade) return fresh;
    const dir = side === "long" ? 1 : -1;
    const stop = trade.stop !== null && dir * (fresh.entry - trade.stop) > 0 ? trade.stop : fresh.stop;
    const target = trade.target !== null && dir * (trade.target - fresh.entry) > 0 ? trade.target : null;
    return target === null ? withPinnedTarget(info, { ...fresh, stop }) : { ...fresh, stop, target, targetR: null };
  };

  const placeBox = (b: PositionBox) => {
    if (price === null) return;
    if (d.block) return setNote(d.block);
    const size = sizing(b);
    if (size.block) return setNote(size.block);
    const stats = planStats(info, b, Math.max(1, size.qty));
    if (stats.problem || size.qty < 1) return setNote(stats.problem ?? (size.add ? "No room to add within the risk" : "Too little risk for one contract at that stop"));
    const entry: PracticeOrder["entry"] = b.market ? { kind: "market" } : { kind: restingEntry(b, price).type, price: b.entry };
    const accounts: OrderAccount[] | undefined = size.legs?.map((l) => ({ slot: l.slot, account: l.leg.account, name: l.leg.name, contracts: l.contracts, risk: l.leg.risk, max: l.leg.max }));
    const made = runOrder({
      id: `p-${Date.now().toString(36)}`,
      symbol: info.symbol,
      side: b.side,
      entry,
      price,
      stop: b.stop,
      target: b.target,
      targetR: size.add ? null : b.targetR,
      at,
      contracts: size.qty,
      risk,
      buffer,
      planName: d.planName,
      ...(accounts ? { accounts, placement: d.placement ?? THIRDS, style: d.style } : {}),
    });
    const ids = heldIds;
    d.setOrders((all) => {
      // An add's stop is the trade's one stop, and its target the trade's
      const next = size.add ? all.map((o) => (ids.has(o.id) ? { ...o, moves: [...(o.moves ?? []), { at, stop: b.stop, target: b.target }] } : o)) : all;
      return [...next, made];
    });
    setBox(null);
    setNote(null);
  };

  const drop = (side: "long" | "short") => {
    if (price === null) return;
    const made = boxAt(side, price);
    if (!made) return;
    if (d.oneClick) return placeBox({ ...made, market: true, entry: roundToTick(price, info.tickSize) });
    setBox({ ...made, market: true });
  };

  const reverse = () => {
    if (!trade || price === null) return;
    if (syncHeld || sync) return setNote("A Risk-Sync idea turns by Flatten, then a box the other way");
    if (d.block) return setNote(d.block);
    const tick = info.tickSize;
    const firstAway = trade.firstStop === null ? 0 : Math.abs(trade.avg - trade.firstStop);
    const away = Math.max(4 * tick, roundToTick(firstAway || chart?.usualStop() || 10 * tick, tick));
    const dir = trade.side === "long" ? -1 : 1;
    const side = dir === 1 ? "long" : "short";
    const made = runOrder({
      id: `p-${Date.now().toString(36)}`,
      symbol: info.symbol,
      side,
      entry: { kind: "market" },
      price,
      stop: roundToTick(price - dir * away, tick),
      target: roundToTick(price + dir * away * d.targetR, tick),
      targetR: d.targetR,
      at,
      contracts: Math.min(max, trade.qty),
      risk,
      planName: d.planName,
    });
    const ids = new Set([...heldIds, ...waitingIds]);
    d.setOrders((all) => [...all.map((o) => (ids.has(o.id) ? { ...o, flattenedAt: at } : o)), made]);
  };

  /** Contracts off at market, the rest running on */
  const takeOff = (qty: number | null) => {
    if (!trade) return;
    if (syncHeld) return setNote("A Risk-Sync idea closes whole: use Flatten");
    if (qty === null || qty >= trade.qty) return setNote("One contract: use Flatten");
    d.setOrders((all) => closeQty(all, [...heldIds], qty, at));
  };
  const closeHalf = () => trade && takeOff(closeHalfQty(trade.qty));

  const move = (key: string, level: number) => {
    const [id, part] = key.split(":");
    const order = orders.find((o) => o.id === id);
    if (!order) return;
    if (part === "entry") {
      if (order.entry.kind !== "market") moveAll(new Set([id]), { entry: level });
      return;
    }
    if (part !== "stop" && part !== "target") return;
    if (!heldIds.has(id)) return moveAll(new Set([id]), { [part]: level });
    // Every trade in at the same level moves with it
    const was = levelsNow(order, outcomes.get(id)!, at, info.tickSize)[part];
    const same = new Set(held.filter((o) => levelsNow(o, outcomes.get(o.id)!, at, info.tickSize)[part] === was).map((o) => o.id));
    moveAll(same, { [part]: level });
  };
  const close = (key: string) => {
    const id = key.split(":")[0];
    if (key === "position" || heldIds.has(id)) return flatten();
    if (waitingIds.has(id)) change(new Set([id]), (o) => ({ ...o, flattenedAt: at }));
  };

  const title = (key: string, level: number) => {
    const part = key.split(":")[1];
    const name = part === "stop" ? "SL" : part === "target" ? "TP" : "Entry";
    return trade && part !== "entry" ? `${name} ${formatPrice(level, info)} · ${worth(info, trade, level, trade.qty)}` : `${name} ${formatPrice(level, info)}`;
  };
  const choices = (level: number) => priceChoices(info, level, price, trade).filter((c) => c.kind !== "alert");
  const pick = (choice: PriceChoice, level: number) => {
    if (choice.kind === "long" || choice.kind === "short") {
      const made = boxAt(choice.kind, level);
      if (made) setBox(made);
    } else if (choice.kind === "stop" && trade) moveAll(heldIds, { stop: level });
    else if (choice.kind === "target" && trade) moveAll(heldIds, { target: level });
  };

  // Enter places the box, Esc or Delete takes it away; J and U move the stop and target, Shift with a letter closes or turns
  const keys = useRef({ place: () => {}, flatten, closeHalf, reverse, cancel: () => {}, step: (_kind: "be" | "r", _shift: boolean) => {}, frame: () => false as boolean, nudge: (_ticks: number) => false as boolean });
  keys.current = {
    place: () => box && placeBox(box),
    frame: () => chart?.frameTrade() ?? false,
    nudge: (ticks) => chart?.nudge(ticks) ?? false,
    flatten,
    closeHalf,
    reverse,
    cancel: () => waitingIds.size && change(waitingIds, (o) => ({ ...o, flattenedAt: at })),
    step: (kind, shift) => {
      if (!trade) return;
      const moves = tradeMoves(info, trade, price);
      const m = kind === "be" ? (shift ? moves.be1 : moves.be) : shift ? moves.r2 : moves.r1;
      if (m.block || m.level === null) return setNote(m.block);
      moveAll(heldIds, kind === "be" ? { stop: m.level, by: "be" } : { target: m.level, by: "target" });
    },
  };
  const hasBox = box !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.key === "Enter" && hasBox && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        return keys.current.place();
      }
      // Esc, Delete or Backspace takes the box away (a selected drawing takes Delete first, in DrawingKit)
      if ((event.key === "Escape" || event.key === "Delete" || event.key === "Backspace") && hasBox) {
        event.preventDefault();
        return setBox(null);
      }
      // ↑ and ↓ move the level last pressed on the chart a tick (Shift: five)
      if ((event.key === "ArrowUp" || event.key === "ArrowDown") && keys.current.nudge((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 5 : 1))) {
        return event.preventDefault();
      }
      if (event.code === "KeyJ" || event.code === "KeyU") {
        event.preventDefault();
        return keys.current.step(event.code === "KeyJ" ? "be" : "r", event.shiftKey);
      }
      // Z frames the prices on the trade planned or on; again puts the fit back
      if (event.code === "KeyZ" && !event.shiftKey) {
        if (keys.current.frame()) event.preventDefault();
        return;
      }
      if (!event.shiftKey) return;
      const act = { KeyF: keys.current.flatten, KeyH: keys.current.closeHalf, KeyR: keys.current.reverse, KeyC: keys.current.cancel }[event.code];
      if (act) {
        event.preventDefault();
        act();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasBox]);

  const first = held[0];
  const firstOut = first ? outcomes.get(first.id) : undefined;
  const autoNow = first?.autoBe ? ({ at: first.autoBe.atR, ticks: first.autoBe.ticks } as AutoBreakEven) : null;
  const beDone = firstOut?.autoBeAt != null;
  const whole = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
  const onMarket = (market: boolean) =>
    setBox((b) => (b ? withPinnedTarget(info, { ...b, market, entry: market && price !== null ? roundToTick(price, info.tickSize) : b.entry }) : b));
  const onTargetR = (targetR: number) => setBox((b) => (b ? withPinnedTarget(info, { ...b, targetR }) : b));
  /** The order strip, as on the live page (OrderStrip.tsx) */
  const strip: StripState = (() => {
    if (box && boxSize) {
      const add = boxSize.add && !!trade;
      const stats = planStats(info, box, Math.max(1, boxQty));
      const totals = boxLegs ? syncTotals(info, box, boxLegs) : stats;
      const held0 = add ? addSize(info, trade!, box.entry, box.stop, risk).heldRisk : 0;
      const words = `${add ? "Add" : box.side === "long" ? "Buy" : "Sell"} ${boxLegs || boxQty < 1 ? "" : `${boxQty} `}${info.symbol}`;
      return {
        kind: "plan",
        side: box.side,
        title: `${add ? `Add to ${box.side} ${trade!.qty}` : box.side === "long" ? "Long" : "Short"} ${info.symbol}${boxLegs ? ` · ${boxLegs.length} legs` : ""}`,
        ...(boxLegs
          ? {}
          : {
              qty: {
                n: boxQty,
                own: ownQty !== null,
                onOwn: () => setOwnQty(null),
                onLess: boxQty > 1 ? () => setOwnQty(boxQty - 1) : null,
                onMore: boxQty < Math.min(100, boxSize.most) ? () => setOwnQty(boxQty + 1) : null,
              },
            }),
        market: box.market,
        onMarket,
        targetR: box.targetR,
        onTargetR,
        risk: `−${whole(totals.risk + held0)}${add ? " in all" : ""}`,
        reward: `+${whole(totals.reward)}`,
        over: !boxLegs && totals.risk + held0 > risk + 0.5,
        block: d.block ?? boxSize.block ?? stats.problem ?? (boxQty < 1 ? "Too little risk for one contract at that stop" : null),
        action: `${words} ${kind === "market" ? "at market" : `${kind} ${formatPrice(box.entry, info)}`}`,
        onPlace: () => placeBox(box),
        onRemove: () => setBox(null),
      };
    }
    if (trade && first) {
      const moves = tradeMoves(info, trade, price);
      const go = (kind: "be" | "r", m: Move) => () => m.level !== null && moveAll(heldIds, kind === "be" ? { stop: m.level, by: "be" } : { target: m.level, by: "target" });
      const syncR = firstOut && isSyncOrder(first) ? { r: practiceIdeaR(firstOut, first), dollars: practiceMoney(first, firstOut, info, firstOut.price)?.pnl ?? null } : null;
      const n = closeHalfQty(trade.qty);
      const outBlock = syncHeld ? "A Risk-Sync idea closes whole here: use Flatten" : n === null ? "One contract: use Flatten" : null;
      const split = splitTarget(trade, price, info.tickSize);
      const trail = trailAt(first, at);
      const runs = [autoNow && !beDone ? `BE ${autoBeName(autoNow)}` : "", trail === "off" ? "" : "Trail"].filter(Boolean).join(" · ");
      return {
        kind: "trade",
        side: trade.side,
        title: `${trade.side.toUpperCase()} ${syncR ? `${info.symbol} idea` : `${trade.qty} ${info.symbol}`}`,
        r: syncR ? syncR.r : price === null ? null : rAt(trade, price),
        dollars: syncR || price === null ? null : formatMoney(pnlForMove(info, trade.side, trade.avg, price, trade.qty), true).replace("-", "−"),
        ...(syncR?.dollars != null ? { hover: `${formatMoney(syncR.dollars, true)} across every leg's account` } : {}),
        stops: [
          { label: "BE", title: "The stop to your entry · J", block: moves.be.block, act: go("be", moves.be) },
          { label: "+1t", title: "The stop a tick past your entry · Shift+J", block: moves.be1.block, act: go("be", moves.be1) },
        ],
        targets: [
          { label: "1R", title: "The target to 1R · U", block: moves.r1.block, act: go("r", moves.r1) },
          { label: "2R", title: "The target to 2R · Shift+U", block: moves.r2.block, act: go("r", moves.r2) },
        ],
        outs: [
          { label: "−1", title: "One contract off at market", block: outBlock, act: () => takeOff(1) },
          { label: "½", title: `${n ?? 0} off at market · Shift+H`, block: outBlock, act: closeHalf },
        ],
        add: sync || syncHeld ? null : { label: "Add", title: `A box to add within your ${whole(risk)}`, block: d.block ?? null, act: () => drop(trade.side) },
        moreLabel: runs || "More",
        more: (
          <>
            <StripChoices
              name="Break-even by itself"
              hint={beDone ? "already in" : undefined}
              choices={AUTO_BE_CHOICES.map((c) => ({
                label: autoBeName(c),
                title: c ? `The stop goes to the entry once price is ${c.at}R your way` : "Only when you move it",
                block: beDone ? "Break-even is already in" : null,
                on: c === null || autoNow === null ? c === autoNow : c.at === autoNow.at && c.ticks === autoNow.ticks,
                act: () => change(heldIds, (o) => ({ ...o, autoBe: c ? { atR: c.at, ticks: c.ticks } : undefined })),
              }))}
            />
            <StripChoices name="Trail the stop" choices={TRAIL_CHOICES.map((c) => ({ label: c.name, title: c.hint, on: trail === c.rule, act: () => change(heldIds, (o) => setTrail(o, c.rule, d.timeframe, at)) }))} />
            <StripChoices
              name="The whole trade"
              choices={[
                {
                  label: "½ at 1R",
                  title: "block" in split ? "" : `${split.first.qty} off at 1R, ${split.runner.qty} left to run`,
                  block: syncHeld ? "A Risk-Sync idea's legs share one target" : held.length !== 1 ? "Needs a trade of one entry: close the adds first" : "block" in split ? split.block : null,
                  act: () => !("block" in split) && d.setOrders((all) => splitAtR(all, held[0].id, split, at)),
                },
                { label: "Reverse", title: "Out, and the same size the other way at market · Shift+R", act: reverse },
              ]}
            />
          </>
        ),
        flatten: { label: "Flatten", title: "Out of all of it at market · Shift+F", act: flatten },
      };
    }
    return {
      kind: "idle",
      lead: `${d.planName} · ${whole(risk)} a trade · ${d.targetR}R`,
      block: d.block ?? null,
      resting: waitingIds.size ? { text: `${waitingIds.size} ${waitingIds.size === 1 ? "entry" : "entries"} resting`, onCancel: () => change(waitingIds, (o) => ({ ...o, flattenedAt: at })) } : null,
      onNew: drop,
    };
  })();
  const bar = <OrderStrip state={strip} note={note} onNote={() => setNote(null)} />;

  // How the replay's trades stand: each one's dollars, closed or at the price now, and in R of its first stop
  let dollars = 0;
  let r = 0;
  let counted = 0;
  for (const o of orders) {
    const out = outcomes.get(o.id);
    const fill = out?.legs[0].fill ?? null;
    const exit = out?.legs[0].exit ?? out?.price ?? null;
    if (!out || cancelled(o, out) || fill === null || exit === null) continue;
    const qty = o.riskSync?.accounts[0]?.contracts ?? 0;
    dollars += isSyncOrder(o) ? (practiceMoney(o, out, info, out.price)?.pnl ?? 0) : pnlForMove(info, o.side, fill, exit, qty);
    // A part counts in dollars; its R is the trade's
    if (o.partOf) continue;
    // A Risk-Sync idea as one trade, to where its deepest leg went out (leg 1's own exit undercounted it)
    if (isSyncOrder(o)) {
      const ideaR = practiceIdeaR(out, o);
      if (ideaR !== null) r += ideaR;
      counted += 1;
      continue;
    }
    const away = Math.abs(fill - o.stop);
    if (away > 0) r += ((exit - fill) * (o.side === "long" ? 1 : -1)) / away;
    counted += 1;
  }

  const panel = (extra: { title?: string } = {}) => (
    <>
      {!box ? (
        <div className="grid grid-cols-2 gap-2">
          {(["long", "short"] as const).map((side) => (
            <button
              key={side}
              type="button"
              disabled={price === null || !!d.block}
              onClick={() => drop(side)}
              title={
                d.oneClick
                  ? "One-click: places at market now · ⌥" + (side === "long" ? "L" : "S")
                  : "A box at the price to set and place · ⌥" + (side === "long" ? "L" : "S")
              }
              className={`rounded-lg py-2.5 font-semibold disabled:opacity-40 ${side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
            >
              {side === "long" ? "Long" : "Short"}
              {trade?.side === side && !sync && !syncHeld ? " · add" : ""}
            </button>
          ))}
        </div>
      ) : (
        <BoxPanel
          info={info}
          box={box}
          qty={boxQty}
          max={trade && trade.side === box.side ? Math.max(0, max - trade.qty) : max}
          kind={kind}
          risk={risk}
          onMarket={(market) =>
            setBox((b) => (b ? withPinnedTarget(info, { ...b, market, entry: market && price !== null ? roundToTick(price, info.tickSize) : b.entry }) : b))
          }
          onTargetR={(targetR) => setBox((b) => (b ? withPinnedTarget(info, { ...b, targetR }) : b))}
          onPlace={() => placeBox(box)}
          onRemove={() => setBox(null)}
          at={at}
          problem={boxSize?.block ?? null}
          {...(boxLegs ? { legs: boxLegs } : {})}
        />
      )}
      <TradesToday title={extra.title} info={info} orders={orders} outcomes={outcomes} onCancel={(id) => change(new Set([id]), (o) => ({ ...o, flattenedAt: at }))} />
      {counted > 0 && (
        // A Risk-Sync run's ideas in R; their dollars, every leg's account added up, on hover
        <p className="tabular font-mono text-xs" title={sync || syncHeld ? `${formatMoney(dollars, true)} across every leg's account` : undefined}>
          <span className={r >= 0 ? "text-gain" : "text-loss"}>
            {r >= 0 ? "+" : "−"}
            {Math.abs(r).toFixed(2)}R
          </span>
          {!(sync || syncHeld) && (
            <>
              <span className="text-muted"> · </span>
              <span className={dollars >= 0 ? "text-gain" : "text-loss"}>{formatMoney(dollars, true)}</span>
            </>
          )}
          <span className="text-muted"> so far</span>
        </p>
      )}
    </>
  );

  return { orders, outcomes, trade, price, box, setBox, note, setNote, drop, choices, pick, move, close, title, place: () => box && placeBox(box), bar, panel };
}
