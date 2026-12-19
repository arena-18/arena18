import { buildRoundTrips, type BrokerFill } from "@/lib/journal/roundTrips";
import { SYMBOLS } from "@/lib/market/symbols";
import type { ProjectXRest } from "./rest";

// Server only. Read-only views of the trader's ProjectX accounts: balances,
// open positions, working orders, and completed trades. Nothing here can
// place, change or cancel an order.

export interface BrokerAccount {
  id: number;
  name: string;
  balance: number;
  canTrade: boolean;
  /** Prop firm evaluation and funded accounts are simulated */
  simulated: boolean;
}

export interface BrokerPosition {
  accountId: number;
  symbol: string;
  contract: string;
  side: "long" | "short";
  qty: number;
  averagePrice: number;
  /** Unix milliseconds */
  openedAt: number;
}

export interface BrokerOrder {
  accountId: number;
  symbol: string;
  contract: string;
  side: "buy" | "sell";
  qty: number;
  kind: "limit" | "market" | "stop" | "stop-limit" | "trailing-stop" | "other";
  price: number | null;
}

export interface ImportedTrade {
  id: string;
  account: string;
  symbol: string;
  side: "long" | "short";
  qty: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  fees: number;
  /** The stop and target it went in with, from the account's order history (bracketOf); absent when none was found */
  stop?: number;
  target?: number;
  fills: {
    id: string;
    orderId: string;
    symbol: string;
    side: "buy" | "sell";
    qty: number;
    price: number;
    time: number;
  }[];
}

interface WireAccount {
  id: number;
  name: string;
  balance: number;
  canTrade: boolean;
  simulated?: boolean;
}

export interface WireTrade {
  id: number;
  contractId: string;
  creationTimestamp: string;
  price: number;
  profitAndLoss: number | null;
  fees?: number | null;
  commissions?: number | null;
  /** 0 buys, 1 sells (checked against real fills: a 0 then a 1 at a lower price lost money) */
  side: number;
  size: number;
  voided: boolean;
  orderId: number;
}

interface WirePosition {
  contractId: string;
  creationTimestamp: string;
  /** 1 long, 2 short */
  type: number;
  size: number;
  averagePrice: number;
}

interface WireOrder {
  contractId: string;
  /** 1 limit, 2 market, 3 stop-limit, 4 stop, 5 trailing stop */
  type: number;
  side: number;
  size: number;
  limitPrice: number | null;
  stopPrice: number | null;
}

/** An order from Order/search, the account's order history: filled, cancelled and working alike */
export interface WireHistoryOrder {
  id: number;
  contractId: string;
  creationTimestamp: string;
  /** 1 limit, 2 market, 3 stop-limit, 4 stop, 5 trailing stop */
  type: number;
  /** 0 buy, 1 sell */
  side: number;
  limitPrice: number | null;
  stopPrice: number | null;
  filledPrice?: number | null;
  /** The entry order a bracket's stop or target hangs from */
  parentOrderId?: number | null;
  /** A bracket's distance from its entry's fill in points, as set (signed: below the fill is negative) */
  trailPrice?: number | null;
}

/** How near a bracket order's placing must be to its entry's fill, when ProjectX does not say which entry it belongs to */
const BRACKET_WITHIN_MS = 3_000;

/**
 * The stop and target a round trip went in with, from the account's order history (14 Dec 2026: a TopstepX trade's
 * share card drew no risk, as only the fills were kept). Its stop and target are the opposite-side orders hung from its
 * entry order (parentOrderId, as TopstepX's auto brackets are), else placed within BRACKET_WITHIN_MS of the entry fill:
 * a stop or trailing stop for the stop, a limit for the target. The stop is read as it last stood; one moved to the entry
 * or past it (break-even, a trail) is read as the bracket first set it, the entry's fill plus its trailPrice, where
 * ProjectX gives one.
 */
export function bracketOf(
  trip: { side: "long" | "short"; entryPrice: number; entryTime: number; fills: { side: "buy" | "sell"; time: number; orderId: string }[] },
  contractId: string,
  orders: readonly WireHistoryOrder[],
): { stop?: number; target?: number } {
  const opening = trip.side === "long" ? "buy" : "sell";
  const entryOrders = new Set(trip.fills.filter((f) => f.side === opening).map((f) => Number(f.orderId)));
  const closingSide = trip.side === "long" ? 1 : 0;
  const mine = orders.filter((o) => o.contractId === contractId && o.side === closingSide);
  const hung = mine.filter((o) => o.parentOrderId != null && entryOrders.has(o.parentOrderId));
  const near = hung.length
    ? hung
    : mine.filter((o) => o.parentOrderId == null && Math.abs(Date.parse(o.creationTimestamp) - trip.entryTime) <= BRACKET_WITHIN_MS);
  const losing = (price: number) => (trip.side === "long" ? price < trip.entryPrice : price > trip.entryPrice);
  const out: { stop?: number; target?: number } = {};
  const stopOrder = near.find((o) => o.type === 4 || o.type === 5 || o.type === 3);
  if (stopOrder) {
    const at = stopOrder.stopPrice;
    const first = stopOrder.trailPrice != null ? trip.entryPrice + stopOrder.trailPrice : null;
    if (at != null && losing(at)) out.stop = at;
    else if (first != null && losing(first)) out.stop = first;
  }
  const targetOrder = near.find((o) => o.type === 1 && o.limitPrice != null && !losing(o.limitPrice) && o.limitPrice !== trip.entryPrice);
  if (targetOrder?.limitPrice != null) out.target = targetOrder.limitPrice;
  return out;
}

const ORDER_KINDS: Record<number, BrokerOrder["kind"]> = {
  1: "limit",
  2: "market",
  3: "stop-limit",
  4: "stop",
  5: "trailing-stop",
};

/** "CON.F.US.MNQ.U26" is the contract NQ-style tickers call MNQU6. */
const ROOTS: Record<string, string> = { ENQ: "NQ", EP: "ES", CLE: "CL", GCE: "GC", SIE: "SI" };
const CHARTED = new Set(SYMBOLS.map((s) => s.symbol));

export function symbolOf(contractId: string): { symbol: string; contract: string } {
  const parts = contractId.split(".");
  const root = parts[3] ?? contractId;
  const month = parts[4] ?? "";
  // NYMEX and COMEX roots seen so far carry an E (CLE, GCE, SIE). MCL, RB and HO are taken to follow
  // it (MCLE, RBE, HOE): a guess, not yet seen on the real service
  const withoutE = root.endsWith("E") && CHARTED.has(root.slice(0, -1)) && !CHARTED.has(root) ? root.slice(0, -1) : null;
  const symbol = ROOTS[root] ?? withoutE ?? root;
  return { symbol, contract: month ? `${symbol}${month[0]}${month.slice(-1)}` : symbol };
}

export function toFill(trade: WireTrade): BrokerFill & { orderId: string } {
  return {
    id: String(trade.id),
    orderId: String(trade.orderId),
    time: Date.parse(trade.creationTimestamp),
    side: trade.side === 0 ? "buy" : "sell",
    qty: trade.size,
    price: trade.price,
    pnl: trade.profitAndLoss,
    fees: (trade.fees ?? 0) + (trade.commissions ?? 0),
  };
}

/** Completed round trips from one account's fills, grouped by contract. */
export function tradesFromFills(account: BrokerAccount, wire: WireTrade[], orders: readonly WireHistoryOrder[] = []): ImportedTrade[] {
  const byContract = new Map<string, WireTrade[]>();
  for (const trade of wire) {
    if (trade.voided) continue;
    const list = byContract.get(trade.contractId) ?? [];
    list.push(trade);
    byContract.set(trade.contractId, list);
  }
  const imported: ImportedTrade[] = [];
  for (const [contractId, list] of byContract) {
    const { symbol } = symbolOf(contractId);
    const orderOf = new Map(list.map((trade) => [String(trade.id), String(trade.orderId)]));
    for (const trip of buildRoundTrips(list.map(toFill))) {
      const fills = trip.fills.map((fill) => ({
        id: fill.id,
        orderId: orderOf.get(fill.id) ?? "",
        symbol,
        side: fill.side,
        qty: fill.qty,
        price: fill.price,
        time: fill.time,
      }));
      imported.push({
        ...bracketOf({ side: trip.side, entryPrice: trip.entryPrice, entryTime: trip.entryTime, fills }, contractId, orders),
        id: `topstepx-${account.id}-${trip.firstFillId}`,
        account: account.name,
        symbol,
        side: trip.side,
        qty: trip.qty,
        entryTime: trip.entryTime,
        exitTime: trip.exitTime,
        entryPrice: trip.entryPrice,
        exitPrice: trip.exitPrice,
        pnl: trip.pnl,
        fees: trip.fees,
        fills,
      });
    }
  }
  return imported.sort((a, b) => a.exitTime - b.exitTime);
}

export class ProjectXAccounts {
  constructor(private readonly rest: ProjectXRest) {}

  async accounts(onlyActive = true): Promise<BrokerAccount[]> {
    const body = await this.rest.read<{ accounts?: WireAccount[] }>("/api/Account/search", {
      onlyActiveAccounts: onlyActive,
    });
    return (body.accounts ?? []).map((account) => ({
      id: account.id,
      name: account.name,
      balance: account.balance,
      canTrade: account.canTrade,
      simulated: account.simulated ?? true,
    }));
  }

  async positions(accountId: number): Promise<BrokerPosition[]> {
    const body = await this.rest.read<{ positions?: WirePosition[] }>("/api/Position/searchOpen", {
      accountId,
    });
    return (body.positions ?? []).map((position) => ({
      accountId,
      ...symbolOf(position.contractId),
      side: position.type === 2 ? "short" : "long",
      qty: position.size,
      averagePrice: position.averagePrice,
      openedAt: Date.parse(position.creationTimestamp),
    }));
  }

  async orders(accountId: number): Promise<BrokerOrder[]> {
    const body = await this.rest.read<{ orders?: WireOrder[] }>("/api/Order/searchOpen", {
      accountId,
    });
    return (body.orders ?? []).map((order) => ({
      accountId,
      ...symbolOf(order.contractId),
      side: order.side === 0 ? "buy" : "sell",
      qty: order.size,
      kind: ORDER_KINDS[order.type] ?? "other",
      price: order.limitPrice ?? order.stopPrice,
    }));
  }

  /** Round trips completed in the last `days` days, across every account. */
  /**
   * `also` names accounts ProjectX no longer lists as active whose trades are read too: those the journal already holds
   * trades from (14 Dec 2026: a Combine closed the same day, so its trade never gained its stop; a login can hold 60 or
   * more closed accounts, too many to read at every sync)
   */
  async trades(days: number, also: readonly string[] = []): Promise<{ accounts: BrokerAccount[]; trades: ImportedTrade[] }> {
    const active = await this.accounts();
    const wanted = new Set(also);
    const closed = wanted.size ? (await this.accounts(false)).filter((a) => wanted.has(a.name) && !active.some((b) => b.id === a.id)) : [];
    const accounts = [...active, ...closed];
    const startTimestamp = new Date(Date.now() - days * 86_400_000).toISOString();
    const perAccount = await Promise.all(
      accounts.map(async (account) => {
        const [body, orders] = await Promise.all([
          this.rest.read<{ trades?: WireTrade[] }>("/api/Trade/search", { accountId: account.id, startTimestamp }),
          // For each trade's stop and target; the trades are kept without them if this fails
          this.rest
            .read<{ orders?: WireHistoryOrder[] }>("/api/Order/search", { accountId: account.id, startTimestamp })
            .then((reply) => reply.orders ?? [])
            .catch((): WireHistoryOrder[] => []),
        ]);
        return tradesFromFills(account, body.trades ?? [], orders);
      }),
    );
    return { accounts: active, trades: perAccount.flat().sort((a, b) => a.exitTime - b.exitTime) };
  }
}
