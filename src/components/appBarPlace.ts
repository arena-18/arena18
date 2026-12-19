"use client";

import { useEffect, useSyncExternalStore } from "react";

// Whether a page's own toolbar holds the app's bar (its pages, prices badge, alerts and Settings), so AppShell leaves its
// own out (4 Dec 2026, for a 14" screen: one row above the charts, not two). The Trade page always does on a wide
// screen, which AppShell knows from the address before anything runs; the Backtest page only while a run is open.

let held = 0;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/** For a page whose toolbar shows the app's bar while `on` */
export function useToolbarHoldsAppBar(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    held += 1;
    tell();
    return () => {
      held -= 1;
      tell();
    };
  }, [on]);
}

/** For AppShell: whether a page's toolbar holds the bar now */
export function useAppBarHeld(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => held > 0,
    () => false,
  );
}
