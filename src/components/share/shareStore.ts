"use client";

import { useEffect, useState } from "react";
import { createPersistentStore } from "@/lib/persistentStore";
import { minutesAround, type HistorySource } from "@/lib/market/replayHistory";
import type { Bar } from "@/lib/market/types";
import { DEFAULT_LOOK, type ShareCard, type ShareLook } from "@/lib/share/card";

// What the Share Studio keeps (8 Dec 2026): how cards and videos look, once for every trade, and each trade's cards with
// what was drawn on them. Cards save themselves as they change; nothing is saved by hand.

export const shareLook = createPersistentStore<ShareLook>("sinktrades.share.v1", DEFAULT_LOOK);

/** Each trade's cards, by the trade's id, in the order they play. The last is the trade's own card */
export const shareCards = createPersistentStore<{ byTrade: Record<string, ShareCard[]> }>("sinktrades.share.cards.v1", { byTrade: {} });

/** Which of a Risk-Sync idea's legs its cards and video show, by the trade's id; absent, the idea as one trade */
export const shareLegs = createPersistentStore<{ byTrade: Record<string, number> }>("sinktrades.share.legs.v1", { byTrade: {} });

export function saveCards(trade: string, cards: ShareCard[]): void {
  shareCards.set((book) => ({ byTrade: { ...book.byTrade, [trade]: cards } }));
}

/** The minutes around a trade, from where its prices came from: null while they load */
export function useShareMinutes(symbol: string, at: number, source: HistorySource): { minutes: Bar[] | null; error: string | null } {
  const key = `${symbol}:${at}:${source}`;
  const [state, setState] = useState<{ key: string; minutes: Bar[] | null; error: string | null }>({ key: "", minutes: null, error: null });
  useEffect(() => {
    let live = true;
    minutesAround(symbol, at, source).then(
      (minutes) => live && setState({ key, minutes, error: minutes.length ? null : `No minutes of ${symbol} are kept for that day, so its cards cannot be drawn.` }),
      (error: unknown) => live && setState({ key, minutes: null, error: error instanceof Error ? error.message : "Could not load the trade's candles" }),
    );
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state : { minutes: null, error: null };
}
