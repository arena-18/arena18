import fs from "node:fs";
import path from "node:path";
import { afterFiring, alertText, EVENTS_KEPT, newWatcher, watch, type Alert, type AlertEvent, type Watcher } from "@/lib/alerts/alerts";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { dataFile } from "./dataDir";
import { getProjectX } from "./projectx";
import { feedProvider, readConfig } from "./projectx/config";

// Server only. The trader's price alerts, kept in .data/alerts.json, and watched here on ProjectX's live trades whether
// or not a page is open. On simulated prices the simulator runs in the page, so the page watches and tells the server
// when one goes off (`fire`). Pages read the alerts and what went off from /api/alerts.

const FILE = dataFile("alerts.json");

interface Saved {
  alerts: Alert[];
  events: AlertEvent[];
  seq: number;
}

interface State extends Saved {
  watcher: Watcher;
  feeds: Map<string, Promise<() => void>>;
  problem: string | null;
}

const store = globalThis as typeof globalThis & { __sinktradesAlerts?: State };

function load(): Saved {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Saved>;
    return {
      alerts: Array.isArray(data.alerts) ? data.alerts : [],
      events: Array.isArray(data.events) ? data.events : [],
      seq: typeof data.seq === "number" ? data.seq : 0,
    };
  } catch {
    return { alerts: [], events: [], seq: 0 };
  }
}

function state(): State {
  store.__sinktradesAlerts ??= { ...load(), watcher: newWatcher(), feeds: new Map(), problem: null };
  return store.__sinktradesAlerts;
}

function save(): void {
  const s = state();
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const temporary = `${FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ alerts: s.alerts, events: s.events, seq: s.seq } satisfies Saved));
    fs.renameSync(temporary, FILE);
  } catch (error) {
    console.error("[alerts] could not save", error);
  }
}

/** Whether the server watches the prices itself (live prices set up), or leaves it to the page (the simulator) */
export function serverWatches(): boolean {
  return feedProvider() === "projectx" && !("missing" in readConfig());
}

export function alertsNow(after: number): { alerts: Alert[]; events: AlertEvent[]; seq: number; watching: boolean; problem: string | null } {
  const s = state();
  if (serverWatches()) watchPrices();
  return { alerts: s.alerts, events: s.events.filter((e) => e.seq > after), seq: s.seq, watching: serverWatches(), problem: s.problem };
}

/** An alert added or changed (its line moved, its condition or note changed, switched on again) */
export function setAlert(alert: Alert): void {
  const s = state();
  const was = s.alerts.find((a) => a.id === alert.id);
  // A cross is read again from the next price, so a line moved across the price does not go off at once
  s.watcher.last.delete(alert.id);
  s.watcher.levels.delete(alert.id);
  s.alerts = was ? s.alerts.map((a) => (a.id === alert.id ? { ...alert, fired: was.fired, ...(was.firedAt ? { firedAt: was.firedAt } : {}) } : a)) : [...s.alerts, alert];
  save();
  if (serverWatches()) watchPrices();
}

export function removeAlerts(ids: readonly string[]): void {
  const s = state();
  const gone = new Set(ids);
  s.alerts = s.alerts.filter((a) => !gone.has(a.id));
  for (const id of ids) {
    s.watcher.last.delete(id);
    s.watcher.levels.delete(id);
  }
  save();
  if (serverWatches()) watchPrices();
}

export function clearEvents(): void {
  state().events = [];
  save();
}

function fire(alert: Alert, price: number, level: number, atMs: number): AlertEvent {
  const s = state();
  const info = getSymbol(alert.symbol);
  const event: AlertEvent = {
    seq: ++s.seq,
    alertId: alert.id,
    symbol: alert.symbol,
    at: atMs,
    price,
    level,
    text: alertText(alert, (p) => formatPrice(p, info)),
    note: alert.note,
  };
  s.alerts = s.alerts.map((a) => (a.id === alert.id ? afterFiring(a, atMs) : a));
  s.events = [...s.events, event].slice(-EVENTS_KEPT);
  return event;
}

/**
 * A page watching the simulator says an alert went off. Taken only if the alert is still on and has gone off as many
 * times as the page last saw, so two windows on the same prices make one.
 */
export function fireFromPage(id: string, seen: number, price: number, level: number): AlertEvent | null {
  if (serverWatches()) return null;
  const alert = state().alerts.find((a) => a.id === id);
  if (!alert || !alert.active || alert.fired !== seen) return null;
  const event = fire(alert, price, level, Date.now());
  save();
  return event;
}

/** Subscribes to the markets with an alert on, and lets go of the others */
function watchPrices(): void {
  const s = state();
  const wanted = new Set(s.alerts.filter((a) => a.active).map((a) => a.symbol));
  for (const [symbol, subscription] of s.feeds) {
    if (wanted.has(symbol)) continue;
    s.feeds.delete(symbol);
    void subscription.then((stop) => stop()).catch(() => {});
  }
  for (const symbol of wanted) {
    if (s.feeds.has(symbol)) continue;
    const subscription = getProjectX().hub.subscribe(symbol, (trade) => {
      const now = state();
      const fired = watch(now.watcher, now.alerts, symbol, trade.price, trade.time * 1000);
      if (!fired.length) return;
      for (const { alert, level } of fired) {
        const event = fire(alert, trade.price, level, Math.round(trade.time * 1000));
        console.log(`[alerts] ${event.text} at ${trade.price}`);
      }
      save();
    });
    s.feeds.set(symbol, subscription);
    subscription
      .then(() => {
        state().problem = null;
      })
      .catch((error: unknown) => {
        s.feeds.delete(symbol);
        s.problem = `No live prices for ${symbol}: ${error instanceof Error ? error.message : "unknown"}. Its alerts wait.`;
      });
  }
}

/** Starts watching at the server's start (instrumentation.ts), so alerts set before a restart carry on */
export function startAlerts(): void {
  if (serverWatches()) watchPrices();
}
