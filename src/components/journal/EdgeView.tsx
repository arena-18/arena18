"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { valueOf } from "@/lib/journal/facts";
import { findingsOf, versus, type Finding } from "@/lib/journal/findings";
import { outcomeOf } from "@/lib/journal/ideas";
import type { StatsRange } from "@/lib/journal/journalStats";
import { readSearch } from "@/lib/journal/search";
import { useJournal } from "./journalContext";
import { BUTTON, Chip, Curve, figure, PlayButton, plural, Signal, SizeBar, toneOf, TradeRow } from "./parts";
import { StatsView } from "./StatsView";

// Edge (17 Dec 2026): ask for trades in plain words, or read what works and what costs. Every number under it is the old
// Stats page, folded away until it is wanted.

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
const average = (values: readonly number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);

export function EdgeView({ query, onQuery, range, onRange }: { query: string; onQuery(query: string): void; range: StatsRange; onRange(range: StatsRange): void }) {
  const { seen, setups, today, money, notes } = useJournal();
  const box = useRef<HTMLInputElement>(null);
  const [numbers, setNumbers] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      box.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Things to try that this trader's own trades can answer
  const examples = useMemo(() => {
    const symbols = new Map<string, number>();
    for (const f of seen) symbols.set(f.idea.symbol, (symbols.get(f.idea.symbol) ?? 0) + 1);
    const setup = setups.find((s) => seen.some((f) => f.setup === s));
    const market = [...symbols.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "MNQ";
    return ["shorts after 11", `${market} longs`, ...(setup ? [`${setup.toLowerCase()} this month`] : []), "fridays after a loss", "winners that broke the plan"];
  }, [seen, setups]);
  const ideas = useMemo(() => seen.map((f) => f.idea), [seen]);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Where your edge is</h1>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 focus-within:border-text">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden fill="none" stroke="var(--muted)" strokeWidth="1.8" strokeLinecap="round" className="shrink-0">
            <circle cx="8" cy="8" r="5.5" />
            <path d="m12.5 12.5 3.5 3.5" />
          </svg>
          <input
            ref={box}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onQuery("");
                event.currentTarget.blur();
              }
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder="Find trades in plain words"
            aria-label="Find trades in plain words"
            className="min-w-0 flex-1 bg-transparent py-3 text-base outline-none! placeholder:text-muted"
          />
          <kbd className="hidden rounded border border-line px-1.5 font-mono text-[11px] text-muted md:inline">/</kbd>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {examples.map((example) => (
            <Chip key={example} on={query === example} onPress={() => onQuery(query === example ? "" : example)}>
              {example}
            </Chip>
          ))}
        </div>
      </div>
      {query.trim() ? <Answer key={query.trim()} query={query} today={today} onClear={() => onQuery("")} /> : <Found onQuery={onQuery} />}
      <section className="border-t border-line pt-4">
        <button type="button" onClick={() => setNumbers((on) => !on)} aria-expanded={numbers} className="flex items-center gap-2 text-sm font-semibold">
          <span className="text-muted" aria-hidden>
            {numbers ? "▾" : "▸"}
          </span>
          All the numbers
        </button>
        {numbers && (
          <div className="pt-5">
            <StatsView ideas={ideas} notes={notes} range={range} onRange={onRange} today={today} money={money} />
          </div>
        )}
      </section>
    </div>
  );
}

/** Nothing asked: the plan first, then what works and what costs, each with how sure it is */
function Found({ onQuery }: { onQuery(query: string): void }) {
  const { seen, money } = useJournal();
  const found = useMemo(() => findingsOf(seen, money), [seen, money]);
  const value = (kept: boolean) => seen.filter((f) => f.kept === kept).flatMap((f) => valueOf(f, money) ?? []);
  const kept = value(true);
  const broke = value(false);
  const working = found.working.slice(0, 6);
  const costing = found.costing.slice(0, 6);
  const most = Math.max(...[...working, ...costing].map((f) => Math.abs(f.avg)), 0.01);
  const list = (title: string, items: readonly Finding[], none: string) => (
    <section aria-label={title} className="flex flex-col">
      <div className="flex items-baseline justify-between border-b border-line pb-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <span className="text-xs text-muted">a trade</span>
      </div>
      {items.map((f) => (
        <button
          key={f.question.key}
          type="button"
          onClick={() => onQuery(f.question.ask)}
          title={`${plural(f.trades, "trade")}, ${figure(f.total, money)} in all`}
          className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-1 border-b border-line px-1 py-2.5 text-left text-sm last:border-b-0 hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_4rem_4rem_7.5rem]"
        >
          <span className="min-w-0">
            {f.question.short ?? f.question.name} <span className="text-muted">{f.trades}</span>
          </span>
          <span className="hidden sm:block">
            <SizeBar value={f.avg} most={most} />
          </span>
          <span className={`tabular text-right font-mono text-xs ${toneOf(f.avg)}`}>{figure(f.avg, money)}</span>
          <Signal sure={f.sure} />
        </button>
      ))}
      {!items.length && <p className="pt-3 text-sm text-muted">{none}</p>}
    </section>
  );
  return (
    <div className="flex flex-col gap-8">
      {kept.length >= 3 && broke.length >= 3 ? (
        <p className="max-w-prose text-xl leading-snug">
          A trade by your plan makes you <span className={`font-mono ${toneOf(average(kept))}`}>{figure(average(kept), money)}</span>. One that breaks it, <span className={`font-mono ${toneOf(average(broke))}`}>{figure(average(broke), money)}</span>.
        </p>
      ) : (
        <p className="text-sm text-muted">Answer “Did you keep your plan?” on a few more trades, and this says what keeping it is worth.</p>
      )}
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        {list("Working", working, "Nothing yet. Each kind of trade needs about 12 before it says anything.")}
        {list("Costing you", costing, found.asked ? "Nothing that loses money on its own." : "Nothing yet.")}
      </div>
      <p className="max-w-prose text-xs text-muted">
        The bars say how sure each one is. “Clear so far” means a difference this wide is unlikely to be luck alone, and your newest trades agree. {found.asked > 0 && `${found.asked} kinds of trade were compared, and about one in twenty would look this clear by luck.`}
      </p>
    </div>
  );
}

const FIRST = 8;

function Answer({ query, today, onClear }: { query: string; today: string; onClear(): void }) {
  const { seen, setups, money, makeRule, watch } = useJournal();
  const [more, setMore] = useState(false);
  const read = useMemo(() => {
    const search = readSearch(query, { setups, today });
    const found = seen.filter(search.test);
    return { search, found, against: versus(seen, search.test, money) };
  }, [query, setups, today, seen, money]);
  const { search, found, against } = read;
  const decided = found.filter((f) => outcomeOf(f.idea) !== "flat");
  const won = decided.filter((f) => outcomeOf(f.idea) === "win").length;
  const charted = found.flatMap((f) => {
    const value = valueOf(f, money);
    return value === null ? [] : [{ value, date: f.idea.date }];
  });
  // Asking for winners finds winners: nothing to be sure or unsure of
  const askedResult = search.chips.some((c) => c.group === "result");
  const list = [...found].reverse();
  const ids = list.map((f) => f.idea.id);
  const numbers: [string, string, string?][] = [
    [String(found.length), found.length === 1 ? "trade" : "trades"],
    ...(charted.length
      ? ([
          [figure(against.total, money), "in all", toneOf(against.total)],
          [figure(against.avg, money), "a trade", toneOf(against.avg)],
        ] as [string, string, string][])
      : []),
    ...(decided.length && !askedResult ? ([[`${Math.round((won / decided.length) * 100)}%`, "won"]] as [string, string][]) : []),
    ...(against.rest !== null && charted.length ? ([[figure(against.rest, money), "a trade, all others", "text-muted"]] as [string, string, string][]) : []),
  ];
  return (
    <div className="flex flex-col gap-6">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="text-muted">Showing</span>
        {search.chips.length === 0 && <b className="font-semibold">every trade</b>}
        {search.chips.map((chip, i) => (
          <span key={`${chip.group}-${chip.text}`}>
            {i > 0 && <span className="text-muted">{search.chips[i - 1].group === chip.group ? "or " : "+ "}</span>}
            <b className="font-semibold">{chip.text}</b>
          </span>
        ))}
        <button type="button" onClick={onClear} className="ml-2 text-xs text-muted underline-offset-2 hover:text-text hover:underline">
          Clear
        </button>
      </p>
      {found.length === 0 ? (
        <p className="text-xl">No trades match that.</p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-x-10 gap-y-4">
            {numbers.map(([value, name, tone]) => (
              <div key={name} className="flex flex-col-reverse">
                <dt className="text-xs text-muted">{name}</dt>
                <dd className={`tabular font-mono text-2xl font-semibold ${tone ?? ""}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {search.chips.length > 0 && !askedResult && (
            <div className="flex flex-wrap items-center gap-5">
              <Signal sure={against.sure} />
              {search.rule && against.rest !== null && against.avg < against.rest && (
                <button type="button" className={BUTTON} onClick={() => makeRule(search.rule!)}>
                  Make it a rule
                </button>
              )}
            </div>
          )}
          {charted.length > 1 && <Curve dates={charted.map((c) => c.date)} series={[{ name: "These trades", values: charted.map((c) => c.value), ink: "text" }]} money={money} height={190} />}
          {list.length > 0 && <PlayButton onPress={() => watch({ ids: list.slice(0, 20).reverse().map((f) => f.idea.id), title: query })}>{list.length > 20 ? "Play the newest 20" : "Play them back"}</PlayButton>}
          <div className="border-t border-line">
            {list.slice(0, more ? 400 : FIRST).map((f) => (
              <TradeRow key={f.idea.id} fact={f} list={ids} dated />
            ))}
          </div>
          {!more && list.length > FIRST && (
            <button type="button" className={`${BUTTON} self-start`} onClick={() => setMore(true)}>
              Show all {list.length}
            </button>
          )}
          {more && list.length > 400 && <p className="text-xs text-muted">The newest 400 of {list.length}.</p>}
        </>
      )}
    </div>
  );
}
