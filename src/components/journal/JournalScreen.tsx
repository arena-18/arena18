"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { backtestStore } from "@/components/backtest/backtestStore";
import { planOf } from "@/lib/backtest/run";
import { syncBrokerTrades, type SyncResult } from "@/lib/brokerSync";
import { todayTradeDate } from "@/lib/journal/days";
import { factsOf, setupsOf } from "@/lib/journal/facts";
import { accountIdeas, ideaFromSink, ideasFromJournal, ideasFromLive, ideasFromRuns, liveAccountsOf, notesFromRuns, type Idea, type IdeaSource } from "@/lib/journal/ideas";
import { ideaNotes } from "@/lib/journal/ideaNotes";
import type { StatsRange } from "@/lib/journal/journalStats";
import { accountDays } from "@/lib/journal/journalViews";
import { lookBack, weekDaysOf } from "@/lib/journal/lookBack";
import type { RuleSeed } from "@/lib/journal/rules";
import { NO_CHANGE, type Change } from "@/lib/journal/whatIf";
import { useFeedStatus } from "@/lib/market/feedStatus";
import type { HistorySource } from "@/lib/market/replayHistory";
import { createPersistentStore, usePersistentStore } from "@/lib/persistentStore";
import { refreshIdeas } from "@/lib/risksync/client";
import { getRuntime, useJournalTrades, useSinkTrades } from "@/lib/runtime";
import { CalendarView, type CalendarState } from "./CalendarView";
import { EdgeView } from "./EdgeView";
import { StatsTab } from "./StatsView";
import { JournalContext, type JournalTab, type JournalValue, type Watching } from "./journalContext";
import { dayName, MoneyUnit } from "./JournalViews";
import { Segments } from "./parts";
import { Replay } from "./Replay";
import { RuleDialog } from "./Rules";
import { TodayView } from "./TodayView";
import { TradeSheet } from "./TradeSheet";
import { markupReturn } from "@/components/share/markupSession";
import { WeekCard } from "./WeekCard";
import { WhatIfView } from "./WhatIfView";

// The journal (rebuilt 17 Dec 2026): every trade once, in R where it went in with a stop. Today asks one question a trade
// before its result shows; Calendar is the month, the week and the year; Edge says what works and finds trades in plain
// words; Stats is every number (a tab of its own since 21 Dec 2026); What if plays the same trades another way. A loss taken by the plan is grey, not red; red is for a broken plan.

const view = createPersistentStore<{
  source: IdeaSource;
  tab?: JournalTab;
  range?: StatsRange;
  account?: string | null;
  unit?: "r" | "money";
  /** The calendar's month or year, and what the year is coloured by */
  mode?: "month" | "year";
  by?: "result" | "plan";
  /** Days up to this one are not asked about any more */
  letGo?: string;
  /** A day put off: its results show, and it can still be looked back on */
  later?: string | null;
}>("sinktrades.journal.view.v3", { source: "live" });

/** How often the open journal reads the accounts' finished trades again */
const SYNC_MS = 60_000;

const SOURCES: { key: IdeaSource; label: string; empty: string }[] = [
  { key: "live", label: "Live", empty: "Trades on your real accounts land here once they close: Risk-Sync ideas, and anything else the accounts trade." },
  { key: "paper", label: "Paper", empty: "Trades you close on the Trade page land here." },
  { key: "backtest", label: "Backtests", empty: "Trades from finished backtest mornings land here." },
];

/** Reads the accounts' finished trades into the journal while it is open, and says how the last read went */
function useLiveSync(on: boolean): SyncResult | null {
  const [result, setResult] = useState<SyncResult | null>(null);
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    const run = async () => {
      // Finished Risk-Sync ideas are taken in as the engine's list is read; broker round trips from the accounts
      await refreshIdeas().catch(() => undefined);
      const read = await syncBrokerTrades(getRuntime().journal, 30);
      if (!stopped) setResult(read);
    };
    void run();
    const timer = setInterval(() => void run(), SYNC_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [on]);
  return result;
}

const TABS: { key: JournalTab; name: string }[] = [
  { key: "today", name: "Today" },
  { key: "calendar", name: "Calendar" },
  { key: "edge", name: "Edge" },
  { key: "stats", name: "Stats" },
  { key: "whatif", name: "What if" },
];

export function JournalScreen() {
  const { source, tab: kept = "today", range = "30d", account: picked = null, unit, mode = "month", by = "result", letGo = null, later = null } = usePersistentStore(view);
  // A backtest's days are in the past: its trades are read in the calendar, with nothing to ask today
  const tab: JournalTab = source === "backtest" && kept === "today" ? "calendar" : kept;
  const trades = useJournalTrades();
  const sink = useSinkTrades();
  const synced = useLiveSync(source === "live");
  const { runs } = usePersistentStore(backtestStore);
  const own = usePersistentStore(ideaNotes);
  // A backtest's trades were tagged as each day ended: those answers stand until the journal is given another
  const notes = useMemo(() => {
    if (source !== "backtest") return own;
    const merged = { ...own };
    for (const [id, note] of Object.entries(notesFromRuns(runs))) merged[id] = { ...note, ...own[id] };
    return merged;
  }, [source, runs, own]);
  const feed = useFeedStatus().state;
  // The real accounts with a trade in the journal; one picked shows that account's own trades in its dollars
  const accounts = useMemo(() => (source === "live" ? liveAccountsOf(sink, trades) : []), [source, sink, trades]);
  // Today is the trader's day, whatever the number of accounts it was traded on
  const account = tab !== "today" && picked !== null && accounts.some((a) => a.key === picked) ? picked : null;
  // R or dollars (15 Dec 2026, asked for both): the trader's pick, else dollars for one account's own trades and R for
  // the ideas
  const money = unit ? unit === "money" : account !== null;
  const every = useMemo(
    () =>
      source === "live"
        ? ideasFromLive(sink, trades)
        : source === "paper"
          ? [...ideasFromJournal(trades), ...sink.filter((t) => t.paper).map(ideaFromSink).filter((i): i is Idea => i !== null)]
          : ideasFromRuns(runs, (run) => planOf(run).firm),
    [source, trades, runs, sink],
  );
  const shown = useMemo(() => (account ? accountIdeas(sink, trades, account) : every), [account, sink, trades, every]);
  const everyFact = useMemo(() => factsOf(every, notes), [every, notes]);
  const all = useMemo(() => (shown === every ? everyFact : factsOf(shown, notes)), [shown, every, everyFact, notes]);
  const newest = all.length ? all.reduce((d, f) => (f.idea.date > d ? f.idea.date : d), "") : null;
  const clock = useToday();
  const today = source === "backtest" ? (newest ?? clock) : clock;
  const look = useMemo(() => (source === "backtest" ? lookBack([], today, null) : lookBack(everyFact, today, letGo, later)), [source, everyFact, today, letGo, later]);
  // Until each is answered, the day's results show nowhere: on one account's page the whole day waits
  const hidden = useMemo(() => new Set(account ? (look.waiting.length ? all.filter((f) => f.idea.date === look.date).map((f) => f.idea.id) : []) : look.waiting.map((f) => f.idea.id)), [account, look, all]);
  const seen = useMemo(() => (hidden.size ? all.filter((f) => !hidden.has(f.idea.id)) : all), [all, hidden]);
  const setups = useMemo(() => setupsOf(notes), [notes]);

  const [place, setPlace] = useState<Pick<CalendarState, "day" | "week"> & { month: CalendarState["month"] | null }>({ month: null, day: null, week: null });
  const lastSeen = seen.length ? seen[seen.length - 1].idea.date : today;
  const month = place.month ?? { year: Number(lastSeen.slice(0, 4)), month: Number(lastSeen.slice(5, 7)) - 1 };
  const [query, setQuery] = useState("");
  const [change, setChange] = useState<Change>(NO_CHANGE);
  const [opened, setOpened] = useState<{ id: string; list: readonly string[] } | null>(null);
  const [seed, setSeed] = useState<RuleSeed | null>(null);
  const [weekCard, setWeekCard] = useState<string | null>(null);
  const [watching, setWatching] = useState<Watching | null>(null);

  // Back from marking a trade up on the chart: its sheet opens, which opens its share studio (TradeSheet)
  useEffect(() => {
    const back = markupReturn.peek();
    if (back && all.some((f) => f.idea.id === back)) setOpened({ id: back, list: [back] });
  }, [all]);
  const go = useCallback((next: JournalTab) => view.set((v) => ({ ...v, tab: next })), []);
  const show = (change: Partial<typeof place>) => {
    setPlace((p) => ({ ...p, ...change }));
    view.set((v) => ({ ...v, mode: "month", tab: "calendar" }));
  };
  const monthOf = (date: string) => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) - 1 });
  const historyOf = useCallback((idea: Idea): HistorySource => idea.history ?? (feed === "live" || feed === "reconnecting" ? "any" : "feed"), [feed]);
  const value: JournalValue = {
    source,
    all,
    seen,
    hidden,
    notes,
    money,
    today,
    setups,
    historyOf,
    simulated: (idea) => idea.simulated === true || (historyOf(idea) === "feed" && feed === "simulated"),
    open: (id, list = [id]) => setOpened({ id, list }),
    watch: setWatching,
    playWeek: (monday) => {
      const ids = weekDaysOf(all, monday).flatMap((d) => d.trades.map((f) => f.idea.id));
      if (ids.length) setWatching({ ids, title: `Week of ${dayName(monday).replace(/^\w+ /, "")}`, week: monday });
    },
    makeRule: setSeed,
    go,
    ask: (q) => {
      setQuery(q);
      go("edge");
    },
    showDay: (date) => show({ month: monthOf(date), day: date, week: null }),
    showWeek: (monday) => {
      // A week across two months opens on the one its trades are in
      const inWeek = all.find((f) => f.idea.date >= monday && Date.parse(f.idea.date) < Date.parse(monday) + 7 * 86_400_000);
      show({ month: monthOf(inWeek?.idea.date ?? monday), day: null, week: monday });
    },
  };

  // Each account's dollars by day, under the month; a day still to look back on is left out of them too
  const days = useMemo(() => {
    if (source !== "live" || accounts.length === 0 || tab !== "calendar") return [];
    const held = look.waiting.length ? look.date : null;
    const out = (list: readonly Idea[]) => (held ? list.filter((i) => i.date !== held) : list);
    return accountDays(accounts, (key) => out(accountIdeas(sink, trades, key)));
  }, [source, accounts, tab, sink, trades, look]);
  const cardIdeas = useMemo(() => {
    const waiting = new Set(look.waiting.map((f) => f.idea.id));
    return every.filter((i) => !waiting.has(i.partOf ?? i.id));
  }, [every, look]);
  const openedFact = opened ? all.find((f) => f.idea.id === opened.id) : undefined;
  const empty = every.length === 0;

  return (
    <JournalContext.Provider value={value}>
      <MoneyUnit.Provider value={money}>
        <div className="h-full overflow-y-auto">
          <div className="mx-auto flex max-w-6xl flex-col gap-7 px-4 py-6 md:px-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <nav className="flex gap-5 text-sm" aria-label="Journal">
                {TABS.filter((t) => source !== "backtest" || t.key !== "today").map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    aria-current={tab === t.key ? "page" : undefined}
                    onClick={() => go(t.key)}
                    className={`whitespace-nowrap border-b-2 pb-0.5 ${tab === t.key ? "border-text font-semibold" : "border-transparent text-muted hover:text-text"}`}
                  >
                    {t.name}
                  </button>
                ))}
              </nav>
              <div className="flex items-center gap-2 sm:ml-auto">
                <Segments
                  label="Trades from"
                  value={source}
                  options={SOURCES.map((s) => ({ value: s.key, name: s.label }))}
                  onPick={(s) => {
                    view.set((v) => ({ ...v, source: s }));
                    setPlace({ month: null, day: null, week: null });
                    setOpened(null);
                  }}
                />
                {tab !== "whatif" && (
                  <Segments
                    label="Results in"
                    mono
                    value={money ? "money" : "r"}
                    options={[
                      { value: "r", name: "R", hint: "Results in R, each idea as one trade" },
                      { value: "money", name: "$", hint: "Results in dollars" },
                    ]}
                    onPick={(u) => view.set((v) => ({ ...v, unit: u }))}
                  />
                )}
              </div>
            </div>
            {source === "live" && accounts.length > 1 && tab !== "today" && (
              <div className="-mt-2 flex flex-wrap gap-1.5 text-xs" role="group" aria-label="Account">
                {[{ key: null, name: "All accounts" }, ...accounts].map((a) => (
                  <button
                    key={a.key ?? "all"}
                    type="button"
                    aria-pressed={account === a.key}
                    onClick={() => {
                      view.set((v) => ({ ...v, account: a.key }));
                      setOpened(null);
                    }}
                    className={`rounded-full border px-2.5 py-0.5 ${account === a.key ? "border-text bg-surface-2 font-semibold" : "border-line text-muted hover:text-text"}`}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            )}
            {source === "live" && synced && (synced.state !== "done" || synced.sources.some((x) => x.error)) && (
              <p className="-mt-3 text-xs text-warn">
                {synced.state === "failed"
                  ? `Could not read your accounts’ trades: ${synced.message}`
                  : synced.state === "not-connected"
                    ? "No account is connected, so no new trades are read."
                    : synced.sources
                        .filter((x) => x.error)
                        .map((x) => `${x.broker}: ${x.error}`)
                        .join(" · ")}
              </p>
            )}
            {empty ? (
              <div className="flex flex-col gap-1.5 py-10">
                <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Nothing here yet.</h1>
                <p className="max-w-prose text-sm text-muted">{SOURCES.find((s) => s.key === source)?.empty}</p>
              </div>
            ) : tab === "today" ? (
              <TodayView key={source} look={look} onLater={(date) => view.set((v) => ({ ...v, later: date }))} onLetGo={(date) => view.set((v) => ({ ...v, letGo: v.letGo && v.letGo > date ? v.letGo : date }))} />
            ) : tab === "calendar" ? (
              <CalendarView
                state={{ mode, by, month, day: place.day, week: place.week }}
                onState={({ mode: m, by: b, ...rest }) => {
                  if (m || b) view.set((v) => ({ ...v, ...(m ? { mode: m } : {}), ...(b ? { by: b } : {}) }));
                  if (Object.keys(rest).length) setPlace((p) => ({ ...p, ...rest }));
                }}
                accounts={days}
                account={account}
                onAccount={(key) => view.set((v) => ({ ...v, account: key }))}
                onWeekCard={setWeekCard}
                unitLabel={account ? `this account’s ${money ? "dollars" : "trades"}` : money ? "every account’s dollars" : "each idea once"}
              />
            ) : tab === "edge" ? (
              <EdgeView query={query} onQuery={setQuery} />
            ) : tab === "stats" ? (
              <StatsTab range={range} onRange={(next) => view.set((v) => ({ ...v, range: next }))} />
            ) : (
              <WhatIfView change={change} onChange={setChange} />
            )}
          </div>
        </div>
        {watching && (
          <Replay
            watching={watching}
            onCard={(monday) => {
              setWatching(null);
              setWeekCard(monday);
            }}
            onClose={() => setWatching(null)}
          />
        )}
        {weekCard && <WeekCard ideas={cardIdeas} monday={weekCard} onClose={() => setWeekCard(null)} />}
        {openedFact && <TradeSheet fact={openedFact} list={opened!.list} onStep={(id) => setOpened((o) => (o ? { ...o, id } : o))} onClose={() => setOpened(null)} />}
        {seed && <RuleDialog seed={seed} onClose={() => setSeed(null)} />}
      </MoneyUnit.Provider>
    </JournalContext.Provider>
  );
}

/** Today's trade date, turning over at 18:00 New York while the page is open */
function useToday(): string {
  const [today, setToday] = useState(() => todayTradeDate());
  useEffect(() => {
    const timer = setInterval(() => setToday(todayTradeDate()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}
