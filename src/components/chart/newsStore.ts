"use client";

import { useSyncExternalStore } from "react";
import { newsMoments, type NewsEvent, type NewsMoment } from "@/lib/news/news";

// The US red folder news the page shows (src/lib/news/news.ts, /api/news): loaded once from 2018 (older than most kept
// minutes) to a few weeks ahead, read again every 30 minutes while a page is open, shared by every chart. And a
// wall clock ticking every 15 s, so the news chip counts down on a live chart with no price moving.

const FROM = Date.UTC(2018, 0, 1) / 1000;
const AHEAD = 28 * 86_400;
const EVERY = 30 * 60_000;

let moments: NewsMoment[] = [];
let error: string | null = null;
let loadedAt = 0;
let loading = false;
const listeners = new Set<() => void>();

async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    const to = Math.floor(Date.now() / 1000) + AHEAD;
    const response = await fetch(`/api/news?from=${FROM}&to=${to}`, { cache: "no-store" });
    const body = (await response.json()) as { ok: boolean; events?: NewsEvent[]; error?: string | null };
    if (body.ok && body.events) {
      moments = newsMoments(body.events);
      error = body.error ?? null;
    } else error = body.error ?? "The news did not load";
  } catch (e) {
    error = (e as Error).message;
  } finally {
    loading = false;
    loadedAt = Date.now();
    for (const listener of listeners) listener();
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
function subscribeNews(listener: () => void): () => void {
  listeners.add(listener);
  if (Date.now() - loadedAt > EVERY) void load();
  timer ??= setInterval(() => void load(), EVERY);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const EMPTY: NewsMoment[] = [];
/** Every red news moment from 2021 to a few weeks ahead, oldest first */
export function useNewsMoments(): NewsMoment[] {
  return useSyncExternalStore(subscribeNews, () => moments, () => EMPTY);
}

/** The red news loaded so far, outside React (dealing a session) */
export function newsMomentsNow(): NewsMoment[] {
  return moments;
}

export function newsError(): string | null {
  return error;
}

// ── The wall clock ──
let clock = 0;
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;
function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (!clockTimer) {
    const tick = () => {
      clock = Math.floor(Date.now() / 15_000) * 15;
      for (const l of clockListeners) l();
    };
    tick();
    clockTimer = setInterval(tick, 15_000);
  }
  return () => {
    clockListeners.delete(listener);
    if (!clockListeners.size && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

/** Unix seconds, to the 15 s */
export function useWallClock(): number {
  return useSyncExternalStore(subscribeClock, () => clock, () => 0);
}
