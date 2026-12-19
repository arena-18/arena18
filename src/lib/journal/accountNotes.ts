"use client";

import { createPersistentStore } from "../persistentStore";

// What the trader says about each account, kept in this browser: a name of
// their own ("Lucid 50K eval") and how it ended. The brokers do not say
// whether an evaluation was passed or failed, so the trader marks it.

export type Outcome = "passed" | "failed";

export interface AccountNote {
  label?: string;
  outcome?: Outcome;
}

export const accountNotes = createPersistentStore<Record<string, AccountNote>>("sinktrades.journal.accounts.v1", {});

export function setAccountNote(account: string, patch: AccountNote): void {
  accountNotes.set((all) => {
    const next = { ...all[account], ...patch };
    if (!next.label) delete next.label;
    if (!next.outcome) delete next.outcome;
    const copy = { ...all };
    if (Object.keys(next).length) copy[account] = next;
    else delete copy[account];
    return copy;
  });
}
