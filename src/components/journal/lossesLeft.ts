"use client";

import { useCallback, useMemo } from "react";
import { tradeSettings } from "@/components/trade/TradeScreen";
import { riskFor } from "@/components/trade/tradeSettings";
import { accountRows, PAPER_KEY } from "@/lib/accounts/accounts";
import { accountSetups } from "@/lib/accounts/accountSetups";
import type { Fact } from "@/lib/journal/facts";
import type { IdeaSource } from "@/lib/journal/ideas";
import { usePersistentStore } from "@/lib/persistentStore";
import { useBrokerState, useJournalTrades } from "@/lib/runtime";
import { useKept, useOrderBoard } from "@/lib/trading/boardClient";

// How many full losses the accounts behind some trades can still take, as the Accounts page counts them (22 Dec 2026):
// one number an account, fewest first, since that is the one a losing run ends. Empty where it is not known, such as a
// login signed out.

const LIVE_MS = 60_000;
const IDLE_MS = 3_600_000;

/** The accounts a trade was on, by the name the broker gives them */
const namesOf = (fact: Fact): string[] => [...(fact.idea.parts ?? []).map((p) => p.account), ...(fact.idea.account ? [fact.idea.account] : [])].map((key) => key.slice(key.indexOf(":") + 1));

export function useLossesLeft(source: IdeaSource, facts: readonly Fact[]): number[] {
  const paper = useBrokerState();
  const journal = useJournalTrades();
  const { accounts: setups, paperSince } = usePersistentStore(accountSetups);
  const trade = usePersistentStore(tradeSettings);
  const kept = useKept();
  const { reply } = useOrderBoard(source === "live" ? LIVE_MS : IDLE_MS);
  const lossOf = useCallback((key: string) => riskFor(trade, key), [trade]);
  const names = useMemo(() => new Set(facts.flatMap(namesOf)), [facts]);
  if (source === "backtest") return [];
  const rows = accountRows({ paper, paperSince, board: reply, journal, setups, perLoss: lossOf, kept, now: Date.now() });
  return rows
    .filter((r) => (source === "paper" ? r.account.key === PAPER_KEY : r.account.key !== PAPER_KEY && names.has(r.account.name)))
    .flatMap((r) => r.health.lives ?? [])
    .sort((a, b) => a - b);
}
