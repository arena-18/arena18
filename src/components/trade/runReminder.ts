"use client";

import { useMemo } from "react";
import { runReminder } from "@/lib/journal/bigPicture";
import { factsOf } from "@/lib/journal/facts";
import { ideaNotes } from "@/lib/journal/ideaNotes";
import { ideaFromSink, ideasFromJournal, ideasFromLive, type Idea } from "@/lib/journal/ideas";
import { currentModel, modelsOf, modelStore, tradesOf } from "@/lib/journal/models";
import { usePersistentStore } from "@/lib/persistentStore";
import { useJournalTrades, useSinkTrades } from "@/lib/runtime";

/** What the order strip says in a losing run of two or more, on the model being traded now; null outside one (23 Dec 2026) */
export function useRunReminder(live: boolean): string | null {
  const trades = useJournalTrades();
  const sink = useSinkTrades();
  const notes = usePersistentStore(ideaNotes);
  const { models } = usePersistentStore(modelStore);
  return useMemo(() => {
    const ideas = live ? ideasFromLive(sink, trades) : [...ideasFromJournal(trades), ...sink.filter((t) => t.paper).map(ideaFromSink).filter((i): i is Idea => i !== null)];
    return runReminder(tradesOf(factsOf(ideas, notes), modelsOf(models), currentModel(models).id));
  }, [live, trades, sink, notes, models]);
}
