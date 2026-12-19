"use client";

import type { Fill } from "./broker/types";
import type { JournalStore } from "./journal/store";

// Browser side of the read-only broker connection: asks this app's server
// for the trader's accounts and completed trades.

export interface BrokerPositionView {
  symbol: string;
  contract: string;
  side: "long" | "short";
  qty: number;
  averagePrice: number;
  openedAt: number;
}

export interface BrokerOrderView {
  symbol: string;
  contract: string;
  side: "buy" | "sell";
  qty: number;
  kind: string;
  price: number | null;
}

export interface BrokerAccountView {
  id: number;
  name: string;
  balance: number;
  canTrade: boolean;
  simulated: boolean;
  positions: BrokerPositionView[];
  orders: BrokerOrderView[];
}

export interface BrokerAccountsReply {
  connected: boolean;
  broker?: string;
  accounts: BrokerAccountView[];
  error?: string;
}

interface ImportedTrade {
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
  /** Missing when the broker did not report them */
  fees?: number;
  fills: Fill[];
}

interface TradeSource {
  broker: "TopstepX" | "Tradovate";
  connected: boolean;
  trades: ImportedTrade[];
  error?: string;
  since?: { account: string; since: number }[];
  unknownSymbols?: string[];
}

export interface SourceResult {
  broker: "TopstepX" | "Tradovate";
  found: number;
  added: number;
  accounts: number;
  error?: string;
  /** Tradovate: the earliest day the app has saved fills from */
  since?: number;
  unknownSymbols?: string[];
}

export type SyncResult =
  | { state: "not-connected" }
  | { state: "done"; sources: SourceResult[] }
  | { state: "failed"; message: string };

const SOURCE = { TopstepX: "topstepx", Tradovate: "tradovate" } as const;

export async function fetchBrokerAccounts(): Promise<BrokerAccountsReply> {
  try {
    const response = await fetch("/api/broker/accounts");
    return (await response.json()) as BrokerAccountsReply;
  } catch {
    return { connected: false, accounts: [], error: "Could not reach the app's server" };
  }
}

/** Copies completed broker trades (TopstepX and Tradovate) into the journal. Safe to run as often as you like. */
export async function syncBrokerTrades(journal: JournalStore, days = 90): Promise<SyncResult> {
  let body: { sources?: TradeSource[]; error?: string };
  try {
    // TopstepX accounts the journal holds trades from in the period, so one closed since still syncs
    const since = Date.now() - days * 86_400_000;
    const held = [...new Set(journal.getTrades().filter((t) => t.source === "topstepx" && t.account && t.exitTime >= since).map((t) => t.account!))];
    const also = held.length ? `&accounts=${encodeURIComponent(held.join(","))}` : "";
    body = await (await fetch(`/api/broker/trades?days=${days}${also}`)).json();
  } catch {
    return { state: "failed", message: "Could not reach the app's server" };
  }
  if (body.error) return { state: "failed", message: body.error };
  const sources = (body.sources ?? []).filter((source) => source.connected || source.error);
  if (sources.length === 0) return { state: "not-connected" };
  return {
    state: "done",
    sources: sources.map((source) => {
      const trades = source.trades ?? [];
      const added = journal.importTrades(trades.map((trade) => ({ ...trade, source: SOURCE[source.broker] })));
      const since = source.since?.length ? Math.min(...source.since.map((s) => s.since)) : undefined;
      return {
        broker: source.broker,
        found: trades.length,
        added,
        accounts: new Set(trades.map((trade) => trade.account)).size,
        ...(source.error ? { error: source.error } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(source.unknownSymbols?.length ? { unknownSymbols: source.unknownSymbols } : {}),
      };
    }),
  };
}
