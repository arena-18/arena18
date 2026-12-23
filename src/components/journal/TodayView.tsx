"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { dayNotes, setDayNote } from "@/lib/journal/days";
import { valueOf, type Fact } from "@/lib/journal/facts";
import { findingsOf } from "@/lib/journal/findings";
import { setIdeaNote } from "@/lib/journal/ideaNotes";
import { outcomeOf, weekStart } from "@/lib/journal/ideas";
import { daysKept, nextTradeDate, verdict, weekDaysOf, wroteThis, type LookBack } from "@/lib/journal/lookBack";
import { ruleName, sameRule } from "@/lib/journal/rules";
import { rulesStore } from "@/lib/journal/rulesStore";
import { formatPrice, getSymbol, pnlForMove } from "@/lib/market/symbols";
import { usePersistentStore } from "@/lib/persistentStore";
import { dayName } from "./JournalViews";
import { useJournal } from "./journalContext";
import { BUTTON, Chip, clockOf, FIELD, figure, Key, LINK, Mark, PlayButton, plural, PRIMARY, resultOf, Signal, toneOf, VersusBars } from "./parts";
import { AfterLoss, BiggerPicture } from "./RunCards";
import { RulesList } from "./Rules";
import { SetupField, Slipped, TradeNote } from "./TradeAnswers";
import { TradeChart } from "./TradeChart";

// Today (17 Dec 2026): the day's trades looked back on one at a time, then one thing for tomorrow, and the day is closed.
// "Did you keep your plan?" comes before the result, as a result seen first answers it for you. Under it, the week, the
// one pattern worth knowing, the rules and something written a while ago.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const NUMBER = ["No", "One", "Two", "Three", "Four", "Five", "Six"];
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

interface Session {
  ids: string[];
  index: number;
  /** Trades of days before today, caught up on */
  past: boolean;
}

export function TodayView({ look, onLetGo, onLater }: { look: LookBack; onLetGo(date: string): void; onLater(date: string | null): void }) {
  const { all, today, money, open, go, watch } = useJournal();
  const days = usePersistentStore(dayNotes);
  const [session, setSession] = useState<Session | null>(null);
  /** The day's questions answered: one thing for the next day, before it is closed */
  const [wrapping, setWrapping] = useState(false);
  const byId = useMemo(() => new Map(all.map((f) => [f.idea.id, f])), [all]);

  // The day's trades are asked about as soon as there are any, one that closes meanwhile joining the end
  useEffect(() => {
    if (!look.waiting.length) return;
    setSession((now) => {
      if (now?.past) return now;
      const ids = look.day.map((f) => f.idea.id);
      if (now) return ids.every((id) => now.ids.includes(id)) ? now : { ...now, ids: [...now.ids, ...ids.filter((id) => !now.ids.includes(id))] };
      return { ids, index: Math.max(0, look.day.findIndex((f) => f.kept === undefined)), past: false };
    });
  }, [look]);

  const current = session ? byId.get(session.ids[session.index]) : undefined;
  const isToday = look.date === today;
  const next = nextTradeDate(look.date ?? today);
  const goal = days[next]?.focus ?? "";
  const forToday = days[today]?.focus ?? "";

  const finish = () => {
    if (!session) return;
    if (session.index + 1 < session.ids.length) return setSession({ ...session, index: session.index + 1 });
    setSession(null);
    if (!session.past) setWrapping(true);
  };

  let head: React.ReactNode;
  let body: React.ReactNode = null;
  if (session && current) {
    const left = session.ids.filter((id) => byId.get(id)?.kept === undefined).length;
    head = (
      <Head
        title={
          session.past
            ? "Catching up"
            : left === session.ids.length
              ? `${NUMBER[left] ?? left} trade${left === 1 ? "" : "s"} ${isToday ? "today" : `on ${weekday(look.date!)}`}. Let’s look back.`
              : left === 1
                ? "One more to look back on."
                : left > 1
                  ? `${NUMBER[left] ?? left} more to look back on.`
                  : "That is all of them."
        }
        lead={session.past ? "One question each, then how it went." : "One question each. The result stays hidden until you answer, so it can’t answer for you."}
      />
    );
    body = (
      <Look
        key={current.idea.id}
        fact={current}
        session={session}
        answered={(id) => byId.get(id)?.kept !== undefined}
        onNext={finish}
        onStop={() => (session.past ? setSession(null) : (onLater(look.date!), setSession(null)))}
      />
    );
  } else if (wrapping) {
    head = <Head title={`One thing for ${weekday(next)}?`} lead={`${forToday && isToday ? `Today’s was “${forToday}”. ` : ""}Pick one, or leave it. It waits for you on the Trade page.`} />;
    body = <OneThing key={next} date={next} goal={goal} onDone={() => setWrapping(false)} onBack={() => (setWrapping(false), setSession({ ids: look.day.map((f) => f.idea.id), index: 0, past: false }))} />;
  } else if (look.date && look.day.length && !look.waiting.length && (isToday || look.day.some((f) => f.kept !== undefined))) {
    const kept = look.day.filter((f) => f.kept).length;
    const count = look.day.length;
    const values = look.day.flatMap((f) => valueOf(f, money) ?? []);
    const total = values.reduce((s, v) => s + v, 0);
    const noR = look.day.filter((f) => valueOf(f, money) === null);
    const asked = look.day.filter((f) => f.kept !== undefined).length;
    head = (
      <Head
        title={asked === count ? `${weekday(look.date)} is closed.` : `${weekday(look.date)}: ${plural(count, "trade")}.`}
        lead={`${
          asked === 0 ? "" : kept === count ? `${count === 1 ? "Your trade was" : count === 2 ? "Both were" : `All ${count} were`} by your plan. That is the part you control. ` : `${kept} of ${asked} by your plan. `
        }${daysKept(all) ? `Day ${daysKept(all)} in your journal.` : ""}`}
      />
    );
    body = (
      <div className="flex flex-col gap-5 rounded-2xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <span className={`tabular font-mono text-4xl font-semibold ${toneOf(values.length ? total : 1)}`}>
            {values.length ? figure(total, money) : ""}
            {noR.length > 0 && <span className={`${values.length ? "ml-3 text-lg" : ""} ${toneOf(noR.reduce((s, f) => s + f.idea.pnl, 0))}`}>{figure(noR.reduce((s, f) => s + f.idea.pnl, 0), true)}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-5">
            {count > 1 && <PlayButton onPress={() => watch({ ids: look.day.map((f) => f.idea.id), title: dayName(look.date!) })}>Play the day</PlayButton>}
            {asked < count && (
              <button
                type="button"
                className={LINK}
                onClick={() => {
                  onLater(null);
                  setSession({ ids: look.day.map((f) => f.idea.id), index: Math.max(0, look.day.findIndex((f) => f.kept === undefined)), past: false });
                }}
              >
                Look back on it
              </button>
            )}
            <button type="button" className={LINK} onClick={() => setWrapping(true)}>
              {goal ? `${weekday(next)}: ${goal}` : `One thing for ${weekday(next)}`}
            </button>
          </span>
        </div>
        {count === 1 ? (
          // One trade has the room to itself, with the player in it
          <div className="flex flex-col overflow-hidden rounded-xl border border-line">
            <div className="h-72">
              <TradeChart fact={look.day[0]} />
            </div>
            <button type="button" onClick={() => open(look.day[0].idea.id)} className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-left text-sm hover:bg-surface-2">
              <Mark fact={look.day[0]} />
              <span className="min-w-0 flex-1 truncate">
                {clockOf(look.day[0].idea.entryTime)} {look.day[0].idea.symbol} {look.day[0].idea.side}
              </span>
              <span className="text-xs text-muted">Open it</span>
            </button>
          </div>
        ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
          {look.day.map((f) => {
            const result = resultOf(f, money);
            return (
              <button key={f.idea.id} type="button" onClick={() => open(f.idea.id, look.day.map((x) => x.idea.id))} className="flex flex-col overflow-hidden rounded-xl border border-line text-left hover:border-text">
                <span className="block h-24 w-full">
                  <TradeChart fact={f} small />
                </span>
                <span className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs">
                  <Mark fact={f} />
                  <span className="min-w-0 flex-1 truncate">
                    {clockOf(f.idea.entryTime)} {f.idea.symbol} {f.idea.side}
                  </span>
                  <span className={`tabular font-mono ${toneOf(result.value)}`}>{result.text}</span>
                </span>
              </button>
            );
          })}
        </div>
        )}
      </div>
    );
  } else {
    head = <Head title={look.date === null ? "Nothing here yet." : "No trades today."} lead={look.date === null ? "Your first trade lands here as it closes." : "A day with nothing to do is a day you didn’t force."} />;
  }

  return (
    <div className="flex flex-col gap-6">
      {forToday && !wrapping && (
        <p className="text-sm">
          <span className="text-muted">Today’s one thing</span>&ensp;{forToday}
        </p>
      )}
      {head}
      {body}
      {!session && !wrapping && <BiggerPicture />}
      <div className="grid gap-x-12 gap-y-10 pt-4 md:grid-cols-2">
        <Week look={look} onCatchUp={() => setSession({ ids: look.older.map((f) => f.idea.id), index: 0, past: true })} onLetGo={() => onLetGo(look.older[0].idea.date)} catching={session?.past === true} />
        <WorthKnowing />
        <RulesList />
        <Memory onOpen={(id) => open(id)} />
      </div>
      {look.date === null && (
        <button type="button" className={`${LINK} self-start`} onClick={() => go("edge")}>
          See what the journal will show
        </button>
      )}
    </div>
  );
}

function Head({ title, lead }: { title: string; lead: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
      <p className="max-w-prose text-sm text-muted">{lead}</p>
    </div>
  );
}

/** One trade: its chart to the entry, the question, then the trade played out and what it made */
function Look({ fact, session, answered, onNext, onStop }: { fact: Fact; session: Session; answered(id: string): boolean; onNext(): void; onStop(): void }) {
  const { money, simulated } = useJournal();
  const { idea } = fact;
  const asked = fact.kept === undefined;
  // Answered before, it opens on its result; answered here, the result waits for the trade to play out
  const [out, setOut] = useState(!asked);
  const card = useRef<HTMLDivElement>(null);
  const info = getSymbol(idea.symbol);
  const risk = idea.stop === undefined ? null : Math.abs(pnlForMove(info, idea.side, idea.entry, idea.stop, idea.contracts));
  const result = resultOf(fact, money);
  const answer = (kept: boolean) => {
    setIdeaNote(idea.id, { kept });
    if (card.current && card.current.getBoundingClientRect().top < 0) card.current.scrollIntoView({ block: "start" });
  };
  const keys = useRef({ answer, onNext, asked });
  keys.current = { answer, onNext, asked };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      const now = keys.current;
      if (now.asked && (key === "y" || key === "n")) {
        event.preventDefault();
        now.answer(key === "y");
      } else if (!now.asked && key === "enter" && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        now.onNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The result never waits on candles that did not load
  useEffect(() => {
    if (asked || out) return;
    const timer = setTimeout(() => setOut(true), 4000);
    return () => clearTimeout(timer);
  }, [asked, out]);
  const last = session.index + 1 >= session.ids.length;
  return (
    <div ref={card} className="grid overflow-hidden rounded-2xl border border-line bg-surface md:min-h-[32rem] md:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="relative h-72 min-w-0 md:h-auto">
        <TradeChart fact={fact} asked={asked} onPlayed={() => setOut(true)} />
        {simulated(idea) && <span className="absolute left-3 top-3 rounded bg-warn-bg px-1.5 py-0.5 text-[10px] font-semibold text-warn">SIMULATED PRICES</span>}
      </div>
      <div className="flex flex-col gap-4 border-t border-line p-5 md:border-l md:border-t-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex gap-1.5" aria-label={`Trade ${session.index + 1} of ${session.ids.length}`}>
            {session.ids.slice(0, 24).map((id, i) => (
              <i key={id} className={`h-1.5 rounded-full ${i === session.index ? "w-5 bg-text" : `w-1.5 ${answered(id) ? "bg-text/60" : "bg-line"}`}`} />
            ))}
          </div>
          <button type="button" className={LINK} onClick={onStop} title={session.past ? undefined : "Shows the results without the questions; you can still answer from each trade"}>
            {session.past ? "Stop here" : "Not now"}
          </button>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">
            {session.past ? `${dayName(idea.date)} · ` : ""}
            {clockOf(idea.entryTime)}
          </span>
          <h2 className="text-lg font-semibold">
            {idea.symbol} {idea.side} {idea.contracts || ""}
          </h2>
          <dl className="tabular grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-muted">In</dt>
            <dd className="font-mono">{formatPrice(idea.entry, info)}</dd>
            {risk !== null && risk > 0 && (
              <>
                <dt className="text-muted">Risk</dt>
                <dd className="font-mono">{figure(risk, true).replace("+", "")}</dd>
              </>
            )}
            {out && !asked && (
              <>
                <dt className="text-muted">Out</dt>
                <dd className="font-mono">
                  {formatPrice(fact.exits[fact.exits.length - 1].price, info)} at {clockOf(fact.exits[fact.exits.length - 1].time)}
                </dd>
              </>
            )}
          </dl>
        </div>
        {asked ? (
          <div className="mt-auto flex flex-col gap-3">
            <h3 className="text-lg font-semibold">Did you keep your plan?</h3>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => answer(true)} className="rounded-xl border border-line py-3 text-base font-semibold hover:border-text">
                Yes <Key>Y</Key>
              </button>
              <button type="button" onClick={() => answer(false)} className="rounded-xl border border-line py-3 text-base font-semibold hover:border-text">
                No <Key>N</Key>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={`flex flex-col gap-1 transition-opacity duration-300 ${out ? "opacity-100" : "opacity-0"}`} aria-live="polite">
              <span className={`tabular font-mono text-4xl font-semibold ${toneOf(result.value)}`}>{out ? result.text : "…"}</span>
              <span className="text-sm">{out ? verdict(fact.kept!, outcomeOf(idea)) : ""}</span>
            </div>
            {out && fact.kept && outcomeOf(idea) === "loss" && <AfterLoss fact={fact} />}
            <Slipped fact={fact} />
            <SetupField fact={fact} />
            <TradeNote fact={fact} />
            <div className="mt-auto flex items-center justify-between gap-3">
              <button type="button" onClick={onNext} className={PRIMARY}>
                {last ? (session.past ? "Done" : "Finish") : "Next trade"} <Key>↵</Key>
              </button>
              <button
                type="button"
                className={LINK}
                onClick={() => {
                  setOut(false);
                  setIdeaNote(idea.id, { kept: undefined });
                }}
              >
                Change my answer
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function OneThing({ date, goal, onDone, onBack }: { date: string; goal: string; onDone(): void; onBack(): void }) {
  const { rules } = usePersistentStore(rulesStore);
  const [text, setText] = useState(goal);
  const ideas = [...new Set([...rules.map((r) => ruleName(r)), "Wait for the candle to close", "One trade, then done", "Leave the stop alone"])].slice(0, 5);
  const save = () => {
    setDayNote(date, { focus: text.trim() || undefined });
    onDone();
  };
  return (
    <form
      className="flex max-w-2xl flex-col gap-4 rounded-2xl border border-line bg-surface p-5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="flex flex-wrap gap-1.5">
        {ideas.map((name) => (
          <Chip key={name} on={text === name} onPress={() => setText(text === name ? "" : name)}>
            {name}
          </Chip>
        ))}
      </div>
      <input autoFocus value={text} onChange={(event) => setText(event.target.value)} maxLength={80} placeholder="Or write your own" aria-label="One thing for the next day" className={FIELD} />
      <div className="flex items-center gap-4">
        <button type="submit" className={PRIMARY}>
          Close the day <Key>↵</Key>
        </button>
        <button type="button" className={LINK} onClick={onBack}>
          Back to the trades
        </button>
      </div>
    </form>
  );
}

function Week({ look, catching, onCatchUp, onLetGo }: { look: LookBack; catching: boolean; onCatchUp(): void; onLetGo(): void }) {
  const { all, today, money, hidden, showDay, showWeek, playWeek } = useJournal();
  const days = weekDaysOf(all, today);
  const any = days.some((d) => d.trades.length);
  return (
    <section aria-label="This week" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">This week</h2>
        {any && (
          <button type="button" className={LINK} onClick={() => showWeek(weekStart(today))}>
            Look back on it
          </button>
        )}
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {days.map(({ date, trades }) => {
          const hide = trades.some((f) => hidden.has(f.idea.id));
          const values = trades.flatMap((f) => valueOf(f, money) ?? []);
          const total = values.length ? values.reduce((s, v) => s + v, 0) : trades.reduce((s, f) => s + f.idea.pnl, 0);
          return (
            <button
              key={date}
              type="button"
              disabled={!trades.length}
              onClick={() => showDay(date)}
              className={`flex min-h-[4.75rem] min-w-0 flex-col gap-1 rounded-xl border p-2 text-left ${date === today ? "border-text" : "border-line"} ${trades.length ? "hover:bg-surface-2" : ""}`}
            >
              <span className="text-[11px] text-muted">{dayName(date).split(" ").slice(0, 2).join(" ")}</span>
              <span className={`tabular truncate font-mono text-xs ${trades.length && !hide ? toneOf(total) : "text-muted"}`}>{hide ? "to do" : trades.length ? figure(total, money || !values.length) : date > today ? "" : "none"}</span>
              <span className="mt-auto flex flex-wrap gap-1">
                {trades.slice(0, 6).map((f) => (
                  <Mark key={f.idea.id} fact={f} size={10} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      {any && !look.waiting.length && <PlayButton onPress={() => playWeek(weekStart(today))}>Play the week</PlayButton>}
      {look.older.length > 0 && !catching && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="text-muted">{plural(look.older.length, "older trade")} not looked back on.</span>
          <button type="button" className={LINK} onClick={onCatchUp}>
            Catch up
          </button>
          <button type="button" className={LINK} onClick={onLetGo} title="They stay in your numbers">
            Let them go
          </button>
        </div>
      )}
    </section>
  );
}

/** The costliest pattern there is something to do about, or that there is none yet */
function WorthKnowing() {
  const { seen, money, makeRule, ask } = useJournal();
  const { rules } = usePersistentStore(rulesStore);
  const found = useMemo(() => findingsOf(seen, money), [seen, money]);
  const top = found.costing.find((f) => f.sure >= 2 && f.question.rule && !rules.some((r) => sameRule(r, f.question.rule!)));
  return (
    <section aria-label="Worth knowing" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">Worth knowing</h2>
        {top && <Signal sure={top.sure} />}
      </div>
      {top ? (
        <>
          <p className="text-lg">{top.question.name} {top.sure === 3 ? "are costing you." : "look costly so far."}</p>
          <VersusBars versus={top} money={money} />
          <div className="flex items-center gap-4">
            <button type="button" className={BUTTON} onClick={() => makeRule(top.question.rule!)}>
              Make it a rule
            </button>
            <button type="button" className={LINK} onClick={() => ask(top.question.ask)}>
              See the {top.trades} trades
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-lg">Nothing clear yet.</p>
          <p className="text-sm text-muted">It takes about 12 trades of a kind before a pattern means anything.</p>
        </>
      )}
    </section>
  );
}

function Memory({ onOpen }: { onOpen(id: string): void }) {
  const { seen, today } = useJournal();
  const fact = wroteThis(seen, today);
  if (!fact) return null;
  return (
    <section aria-label="From your notes" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">You wrote this on {dayName(fact.idea.date)}</h2>
        <button type="button" className={LINK} onClick={() => onOpen(fact.idea.id)}>
          See the trade
        </button>
      </div>
      <p className="text-lg leading-snug">{fact.note}</p>
    </section>
  );
}
