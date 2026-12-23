"use client";

import { useCallback, useMemo } from "react";
import { tradeSettings } from "@/components/trade/TradeScreen";
import { riskFor } from "@/components/trade/tradeSettings";
import { accountRows, PAPER_DEFAULT, PAPER_KEY } from "@/lib/accounts/accounts";
import { accountSetups } from "@/lib/accounts/accountSetups";
import type { Fact } from "@/lib/journal/facts";
import type { IdeaSource } from "@/lib/journal/ideas";
import type { SizedStage } from "@/lib/journal/sizing";
import { usePersistentStore } from "@/lib/persistentStore";
import { propPlan } from "@/lib/practice/prop/firms";
import type { Stage } from "@/lib/practice/prop/rules";
import { useBrokerState, useJournalTrades } from "@/lib/runtime";
import { useKept, useOrderBoard } from "@/lib/trading/boardClient";
import { guessSetup } from "@/lib/trading/health";

// How many full losses the accounts behind some trades can still take, as the Accounts page counts them (22 Dec 2026):
// one number an account, fewest first, since that is the one a losing run ends. Empty where it is not known, such as a
// login signed out.

const LIVE_MS = 60_000;
const IDLE_MS = 3_600_000;

/** The accounts a trade was on, as the journal keys them: "<venue>:<the broker's name for it>" */
const keysOf = (fact: Fact): string[] => [...(fact.idea.parts ?? []).map((p) => p.account), ...(fact.idea.account ? [fact.idea.account] : [])];
const nameOf = (key: string): string => key.slice(key.indexOf(":") + 1);
const venueOf = (key: string): "tradovate" | "topstepx" => (key.startsWith("tradovate:") ? "tradovate" : "topstepx");

function useRows(source: IdeaSource, facts: readonly Fact[]) {
  const paper = useBrokerState();
  const journal = useJournalTrades();
  const { accounts: setups, paperSince } = usePersistentStore(accountSetups);
  const trade = usePersistentStore(tradeSettings);
  const kept = useKept();
  const { reply } = useOrderBoard(source === "live" ? LIVE_MS : IDLE_MS);
  const lossOf = useCallback((key: string) => riskFor(trade, key), [trade]);
  // Newest trade first
  const keys = useMemo(() => [...new Set([...facts].reverse().flatMap(keysOf))], [facts]);
  if (source === "backtest") return { rows: [], keys: [], setups };
  const rows = accountRows({ paper, paperSince, board: reply, journal, setups, perLoss: lossOf, kept, now: Date.now() });
  const names = new Set(keys.map(nameOf));
  return { rows: rows.filter((r) => (source === "paper" ? r.account.key === PAPER_KEY : r.account.key !== PAPER_KEY && names.has(r.account.name))), keys, setups };
}

export function useLossesLeft(source: IdeaSource, facts: readonly Fact[]): number[] {
  return useRows(source, facts)
    .rows.flatMap((r) => r.health.lives ?? [])
    .sort((a, b) => a - b);
}

export interface SizedPlan {
  /** The rules it is sized on: those of the account of this kind traded last, else a usual 50K's */
  stage: Stage;
  /** The fewest full losses an account of this kind can take now; null where none is seen */
  left: number | null;
}

/**
 * The evaluations and the funded accounts behind some trades, apart (22 Dec 2026): which plan to size each on, and what
 * they can take now. A login signed out still has the plan the trader gave it.
 */
export function useSizedPlans(source: IdeaSource, facts: readonly Fact[]): Record<SizedStage, SizedPlan> {
  const { rows, keys, setups } = useRows(source, facts);
  const usual = propPlan(PAPER_DEFAULT.plan)!;
  const known = [...keys.flatMap((key) => setups[nameOf(key)] ?? guessSetup({ venue: venueOf(key), name: nameOf(key) }) ?? []), ...rows.flatMap((r) => r.setup ?? [])];
  const plansOf = (stage: SizedStage) => known.filter((s) => s.stage === stage).flatMap((s) => propPlan(s.plan) ?? []);
  // An account out of room is done: only those still trading are counted
  const leftOf = (stage: SizedStage) => rows.flatMap((r) => (r.health.stage === stage && r.health.lives ? [r.health.lives] : [])).sort((a, b) => a - b)[0] ?? null;
  return {
    evaluation: { stage: plansOf("evaluation").flatMap((p) => p.evaluation ?? [])[0] ?? usual.evaluation!, left: leftOf("evaluation") },
    funded: { stage: plansOf("funded")[0]?.funded ?? usual.funded, left: leftOf("funded") },
  };
}
