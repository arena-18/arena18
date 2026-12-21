"use client";

// A finished trade stays on the live chart (21 Dec 2026, asked for: once a trade closed on the Trade page its box went,
// leaving its fills and a thin line). Each of the trading day's finished trades in the chart's market is drawn as the
// box it was traded on, faint, from its fill to its exit, headed by how it ended and its R, a Risk-Sync idea with its
// legs (tradeBox.ts draws it, as it does a backtest's). They come from the journal, which reads every trade once: the
// paper account's as they close, a real account's as its round trips are read, a Risk-Sync idea as it finishes. They go
// when the next trading day opens (18:00 ET); the journal keeps them.
//
// X shows and hides them all, with the fill marks (held: only while held), and each can be put away from its header's
// ×. Both are kept with the Trade page's settings, and the chart says how many it is not showing.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { TradeBox } from "@/components/chart/tradeBox";
import type { TradePath } from "@/components/chart/orderLines";
import { ideaFromSink, ideasFromJournal, ideasFromLive, tradeDate, type Idea } from "@/lib/journal/ideas";
import { tradeReplay } from "@/lib/journal/replay";
import type { SinkTrade } from "@/lib/journal/sink";
import type { JournalTrade } from "@/lib/journal/store";
import type { SymbolInfo } from "@/lib/market/symbols";
import { usePersistentStore } from "@/lib/persistentStore";
import { clockET } from "@/lib/risksync/stopFates";
import { useJournalTrades, useSinkTrades } from "@/lib/runtime";
import { tradeSettings } from "./tradeSettings";

/** How far back a round trip is read for the day's trades: the trading day is at most 23 hours */
const RECENT_MS = 36 * 3_600_000;

/**
 * The trading day's finished trades, each once (as the journal reads them): a real account's round trips and Risk-Sync
 * ideas, or the paper account's and paper ideas
 */
export function dayIdeas(trades: readonly JournalTrade[], sink: readonly SinkTrade[], live: boolean, date: string, now = Date.now()): Idea[] {
  const recent = trades.filter((t) => t.exitTime >= now - RECENT_MS);
  // By when it went in, not the idea's own date: that is the calendar day in New York, and an evening trade belongs to
  // the trading day that opened at 18:00
  const ideas = sink.filter((t) => (t.entryTime === null ? t.date === date : tradeDate(t.entryTime / 1000) === date));
  const all = live ? ideasFromLive(ideas, recent) : [...ideasFromJournal(recent), ...ideas.filter((t) => t.paper).map(ideaFromSink).filter((i): i is Idea => i !== null)];
  return all.filter((i) => tradeDate(i.entryTime) === date);
}

const boxKey = (id: string) => `done:${id}`;

/** How a trade ended, from where it went out: at its target, at a stop, at its entry, or closed somewhere else */
function endWord(idea: Idea, stops: readonly (number | null | undefined)[], tick: number): string {
  const sign = idea.side === "long" ? 1 : -1;
  if (idea.target !== undefined && sign * (idea.exit - idea.target) >= -tick / 2) return "Target";
  if (idea.r !== null && Math.abs(idea.r) < 0.05) return "Break-even";
  // At a stop: the one it went in with (or past it, on a gap), or where the stop sat by then
  if (idea.stop !== undefined && sign * (idea.exit - idea.stop) <= tick / 2) return "Stopped";
  if (stops.some((s) => s !== null && s !== undefined && Math.abs(idea.exit - s) <= tick * 2)) return "Stopped";
  return "Closed";
}

/**
 * The day's finished trades in one market as boxes. A trade with a stop reads in R, its dollars under the pointer; one
 * with none reads in dollars. A Risk-Sync idea carries its legs: each with what it made in R, or why it never went in.
 */
export function finishedBoxes(info: SymbolInfo, ideas: readonly Idea[], sink: readonly SinkTrade[]): TradeBox[] {
  const boxes: TradeBox[] = [];
  for (const idea of ideas) {
    if (idea.symbol !== info.symbol || idea.partOf || !(idea.exitTime >= idea.entryTime) || idea.entryTime <= 0) continue;
    const sign = idea.side === "long" ? 1 : -1;
    const kept = sink.find((t) => t.id === idea.id);
    const replay = kept ? tradeReplay(kept) : null;
    const legs = replay && replay.legs.length > 1 ? replay.legs : [];
    const deepest = [...legs].filter((l) => l.filled).sort((a, b) => b.slot - a.slot)[0];
    // The stop as it went out, when it was moved since the trade was armed
    const stopMoved = kept && kept.firstStop !== undefined && kept.stop !== undefined && kept.stop !== kept.firstStop ? kept.stop : null;
    const cancelled = (entry: number): string | undefined => {
      const move = kept?.moves?.find((m) => m.stop !== undefined && sign * (entry - m.stop) <= 1e-9);
      return move ? `cancelled ${clockET(move.at)}` : undefined;
    };
    boxes.push({
      key: boxKey(idea.id),
      side: idea.side,
      status: "closed",
      from: idea.entryTime,
      to: idea.exitTime,
      entry: idea.entry,
      stop: idea.stop ?? null,
      target: idea.target ?? null,
      price: idea.exit,
      title: `${idea.side === "long" ? "LONG" : "SHORT"} · ${endWord(idea, [stopMoved, deepest?.stop], info.tickSize)}`,
      pnl: idea.r === null ? idea.pnl : null,
      r: idea.r,
      dollars: idea.pnl,
      ...(stopMoved === null ? {} : { stopMoved }),
      ...(legs.length
        ? {
            legs: legs
              .filter((l) => l.slot > 1)
              .map((l) => {
                const note = l.filled ? undefined : cancelled(l.entry);
                return { slot: l.slot, price: l.entry, filled: l.filled, r: l.filled ? l.r : null, ...(note ? { note } : {}) };
              }),
            leadR: legs.find((l) => l.slot === 1)?.r ?? null,
          }
        : {}),
    });
  }
  return boxes.sort((a, b) => a.from - b.from);
}

/** The account's entry-to-exit lines without those a box already draws (its own path), so a trade is not drawn twice */
export function withoutBoxed(paths: readonly TradePath[], boxes: readonly TradeBox[]): TradePath[] {
  return paths.filter((p) => !boxes.some((b) => b.to !== null && p.fromTime >= b.from - 5 && p.fromTime <= b.to + 5 && p.toTime <= b.to + 5));
}

/** Which of the day's boxes show: none while hidden, else those not put away */
export function shownBoxes(boxes: readonly TradeBox[], hidden: boolean, away: readonly string[]): TradeBox[] {
  return hidden ? [] : boxes.filter((b) => !away.includes(b.key));
}

/** "2 trades hidden", "1 trade put away": what the chart says of the finished trades it is not showing; null when it shows them all */
export function hiddenText(boxes: readonly TradeBox[], hidden: boolean, away: readonly string[]): string | null {
  const n = hidden ? boxes.length : boxes.filter((b) => away.includes(b.key)).length;
  if (n === 0) return null;
  return `${n} trade${n === 1 ? "" : "s"} ${hidden ? "hidden" : "put away"}`;
}

// ── Whose trades the Trade page's charts show: its real accounts' or paper's, as the page trades now ──

let venue: { live: boolean } | null = null;
const venueListeners = new Set<() => void>();

/** Set by the Trade page while it is up; null takes the finished trades off its charts */
export function setFinishedVenue(live: boolean | null): void {
  if ((venue?.live ?? null) === live) return;
  venue = live === null ? null : { live };
  for (const listener of venueListeners) listener();
}

const subscribeVenue = (listener: () => void) => {
  venueListeners.add(listener);
  return () => venueListeners.delete(listener);
};

/** X: every finished trade hidden or shown again */
export function toggleFinished(): void {
  tradeSettings.set((s) => ({ ...s, doneHidden: !s.doneHidden }));
}

export interface FinishedTrades {
  /** Every finished trade of the day in this market, shown or not */
  all: TradeBox[];
  /** Those drawn now */
  boxes: TradeBox[];
  /** What is not shown, in words, or null */
  hidden: string | null;
  /** Everything shown again: X's hide lifted and every trade put away brought back */
  show(): void;
  /** A trade's × */
  putAway(key: string): void;
}

const NONE: TradeBox[] = [];

/** The day's finished trades in a market for a chart of the Trade page; nothing while `on` is false or the page is not up */
export function useFinishedTrades(info: SymbolInfo, on: boolean): FinishedTrades {
  const where = useSyncExternalStore(subscribeVenue, () => venue, () => null);
  const trades = useJournalTrades();
  const sink = useSinkTrades();
  const settings = usePersistentStore(tradeSettings);
  // The trading day turns over at 18:00 ET: looked at each minute
  const [date, setDate] = useState(() => tradeDate(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setDate(tradeDate(Date.now() / 1000)), 60_000);
    return () => clearInterval(timer);
  }, []);
  const active = on && where !== null;
  const live = where?.live ?? false;
  const all = useMemo(() => (active ? finishedBoxes(info, dayIdeas(trades, sink, live, date), sink) : NONE), [active, info, trades, sink, live, date]);
  const hiddenNow = settings.doneHidden === true;
  const away = settings.doneAway?.date === date ? settings.doneAway.keys : NONE_KEYS;
  const boxes = useMemo(() => shownBoxes(all, hiddenNow, away), [all, hiddenNow, away]);
  const show = useCallback(() => tradeSettings.set((s) => ({ ...s, doneHidden: false, doneAway: undefined })), []);
  const putAway = useCallback(
    (key: string) =>
      tradeSettings.set((s) => {
        const today = tradeDate(Date.now() / 1000);
        const keys = s.doneAway?.date === today ? s.doneAway.keys : [];
        return keys.includes(key) ? s : { ...s, doneAway: { date: today, keys: [...keys, key] } };
      }),
    [],
  );
  return { all, boxes, hidden: hiddenText(all, hiddenNow, away), show, putAway };
}

const NONE_KEYS: string[] = [];
