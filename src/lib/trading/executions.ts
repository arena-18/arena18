import type { Fill } from "../broker/types";
import { pnlForMove, type SymbolInfo } from "../market/symbols";

// An account's fills in one symbol, read for the chart: each fill with the
// profit or loss it closed, and each completed trade (flat, in, and back to
// flat) with its average entry and exit, for the lines joining them.
//
// Fills are paired in time order. History starts a few days back, so a
// position already open before the first fill read is paired from there.

export interface Execution {
  id: string;
  /** Unix milliseconds */
  time: number;
  side: "buy" | "sell";
  qty: number;
  price: number;
  /** Dollars this fill closed; null when it only opened or added */
  pnl: number | null;
}

export interface CompletedTrade {
  side: "long" | "short";
  /** Contracts taken in */
  qty: number;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  pnl: number;
}

const cents = (value: number) => Math.round(value * 100) / 100;

export function readExecutions(fills: Fill[], info: SymbolInfo): { executions: Execution[]; trades: CompletedTrade[] } {
  // Fills in the same millisecond go by id, read as numbers ("fill-9" before "fill-10")
  const ordered = [...fills].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const executions: Execution[] = [];
  const trades: CompletedTrade[] = [];
  let position = 0;
  let average = 0;
  let trip = { start: 0, inQty: 0, inValue: 0, outQty: 0, outValue: 0, pnl: 0 };

  for (const fill of ordered) {
    const direction = fill.side === "buy" ? 1 : -1;
    let remaining = fill.qty;
    let closed: number | null = null;

    if (position !== 0 && Math.sign(position) !== direction) {
      const closing = Math.min(Math.abs(position), remaining);
      const pnl = pnlForMove(info, position > 0 ? "long" : "short", average, fill.price, closing);
      closed = pnl;
      trip.pnl += pnl;
      trip.outQty += closing;
      trip.outValue += closing * fill.price;
      const side = position > 0 ? "long" : "short";
      position += direction * closing;
      remaining -= closing;
      if (position === 0) {
        trades.push({
          side,
          qty: trip.inQty,
          entryTime: trip.start,
          entryPrice: trip.inValue / trip.inQty,
          exitTime: fill.time,
          exitPrice: trip.outValue / trip.outQty,
          pnl: cents(trip.pnl),
        });
      }
    }

    if (remaining > 0) {
      if (position === 0) {
        trip = { start: fill.time, inQty: 0, inValue: 0, outQty: 0, outValue: 0, pnl: 0 };
        average = 0;
      }
      average = (average * Math.abs(position) + fill.price * remaining) / (Math.abs(position) + remaining);
      position += direction * remaining;
      trip.inQty += remaining;
      trip.inValue += remaining * fill.price;
    }

    executions.push({
      id: fill.id,
      time: fill.time,
      side: fill.side,
      qty: fill.qty,
      price: fill.price,
      pnl: closed === null ? null : cents(closed),
    });
  }
  return { executions, trades };
}
