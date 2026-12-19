"use client";

import { useState } from "react";
import { useAccounts } from "../broker/activeAccount";
import { buildIdeas } from "../journal/entries";
import { useFeedStatus, type FeedStatus } from "../market/feedStatus";
import { createPersistentStore, usePersistentStore } from "../persistentStore";
import { riskGroup } from "../risksync/client";
import { laneOf } from "../practice/prop/l1";
import { useJournalTrades, useSinkTrades } from "../runtime";
import { boardProblems } from "./board";
import { useKept, useOrderBoard } from "./boardClient";
import { accountHealth, guessSetup, healthDot, systemHealth, type AccountHealth, type HealthDot, type HealthSetup, type SystemHealth } from "./health";
import type { LiveAccount } from "./live";

// The Health page in the browser: each real account's setup (its plan,
// stage and the floor the firm shows, kept by account name since a
// Tradovate account's key changes with each sign-in), and the health of
// every account and of the system, from the live balances, the journal's
// closed trades and the Risk-Sync group.

export const healthSetups = createPersistentStore<{ accounts: Record<string, HealthSetup> }>("sinktrades.health.v1", { accounts: {} });

export function setHealthSetup(name: string, setup: HealthSetup | null): void {
  healthSetups.set((s) => {
    const accounts = { ...s.accounts };
    if (setup) accounts[name] = setup;
    else delete accounts[name];
    return { accounts };
  });
}

export interface HealthRow {
  health: AccountHealth;
  /** Its Risk-Sync leg (1-3), or null outside the group; every account's is 1 with the group on leg 1 */
  leg: number | null;
  /** The account kept at the invalidation, with every account on leg 1 */
  full: boolean;
  /** A Risk-Sync account this app cannot see right now (a Tradovate one while signed out) */
  missing: boolean;
  /** The setup in use, and whether it is the trader's or a guess */
  setup: HealthSetup | null;
  guessed: boolean;
}

export interface Plumbing {
  feed: FeedStatus;
  /** Risk-Sync has Tradovate accounts and no Tradovate login is signed in */
  tradovateOut: boolean;
  /** LIVE_TRADING is on */
  trading: boolean;
  /** The Orders section: stray orders and positions with no stop */
  orders: { check: number; danger: number };
}

export interface HealthView {
  rows: HealthRow[];
  system: SystemHealth;
  /** The average R of the last 20 live Risk-Sync ideas, and how many there were */
  edge: { r: number; ideas: number } | null;
  plumbing: Plumbing;
  loaded: boolean;
}

/** A Risk-Sync account's name while it cannot be read: its platform and number */
const placeholder = (key: string): LiveAccount => {
  const [venue, ...rest] = key.split(":");
  const platform = venue === "topstepx" ? "TopstepX" : venue === "tradovate" ? "Tradovate" : venue;
  return { key, venue: venue === "tradovate" ? "tradovate" : "topstepx", name: `${platform} ${rest[rest.length - 1] ?? ""}`.trim(), platform, balance: null, canTrade: false };
};

export function useHealth(now: number, boardEvery = 15_000): HealthView {
  const view = useAccounts();
  const group = usePersistentStore(riskGroup);
  const { accounts: setups } = usePersistentStore(healthSetups);
  const journal = useJournalTrades();
  const sink = useSinkTrades();
  const feed = useFeedStatus();
  const { reply } = useOrderBoard(boardEvery);
  const kept = useKept();

  const legOf = new Map<string, number>();
  group.slots.forEach((slot, i) => {
    for (const key of slot.primary ? [slot.primary, ...slot.followers] : []) legOf.set(key, i + 1);
  });
  const seen = new Set(view.accounts.map((a) => a.key));
  const accounts = [...view.accounts, ...[...legOf.keys()].filter((key) => !seen.has(key) && !key.startsWith("paper:")).map(placeholder)];
  const rows = accounts.map((account): HealthRow => {
    const lane = laneOf(group, account.key);
    const own = setups[account.name] ?? null;
    const setup = own ?? guessSetup(account);
    const perLoss = (group.accounts[account.key]?.risk ?? group.riskPerAccount) + group.buffer;
    const trades = journal.filter((t) => t.account === account.name && (t.source === "topstepx" || t.source === "tradovate"));
    return {
      health: accountHealth({ account, setup, trades, perLoss, now }),
      leg: lane.leg,
      full: lane.full,
      missing: !seen.has(account.key),
      setup,
      guessed: !own && setup !== null,
    };
  });
  const ideas = buildIdeas(journal, sink, "live")
    .filter((e) => e.r !== null)
    .sort((a, b) => b.time - a.time)
    .slice(0, 20);
  return {
    rows,
    system: systemHealth(rows.filter((r) => !r.missing)),
    edge: ideas.length ? { r: ideas.reduce((sum, e) => sum + e.r!, 0) / ideas.length, ideas: ideas.length } : null,
    plumbing: {
      feed,
      tradovateOut: [...legOf.keys()].some((k) => k.startsWith("tradovate:")) && view.tradovate.length === 0,
      trading: view.enabled,
      orders: boardProblems(reply, kept),
    },
    loaded: view.loaded,
  };
}

/** The menu's dot and why it is on (healthDot in health.ts): only for what needs the trader now */
export function useHealthDot(): HealthDot | null {
  const [now] = useState(() => Date.now());
  const { system, plumbing } = useHealth(now);
  return healthDot(system, plumbing.orders);
}
