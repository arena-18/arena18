"use client";

import { useSyncExternalStore } from "react";
import { catchUpPlan, combine, forDevice, isLocalHost, mergeChanges, mergeLists, planSync, SCREEN_KEYS } from "./storeMerge";
import { TRADE_HEADER } from "./trading/live";
import { note, timed } from "./perfWatch";

// The browser's side of keeping settings and the journal on the computer
// (see src/server/appStore.ts). Pages still read and write this browser's
// storage, which stays as a fast copy; every write is also sent to the
// computer shortly after, and when the app opens it loads the computer's
// copy before anything is shown (StoreGate). So the same settings and journal
// appear in any browser on this computer, and they outlast clearing one.

const PREFIX = "sinktrades.";
/** Set once this browser has synced with the computer */
const SYNCED = "sinktrades:synced";
/** Keys saved here that the computer has not confirmed yet */
const UNSENT = "sinktrades:unsent";
const SEND_AFTER_MS = 400;
const RETRY_MS = 5_000;
/** The largest body a page may send while it closes */
const KEEPALIVE_LIMIT = 60_000;
/** How often a page in view asks the computer what other windows saved since */
const CATCH_UP_MS = 20_000;
/** At most this often, however often the page comes back into view */
const CATCH_UP_LEAST_MS = 2_000;
/** How long a page that could not reach the server on load waits before trying again */
const RECONNECT_MS = 3_000;

export interface StoreStatus {
  phase: "loading" | "ready";
  /** Whether the computer's copy is in use (false: this browser's only, e.g. the server could not be reached) */
  connected: boolean;
  savedAt: number | null;
  pending: number;
  error: string | null;
  /** A backup of this browser's own values, made the first time it synced */
  backup: string | null;
}

/** This page is on another of the trader's devices (the phone through Tailscale), which keeps its screen to itself */
const ownDevice = typeof location !== "undefined" && !!location.hostname && !isLocalHost(location.hostname);
/** Keys this page neither sends to the computer nor takes in from other windows (after its first sync) */
const OWN_KEYS: Set<string> = ownDevice ? SCREEN_KEYS : new Set();

let status: StoreStatus = { phase: "loading", connected: false, savedAt: null, pending: 0, error: null, backup: null };
const statusListeners = new Set<() => void>();
const setStatus = (patch: Partial<StoreStatus>) => {
  status = { ...status, ...patch };
  for (const listener of statusListeners) listener();
};

/** Called with keys whose value changed underneath the page (loaded or combined), so stores read them again */
const changeListeners = new Set<(keys: string[]) => void>();
export function onStoredChange(listener: (keys: string[]) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}
const changed = (keys: string[]) => {
  if (keys.length) for (const listener of changeListeners) listener(keys);
};

const pending = new Map<string, string>();
/** When each waiting value was changed here, to weigh it against another window's */
const changedAt = new Map<string, number>();
/** When the computer last saved each key, as far as this page knows */
const seen = new Map<string, number>();
/** The value this page last knew the computer to have for each key, to tell what this page changed */
const seenValue = new Map<string, string>();
/**
 * The values this page holds, which it reads from: the browser's storage is only a copy, as it can be full (24 Oct 2026:
 * Safari keeps 5 MB a site, counted at two bytes a character, and the saved data came to 5.7 MB; every write to it
 * failed quietly, so the page kept reading the browser's older copy, with no saved layouts and an older list of looks)
 */
const held = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | null = null;
/** The server's time this page last caught up to: values saved at or after it are asked for next (0: not loaded) */
let caughtUpTo = 0;
/** Keys whose changes from elsewhere go to the stall log (13 Dec 2026: an ended backtest morning seemed to come back) */
const WATCHED = new Set(["sinktrades.backtest.v1"]);

let catchingUp = false;
let lastCatchUp = 0;

// Another tab of this browser saved a value: read it again here at once, so
// a tab left open (the chart, say) does not keep an old copy of the journal
// and save it over what was written in the other. A value this tab is still
// sending is left; the computer combines the two when it arrives.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith(PREFIX) || pending.has(event.key)) return;
    // A copy dropped for want of room says nothing about the value
    if (event.newValue !== null) held.set(event.key, event.newValue);
    if (WATCHED.has(event.key)) note(`sync: ${event.key} from another tab`);
    changed([event.key]);
  });
}

function local(): Record<string, string> {
  const values: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) values[key] = localStorage.getItem(key) ?? "";
    }
  } catch {
    // Storage blocked
  }
  return values;
}

/**
 * Holds a value and copies it to the browser's storage; where that is full, the old copy there is dropped (making room),
 * so a load that cannot reach the computer reads nothing rather than an old value
 */
function keep(key: string, value: string): void {
  held.set(key, value);
  try {
    timed(`store save ${key.replace(PREFIX, "")} ${Math.round(value.length / 1024)}kB`, () => localStorage.setItem(key, value));
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage blocked
    }
  }
}

function readUnsent(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(UNSENT) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function writeUnsent(keys: Set<string>): void {
  try {
    if (keys.size) localStorage.setItem(UNSENT, JSON.stringify([...keys]));
    else localStorage.removeItem(UNSENT);
  } catch {
    // Storage blocked
  }
}

function schedule(ms: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void send(), ms);
}

/** This browser's storage, with every write also sent to the computer */
export const syncedStorage = {
  getItem(key: string): string | null {
    const value = held.get(key);
    if (value !== undefined) return value;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    // Held, and copied to the browser's storage where it has room (timed for the stall log, 9 Oct 2026); the
    // computer's copy gets it either way
    keep(key, value);
    if (!key.startsWith(PREFIX) || OWN_KEYS.has(key)) return;
    pending.set(key, value);
    changedAt.set(key, Date.now());
    const unsent = readUnsent();
    unsent.add(key);
    writeUnsent(unsent);
    setStatus({ pending: pending.size });
    schedule(SEND_AFTER_MS);
  },
};

async function send(closing = false): Promise<void> {
  if (!pending.size || status.phase !== "ready" || !status.connected) return;
  const values = Object.fromEntries(pending);
  const when = new Map([...changedAt]);
  pending.clear();
  const base = Object.fromEntries(Object.keys(values).map((k) => [k, seen.get(k) ?? 0]));
  const body = JSON.stringify({ values, base });
  try {
    const response = await fetch("/api/store", {
      method: "POST",
      headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
      body,
      keepalive: closing && body.length < KEEPALIVE_LIMIT,
    });
    const reply = (await response.json()) as {
      ok: boolean;
      error?: string;
      savedAt?: Record<string, number>;
      conflicts?: Record<string, { value: string | null; savedAt: number }>;
    };
    if (!reply.ok) throw new Error(reply.error ?? "Could not save.");
    for (const [key, at] of Object.entries(reply.savedAt ?? {})) {
      seen.set(key, at);
      seenValue.set(key, values[key]);
    }
    // Another window saved these since this one read them. The journal's lists are combined, trade
    // by trade; settings keep each window's own changes, and where both changed the same setting,
    // the later change. The result is sent again unless it is exactly what the other window saved.
    const updated: string[] = [];
    for (const [key, theirs] of Object.entries(reply.conflicts ?? {})) {
      const base = seenValue.get(key);
      seen.set(key, theirs.savedAt);
      if (theirs.value !== null) seenValue.set(key, theirs.value);
      if (pending.has(key)) continue;
      const mine = values[key];
      let next = mine;
      if (theirs.value !== null) {
        const mineIsNewer = (when.get(key) ?? 0) > theirs.savedAt;
        next = mergeLists(key, base, mine, theirs.value, mineIsNewer) ?? combine(key, mine, theirs.value) ?? mergeText(base, mine, theirs.value, mineIsNewer);
      }
      if (next !== mine) {
        keep(key, next);
        updated.push(key);
        if (WATCHED.has(key)) note(`sync: ${key} merged with another window's save`);
      }
      if (next !== theirs.value) pending.set(key, next);
    }
    const unsent = readUnsent();
    for (const key of Object.keys(values)) {
      if (pending.has(key)) continue;
      unsent.delete(key);
      if (changedAt.get(key) === when.get(key)) changedAt.delete(key);
    }
    writeUnsent(unsent);
    setStatus({ savedAt: Date.now(), pending: pending.size, error: null });
    changed(updated);
    if (pending.size) schedule(SEND_AFTER_MS);
  } catch (error) {
    for (const [key, value] of Object.entries(values)) if (!pending.has(key)) pending.set(key, value);
    setStatus({ pending: pending.size, error: error instanceof Error ? `Not saved to the computer yet: ${error.message}` : "Not saved to the computer yet." });
    schedule(RETRY_MS);
  }
}

/** Settings saved as JSON, merged change by change; without a common starting point, the later change wins */
function mergeText(base: string | undefined, mine: string, theirs: string, mineIsNewer: boolean): string {
  try {
    if (base === undefined) throw new Error();
    return JSON.stringify(mergeChanges(JSON.parse(base), JSON.parse(mine), JSON.parse(theirs), mineIsNewer));
  } catch {
    return mineIsNewer ? mine : theirs;
  }
}

async function fetchJson<T>(url: string, init: RequestInit = {}, ms = 5_000): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try {
    return (await (await fetch(url, { ...init, signal: controller.signal })).json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Takes in what other windows (another browser, or a change made on the computer's copy) saved since this page last
 * asked, so a page left open does not show an old copy until it is reloaded (24 Oct 2026). Asked every 20 s while the
 * page is in view and as it comes back into view. The page's own `seen` times are left as they were, so its next save
 * of such a key still comes back as a conflict and is merged, as before, for whatever holds the value in memory
 */
async function catchUp(): Promise<void> {
  if (status.phase !== "ready" || !status.connected || !caughtUpTo || catchingUp) return;
  if (document.visibilityState !== "visible" || Date.now() - lastCatchUp < CATCH_UP_LEAST_MS) return;
  catchingUp = true;
  lastCatchUp = Date.now();
  try {
    const reply = await fetchJson<{ ok: boolean; values?: Record<string, string>; savedAt?: Record<string, number>; now?: number }>(
      `/api/store?after=${caughtUpTo}`,
      { cache: "no-store" },
    );
    if (!reply.ok || !reply.values || typeof reply.now !== "number") return;
    const keys = Object.keys(reply.values);
    const own = Object.fromEntries(keys.map((key) => [key, syncedStorage.getItem(key) ?? undefined]));
    const sending = new Set([...readUnsent(), ...pending.keys()]);
    const take = catchUpPlan({ values: reply.values, savedAt: reply.savedAt ?? {} }, Object.fromEntries(seen), own, sending);
    for (const key of OWN_KEYS) delete take[key];
    for (const [key, value] of Object.entries(take)) keep(key, value);
    for (const key of Object.keys(take)) if (WATCHED.has(key)) note(`sync: ${key} taken from another window`);
    caughtUpTo = reply.now;
    changed(Object.keys(take));
  } catch {
    // Not reached this time; the next asks again from the same moment
  } finally {
    catchingUp = false;
  }
}

let loading: Promise<void> | null = null;

/**
 * Loads the computer's copy into this browser before the app shows anything.
 * The first time a browser syncs, what it had of its own is kept in a backup
 * file first. If the computer cannot be reached, the app runs on this
 * browser's copy, saving nothing there, and tries again every 3 s.
 */
export function hydrate(): Promise<void> {
  loading ??= (async () => {
    if (await connect()) return;
    // The server could not be reached (24 Oct 2026: a page reloaded a second after the app restarted ran on this
    // browser's own copy until reloaded again): keep trying, and meet the computer's copy as a reload would once it
    // answers, what this page saved meanwhile going up with it (planSync's unsent keys)
    const retry = () =>
      setTimeout(() => {
        void connect().then((ok) => {
          if (!ok) retry();
        });
      }, RECONNECT_MS);
    retry();
  })();
  return loading;
}

/** Loads the computer's copy and brings this browser's together with it; false when the server could not be reached */
async function connect(): Promise<boolean> {
  let computer: Record<string, string>;
  let savedAt: Record<string, number>;
  let serverNow: number;
  try {
    // Everything saved, a few MB: a server just restarted can take a few seconds
    const reply = await fetchJson<{ ok: boolean; values?: Record<string, string>; savedAt?: Record<string, number>; now?: number }>(
      "/api/store",
      { cache: "no-store" },
      15_000,
    );
    if (!reply.ok || !reply.values) throw new Error();
    computer = reply.values;
    savedAt = reply.savedAt ?? {};
    serverNow = reply.now ?? Date.now();
  } catch {
    setStatus({ phase: "ready", connected: false, error: "Could not reach this app's server, so this browser's own copy is in use until it answers. Trying again." });
    return false;
  }
  for (const [key, at] of Object.entries(savedAt)) seen.set(key, at);
  for (const [key, value] of Object.entries(computer)) seenValue.set(key, value);

  // What this page holds counts over the browser's copy: written while the server could not be reached, it may not have
  // fitted there
  const browser = { ...local(), ...Object.fromEntries(held) };
  let first = false;
  try {
    first = !localStorage.getItem(SYNCED);
  } catch {
    first = true;
  }
  let backup: string | null = null;
  // Keep what this browser had before its values meet the computer's
  if (first && Object.keys(browser).length && Object.keys(computer).length) {
    try {
      const reply = await fetchJson<{ ok: boolean; file?: string }>("/api/store/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
        body: JSON.stringify({ label: `browser ${location.host}`, values: browser }),
      });
      if (!reply.ok) throw new Error();
      backup = reply.file ?? null;
    } catch {
      setStatus({ phase: "ready", connected: false, error: "Could not keep a backup of this browser's settings, so they were not synced yet. Trying again." });
      return false;
    }
  }

  const plan = forDevice(planSync(computer, browser, first, readUnsent()), OWN_KEYS, first, browser);
  for (const [key, value] of Object.entries(plan.toBrowser)) keep(key, value);
  // Every value the computer keeps is held, so nothing is read from an old copy in a browser storage left full
  for (const [key, value] of Object.entries(computer)) if (!held.has(key)) held.set(key, browser[key] ?? value);
  try {
    localStorage.setItem(SYNCED, "1");
  } catch {
    // Storage blocked
  }
  for (const [key, value] of Object.entries(plan.toComputer)) pending.set(key, value);
  setStatus({ phase: "ready", connected: true, backup, pending: pending.size, savedAt: Object.keys(savedAt).length ? Math.max(...Object.values(savedAt)) : null });
  changed(Object.keys(plan.toBrowser));
  if (pending.size) void send();
  caughtUpTo = serverNow;
  setInterval(() => void catchUp(), CATCH_UP_MS);
  return true;
}

if (typeof window !== "undefined") {
  // Send what is waiting when the page is hidden or closed, and catch up with other windows as it comes back
  window.addEventListener("pagehide", () => void send(true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void send(true);
    else void catchUp();
  });
  window.addEventListener("focus", () => void catchUp());
}

export function useStoreStatus(): StoreStatus {
  return useSyncExternalStore(
    (listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    () => status,
    () => status,
  );
}
