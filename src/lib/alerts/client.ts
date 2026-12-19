"use client";

import { useSyncExternalStore } from "react";
import { getRuntime } from "../runtime";
import { TRADE_HEADER } from "../trading/live";
import { newWatcher, watch, type Alert, type AlertEvent } from "./alerts";

// The page's side of the price alerts: reads them and what went off from the server every couple of seconds, tells the
// page when one goes off (the banner, the sound, a notification), and on simulated prices watches the simulator itself,
// since the server has no prices then (src/server/alerts.ts).

export interface AlertsState {
  loaded: boolean;
  alerts: Alert[];
  /** What went off, newest last, as far back as the server keeps */
  events: AlertEvent[];
  seq: number;
  /** The server watches live prices itself; otherwise this page watches the simulator */
  watching: boolean;
  problem: string | null;
  /** The newest fire this browser has looked at in the alerts list */
  seen: number;
}

const POLL_MS = 2_000;
const SEEN_KEY = "st.alerts.seen";

let current: AlertsState = { loaded: false, alerts: [], events: [], seq: 0, watching: false, problem: null, seen: 0 };
const listeners = new Set<() => void>();
const fireListeners = new Set<(event: AlertEvent) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
/** Fires older than the page's first read are history, not news: only newer ones ring */
let rungUpTo: number | null = null;

function publish(next: Partial<AlertsState>): void {
  current = { ...current, ...next };
  for (const l of listeners) l();
}

function readSeen(): number {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
}

type Answer = { ok: boolean; alerts?: Alert[]; events?: AlertEvent[]; seq?: number; watching?: boolean; problem?: string | null; error?: string };

function take(answer: Answer): void {
  if (!answer.ok || !answer.alerts) return;
  const events = [...current.events, ...(answer.events ?? []).filter((e) => !current.events.some((x) => x.seq === e.seq))].slice(-200);
  const seq = answer.seq ?? current.seq;
  // An alert moved, switched on again or new reads its cross from the next price, so a line dragged across the price
  // does not go off at once
  for (const a of answer.alerts) {
    const was = current.alerts.find((x) => x.id === a.id);
    if (!was || JSON.stringify(was.target) !== JSON.stringify(a.target) || was.active !== a.active) local.watcher.last.delete(a.id);
  }
  publish({
    loaded: true,
    alerts: answer.alerts,
    events,
    seq,
    watching: !!answer.watching,
    problem: answer.problem ?? null,
    ...(current.loaded ? {} : { seen: readSeen() }),
  });
  if (rungUpTo === null) rungUpTo = seq;
  for (const event of events) {
    if (event.seq <= rungUpTo) continue;
    rungUpTo = event.seq;
    for (const l of fireListeners) l(event);
  }
  watchLocally();
}

async function poll(): Promise<void> {
  try {
    const response = await fetch(`/api/alerts?after=${current.events.at(-1)?.seq ?? 0}`, { cache: "no-store" });
    take((await response.json()) as Answer);
  } catch {
    // The server restarting: try again next time
  }
}

async function send(body: Record<string, unknown>): Promise<string | null> {
  try {
    const response = await fetch("/api/alerts", {
      method: "POST",
      headers: { "content-type": "application/json", [TRADE_HEADER]: "1" },
      body: JSON.stringify({ ...body, after: current.events.at(-1)?.seq ?? 0 }),
    });
    const answer = (await response.json()) as Answer;
    if (!answer.ok) return answer.error ?? "The alert could not be saved.";
    take(answer);
    return null;
  } catch {
    return "The app's server could not be reached.";
  }
}

function start(): void {
  if (timer || typeof window === "undefined") return;
  void poll();
  timer = setInterval(() => void poll(), POLL_MS);
}

export function useAlerts(): AlertsState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      start();
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

/** Told of each alert going off while the page is open */
export function onAlertFired(listener: (event: AlertEvent) => void): () => void {
  fireListeners.add(listener);
  start();
  return () => fireListeners.delete(listener);
}

export const saveAlert = (alert: Alert) => send({ action: "set", alert });
export const removeAlerts = (ids: string[]) => send({ action: "remove", ids });
export const clearAlertHistory = () => send({ action: "clear" });

/** The alerts list was looked at: its fires are no longer new */
export function markAlertsSeen(): void {
  if (current.seq <= current.seen) return;
  try {
    localStorage.setItem(SEEN_KEY, String(current.seq));
  } catch {
    // Storage full or off: the count stays
  }
  publish({ seen: current.seq });
}

export function newAlertId(): string {
  return `alert-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ── Watching the simulator, when the server cannot ──

const local = { watcher: newWatcher(), feeds: new Map<string, () => void>(), sent: new Set<string>() };

function watchLocally(): void {
  const wanted = current.watching ? new Set<string>() : new Set(current.alerts.filter((a) => a.active).map((a) => a.symbol));
  for (const [symbol, stop] of local.feeds) {
    if (wanted.has(symbol)) continue;
    stop();
    local.feeds.delete(symbol);
  }
  for (const symbol of wanted) {
    if (local.feeds.has(symbol)) continue;
    local.feeds.set(
      symbol,
      getRuntime().feed.subscribeQuote(symbol, (quote) => {
        for (const { alert, level } of watch(local.watcher, current.alerts, symbol, quote.price, quote.time)) {
          // One report a fire, whatever prices come in before the server answers
          const key = `${alert.id}:${alert.fired}`;
          if (local.sent.has(key)) continue;
          local.sent.add(key);
          void send({ action: "fire", id: alert.id, seen: alert.fired, price: quote.price, level });
        }
      }),
    );
  }
}
