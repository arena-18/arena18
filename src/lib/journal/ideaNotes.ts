"use client";

import { createPersistentStore } from "../persistentStore";
import type { IdeaNote } from "./ideas";

/** What the trader said about each trade ("Kept the plan?" and a note), by the trade's id, paper and backtest alike */
export const ideaNotes = createPersistentStore<Record<string, IdeaNote>>("sinktrades.journal.notes.v1", {});

export function setIdeaNote(id: string, change: Partial<IdeaNote>): void {
  ideaNotes.set((notes) => {
    const next = { ...notes[id], ...change };
    if (next.kept === undefined) delete next.kept;
    if (!next.note) delete next.note;
    if (!next.setup) delete next.setup;
    // Only a broken plan has something that slipped
    if (next.kept !== false || !next.slipped?.length) delete next.slipped;
    const rest = { ...notes };
    if (Object.keys(next).length) rest[id] = next;
    else delete rest[id];
    return rest;
  });
}
