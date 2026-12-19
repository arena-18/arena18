"use client";

import { useEffect, useState } from "react";
import { createPersistentStore, usePersistentStore } from "./persistentStore";
import { onStoredChange, syncedStorage } from "./serverStore";

// When the trader last downloaded a backup, and whether it is time for another. Everything is saved on this computer
// alone, so a lost or replaced computer loses the journal unless a backup file is kept somewhere else. The app only
// says so (a dot on Settings, a line on its Your data card); it never backs up anywhere by itself.

export interface BackupRecord {
  /** When a backup was last downloaded here, or restored from */
  lastAt: number | null;
}

export const backupStore = createPersistentStore<BackupRecord>("sinktrades.backup.v1", { lastAt: null });

/** A backup older than this is due again */
export const BACKUP_EVERY_DAYS = 14;
const DAY_MS = 86_400_000;

/** What would be lost with the computer: the journal's trades and ideas, and the backtests */
export const WORK_KEYS = ["sinktrades.journal.v1", "sinktrades.journal.sink.v1", "sinktrades.backtest.v1"];

/** How many records a saved value holds: a list's items, or the items of every list an object holds */
export function recordsIn(raw: string | null): number {
  if (!raw) return 0;
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) return value.length;
    if (!value || typeof value !== "object") return 0;
    return Object.values(value).reduce<number>((sum, part) => sum + (Array.isArray(part) ? part.length : 0), 0);
  } catch {
    return 0;
  }
}

export type BackupState = "nothing" | "never" | "due" | "fresh";

/** Nothing to lose yet, never backed up, due again, or backed up lately */
export function backupState(lastAt: number | null, records: number, now: number): BackupState {
  if (records <= 0) return "nothing";
  if (lastAt === null) return "never";
  return now - lastAt > BACKUP_EVERY_DAYS * DAY_MS ? "due" : "fresh";
}

/** "today", "yesterday", "12 days ago" */
export function daysAgo(at: number, now: number): string {
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  return days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

export function noteBackup(now = Date.now()): void {
  backupStore.set({ lastAt: now });
}

/** The state now, read once the page is running (null before) and again as the journal or backtests change */
export function useBackup(): { state: BackupState; lastAt: number | null; now: number } | null {
  const { lastAt } = usePersistentStore(backupStore);
  const [seen, setSeen] = useState<{ records: number; now: number } | null>(null);
  useEffect(() => {
    const read = () => setSeen({ records: WORK_KEYS.reduce((sum, key) => sum + recordsIn(syncedStorage.getItem(key)), 0), now: Date.now() });
    read();
    return onStoredChange((keys) => {
      if (keys.some((key) => WORK_KEYS.includes(key))) read();
    });
  }, []);
  return seen ? { state: backupState(lastAt, seen.records, seen.now), lastAt, now: seen.now } : null;
}
