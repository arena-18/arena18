"use client";

// A trade being marked up on the chart (21 Dec 2026; the maths is in src/lib/share/markup.ts). The share studio starts
// a session and opens the Trade page, which replays the trade's day on a chart of its own drawings (kept apart from the
// market's live ones, by trade), and saves what a chart shows as a card of that trade. Held in memory: it ends when the
// Trade page is left, and the cards and drawings it made stay.

import { useSyncExternalStore } from "react";
import type { TradeBox } from "@/components/chart/tradeBox";
import type { TradeChart } from "@/components/chart/tradeChart";
import { drawingsKey, drawingsOf, setDrawings } from "@/lib/drawings/store";
import type { HistorySource } from "@/lib/market/replayHistory";
import { getSymbol, type SymbolInfo } from "@/lib/market/symbols";
import { defaultCards, howItEnded, tfLabel, withCard, type ShareCard, type ShareTrade } from "@/lib/share/card";
import { entryMoment, markupCard, marksFromDrawings, markupWindow } from "@/lib/share/markup";
import { saveCards, shareCards } from "./shareStore";

export interface MarkupSession {
  trade: ShareTrade;
  /** Where the trade's candles come from, and whether those prices are the simulator's: handed back to the studio */
  source: HistorySource;
  simulated: boolean;
  /** Cards saved so far this session, newest last */
  saved: { id: string; name: string }[];
  /** The charts without their indicators (the default): candles, the trade and what is drawn */
  clean: boolean;
}

let session: MarkupSession | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const markupSession = {
  get: (): MarkupSession | null => session,
  start: (trade: ShareTrade, source: HistorySource, simulated: boolean) => {
    session = { trade, source, simulated, saved: [], clean: true };
    tell();
  },
  setClean: (clean: boolean) => {
    if (!session || session.clean === clean) return;
    session = { ...session, clean };
    tell();
  },
  end: () => {
    if (!session) return;
    session = null;
    tell();
  },
};

export function useMarkup(): MarkupSession | null {
  return useSyncExternalStore(subscribe, markupSession.get, () => null);
}

// The Trade page holds the session while it is up. React sets a page up twice in development, so the session ends only
// if no page holds it a moment after the last one let go.
let holders = 0;
export function holdMarkup(): () => void {
  holders += 1;
  return () => {
    holders -= 1;
    setTimeout(() => {
      if (holders === 0) markupSession.end();
    }, 0);
  };
}

/**
 * The trade the journal opens its share studio on as the session ends: set by Done and taken by the journal as it
 * opens. Good for a quarter of a minute, so a journal opened later never jumps to it
 */
let back: { id: string; at: number } | null = null;
export const markupReturn = {
  set: (tradeId: string) => {
    back = { id: tradeId, at: Date.now() };
  },
  peek: (): string | null => (back && Date.now() - back.at < 15_000 ? back.id : null),
  done: () => {
    back = null;
  },
};

/** Whose drawings a chart shows during a session: the trade's own, by market */
export const markupScope = (tradeId: string): string => `share:${tradeId}`;

/**
 * The market's own live drawings brought onto the session's chart, each once however often it is asked: copies, so
 * what is changed for the card leaves the live chart as it was. Says how many came.
 */
export function bringLiveDrawings(symbol: string, tradeId: string): number {
  const key = drawingsKey(symbol, markupScope(tradeId));
  const here = drawingsOf(key);
  const have = new Set(here.map((d) => d.id));
  const fresh = drawingsOf(drawingsKey(symbol, "live"))
    .filter((d) => !d.hidden && !have.has(`live-${d.id}`))
    .map((d) => ({ ...d, id: `live-${d.id}` }));
  if (fresh.length) setDrawings(key, [...here, ...fresh]);
  return fresh.length;
}

/**
 * What a chart shows, saved as a card of the session's trade: its market, timeframe, the candles in view and the
 * drawings there. `at` is the replay's moment. Says what was saved, or why nothing was.
 */
export function saveFromChart(chart: TradeChart, at: number | null): { ok: true; card: ShareCard; said: string } | { ok: false; why: string } {
  const now = session;
  if (!now) return { ok: false, why: "No trade is being marked up." };
  const symbol = chart.shownSymbol();
  const timeframe = chart.shownTimeframe();
  const bars = chart.shownBars();
  const view = chart.view();
  const window = view ? markupWindow(view, bars, timeframe) : null;
  if (!window) return { ok: false, why: "No candles are in view on that chart yet." };
  const { marks, left } = marksFromDrawings(drawingsOf(drawingsKey(symbol, markupScope(now.trade.id))), { bars, timeframe, tick: getSymbol(symbol).tickSize, ...window });
  const card = markupCard(now.trade, { symbol, timeframe, window, at, marks });
  const kept = shareCards.get().byTrade[now.trade.id];
  saveCards(now.trade.id, withCard(kept?.length ? kept : defaultCards(now.trade), card));
  const name = `${symbol} ${tfLabel(timeframe)}`;
  session = { ...now, saved: [...now.saved, { id: card.id, name }] };
  tell();
  const drawn = `${marks.length} ${marks.length === 1 ? "drawing" : "drawings"}`;
  return { ok: true, card, said: `Saved ${name} · ${drawn}${left ? ` · ${left} left out (a card has no shape for ${left === 1 ? "it" : "them"})` : ""}` };
}

/** A card saved this session taken off again */
export function unsaveCard(id: string): void {
  const now = session;
  if (!now) return;
  const kept = shareCards.get().byTrade[now.trade.id] ?? [];
  saveCards(now.trade.id, kept.filter((c) => c.id !== id));
  session = { ...now, saved: now.saved.filter((s) => s.id !== id) };
  tell();
}

/**
 * The session's trade on a chart of its market at the replay's moment: once out, the box it was traded on with how it
 * ended; from its entry until then, its plan beside the last candle; before its entry, nothing.
 */
export function markupBoxes(trade: ShareTrade, info: SymbolInfo, stage: "before" | "in" | "out"): TradeBox[] {
  if (stage === "before") return [];
  const side = trade.side === "long" ? "LONG" : "SHORT";
  if (stage === "in")
    return [{ key: `markup:${trade.id}`, side: trade.side, status: "open", from: trade.entryTime, to: null, entry: trade.entry, stop: trade.stop, target: trade.target, price: trade.entry, title: side, pnl: null, r: null, firstStop: trade.stop }];
  return [
    {
      key: `markup:${trade.id}`,
      side: trade.side,
      status: "closed",
      from: trade.entryTime,
      to: trade.exitTime,
      entry: trade.entry,
      stop: trade.stop,
      target: trade.target,
      price: trade.exit,
      title: `${side} · ${howItEnded(trade, info)}`,
      pnl: trade.r === null ? trade.pnl : null,
      r: trade.r,
      dollars: trade.pnl,
    },
  ];
}

/** Where the trade stands at a replay's moment, for `markupBoxes` */
export const markupStage = (trade: ShareTrade, at: number): "before" | "in" | "out" => (at >= trade.exitTime ? "out" : at >= entryMoment(trade) ? "in" : "before");
