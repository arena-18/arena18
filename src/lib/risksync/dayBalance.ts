"use client";

import { tradeDay } from "../market/time";
import { createPersistentStore } from "../persistentStore";
import type { LiveAccount } from "../trading/live";

// Each account's balance at the start of the trading day (19 Oct 2026), for the firms' scaling plans: Lucid and Tradeify
// raise a funded account's contract limit from the next day once its end-of-day balance crosses a threshold, so sizing
// reads the tier from the first balance seen this trading day (from the 18:00 open), never from one a win today lifted.

const dayBalances = createPersistentStore<{ day: number; balances: Record<string, number> }>("sinktrades.daybalance.v1", { day: 0, balances: {} });

/** Keeps the first balance seen today for each account */
export function noteDayBalances(accounts: readonly Pick<LiveAccount, "key" | "balance">[], now = Date.now()): void {
  const day = tradeDay(now / 1000);
  const kept = dayBalances.get();
  const balances = kept.day === day ? kept.balances : {};
  const fresh = accounts.filter((a) => a.balance !== null && balances[a.key] === undefined);
  if (!fresh.length && kept.day === day) return;
  dayBalances.set({ day, balances: { ...balances, ...Object.fromEntries(fresh.map((a) => [a.key, a.balance as number])) } });
}

/** Today's opening balances, by account key */
export function dayStarts(now = Date.now()): Record<string, number> {
  const kept = dayBalances.get();
  return kept.day === tradeDay(now / 1000) ? kept.balances : {};
}
