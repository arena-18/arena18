import type { TradeBox } from "@/components/chart/tradeBox";
import { pnlForMove, type SymbolInfo } from "@/lib/market/symbols";
import { practiceMoney } from "@/lib/practice/practiceIdea";
import type { PracticeOrder, PracticeOutcome } from "@/lib/practice/simulate";
import { legEntries, THIRDS } from "@/lib/risksync/sizing";
import { rAt, type OpenTrade } from "@/lib/trading/manageTrade";
import { practiceIdeaR } from "@/lib/risksync/ideaR";
import { cancelled, isSyncOrder, levelsNow } from "./practiceParts";

// A replay's trades as boxes on the chart (tradeBox.ts), for the Backtest page and the Trade page's rewind: the trade
// on now as one box (its entry and adds together, as the trade bar reads them), each entry still resting, and each
// finished trade of the day with its result. Pure, so it is tested without a chart.


/** What an order made at `price` (out at its exit, or standing there): every leg's dollars for a Risk-Sync idea */
function pnlOf(info: SymbolInfo, order: PracticeOrder, outcome: PracticeOutcome, price: number | null): number | null {
  if (isSyncOrder(order)) return practiceMoney(order, outcome, info, price)?.pnl ?? null;
  const lead = outcome.legs[0];
  const exit = lead.exit ?? price;
  if (lead.fill === null || exit === null) return null;
  return pnlForMove(info, order.side, lead.fill, exit, order.riskSync?.accounts[0]?.contracts ?? 0);
}

const reasonWord: Record<string, string> = { target: "Target", stop: "Stopped", flat: "Closed", end: "Closed at the end" };

export function replayTradeBoxes(input: {
  info: SymbolInfo;
  orders: readonly PracticeOrder[];
  outcomes: ReadonlyMap<string, PracticeOutcome>;
  at: number;
  /** The trade on now, as the desk reads it */
  trade: OpenTrade | null;
  price: number | null;
}): TradeBox[] {
  const { info, orders, outcomes, at, trade, price } = input;
  const side = (s: "long" | "short") => (s === "long" ? "LONG" : "SHORT");
  const boxes: TradeBox[] = [];
  const held = orders.filter((o) => {
    const out = outcomes.get(o.id);
    return out?.status === "open" && out.legs[0].fill !== null;
  });
  const heldIds = new Set(held.map((o) => o.id));
  // A part split off a trade (a half closed, half at 1R) is counted with the trade it came from
  const partsOf = (id: string) => orders.filter((o) => o.partOf?.id === id);
  const realized = (id: string) =>
    partsOf(id).reduce((sum, part) => {
      const out = outcomes.get(part.id);
      return out?.status === "closed" ? sum + (pnlOf(info, part, out, null) ?? 0) : sum;
    }, 0);

  // The trade on now: one box from its first fill, at its average, with the stop and target in force
  if (trade && held.length) {
    const first = Math.min(...held.map((o) => outcomes.get(o.id)!.legs[0].fillTime ?? at));
    const open = held.filter((o) => !o.partOf);
    const pnl = held.reduce((sum, o) => sum + (pnlOf(info, o, outcomes.get(o.id)!, price) ?? 0), 0) + open.reduce((sum, o) => sum + realized(o.id), 0);
    const legs = held.flatMap((o) =>
      isSyncOrder(o)
        ? outcomes
            .get(o.id)!
            .legs.filter((l) => l.slot > 1 && !l.cancelled && (l.fill ?? l.price) !== null && o.riskSync!.accounts.some((a) => a.slot === l.slot))
            .map((l) => ({ slot: l.slot, price: (l.fill ?? l.price)!, filled: l.fill !== null }))
        : [],
    );
    const idea = held.find(isSyncOrder);
    boxes.push({
      key: `open:${held[0].id}`,
      side: trade.side,
      status: "open",
      from: first,
      to: null,
      entry: trade.avg,
      stop: trade.stop,
      target: trade.target,
      firstStop: trade.firstStop,
      price,
      title: `${side(trade.side)} ${trade.qty} ${info.symbol}`,
      // A Risk-Sync idea as one trade (ideaR.ts), every leg's dollars kept off the chart (5 Dec 2026)
      pnl: idea ? null : Math.round(pnl * 100) / 100,
      r: idea ? practiceIdeaR(outcomes.get(idea.id)!, idea) : price === null ? null : rAt(trade, price),
      ...(legs.length ? { legs } : {}),
    });
  }

  for (const order of orders) {
    const out = outcomes.get(order.id);
    if (!out || order.partOf || heldIds.has(order.id) || cancelled(order, out)) continue;
    const lead = out.legs[0];
    if (out.status === "waiting") {
      // Its entry rests: a dashed box from where it was placed, its legs where they would go in
      const entry = order.entry.kind === "market" ? (order.riskSync?.entry ?? null) : order.entry.price;
      if (entry === null) continue;
      const { stop, target } = levelsNow(order, out, at, info.tickSize);
      const qty = order.riskSync?.accounts[0]?.contracts ?? 0;
      const kind = order.entry.kind === "limit" ? "LMT" : order.entry.kind === "stop" ? "STP" : "MKT";
      const legs = isSyncOrder(order)
        ? legEntries(entry, stop, info.tickSize, order.placement ?? THIRDS)
            .map((p, i) => ({ slot: i + 1, price: p, filled: false }))
            .filter((l) => l.slot > 1 && order.riskSync!.accounts.some((a) => a.slot === l.slot))
        : [];
      boxes.push({
        key: `wait:${order.id}`,
        side: order.side,
        status: "waiting",
        from: order.at,
        to: null,
        entry,
        stop,
        target,
        price: null,
        title: `${isSyncOrder(order) ? "L1 " : ""}${order.side === "long" ? "BUY" : "SELL"} ${kind} ${qty} · waiting`,
        pnl: null,
        r: null,
        ...(legs.length ? { legs } : {}),
      });
      continue;
    }
    if (out.status !== "closed" || lead.fill === null || lead.fillTime === null) continue;
    // Finished: from its fill to its exit, with what it made
    const sync = isSyncOrder(order);
    const deepest = sync ? [...out.legs].filter((l) => l.fill !== null && l.exit !== null).sort((a, b) => b.slot - a.slot)[0] : undefined;
    const exit = deepest?.exit ?? lead.exit ?? out.price;
    const exitTime = out.exitTime ?? lead.exitTime;
    if (exit === null || exitTime === null) continue;
    const pnl = (pnlOf(info, order, out, exit) ?? 0) + realized(order.id);
    const away = Math.abs(lead.fill - order.stop);
    const r = sync ? practiceIdeaR(out, order) : away > 0 ? ((exit - lead.fill) * (order.side === "long" ? 1 : -1)) / away : null;
    const { stop, target } = levelsNow(order, out, exitTime, info.tickSize);
    const word = r !== null && Math.abs(r) < 0.05 && out.exitReason === "stop" ? "Break-even" : (reasonWord[out.exitReason ?? "flat"] ?? "Closed");
    // Its legs past the first, where each went in (or would have) with what it made in R at its own stop
    const legs = sync
      ? out.legs
          .filter((l) => l.slot > 1 && (l.fill ?? l.price) !== null && order.riskSync!.accounts.some((a) => a.slot === l.slot))
          .map((l) => ({ slot: l.slot, price: (l.fill ?? l.price)!, filled: l.fill !== null, r: l.fill !== null ? l.r : null }))
      : [];

    boxes.push({
      key: `done:${order.id}`,
      side: order.side,
      status: "closed",
      from: lead.fillTime,
      to: exitTime,
      entry: lead.fill,
      stop,
      target,
      price: exit,
      title: `${side(order.side)} · ${word}`,
      // A Risk-Sync idea reads in R alone: its dollars are every leg's account added up (Results has them)
      pnl: sync ? null : Math.round(pnl * 100) / 100,
      r,
      ...(legs.length ? { legs } : {}),
      // Leg 1's own result in R at its own stop (13 Dec 2026: an idea won by leg 1 alone read only "+1.00R", while in equal
      // division leg 1 made 2R or 3R against its stop at leg 2's entry)
      ...(legs.length ? { leadR: lead.r } : {}),
    });
  }
  return boxes;
}
