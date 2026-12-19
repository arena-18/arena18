"use client";

import { useSyncExternalStore } from "react";

// Whether a newer version is out, for Settings and the dot beside it in the bar (src/server/update.ts asks GitHub).

export interface UpdateStatus {
  version: string;
  latest: string | null;
  newer: boolean;
  /** The line that updates this copy */
  command: string;
  /** "darwin arm64", for a problem report */
  system: string;
}

/** Whether version `a` ("0.2.0") is later than `b` */
export function newerVersion(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** A new report on GitHub with the version and system filled in, which the person reads before sending */
export function reportUrl(status: UpdateStatus | null): string {
  const about = status ? `\n\n---\nArena 18 ${status.version} on ${status.system}` : "";
  const body = `What happened:\n\nWhat you expected:\n\nHow to make it happen again:\n\n(Please leave out account numbers and keys.)${about}`;
  return `https://github.com/arena-18/arena18/issues/new?body=${encodeURIComponent(body)}`;
}

let current: UpdateStatus | null = null;
let asked = false;
const listeners = new Set<() => void>();

/** Once a page load, after the charts have had the connections to themselves */
function ask(): void {
  if (asked) return;
  asked = true;
  setTimeout(() => {
    fetch("/api/update")
      .then((r) => (r.ok ? r.json() : null))
      .then((reply: (UpdateStatus & { ok: boolean }) | null) => {
        if (!reply?.ok) return;
        current = reply;
        for (const listener of listeners) listener();
      })
      .catch(() => undefined);
  }, 8_000);
}

export function useUpdate(): UpdateStatus | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      ask();
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}
