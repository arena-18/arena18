"use client";

import { useSyncExternalStore } from "react";
import { rewindCost, rewindOrders } from "@/lib/practice/rewind";
import type { PracticeOrder } from "@/lib/practice/simulate";

// The Trade page's rewind: every chart on screen shown as it stood at one moment in the past, played on from there.
// Practice trades placed meanwhile play out on the replay and are kept nowhere (the trader's choice, 3 Dec 2026): not
// on the paper account, not in the journal, and gone when the replay ends. Nothing here is saved.

export interface TradeReplay {
  /** Picking the candle to start from: the next click on a chart */
  picking: boolean;
  /** The moment shown (unix seconds, a whole minute: bars up to the minute that ended then); null while live */
  at: number | null;
  playing: boolean;
  /** Minutes a second */
  speed: number;
  /** Practice trades placed in this replay, any market */
  orders: PracticeOrder[];
  /** Said after going back took trades back */
  note: string | null;
}

const LIVE: TradeReplay = { picking: false, at: null, playing: false, speed: 2, orders: [], note: null };
let state: TradeReplay = LIVE;
const listeners = new Set<() => void>();

function set(next: Partial<TradeReplay>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function useTradeReplay(): TradeReplay {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => LIVE,
  );
}

export const tradeReplay = {
  get: () => state,
  pick: (on: boolean) => set({ picking: on }),
  /** From a moment: a candle picked, or a right-click's "Replay from here" */
  start: (at: number) => set({ picking: false, at: Math.floor(at / 60) * 60, playing: false }),
  /** On or back; going back before a practice trade was taken takes it back, and what was done to the others since */
  moveTo: (change: (at: number) => number) => {
    if (state.at === null) return;
    const at = change(state.at);
    if (at >= state.at) return set({ at });
    const cost = rewindCost(state.orders, at);
    const note = cost.trades
      ? `Went back before ${cost.trades === 1 ? "a trade" : `${cost.trades} trades`}: taken back`
      : cost.changes
        ? "Went back before a change to a trade: undone"
        : state.note;
    set({ at, orders: rewindOrders(state.orders, at), note });
  },
  play: (playing: boolean) => set({ playing, note: null }),
  speed: (speed: number) => set({ speed }),
  place: (order: PracticeOrder) => set({ orders: [...state.orders, order] }),
  change: (id: string, edit: (order: PracticeOrder) => PracticeOrder) => set({ orders: state.orders.map((o) => (o.id === id ? edit(o) : o)) }),
  setOrders: (change: (orders: PracticeOrder[]) => PracticeOrder[]) => set({ orders: change(state.orders) }),
  /** Back to live: the practice trades go with it */
  end: () => set({ ...LIVE, speed: state.speed }),
};
