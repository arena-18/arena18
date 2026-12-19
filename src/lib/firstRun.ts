// The first run (5 Dec 2026, from the public edition's plan: a first launch that walks a new person through the app):
// shown once on a fresh install, never over someone's own saved work, and again from Settings.

import { createPersistentStore } from "@/lib/persistentStore";

export const FIRST_RUN_KEY = "sinktrades.firstrun.v1";

export interface FirstRunState {
  /** Finished or skipped; the time it was */
  doneAt: number | null;
}

export const firstRunStore = createPersistentStore<FirstRunState>(FIRST_RUN_KEY, { doneAt: null });

/**
 * Whether the first run opens by itself: only when nothing says it has been seen and the app holds none of the
 * person's own settings yet (an install from before it existed has the Trade page's saved, and is left alone).
 */
export function firstRunDue(savedFirstRun: string | null, savedTrade: string | null): boolean {
  if (savedTrade !== null) return false;
  if (savedFirstRun === null) return true;
  try {
    return !(JSON.parse(savedFirstRun) as Partial<FirstRunState>).doneAt;
  } catch {
    return true;
  }
}

/** The markets offered first, micros then minis, in the order people trade them */
export const FIRST_MARKETS = ["MNQ", "MES", "MYM", "M2K", "MCL", "MGC", "NQ", "ES", "YM", "RTY", "CL", "GC"] as const;

/** Risk a trade offered as one press; any other is typed */
export const FIRST_RISKS = [100, 150, 200, 300, 500] as const;

/** A typed risk read as whole dollars from $10 to $10,000, or null */
export function riskOf(typed: string): number | null {
  const value = Number(typed.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(value)) return null;
  const whole = Math.round(value);
  return whole >= 10 && whole <= 10_000 ? whole : null;
}
