"use client";

import { useSyncExternalStore } from "react";

// What the app currently knows about where its prices come from. Shown in
// the header so simulated prices are never mistaken for the real market.

export interface FeedStatus {
  state: "checking" | "simulated" | "live" | "reconnecting" | "problem";
  /** Short text for the badge */
  label: string;
  /** One sentence of explanation */
  detail: string;
}

const CHECKING: FeedStatus = {
  state: "checking",
  label: "Connecting",
  detail: "Checking which data feed is configured.",
};

export const SIMULATED: FeedStatus = {
  state: "simulated",
  label: "Simulated data",
  detail: "Prices are generated for practice. They are not real market prices.",
};

let current: FeedStatus = CHECKING;
const listeners = new Set<() => void>();

export function setFeedStatus(next: FeedStatus): void {
  if (next.state === current.state && next.label === current.label && next.detail === current.detail) {
    return;
  }
  current = next;
  for (const listener of listeners) listener();
}

export function getFeedStatus(): FeedStatus {
  return current;
}

export function useFeedStatus(): FeedStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => CHECKING,
  );
}
