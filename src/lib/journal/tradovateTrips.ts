import type { Fill } from "../broker/types";
import { describeSymbol } from "../market/symbols";
import { readExecutions } from "../trading/executions";
import { buildRoundTrips, type BrokerFill } from "./roundTrips";

// Tradovate's fills, saved by the server as it sees them (Tradovate keeps
// only recent ones and has no trade history to search), turned into round
// trips for the journal. Unlike TopstepX, a Tradovate fill carries no P&L,
// so each closing fill's P&L is worked out here with pnlForMove (through
// readExecutions), from the account's average price at the time.

export interface CapturedFill {
  /** Tradovate's fill id */
  id: string;
  orderId: string;
  accountId: number;
  /** The account's name at Tradovate, e.g. "LFE0506123456" */
  account: string;
  /** The contract, e.g. "MESZ6" */
  contract: string;
  /** Its root, e.g. "MES" */
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  /** Unix milliseconds */
  time: number;
  /** Commissions and fees Tradovate reported for this fill; null when it did not say */
  fees: number | null;
}

/** A completed round trip, in the shape the journal imports from any broker */
export interface BrokerTrip {
  id: string;
  account: string;
  symbol: string;
  side: "long" | "short";
  qty: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  /** Dollars before fees */
  pnl: number;
  /** Only when every fill's fees were reported */
  fees?: number;
  fills: Fill[];
}

export function tripsFromFills(fills: CapturedFill[]): { trips: BrokerTrip[]; unknownSymbols: string[] } {
  const groups = new Map<string, CapturedFill[]>();
  for (const fill of fills) {
    const key = `${fill.accountId}|${fill.contract}`;
    groups.set(key, [...(groups.get(key) ?? []), fill]);
  }
  const trips: BrokerTrip[] = [];
  const unknown = new Set<string>();
  for (const list of groups.values()) {
    const { symbol, account, accountId } = list[0];
    const info = describeSymbol(symbol);
    // A symbol this app has no contract size for would come out as $0
    if (info.tickValue === 0) {
      unknown.add(symbol);
      continue;
    }
    const asFills: Fill[] = list.map((f) => ({ id: f.id, orderId: f.orderId, symbol, side: f.side, qty: f.qty, price: f.price, time: f.time }));
    const closed = new Map(readExecutions(asFills, info).executions.map((e) => [e.id, e.pnl]));
    const byId = new Map(list.map((f) => [f.id, f]));
    const priced: BrokerFill[] = list.map((f) => ({
      id: f.id,
      time: f.time,
      side: f.side,
      qty: f.qty,
      price: f.price,
      pnl: closed.get(f.id) ?? null,
      fees: f.fees ?? 0,
    }));
    for (const trip of buildRoundTrips(priced)) {
      const feesKnown = trip.fills.every((f) => byId.get(f.id)?.fees !== null);
      trips.push({
        id: `tradovate-${accountId}-${trip.firstFillId}`,
        account,
        symbol,
        side: trip.side,
        qty: trip.qty,
        entryTime: trip.entryTime,
        exitTime: trip.exitTime,
        entryPrice: trip.entryPrice,
        exitPrice: trip.exitPrice,
        pnl: trip.pnl,
        ...(feesKnown ? { fees: trip.fees } : {}),
        fills: trip.fills.map((f) => ({ id: f.id, orderId: byId.get(f.id)?.orderId ?? "", symbol, side: f.side, qty: f.qty, price: f.price, time: f.time })),
      });
    }
  }
  return { trips: trips.sort((a, b) => a.exitTime - b.exitTime), unknownSymbols: [...unknown] };
}
