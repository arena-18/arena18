"use client";

import { useMemo } from "react";
import { dayNotes, setDayNote } from "@/lib/journal/days";
import { valueOf, type Fact } from "@/lib/journal/facts";
import { outcomeOf, weekStart, type Idea } from "@/lib/journal/ideas";
import { accountWeek, dayToShow, weekGroups, type AccountDays } from "@/lib/journal/journalViews";
import { weekDaysOf } from "@/lib/journal/lookBack";
import { usePersistentStore } from "@/lib/persistentStore";
import { AccountRows, dayName, MonthCalendar, MONTHS, WeekCards } from "./JournalViews";
import { useJournal } from "./journalContext";
import { figure, LINK, NoteField, PlayButton, plural, resultOf, Segments, toneOf, TradeRow } from "./parts";

// The calendar (17 Dec 2026): a month at a time with each week's review beside it, or the whole year at a glance.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface CalendarState {
  mode: "month" | "year";
  by: "result" | "plan";
  month: { year: number; month: number };
  day: string | null;
  week: string | null;
}

/** A set of trades' result in the unit shown: R where any has one, else dollars */
function totalOf(facts: readonly Fact[], money: boolean): { text: string; value: number; inUnit: boolean } {
  const values = facts.flatMap((f) => valueOf(f, money) ?? []);
  if (values.length || !facts.length) {
    const value = values.reduce((s, v) => s + v, 0);
    return { text: figure(value, money), value, inUnit: true };
  }
  const value = facts.reduce((s, f) => s + f.idea.pnl, 0);
  return { text: figure(value, true), value, inUnit: false };
}

export function CalendarView({
  state,
  onState,
  accounts,
  account,
  onAccount,
  onWeekCard,
  unitLabel,
}: {
  state: CalendarState;
  onState(change: Partial<CalendarState>): void;
  /** Each account's dollars by day; empty where there are no accounts */
  accounts: readonly AccountDays[];
  account: string | null;
  onAccount(key: string | null): void;
  onWeekCard(monday: string): void;
  unitLabel: string;
}) {
  const { seen, all, notes, hidden, go, playWeek } = useJournal();
  const ideas = useMemo(() => seen.map((f) => f.idea), [seen]);
  const waiting = all.filter((f) => hidden.has(f.idea.id)).length;
  const day = dayToShow(ideas, state.month.year, state.month.month, state.day);
  const weeks = useMemo(() => weekGroups(ideas, notes), [ideas, notes]);
  const byId = useMemo(() => new Map(seen.map((f) => [f.idea.id, f])), [seen]);
  const monday = state.week ?? (day ? weekStart(day) : null);
  const table = monday && accounts.length ? accountWeek(accounts, monday, state.month.year, state.month.month) : null;
  const years = [...new Set(seen.map((f) => Number(f.idea.date.slice(0, 4))))].sort();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segments
          label="Show"
          value={state.mode}
          options={[
            { value: "month", name: "Month" },
            { value: "year", name: "Year" },
          ]}
          onPick={(mode) => onState({ mode })}
        />
        {waiting > 0 && (
          <span className="text-xs text-muted">
            {plural(waiting, "trade")} not counted yet.{" "}
            <button type="button" className="underline underline-offset-2 hover:text-text" onClick={() => go("today")}>
              Look back first
            </button>
          </span>
        )}
      </div>
      {state.mode === "year" ? (
        <Year state={state} onState={onState} years={years} />
      ) : (
        <>
          <div className="hidden gap-8 md:grid md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              <MonthCalendar
                ideas={ideas}
                notes={notes}
                year={state.month.year}
                month={state.month.month}
                day={state.week ? null : day}
                week={state.week}
                onMonth={(month) => onState({ month, day: null, week: null })}
                onDay={(d) => onState({ day: d, week: null })}
                onWeek={(week) => onState({ week })}
              />
            </div>
            <div className="min-w-0">{state.week ? <WeekReview monday={state.week} onCard={onWeekCard} /> : day ? <DayPanel date={day} /> : <p className="text-sm text-muted">No trades this month.</p>}</div>
          </div>
          {table && table.rows.length > 0 && (
            <div className="hidden pt-3 md:block">
              <AccountRows
                table={table}
                month={MONTHS[state.month.month]}
                day={state.week ? null : day}
                account={account}
                onDay={(d) => onState({ month: { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)) - 1 }, day: d, week: null })}
                onAccount={onAccount}
              />
            </div>
          )}
          <div className="md:hidden">
            <WeekCards
              weeks={weeks}
              notes={notes}
              unitLabel={unitLabel}
              renderIdea={(idea: Idea) => {
                const fact = byId.get(idea.id);
                return fact ? <TradeRow key={idea.id} fact={fact} list={weeks.find((w) => w.ideas.includes(idea))?.ideas.map((i) => i.id) ?? [idea.id]} dated /> : null;
              }}
              onPlay={playWeek}
              onWeekCard={onWeekCard}
            />
          </div>
        </>
      )}
    </div>
  );
}

function DayPanel({ date }: { date: string }) {
  const { all, seen, money, hidden, go, source, watch } = useJournal();
  const notes = usePersistentStore(dayNotes);
  const facts = all.filter((f) => f.idea.date === date);
  const hide = facts.some((f) => hidden.has(f.idea.id));
  const total = totalOf(seen.filter((f) => f.idea.date === date), money);
  const list = facts.map((f) => f.idea.id);
  return (
    <section aria-label="The day picked" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between border-b border-line pb-2">
        <h2 className="text-base font-semibold">
          {WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]} {Number(date.slice(8))}
        </h2>
        {hide ? (
          <button type="button" className={LINK} onClick={() => go("today")}>
            Look back on it
          </button>
        ) : (
          <span className={`tabular font-mono text-sm font-semibold ${toneOf(total.value)}`}>{total.text}</span>
        )}
      </div>
      <div>
        {facts.map((f) => (
          <TradeRow key={f.idea.id} fact={f} list={list} />
        ))}
      </div>
      {!hide && <PlayButton onPress={() => watch({ ids: list, title: dayName(date) })}>{list.length === 1 ? "Play the trade" : "Play the day"}</PlayButton>}
      {/* A backtest replays a day the trader may have notes on already */}
      {source !== "backtest" && <NoteField key={date} value={notes[date]?.recap ?? ""} onSave={(recap) => setDayNote(date, { recap })} rows={3} label="A note about the day" placeholder="Anything about the day?" />}
    </section>
  );
}

/** A week in words, its trades, and what the trader takes into the next one */
function WeekReview({ monday, onCard }: { monday: string; onCard(monday: string): void }) {
  const { seen, money, source, playWeek } = useJournal();
  const notes = usePersistentStore(dayNotes);
  const days = weekDaysOf(seen, monday).filter((d) => d.trades.length);
  const facts = days.flatMap((d) => d.trades);
  const key = `week-${monday}`;
  if (!facts.length) return <p className="text-sm text-muted">No trades that week.</p>;
  const total = totalOf(facts, money);
  const asked = facts.filter((f) => f.kept !== undefined);
  const broke = asked.filter((f) => f.kept === false);
  const lost = totalOf(broke, money);
  const byPlan = totalOf(asked.filter((f) => f.kept), money);
  const best = days.map((d) => ({ date: d.date, ...totalOf(d.trades, money) })).sort((a, b) => b.value - a.value)[0];
  const friday = new Date(Date.parse(`${monday}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
  const short = (d: string) => dayName(d).replace(/^\w+ /, "");
  const list = facts.map((f) => f.idea.id);
  return (
    <section aria-label="The week" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between border-b border-line pb-2">
        <h2 className="text-base font-semibold">
          {short(monday)} to {short(friday)}
        </h2>
        <span className={`tabular font-mono text-sm font-semibold ${toneOf(total.value)}`}>{total.text}</span>
      </div>
      <p className="text-lg leading-snug">
        {asked.length ? `You kept your plan on ${asked.length - broke.length} of ${asked.length}.` : "Not looked back on yet."}{" "}
        {broke.length > 0 && `The ${broke.length === 1 ? "one that didn’t" : `${broke.length} that didn’t`} ${lost.value < 0 ? "cost" : "made"} ${lost.text.replace(/^[+−]/, "")}.`}
      </p>
      <p className="text-sm text-muted">
        {broke.length > 0 && broke.length < asked.length && `By the plan alone: ${byPlan.text}. `}
        {best.value > 0 ? `${WEEKDAYS[new Date(`${best.date}T00:00:00Z`).getUTCDay()]} was the best day at ${best.text}.` : "No green days, and that happens."}
      </p>
      <PlayButton onPress={() => playWeek(monday)}>Play the week</PlayButton>
      <div>
        {facts.map((f) => (
          <TradeRow key={f.idea.id} fact={f} list={list} dated />
        ))}
      </div>
      {source !== "backtest" && <NoteField key={key} value={notes[key]?.recap ?? ""} onSave={(recap) => setDayNote(key, { recap })} rows={3} label="What you take into next week" placeholder="What are you taking into next week?" />}
      <button type="button" className={`${LINK} self-start`} onClick={() => onCard(monday)} title="This week as a picture to share">
        Make the week card
      </button>
    </section>
  );
}

/** Every day of a year as a small square, by what it made or by whether the plan was kept */
function Year({ state, onState, years }: { state: CalendarState; onState(change: Partial<CalendarState>): void; years: readonly number[] }) {
  const { seen, money } = useJournal();
  const year = years.includes(state.month.year) ? state.month.year : (years[years.length - 1] ?? state.month.year);
  const facts = useMemo(() => seen.filter((f) => f.idea.date.startsWith(String(year))), [seen, year]);
  const byDate = useMemo(() => {
    const map = new Map<string, Fact[]>();
    for (const f of facts) map.set(f.idea.date, [...(map.get(f.idea.date) ?? []), f]);
    return map;
  }, [facts]);
  const total = totalOf(facts, money);
  const asked = facts.filter((f) => f.kept !== undefined);
  const most = Math.max(0.01, ...[...byDate.values()].map((list) => totalOf(list, money)).flatMap((t) => (t.inUnit ? [Math.abs(t.value)] : [])));
  const won = facts.filter((f) => outcomeOf(f.idea) === "win").length;
  const go = (by: number) => {
    const next = years[years.indexOf(year) + by];
    if (next) onState({ month: { year: next, month: state.month.month } });
  };
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-2xl font-semibold tracking-tight">{year}</h2>
        {years.length > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} disabled={years[0] === year} aria-label="Year before" className="grid h-8 w-8 place-items-center rounded-lg border border-line text-muted hover:text-text disabled:opacity-30">
              ‹
            </button>
            <button type="button" onClick={() => go(1)} disabled={years[years.length - 1] === year} aria-label="Year after" className="grid h-8 w-8 place-items-center rounded-lg border border-line text-muted hover:text-text disabled:opacity-30">
              ›
            </button>
          </>
        )}
        <span className="text-sm text-muted">
          {plural(byDate.size, "day")}, {plural(facts.length, "trade")}, <span className={`font-mono ${toneOf(total.value)}`}>{total.text}</span>, {facts.length ? Math.round((won / facts.length) * 100) : 0}% won
          {asked.length > 0 && `. Plan kept on ${Math.round((asked.filter((f) => f.kept).length / asked.length) * 100)}%.`}
        </span>
        <span className="ml-auto" />
        <Segments
          label="Colour by"
          value={state.by}
          options={[
            { value: "result", name: "Result" },
            { value: "plan", name: "Plan" },
          ]}
          onPick={(by) => onState({ by })}
        />
      </div>
      <p className="-mt-3 text-xs text-muted">{state.by === "result" ? "Green made money, grey gave some back. A red edge is a broken plan." : "Dark days kept the plan, red ones broke it, pale ones were not looked back on."}</p>
      <div className="grid grid-cols-2 gap-x-8 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
        {MONTHS.map((name, m) => {
          const prefix = `${year}-${pad(m + 1)}`;
          const inMonth = facts.filter((f) => f.idea.date.startsWith(prefix));
          if (!inMonth.length) return null;
          const sum = totalOf(inMonth, money);
          const length = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
          const days = Array.from({ length }, (_, i) => `${prefix}-${pad(i + 1)}`).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() % 6 !== 0);
          const lead = new Date(`${days[0]}T00:00:00Z`).getUTCDay() - 1;
          return (
            <div key={name} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between">
                <button type="button" className="text-sm font-semibold hover:underline" onClick={() => onState({ mode: "month", month: { year, month: m }, day: null, week: null })}>
                  {name}
                </button>
                <span className={`tabular font-mono text-xs ${toneOf(sum.value)}`}>{sum.text}</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {Array.from({ length: lead }, (_, i) => (
                  <span key={`lead-${i}`} />
                ))}
                {days.map((date) => {
                  const list = byDate.get(date);
                  if (!list) return <span key={date} className="aspect-[5/4] rounded bg-surface-2" />;
                  const t = totalOf(list, money);
                  const broken = list.some((f) => f.kept === false);
                  const unasked = list.every((f) => f.kept === undefined);
                  // Dollars beside R have no place on R's scale, so a day with no stop on any trade takes a middling shade
                  const depth = t.inUnit ? Math.round(28 + 62 * Math.sqrt(Math.abs(t.value) / most)) : 40;
                  const background = state.by === "plan" ? (broken ? "var(--loss)" : unasked ? "var(--line)" : "var(--text)") : `color-mix(in srgb, var(--${t.value > 0 ? "gain" : "calm"}) ${depth}%, var(--surface))`;
                  return (
                    <button
                      key={date}
                      type="button"
                      onClick={() => onState({ mode: "month", month: { year, month: m }, day: date, week: null })}
                      title={`${dayName(date)} · ${t.text} · ${plural(list.length, "trade")}${list.length === 1 ? ` · ${list[0].idea.symbol} ${resultOf(list[0], money).text}` : ""}`}
                      aria-label={`${dayName(date)}, ${t.text}, ${plural(list.length, "trade")}${broken ? ", a broken plan" : ""}`}
                      className="aspect-[5/4] rounded hover:outline hover:outline-2 hover:outline-offset-1 hover:outline-text"
                      style={{ background, boxShadow: broken && state.by === "result" ? "inset 0 0 0 2px var(--loss)" : undefined }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
