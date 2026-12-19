"use client";

import { createPersistentStore } from "../persistentStore";
import type { HealthSetup } from "../trading/health";

// Each account's plan, stage and the floor its firm shows, kept by account name (a Tradovate account's key changes
// with each sign-in), and when the paper account was last started again.

export interface AccountSetups {
  accounts: Record<string, HealthSetup>;
  /** Unix ms: paper trades before this belong to an earlier run of the paper account */
  paperSince: number | null;
}

export const accountSetups = createPersistentStore<AccountSetups>("sinktrades.accounts.v1", { accounts: {}, paperSince: null });

export function setAccountSetup(name: string, setup: HealthSetup | null): void {
  accountSetups.set((s) => {
    const accounts = { ...s.accounts };
    if (setup) accounts[name] = setup;
    else delete accounts[name];
    return { ...s, accounts };
  });
}

export function startPaperAgain(at: number): void {
  accountSetups.set((s) => ({ ...s, paperSince: at }));
}
