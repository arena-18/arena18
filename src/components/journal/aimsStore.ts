"use client";

import { useEffect, useMemo, useState } from "react";
import { aimsKept } from "@/lib/journal/aimsKept";
import type { Fact } from "@/lib/journal/facts";
import type { Idea } from "@/lib/journal/ideas";
import { dayClose, planKey, playAims, type Aims } from "@/lib/journal/whatIf";
import { minutesOf } from "@/lib/market/minutes";
import type { HistorySource } from "@/lib/market/replayHistory";
import type { Bar } from "@/lib/market/types";
import { usePersistentStore } from "@/lib/persistentStore";

// Each trade played to 1R, 1.5R, 2R and 3R on its own day's minutes: read once, a day at a time, newest first, and kept,
// so What if answers at once the next time.

/** Trades with no candles to play, for the page's life: asked again when it is next opened */
const missing = new Set<string>();

async function dayMinutes(idea: Idea, source: HistorySource): Promise<readonly Bar[]> {
  if (source === "feed") return minutesOf(idea.symbol);
  const close = dayClose(idea.entryTime);
  const response = await fetch(`/api/feed/window?symbol=${idea.symbol}&timeframe=1m&from=${Math.floor(idea.entryTime / 60) * 60 - 60}&end=${close + 60}`);
  const rows = response.ok ? ((await response.json()) as { rows: [number, number, number, number, number, number][] }).rows : [];
  if (rows.length || source === "kept") return rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
  return minutesOf(idea.symbol);
}

/** What is known so far, and how many are still to be read; `on` reads them */
export function useAims(facts: readonly Fact[], historyOf: (idea: Idea) => HistorySource, on: boolean): { aims: Readonly<Record<string, Aims>>; left: number } {
  const aims = usePersistentStore(aimsKept);
  const [, setBeat] = useState(0);
  const todo = useMemo(
    () => facts.filter((f) => f.idea.stop !== undefined && f.idea.r !== null && aims[f.idea.id]?.plan !== planKey(f.idea) && !missing.has(`${f.idea.id}|${planKey(f.idea)}`) && dayClose(f.idea.entryTime) < Date.now() / 1000),
    [facts, aims, on], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const left = todo.filter((f) => !missing.has(`${f.idea.id}|${planKey(f.idea)}`)).length;
  useEffect(() => {
    if (!on || !todo.length) return;
    let live = true;
    void (async () => {
      // The newest first; kept a batch at a time, so the page is not drawn again for each
      let batch: Record<string, Aims> = {};
      const keep = () => {
        const done = batch;
        batch = {};
        if (Object.keys(done).length) aimsKept.set((kept) => ({ ...kept, ...done }));
      };
      for (const { idea } of [...todo].reverse()) {
        if (!live) break;
        const played = await dayMinutes(idea, historyOf(idea))
          .then((minutes) => playAims(idea, minutes))
          .catch(() => null);
        if (played) batch[idea.id] = played;
        else missing.add(`${idea.id}|${planKey(idea)}`);
        if (Object.keys(batch).length >= 25) keep();
      }
      keep();
      if (live) setBeat((n) => n + 1);
    })();
    return () => {
      live = false;
    };
    // Each batch kept changes `todo`, which starts the rest again from where it got to
  }, [on, todo]); // eslint-disable-line react-hooks/exhaustive-deps
  return { aims, left };
}
