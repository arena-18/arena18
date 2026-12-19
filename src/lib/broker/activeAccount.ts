"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { getRuntime } from "../runtime";
import { TRADE_HEADER, type LiveAccount } from "../trading/live";
import { EMPTY_BROKER_STATE } from "./paperBroker";
import { LiveBroker } from "./liveBroker";
import type { Broker, BrokerState } from "./types";

// Which account the chart trades. It starts on the paper account every time
// the app opens, so a real account is always a deliberate choice.

export const PAPER = "paper";
const ACCOUNTS_REFRESH_MS = 60_000;

/** A Tradovate login the trader has signed in with (Lucid, Tradeify) */
export interface TradovateLogin {
  id: string;
  name: string | null;
  /** Unix milliseconds */
  expiresAt: number;
  accounts: number;
}

interface AccountsView {
  loaded: boolean;
  /** LIVE_TRADING=on in .env.local */
  enabled: boolean;
  accounts: LiveAccount[];
  tradovate: TradovateLogin[];
  error: string | null;
}

let activeKey = PAPER;
let accountsView: AccountsView = { loaded: false, enabled: false, accounts: [], tradovate: [], error: null };
const listeners = new Set<() => void>();
const liveBrokers = new Map<string, LiveBroker>();
let loading: Promise<void> | null = null;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function selectAccount(key: string): void {
  activeKey = key;
  notify();
}

/**
 * Asks the server which real accounts there are. `fresh` waits out a request
 * already under way and asks again, for when something has just changed.
 */
export async function loadAccounts(fresh = false): Promise<void> {
  if (fresh && loading) await loading;
  loading ??= (async () => {
    try {
      const reply = (await (await fetch("/api/trade/accounts")).json()) as {
        ok: boolean;
        enabled?: boolean;
        accounts?: LiveAccount[];
        tradovate?: TradovateLogin[];
        error?: string;
      };
      accountsView = reply.ok
        ? {
            loaded: true,
            enabled: Boolean(reply.enabled),
            accounts: reply.accounts ?? [],
            tradovate: reply.tradovate ?? [],
            error: null,
          }
        : { ...accountsView, loaded: true, error: reply.error ?? "Could not list your accounts." };
    } catch {
      accountsView = { ...accountsView, loaded: true, error: "Could not reach this app's server." };
    } finally {
      loading = null;
      // An account that disappeared can no longer be the one traded
      if (activeKey !== PAPER && !accountsView.accounts.some((a) => a.key === activeKey)) activeKey = PAPER;
      notify();
    }
  })();
  return loading;
}

async function postTrade(action: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(`/api/trade/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as { ok: boolean; error?: string };
  } catch {
    return { ok: false, error: "Could not reach this app's server." };
  }
}

/**
 * Opens a Chrome window at Tradovate's sign-in page and waits while the
 * trader signs in there. Resolves to an error message, or null once signed in.
 */
export async function signInTradovate(): Promise<string | null> {
  const reply = await postTrade("tradovate-signin");
  await loadAccounts(true);
  return reply.ok ? null : (reply.error ?? "Tradovate sign-in did not finish.");
}

export async function signOutTradovate(sessionId: string): Promise<void> {
  await postTrade("tradovate-signout", { session: sessionId });
  await loadAccounts(true);
}

export function useAccounts(): AccountsView {
  useEffect(() => {
    void loadAccounts();
    const timer = setInterval(() => void loadAccounts(), ACCOUNTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => accountsView,
    () => accountsView,
  );
}

function brokerFor(key: string): { broker: Broker; account: LiveAccount | null } {
  const account = key === PAPER ? undefined : accountsView.accounts.find((a) => a.key === key);
  if (!account) return { broker: getRuntime().broker, account: null };
  let broker = liveBrokers.get(key);
  if (!broker) {
    broker = new LiveBroker(account, getRuntime().feed);
    liveBrokers.set(key, broker);
  }
  return { broker, account };
}

/** The broker of the account being traded now, paper or real: for event handlers, not render */
export function currentBroker(): Broker {
  return brokerFor(activeKey).broker;
}

/** The key of the account being traded now: "paper", or a real account's */
export function currentAccountKey(): string {
  return activeKey === PAPER || !accountsView.accounts.some((a) => a.key === activeKey) ? PAPER : activeKey;
}

const noopSubscribe = () => () => {};

/** The account the chart trades, its broker, and its current state. */
export function useTrading(): { broker: Broker | null; account: LiveAccount | null; state: BrokerState; enabled: boolean } {
  const key = useSyncExternalStore(
    subscribe,
    () => activeKey,
    () => PAPER,
  );
  const view = useSyncExternalStore(
    subscribe,
    () => accountsView,
    () => accountsView,
  );
  const isClient = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const target = isClient ? brokerFor(key) : null;
  const broker = target?.broker ?? null;
  // Stable per broker: a new subscribe function each render would restart a live account's polling
  const subscribeBroker = useCallback(
    (listener: () => void) => (broker ? broker.subscribe(listener) : () => {}),
    [broker],
  );
  const snapshot = useCallback(() => broker?.getState() ?? EMPTY_BROKER_STATE, [broker]);
  const state = useSyncExternalStore(subscribeBroker, snapshot, () => EMPTY_BROKER_STATE);
  return { broker, account: target?.account ?? null, state, enabled: view.enabled };
}
