"use client";

import { useSyncExternalStore } from "react";
import { EMPTY_BROKER_STATE, PaperBroker } from "./broker/paperBroker";
import type { BrokerState } from "./broker/types";
import type { SinkTrade } from "./journal/sink";
import { EMPTY_JOURNAL, EMPTY_SINK, JournalStore, type JournalTrade } from "./journal/store";
import { AutoFeed } from "./market/autoFeed";
import { onStoredChange, syncedStorage } from "./serverStore";
import { tradePlans } from "./trading/tradePlans";
import type { MarketDataFeed } from "./market/types";

export interface Runtime {
  feed: MarketDataFeed;
  broker: PaperBroker;
  journal: JournalStore;
}

let runtime: Runtime | null = null;

/**
 * The app's single market data feed, broker, and journal. The feed is chosen
 * by the server's DATA_FEED setting: live data when configured, otherwise the
 * simulator. The broker is still the paper account either way.
 * Browser only: call it from effects and event handlers, not during render.
 */
export function getRuntime(): Runtime {
  if (typeof window === "undefined") {
    throw new Error("getRuntime() is only available in the browser");
  }
  if (!runtime) {
    const feed = new AutoFeed();
    // Both save through the browser's storage to the computer (serverStore.ts)
    const broker = new PaperBroker(feed, syncedStorage);
    const journal = new JournalStore(syncedStorage);
    onStoredChange((keys) => {
      if (keys.some((k) => k.startsWith("sinktrades.journal"))) journal.reload();
    });
    // A trade placed from the box keeps the stop it went in with, so the journal reads it in R
    broker.onTradeClosed((trade) => {
      const plan = tradePlans.get()[trade.symbol];
      journal.addFromBroker(trade, "paper", plan && plan.side === trade.side ? { stop: plan.firstStop, ...(plan.firstTarget === undefined ? {} : { target: plan.firstTarget }) } : {});
    });
    runtime = { feed, broker, journal };
  }
  return runtime;
}

export function useBrokerState(): BrokerState {
  return useSyncExternalStore(
    (listener) => getRuntime().broker.subscribe(listener),
    () => getRuntime().broker.getState(),
    () => EMPTY_BROKER_STATE,
  );
}

export function useJournalTrades(): JournalTrade[] {
  return useSyncExternalStore(
    (listener) => getRuntime().journal.subscribe(listener),
    () => getRuntime().journal.getTrades(),
    () => EMPTY_JOURNAL,
  );
}

/** Risk-Sync trades in the journal, newest first. */
export function useSinkTrades(): SinkTrade[] {
  return useSyncExternalStore(
    (listener) => getRuntime().journal.subscribe(listener),
    () => getRuntime().journal.getSinkTrades(),
    () => EMPTY_SINK,
  );
}
