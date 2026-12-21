"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { syncBrokerTrades } from "@/lib/brokerSync";
import { ideaFromSink, ideasFromJournal, ideasFromLive, tradeDate, type Idea } from "@/lib/journal/ideas";
import { brokenNow, ruleName, type Broken, type Rule } from "@/lib/journal/rules";
import { rulesStore } from "@/lib/journal/rulesStore";
import { usePersistentStore } from "@/lib/persistentStore";
import { getRuntime, useJournalTrades, useSinkTrades } from "@/lib/runtime";

// The journal's rules on the Trade page (17 Dec 2026): a new trade is read against them as it is planned. One that warns
// is said beside the order; one that stops holds the order until the trader says to place it anyway, for that trade only.
// Nothing else is ever held: not a stop, a target, an exit, nor an add to the trade already on.

/** What a new trade now would go against: said, and held or not */
export interface RuleRead {
  text: string;
  held: boolean;
  onAnyway(): void;
}

/** How often the clock and the accounts' finished trades are read again for the rules */
const TICK_MS = 10_000;
const SYNC_MS = 120_000;
/** Rules that need the day's finished trades */
const counts = (rule: Rule) => rule.kind === "max" || rule.kind === "cool" || rule.kind === "losses";

const textOf = (broken: readonly Broken[]) => broken.map((b) => `${ruleName(b.rule)}. ${b.why}`).join(" ");

export function useRuleWatch({ symbol, live, open, planning }: { symbol: string; live: boolean; open: number; planning: boolean }): {
  read: RuleRead | null;
  /** Read again at the moment of sending: why a new trade is held, or null */
  holds(): string | null;
  /** The rules it would go against, for a real order's question */
  names(): string | null;
} {
  const { rules } = usePersistentStore(rulesStore);
  const trades = useJournalTrades();
  const sink = useSinkTrades();
  const [at, setAt] = useState(() => Date.now() / 1000);
  const counting = rules.some(counts);
  useEffect(() => {
    if (!rules.length) return;
    setAt(Date.now() / 1000);
    const timer = setInterval(() => setAt(Date.now() / 1000), TICK_MS);
    return () => clearInterval(timer);
  }, [rules.length, planning]);
  // A real account's finished trades reach the journal as they are read, which only its own page did before: read as the
  // page opens, again as a trade ends, and every couple of minutes
  // (whatever the rules: the charts draw the day's finished trades from the journal too, finishedTrades.ts, 21 Dec 2026)
  useEffect(() => {
    if (!live) return;
    const read = () => void syncBrokerTrades(getRuntime().journal, 1).catch(() => undefined);
    const soon = setTimeout(read, 1500);
    const timer = setInterval(read, SYNC_MS);
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [live, open]);
  const date = tradeDate(at);
  const closed = useMemo((): Idea[] => {
    if (!counting) return [];
    const since = Date.now() - 36 * 3_600_000;
    const recent = trades.filter((t) => t.exitTime >= since);
    const ideas = sink.filter((t) => t.date === date);
    const all = live ? ideasFromLive(ideas, recent) : [...ideasFromJournal(recent), ...ideas.filter((t) => t.paper).map(ideaFromSink).filter((i): i is Idea => i !== null)];
    return all.filter((i) => i.date === date);
  }, [counting, trades, sink, live, date]);

  /** This trade was let through, until its box is sent or taken away */
  const [let_, setLet] = useState(false);
  useEffect(() => {
    if (!planning) setLet(false);
  }, [planning]);
  const now = useRef({ rules, closed, symbol, open, let: let_ });
  now.current = { rules, closed, symbol, open, let: let_ };
  const broken = useMemo(() => brokenNow(rules, { at, symbol, closed, open }), [rules, at, symbol, closed, open]);
  const fresh = useCallback(() => {
    const n = now.current;
    return brokenNow(n.rules, { at: Date.now() / 1000, symbol: n.symbol, closed: n.closed, open: n.open });
  }, []);
  const onAnyway = useCallback(() => setLet(true), []);
  return {
    read: broken.length ? { text: textOf(broken), held: !let_ && broken.some((b) => b.rule.stop), onAnyway } : null,
    holds: useCallback(() => {
      const held = now.current.let ? [] : fresh().filter((b) => b.rule.stop);
      return held.length ? textOf(held) : null;
    }, [fresh]),
    names: useCallback(() => {
      const list = fresh();
      return list.length ? list.map((b) => ruleName(b.rule)).join(", ") : null;
    }, [fresh]),
  };
}

/** The rule a new trade would go against, over the button that sends it */
export function RuleNotice({ rule }: { rule: RuleRead | null | undefined }) {
  if (!rule) return null;
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">
      <p>
        <span className="font-semibold">Your rule.</span> {rule.text}
      </p>
      {rule.held && (
        <button type="button" onClick={rule.onAnyway} className="self-start rounded border border-warn px-2 py-0.5 font-medium hover:bg-warn hover:text-warn-bg">
          Place it anyway
        </button>
      )}
    </div>
  );
}
