"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { inDollars, monthDays, outcomeOf, rText, tally, type Idea, type IdeaNote, type Tally } from "@/lib/journal/ideas";
import type { AccountWeek, WeekGroup } from "@/lib/journal/journalViews";
import { formatMoney } from "@/lib/journal/stats";
import { PlayButton } from "./parts";

// The journal's month, account rows, running total and weeks (11 Dec 2026, the trader's pick of the prototypes:
// B's calendar with C's account rows, D's curve, E's weeks on a phone).

type Notes = Readonly<Record<string, IdeaNote>>;

/** Whether the journal reads in dollars rather than R (its R | $ switch) */
export const MoneyUnit = createContext(false);
/** A tally as the journal's unit reads it */
function useSee(): (t: Tally) => Tally {
  const money = useContext(MoneyUnit);
  return (t) => (money ? inDollars(t) : t);
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export const dayName = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
};

/** A tally's result: R, and the dollars of any trades with no stop to read R from ("+1.50R · +$50.00") */
export function resultText(t: Tally): string {
  if (t.count === 0) return "";
  if (t.withoutR === t.count) return formatMoney(t.pnl, true);
  return rText(t.r) + (t.withoutR ? ` · ${formatMoney(t.pnlWithoutR, true)}` : "");
}

const money = (v: number) => formatMoney(v, true).replace(/\.00$/, "");

/** The same, short enough for a calendar day: R alone unless no trade has one */
const shortResult = (t: Tally) => (t.count === 0 ? "" : t.withoutR === t.count ? money(t.pnl) : rText(t.r));
/** Trades with no R beside ones with one: their dollars, shown apart so neither is hidden */
const restText = (t: Tally) => (t.withoutR > 0 && t.withoutR < t.count ? money(t.pnlWithoutR) : "");
const valueOf = (t: Tally) => (t.withoutR === t.count ? t.pnl : t.r);
const toneOf = (v: number) => (v > 0 ? "text-gain" : v < 0 ? "text-calm" : "text-muted");

/** An idea's dot: green won, grey otherwise, ringed red where the plan was broken, hollow while not answered */
function Dot({ idea, note, size = 8 }: { idea: Idea; note: IdeaNote | undefined; size?: number }) {
  const won = outcomeOf(idea) === "win";
  const answered = note?.kept !== undefined;
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        background: !answered ? "transparent" : won ? "var(--gain)" : "var(--calm-bg)",
        boxShadow: note?.kept === false ? "0 0 0 2px var(--loss)" : !answered ? `inset 0 0 0 1.5px ${won ? "var(--gain)" : "var(--calm-bg)"}` : undefined,
      }}
    />
  );
}

export function MonthCalendar({
  ideas,
  notes,
  year,
  month,
  day,
  week: shownWeek,
  onMonth,
  onDay,
  onWeek,
}: {
  ideas: readonly Idea[];
  notes: Notes;
  year: number;
  month: number;
  day: string | null;
  /** The week whose review shows beside the month, by its Monday */
  week: string | null;
  onMonth(m: { year: number; month: number }): void;
  onDay(date: string): void;
  onWeek(monday: string): void;
}) {
  const weeks = monthDays(ideas, notes, year, month);
  const see = useSee();
  const total = see(tally(
    ideas.filter((i) => Number(i.date.slice(0, 4)) === year && Number(i.date.slice(5, 7)) - 1 === month),
    notes,
  ));
  const step = (by: number) => {
    const d = new Date(Date.UTC(year, month + by, 1));
    onMonth({ year: d.getUTCFullYear(), month: d.getUTCMonth() });
  };
  const byDate = new Map<string, Idea[]>();
  for (const idea of ideas) byDate.set(idea.date, [...(byDate.get(idea.date) ?? []), idea]);
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4" aria-label="Month">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => step(-1)} className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted hover:text-text" aria-label="Month before">
          ‹
        </button>
        <span className="text-lg font-semibold tracking-tight">
          {MONTHS[month]} {year}
        </span>
        <button type="button" onClick={() => step(1)} className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted hover:text-text" aria-label="Month after">
          ›
        </button>
        <span className="ml-auto flex flex-col items-end">
          <span className={`tabular font-mono text-lg font-semibold ${toneOf(valueOf(total))}`}>{resultText(total) || "no trades"}</span>
          <span className="text-xs text-muted">
            {total.count} trade{total.count === 1 ? "" : "s"}
            {total.answered ? ` · ${total.kept} of ${total.answered} by your plan` : ""}
          </span>
        </span>
      </div>
      <div className="grid grid-cols-[repeat(5,minmax(0,1fr))_4.5rem] gap-1.5 pt-1 text-[11px] text-muted">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
        <span className="text-right">Week</span>
      </div>
      {weeks.map((week) => {
        const wk = see(tally(week.flatMap((d) => byDate.get(d.date) ?? []), notes));
        return (
          <div key={week[0].date} className="grid grid-cols-[repeat(5,minmax(0,1fr))_4.5rem] gap-1.5">
            {week.map((d) => {
              const t = see(d.tally);
              const here = byDate.get(d.date) ?? [];
              const on = d.date === day;
              const v = valueOf(t);
              return (
                <button
                  key={d.date}
                  type="button"
                  onClick={() => here.length && onDay(d.date)}
                  disabled={!here.length}
                  aria-pressed={on}
                  aria-label={`${dayName(d.date)}${here.length ? `, ${resultText(t)}` : ", no trades"}`}
                  className={`flex h-[4.75rem] min-w-0 flex-col justify-between rounded-lg p-1.5 text-left ${d.inMonth ? "" : "opacity-40"} ${
                    on ? "border-2 border-text" : `border ${t.broken ? "border-loss" : "border-line"}`
                  } ${!here.length ? "cursor-default" : v > 0 ? "bg-gain/10 hover:bg-gain/15" : "bg-surface-2 hover:bg-line"}`}
                >
                  <span className="flex justify-between text-[10px] text-muted">
                    <span>{Number(d.date.slice(8))}</span>
                    {here.length > 1 && <span>{here.length}</span>}
                  </span>
                  <span className={`tabular truncate font-mono text-[13px] font-semibold ${toneOf(v)}`}>{shortResult(t)}</span>
                  <span className="flex min-h-2 gap-1">
                    {here.map((idea) => (
                      <Dot key={idea.id} idea={idea} note={notes[idea.id]} />
                    ))}
                  </span>
                </button>
              );
            })}
            {wk.count === 0 ? (
              <span />
            ) : (
              <button
                type="button"
                onClick={() => onWeek(week[0].date)}
                aria-pressed={shownWeek === week[0].date}
                aria-label={`The week of ${dayName(week[0].date)}, ${resultText(wk)}`}
                className={`flex min-w-0 flex-col items-end justify-center gap-0.5 rounded-lg pr-1.5 ${shownWeek === week[0].date ? "border-2 border-text" : "hover:bg-surface-2"}`}
              >
                <span className={`tabular max-w-full truncate font-mono text-xs font-semibold ${toneOf(valueOf(wk))}`}>{shortResult(wk)}</span>
                {restText(wk) && <span className={`tabular max-w-full truncate font-mono text-[11px] font-semibold ${toneOf(wk.pnlWithoutR)}`}>{restText(wk)}</span>}
                {wk.answered > 0 && <span className="text-[10px] text-muted">{`${wk.kept}/${wk.answered} plan`}</span>}
                <span className="text-[10px] text-muted">Week ›</span>
              </button>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-gain" />
          won
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-calm-bg" />
          lost by the plan
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-calm-bg" style={{ boxShadow: "0 0 0 2px var(--loss)" }} />
          broke the plan
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ boxShadow: "inset 0 0 0 1.5px var(--calm-bg)" }} />
          not marked
        </span>
      </div>
    </section>
  );
}

/** The week shown, account by account: whole dollars a day, the week and the month */
export function AccountRows({ table, month, day, account, onDay, onAccount }: { table: AccountWeek; month: string; day: string | null; account: string | null; onDay(date: string): void; onAccount(key: string | null): void }) {
  const amount = (v: number | null, strong = false) => (
    <span className={`${v === null ? "text-muted/40" : toneOf(v)} ${strong ? "font-semibold" : ""}`}>{v === null ? "·" : formatMoney(Math.round(v), true).replace(/\.00$/, "").replace("-", "−")}</span>
  );
  const cell = "whitespace-nowrap px-3 py-2.5 text-right";
  return (
    <section aria-label="Each account by day" className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h2 className="text-base font-semibold">Accounts</h2>
        <span className="text-xs text-muted">
          {dayName(table.dates[0]).replace(/^\w+ /, "")} to {dayName(table.dates[4]).replace(/^\w+ /, "")}, in dollars
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] table-fixed border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-xs text-muted">
              <th scope="col" className="w-[26%] py-1.5 pr-3 text-left font-normal">
                <span className="sr-only">Account</span>
              </th>
              {table.dates.map((d, i) => (
                <th key={d} scope="col" className="p-0 font-normal">
                  <button
                    type="button"
                    disabled={table.days[i] === null}
                    onClick={() => onDay(d)}
                    aria-pressed={d === day}
                    className={`w-full whitespace-nowrap px-3 py-1.5 text-right ${d === day ? "font-semibold text-text" : "enabled:hover:text-text"}`}
                  >
                    {WEEKDAYS[i]} {Number(d.slice(8))}
                  </button>
                </th>
              ))}
              <th scope="col" className="whitespace-nowrap py-1.5 pl-8 pr-3 text-right font-normal">
                Week
              </th>
              <th scope="col" className="whitespace-nowrap px-3 py-1.5 text-right font-normal">
                {month}
              </th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((a) => {
              const on = account === a.key;
              return (
                <tr key={a.key} className={`border-b border-line ${on ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
                  <th scope="row" className="py-1 pr-3 text-left font-normal">
                    <button type="button" onClick={() => onAccount(on ? null : a.key)} aria-pressed={on} title={on ? "Show every account" : "Show this account's trades"} className={`block max-w-full truncate py-1.5 text-left ${on ? "font-semibold" : "hover:underline"}`}>
                      {a.name}
                    </button>
                  </th>
                  {a.days.map((v, i) => (
                    <td key={table.dates[i]} className={`${cell} tabular font-mono text-[13px]`}>
                      {amount(v)}
                    </td>
                  ))}
                  <td className={`${cell} tabular pl-8 font-mono text-[13px]`}>{amount(a.week, true)}</td>
                  <td className={`${cell} tabular font-mono text-[13px]`}>{amount(a.month, true)}</td>
                </tr>
              );
            })}
          </tbody>
          {table.rows.length > 1 && (
            <tfoot>
              <tr>
                <th scope="row" className="py-2.5 pr-3 text-left font-semibold">
                  All
                </th>
                {table.days.map((v, i) => (
                  <td key={table.dates[i]} className={`${cell} tabular font-mono text-[13px]`}>
                    {amount(v, true)}
                  </td>
                ))}
                <td className={`${cell} tabular pl-8 font-mono text-[13px]`}>{amount(table.week, true)}</td>
                <td className={`${cell} tabular font-mono text-[13px]`}>{amount(table.month, true)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}

/** The phone's journal: this week up top, then each week, its ideas as dots, opened to its trades */
export function WeekCards({
  weeks,
  notes,
  unitLabel,
  renderIdea,
  onPlay,
  onWeekCard,
}: {
  weeks: WeekGroup[];
  notes: Notes;
  unitLabel: string;
  renderIdea(idea: Idea): ReactNode;
  onPlay(monday: string): void;
  onWeekCard?(monday: string): void;
}) {
  const [open, setOpen] = useState<string | null>(weeks[0]?.start ?? null);
  const see = useSee();
  const first = weeks[0];
  if (!first) return null;
  const now = { ...first, tally: see(first.tally) };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 rounded-2xl bg-text p-4 text-bg">
        <span className="text-xs opacity-75">Week of {dayName(now.start).replace(/^\w+ /, "")}</span>
        <span className="tabular font-mono text-3xl font-semibold">{shortResult(now.tally)}</span>
        {restText(now.tally) && <span className="tabular font-mono text-base font-semibold opacity-85">{restText(now.tally)} on trades with no stop</span>}
        <span className="text-xs opacity-85">
          {now.tally.count} trade{now.tally.count === 1 ? "" : "s"} · {now.tally.answered ? `${now.tally.kept} of ${now.tally.answered} by your plan` : "none marked yet"} · {unitLabel}
        </span>
        {onWeekCard && (
          <button type="button" onClick={() => onWeekCard(now.start)} className="mt-2 self-start rounded-lg border border-bg/30 px-3 py-1.5 text-xs font-semibold">
            Share this week
          </button>
        )}
      </div>
      {weeks.map((week) => {
        const w = { ...week, tally: see(week.tally) };
        const isOpen = open === w.start;
        return (
          <div key={w.start} className="rounded-2xl border border-line bg-surface">
            <button type="button" onClick={() => setOpen(isOpen ? null : w.start)} aria-expanded={isOpen} className="flex w-full flex-col gap-2 p-3.5 text-left">
              <span className="flex w-full items-baseline justify-between">
                <span className="text-sm font-semibold">Week of {dayName(w.start).replace(/^\w+ /, "")}</span>
                <span className="flex flex-col items-end">
                  <span className={`tabular font-mono text-base font-semibold ${toneOf(valueOf(w.tally))}`}>{shortResult(w.tally)}</span>
                  {restText(w.tally) && <span className={`tabular font-mono text-xs font-semibold ${toneOf(w.tally.pnlWithoutR)}`}>{restText(w.tally)}</span>}
                </span>
              </span>
              <span className="flex w-full items-center gap-1.5">
                {[...w.ideas].reverse().map((idea) => (
                  <Dot key={idea.id} idea={idea} note={notes[idea.id]} size={12} />
                ))}
                <span className="ml-auto text-xs text-muted">{w.tally.answered ? `${w.tally.kept} of ${w.tally.answered} by plan` : "not marked"}</span>
              </span>
            </button>
            {isOpen && (
              <div className="border-t border-line px-3.5">
                {w.ideas.map((idea) => renderIdea(idea))}
                <div className="flex items-center gap-4 py-2.5">
                  <PlayButton onPress={() => onPlay(w.start)}>Play the week</PlayButton>
                  {onWeekCard && (
                    <button type="button" onClick={() => onWeekCard(w.start)} className="text-xs font-semibold text-muted hover:text-text">
                      Week card →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
