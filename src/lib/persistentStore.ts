"use client";

import { useSyncExternalStore } from "react";
import { onStoredChange, syncedStorage } from "./serverStore";

export interface PersistentStore<T> {
  get(): T;
  set(next: T | ((previous: T) => T)): void;
  subscribe(listener: () => void): () => void;
  readonly defaults: T;
}

/**
 * A small value shared by every component that reads it, kept in this
 * browser's storage and on the computer (serverStore.ts).
 */
export function createPersistentStore<T extends object>(key: string, defaults: T): PersistentStore<T> {
  let value: T | null = null;
  const listeners = new Set<() => void>();
  // Read again when the computer's copy arrives or another window's change is combined in
  if (typeof window !== "undefined") {
    onStoredChange((keys) => {
      if (!keys.includes(key)) return;
      value = null;
      for (const listener of listeners) listener();
    });
  }

  const read = (): T => {
    if (value) return value;
    try {
      const raw = syncedStorage.getItem(key);
      value = raw ? { ...defaults, ...(JSON.parse(raw) as Partial<T>) } : defaults;
    } catch {
      value = defaults;
    }
    return value;
  };

  return {
    defaults,
    get: read,
    set(next) {
      value = typeof next === "function" ? next(read()) : next;
      syncedStorage.setItem(key, JSON.stringify(value));
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function usePersistentStore<T>(store: PersistentStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, () => store.defaults);
}

const noopSubscribe = () => () => {};

/** False on the server and during hydration, true once running in the browser. */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
