// Turns a broker's list of fills into round trips: flat, into a position,
// and back to flat. One round trip is one journal entry.

export interface BrokerFill {
  id: string;
  /** Unix milliseconds */
  time: number;
  side: "buy" | "sell";
  qty: number;
  price: number;
  /** Profit the broker booked on this fill; null when the fill opened or added to a position */
  pnl: number | null;
  fees: number;
}

export interface RoundTrip {
  /** Id of the fill that opened it, which never changes once the trade exists */
  firstFillId: string;
  side: "long" | "short";
  /** Contracts traded in */
  qty: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  /** Dollars before fees, as booked by the broker */
  pnl: number;
  fees: number;
  fills: BrokerFill[];
}

interface Open {
  firstFillId: string;
  /** Signed: positive long, negative short */
  position: number;
  entryQty: number;
  entryValue: number;
  exitQty: number;
  exitValue: number;
  entryTime: number;
  pnl: number;
  fees: number;
  fills: BrokerFill[];
}

const cents = (value: number) => Math.round(value * 100) / 100;

/**
 * Round trips completed within `fills`, oldest first. Fills must belong to
 * one account and one contract. A position still open at the end is left out;
 * it becomes a round trip once it is closed.
 */
export function buildRoundTrips(fills: BrokerFill[]): RoundTrip[] {
  // Fills in the same millisecond go by id, read as numbers ("9" before "10")
  const ordered = [...fills].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const trips: RoundTrip[] = [];
  let open: Open | null = null;

  for (const fill of ordered) {
    const direction = fill.side === "buy" ? 1 : -1;
    let remaining = fill.qty;

    if (open && Math.sign(open.position) !== direction) {
      const closing = Math.min(Math.abs(open.position), remaining);
      const share = closing / fill.qty;
      open.position += direction * closing;
      open.exitQty += closing;
      open.exitValue += closing * fill.price;
      // A fill that closes one trade and opens the next books its profit on the close
      open.pnl += fill.pnl ?? 0;
      open.fees += fill.fees * share;
      open.fills.push({ ...fill, qty: closing, fees: cents(fill.fees * share) });
      remaining -= closing;

      if (open.position === 0) {
        trips.push({
          firstFillId: open.firstFillId,
          side: direction === -1 ? "long" : "short",
          qty: open.entryQty,
          entryTime: open.entryTime,
          exitTime: fill.time,
          entryPrice: open.entryValue / open.entryQty,
          exitPrice: open.exitValue / open.exitQty,
          pnl: cents(open.pnl),
          fees: cents(open.fees),
          fills: open.fills,
        });
        open = null;
      }
    }

    if (remaining > 0) {
      const share = remaining / fill.qty;
      const part = { ...fill, qty: remaining, pnl: null, fees: cents(fill.fees * share) };
      if (!open) {
        open = {
          firstFillId: fill.id,
          position: 0,
          entryQty: 0,
          entryValue: 0,
          exitQty: 0,
          exitValue: 0,
          entryTime: fill.time,
          pnl: 0,
          fees: 0,
          fills: [],
        };
      }
      open.position += direction * remaining;
      open.entryQty += remaining;
      open.entryValue += remaining * fill.price;
      open.fees += fill.fees * share;
      open.fills.push(part);
    }
  }
  return trips;
}
