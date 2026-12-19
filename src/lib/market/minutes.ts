"use client";

import { useEffect, useState } from "react";
import { getRuntime } from "../runtime";
import type { Bar } from "./types";

// A market's 1-minute bars, loaded once while the page is open: what a replay builds every chart from (the Trade page's
// rewind and the Backtest page's mornings).

const loads = new Map<string, Promise<Bar[]>>();
/** Those already in, read in the same render: a chart switching to a market held ready shows it with no wait between */
const ready = new Map<string, Bar[]>();

/** A market's 1-minute bars, loaded once while the page is open */
export function minutesOf(symbol: string): Promise<Bar[]> {
  let load = loads.get(symbol);
  if (!load) {
    load = getRuntime().feed.getBars(symbol, "1m");
    loads.set(symbol, load);
    load.then(
      (bars) => loads.get(symbol) === load && ready.set(symbol, bars),
      () => loads.delete(symbol),
    );
  }
  return load;
}

export function useMinutes(symbol: string | null): { minutes: Bar[] | null; error: string | null } {
  const [state, setState] = useState<{ symbol: string | null; minutes: Bar[] | null; error: string | null }>({ symbol: null, minutes: null, error: null });
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    minutesOf(symbol).then(
      (minutes) => live && setState({ symbol, minutes, error: null }),
      (error: unknown) => live && setState({ symbol, minutes: null, error: error instanceof Error ? error.message : "Could not load the history" }),
    );
    return () => {
      live = false;
    };
  }, [symbol]);
  return state.symbol === symbol ? { minutes: state.minutes, error: state.error } : { minutes: (symbol && ready.get(symbol)) || null, error: null };
}
