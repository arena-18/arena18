"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dayNotes, setDayNote } from "@/lib/journal/days";
import { valueOf, type Fact } from "@/lib/journal/facts";
import { setIdeaNote } from "@/lib/journal/ideaNotes";
import { outcomeOf } from "@/lib/journal/ideas";
import { verdict } from "@/lib/journal/lookBack";
import { minutesAround } from "@/lib/market/replayHistory";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { createPersistentStore, usePersistentStore } from "@/lib/persistentStore";
import { useJournal, type Watching } from "./journalContext";
import { clockOf, dateOf, figure, Key, LINK, Mark, NoteField, plural, PRIMARY, resultOf, toneOf } from "./parts";
import { SetupField, Slipped, TradeNote } from "./TradeAnswers";
import { TradeChart } from "./TradeChart";

// A day's, a week's or any list's trades played back one after another (17 Dec 2026): each drawn up to its entry, then
// played out to its exit, the next one starting by itself. One not looked back on stops at its entry and asks first, as
// Today does. A week ends on what it came to and what is taken into the next.

const PACES = [1, 2, 4] as const;
/** How long a trade's result stays up before the next one starts */
const REST_MS = 2600;
const player = createPersistentStore<{ pace: number }>("sinktrades.journal.replay.v1", { pace: 1 });

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
const calmMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Trades' results together in the unit shown; those with no R in dollars beside it */
function together(facts: readonly Fact[], money: boolean): { text: string; value: number } | null {
  if (!facts.length) return null;
  const inUnit = facts.filter((f) => valueOf(f, money) !== null);
  const rest = facts.filter((f) => valueOf(f, money) === null).reduce((s, f) => s + f.idea.pnl, 0);
  const total = inUnit.reduce((s, f) => s + valueOf(f, money)!, 0);
  if (!inUnit.length) return { text: figure(rest, true), value: rest };
  return { text: figure(total, money) + (inUnit.length < facts.length ? ` ${figure(rest, true)}` : ""), value: total };
}

export function Replay({ watching, onCard, onClose }: { watching: Watching; onCard(monday: string): void; onClose(): void }) {
  const { all, money, hidden, today, historyOf, simulated, source } = useJournal();
  const { pace } = usePersistentStore(player);
  const facts = useMemo(() => watching.ids.flatMap((id) => all.find((f) => f.idea.id === id) ?? []), [watching.ids, all]);
  const [index, setIndex] = useState(0);
  /** The same trade played again */
  const [take, setTake] = useState(0);
  const [paused, setPaused] = useState(false);
  const [out, setOut] = useState(false);
  /** It reached its exit: its result shows while the candles after it play on */
  const [landed, setLanded] = useState(false);
  /** Played without an answer, at the trader's word */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  /** Answered or written on here: the next one waits for a press */
  const [held, setHeld] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const over = index >= facts.length;
  const fact = facts[index];
  const asked = fact !== undefined && fact.kept === undefined && !skipped.has(fact.idea.id);

  const show = useCallback(
    (to: number) => {
      setIndex(Math.max(0, Math.min(facts.length, to)));
      setTake(0);
      setOut(false);
      setLanded(false);
      setHeld(false);
      setPaused(false);
    },
    [facts.length],
  );
  const again = () => {
    setTake((n) => n + 1);
    setOut(false);
    setLanded(false);
    setPaused(false);
  };
  const toggle = () => (asked ? undefined : out ? again() : setPaused((on) => !on));
  const answer = (kept: boolean) => {
    setIdeaNote(fact.idea.id, { kept });
    setHeld(true);
  };

  // The next one starts by itself, unless something is being written
  const rolling = out && !asked && !held && !paused;
  useEffect(() => {
    if (!rolling || calmMotion()) return;
    const timer = setTimeout(() => show(index + 1), REST_MS / pace);
    return () => clearTimeout(timer);
  }, [rolling, index, pace, show]);

  // Its candles ready before it is reached
  const next = facts[index + 1];
  useEffect(() => {
    if (next) void minutesAround(next.idea.symbol, next.exits[next.exits.length - 1]?.time ?? next.idea.exitTime, historyOf(next.idea)).catch(() => undefined);
  }, [next, historyOf]);

  useEffect(() => box.current?.focus(), []);
  const keys = useRef({ asked, over, index, show, toggle, answer, onClose });
  keys.current = { asked, over, index, show, toggle, answer, onClose };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const now = keys.current;
      if (event.key === "Escape") return typing(event.target) ? (event.target as HTMLElement).blur() : now.onClose();
      if (typing(event.target)) return;
      const key = event.key.toLowerCase();
      const act =
        key === "arrowleft"
          ? () => now.show(now.index - 1)
          : key === "arrowright" && !now.over
            ? () => now.show(now.index + 1)
            : key === " " && !now.over
              ? now.toggle
              : now.asked && (key === "y" || key === "n")
                ? () => now.answer(key === "y")
                : key === "enter" && !now.asked && !(event.target instanceof HTMLButtonElement)
                  ? () => (now.over ? now.onClose() : now.show(now.index + 1))
                  : null;
      if (!act) return;
      event.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // What has been played so far: the one on screen only once it is out
  const sofar = together(facts.slice(0, index + ((out || landed) && !asked ? 1 : 0)).filter((f) => !hidden.has(f.idea.id)), money);
  const done = facts.filter((f) => !hidden.has(f.idea.id));
  const round = "grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line hover:border-text disabled:opacity-30";

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 md:items-center md:p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={watching.title}
        tabIndex={-1}
        className="flex max-h-[96dvh] w-full max-w-6xl flex-col overflow-hidden rounded-t-2xl border border-line bg-bg shadow-2xl outline-none! md:h-[min(46rem,92dvh)] md:rounded-2xl"
      >
        <div className="flex gap-1 px-4 pt-3">
          {facts.map((f, i) => (
            <button key={f.idea.id} type="button" onClick={() => show(i)} aria-label={`Trade ${i + 1} of ${facts.length}`} aria-current={i === index ? "step" : undefined} className="min-w-0 flex-1 py-1.5">
              <i className={`block h-1 rounded-full ${i < index ? "bg-text" : i === index ? (out ? "bg-text" : "bg-text/50") : "bg-line"}`} />
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 border-b border-line pb-2 pl-5 pr-2">
          <b className="min-w-0 flex-1 truncate text-sm font-semibold">{watching.title}</b>
          {sofar && !over && (
            <span className="text-xs text-muted">
              so far <span className={`tabular font-mono ${toneOf(sofar.value)}`}>{sofar.text}</span>
            </span>
          )}
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-lg text-muted hover:bg-surface-2 hover:text-text">
            ×
          </button>
        </div>
        {over ? (
          <End watching={watching} facts={done} money={money} note={source !== "backtest"} onAgain={() => show(0)} onPick={show} at={(id) => facts.findIndex((f) => f.idea.id === id)} onCard={onCard} onClose={onClose} />
        ) : (
          <>
            <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_20rem] md:overflow-hidden">
              <div className="relative h-[42dvh] min-w-0 md:h-auto md:min-h-0">
                <TradeChart key={`${fact.idea.id}:${take}`} fact={fact} asked={asked} auto bare paused={paused} pace={pace} onExit={() => setLanded(true)} onPlayed={() => setOut(true)} />
                {simulated(fact.idea) && <span className="absolute left-3 top-3 rounded bg-warn-bg px-1.5 py-0.5 text-[10px] font-semibold text-warn">SIMULATED PRICES</span>}
              </div>
              <Side
                key={fact.idea.id}
                fact={fact}
                asked={asked}
                out={out || landed}
                money={money}
                today={today}
                onAnswer={answer}
                // One still to look back on today keeps its result until it is answered
                onSkip={hidden.has(fact.idea.id) ? () => show(index + 1) : () => setSkipped((s) => new Set(s).add(fact.idea.id))}
                onHold={() => setHeld(true)}
              />
            </div>
            <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">
              <button type="button" className={round} onClick={() => show(index - 1)} disabled={index === 0} aria-label="Trade before" title="Trade before · ←">
                ‹
              </button>
              <button type="button" className={round} onClick={toggle} disabled={asked} aria-label={out ? "Play it again" : paused ? "Play" : "Pause"} title={`${out ? "Play it again" : paused ? "Play" : "Pause"} · Space`}>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="currentColor">
                  {out ? (
                    <path d="M6 1.6V0L2.8 2.4 6 4.8V3.1a3.2 3.2 0 1 1-3.2 3.2H1.3A4.7 4.7 0 1 0 6 1.6z" />
                  ) : paused || asked ? (
                    <path d="M3 1.5v9l7.5-4.5z" />
                  ) : (
                    <path d="M2.5 1.5h2.4v9H2.5zM7.1 1.5h2.4v9H7.1z" />
                  )}
                </svg>
              </button>
              <button type="button" className={round} onClick={() => show(index + 1)} aria-label="Next trade" title="Next trade · →">
                ›
              </button>
              <button
                type="button"
                className="tabular h-9 rounded-full border border-line px-3 font-mono text-xs hover:border-text"
                onClick={() => player.set({ pace: PACES[(PACES.indexOf(pace as 1) + 1) % PACES.length] })}
                title="How fast it plays"
              >
                {pace}×
              </button>
              <span className="tabular ml-auto text-xs text-muted">
                {index + 1} of {facts.length}
              </span>
              {out && !asked && (
                <button type="button" onClick={() => show(index + 1)} className={PRIMARY}>
                  {next ? "Next trade" : "Finish"} <Key>↵</Key>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The trade on screen: its question first if it was never answered, then what it made and what was said of it */
function Side({ fact, asked, out, money, today, onAnswer, onSkip, onHold }: { fact: Fact; asked: boolean; out: boolean; money: boolean; today: string; onAnswer(kept: boolean): void; onSkip(): void; onHold(): void }) {
  const { idea } = fact;
  const info = getSymbol(idea.symbol);
  const result = resultOf(fact, money);
  const last = fact.exits[fact.exits.length - 1];
  return (
    <div className="flex flex-col gap-4 border-t border-line p-5 text-sm md:min-h-0 md:overflow-y-auto md:border-l md:border-t-0" onFocus={(event) => typing(event.target) && onHold()} onPointerDown={asked ? undefined : onHold}>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted">
          {dateOf(idea.date, today)}, {clockOf(idea.entryTime)}
        </span>
        <h2 className="text-lg font-semibold">
          {idea.symbol} {idea.side} {idea.contracts || ""}
        </h2>
        <span className="tabular font-mono text-xs text-muted">
          {formatPrice(idea.entry, info)}
          {out && !asked && ` → ${formatPrice(last.price, info)} at ${clockOf(last.time)}`}
        </span>
      </div>
      {asked ? (
        <div className="flex flex-col gap-3 md:mt-auto">
          <h3 className="text-lg font-semibold">Did you keep your plan?</h3>
          <div className="grid grid-cols-2 gap-2">
            {([true, false] as const).map((kept) => (
              <button key={String(kept)} type="button" onClick={() => onAnswer(kept)} className="rounded-xl border border-line py-3 text-base font-semibold hover:border-text">
                {kept ? "Yes" : "No"} <Key>{kept ? "Y" : "N"}</Key>
              </button>
            ))}
          </div>
          <button type="button" className={`${LINK} self-start`} onClick={onSkip}>
            Skip
          </button>
        </div>
      ) : (
        <>
          <div className={`flex flex-col gap-1 transition-opacity duration-300 ${out ? "opacity-100" : "opacity-0"}`} aria-live="polite">
            <span className={`tabular font-mono text-4xl font-semibold ${toneOf(result.value)}`}>{out ? result.text : "…"}</span>
            <span>{out ? (fact.kept === undefined ? "Not looked back on." : verdict(fact.kept, outcomeOf(idea))) : ""}</span>
          </div>
          <Slipped fact={fact} />
          <SetupField fact={fact} />
          <TradeNote fact={fact} />
        </>
      )}
    </div>
  );
}

/** Every trade played: what they came to, each a press away, and for a week what is taken into the next */
function End({
  watching,
  facts,
  money,
  note,
  at,
  onPick,
  onAgain,
  onCard,
  onClose,
}: {
  watching: Watching;
  facts: readonly Fact[];
  money: boolean;
  note: boolean;
  at(id: string): number;
  onPick(index: number): void;
  onAgain(): void;
  onCard(monday: string): void;
  onClose(): void;
}) {
  const { today } = useJournal();
  const notes = usePersistentStore(dayNotes);
  const total = together(facts, money);
  const asked = facts.filter((f) => f.kept !== undefined);
  const broke = asked.filter((f) => !f.kept);
  const cost = together(broke, money);
  const key = `week-${watching.week}`;
  return (
    <div className="grid min-h-0 flex-1 content-start gap-x-10 gap-y-6 overflow-y-auto p-6 md:grid-cols-2 md:p-8">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-muted">{plural(facts.length, "trade")}</span>
          {total && <span className={`tabular font-mono text-5xl font-semibold ${toneOf(total.value)}`}>{total.text}</span>}
        </div>
        <p className="text-lg leading-snug">
          {asked.length ? `You kept your plan on ${asked.length - broke.length} of ${asked.length}.` : "None looked back on yet."}
          {cost && ` The ${broke.length === 1 ? "one that didn’t" : `${broke.length} that didn’t`} ${cost.value < 0 ? "cost" : "made"} ${cost.text.replace(/^[+−]/, "")}.`}
        </p>
        {watching.week && note && (
          <NoteField key={key} value={notes[key]?.recap ?? ""} onSave={(recap) => setDayNote(key, { recap })} rows={3} label="What you take into next week" placeholder="What are you taking into next week?" />
        )}
        <div className="flex flex-wrap items-center gap-5">
          <button type="button" className={PRIMARY} onClick={onClose}>
            Done
          </button>
          <button type="button" className={LINK} onClick={onAgain}>
            Watch again
          </button>
          {watching.week && (
            <button type="button" className={LINK} onClick={() => onCard(watching.week!)}>
              Make the week card
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-col">
        {facts.map((f) => {
          const result = resultOf(f, money);
          return (
            <button key={f.idea.id} type="button" onClick={() => onPick(at(f.idea.id))} title="Play it again" className="flex items-center gap-2.5 border-b border-line px-1 py-2 text-left text-sm last:border-b-0 hover:bg-surface-2">
              <Mark fact={f} />
              <span className="min-w-0 flex-1 truncate">
                <span className="text-muted">
                  {dateOf(f.idea.date, today)} {clockOf(f.idea.entryTime)}
                </span>{" "}
                <span className="font-semibold">
                  {f.idea.symbol} {f.idea.side}
                </span>
              </span>
              <span className={`tabular shrink-0 font-mono ${toneOf(result.value)}`}>{result.text}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
