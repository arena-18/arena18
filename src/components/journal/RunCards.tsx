"use client";

import { useMemo, useState } from "react";
import { backtestStore } from "@/components/backtest/backtestStore";
import { planOf } from "@/lib/backtest/run";
import { factsOf, type Fact } from "@/lib/journal/facts";
import { ideasFromRuns, outcomeOf, rText } from "@/lib/journal/ideas";
import { chanceText, EARLY, FIRST_FEW, GOAL, HABIT, losingRun, readModel, runKind, runOdds, runText, stopHabits, usualRun, type Habit, type ModelRead } from "@/lib/journal/losingRuns";
import { currentModel, modelsOf, modelStore, renameModel, startModel, tradesOf, undoModel, type Model } from "@/lib/journal/models";
import { sameRule } from "@/lib/journal/rules";
import { rulesStore } from "@/lib/journal/rulesStore";
import { usePersistentStore } from "@/lib/persistentStore";
import { useJournal } from "./journalContext";
import { useLossesLeft } from "./lossesLeft";
import { BUTTON, clockOf, dateOf, FIELD, LINK, plural, PRIMARY, resultOf, Segments } from "./parts";

// The count to a hundred, the losing runs to expect and when the trader stops (22 Dec 2026; the maths is in
// lib/journal/losingRuns.ts). A journal with few trades says little and says so: the plan kept comes first, the win rate
// is a range, and a habit is only counted until it has happened often enough to mean something.

const pct = (value: number) => `${Math.round(value * 100)}%`;
const CARD = "flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5";
/** Losses an account can take where the journal cannot see one */
const LOSSES = 10;

/** The model being counted, and its trades whose result may show */
function useModel(picked: string | null): { models: readonly Model[]; model: Model; trades: Fact[] } {
  const { seen, source } = useJournal();
  const { models: kept } = usePersistentStore(modelStore);
  // A backtest's trades are from past days, before any model began: they are read together
  const models = source === "backtest" ? modelsOf([]) : modelsOf(kept);
  const model = models.find((m) => m.id === picked) ?? models[models.length - 1];
  const trades = useMemo(() => tradesOf(seen, models, model.id), [seen, models, model.id]);
  return { models, model, trades };
}

/** The top of Stats: the count, then what it means for losing runs */
export function ModelCards() {
  const [picked, setPicked] = useState<string | null>(null);
  const { source } = useJournal();
  const { models, model, trades } = useModel(picked);
  const read = useMemo(() => readModel(trades), [trades]);
  return (
    <>
      <CountCard models={models} model={model} trades={trades} read={read} onPick={setPicked} />
      <LosingRuns key={`${source}:${model.id}`} trades={trades} read={read} />
    </>
  );
}

function CountCard({ models, model, trades, read, onPick }: { models: readonly Model[]; model: Model; trades: Fact[]; read: ModelRead; onPick(id: string | null): void }) {
  const { source, open, today } = useJournal();
  const { runs } = usePersistentStore(backtestStore);
  const [form, setForm] = useState<"name" | "new" | null>(null);
  const [text, setText] = useState("");
  const own = source !== "backtest";
  const newest = model.id === currentModel(models).id;
  const tested = useMemo(() => (own ? readModel(factsOf(ideasFromRuns(runs, (run) => planOf(run).firm), {})) : null), [own, runs]);
  const shown = trades.slice(-GOAL);
  const list = trades.map((f) => f.idea.id);
  const save = () => {
    if (form === "name") renameModel(model.id, text);
    else if (form === "new") {
      startModel(text);
      onPick(null);
    }
    setForm(null);
  };
  return (
    <section className={CARD} aria-label="Your model">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">{own ? model.name : "Every backtest"}</span>
          <h2 className="text-3xl font-semibold tracking-tight">{read.trades > GOAL ? `${read.trades} trades` : `Trade ${read.trades} of ${GOAL}`}</h2>
        </div>
        {own && (
          <div className="flex flex-wrap items-center gap-4">
            {models.length > 1 && <Segments label="Model" value={model.id} options={models.map((m) => ({ value: m.id, name: m.name }))} onPick={(id) => onPick(id === currentModel(models).id ? null : id)} />}
            <button type="button" className={LINK} onClick={() => (setText(models[0].from === 0 && model.name === "Your model" ? "" : model.name), setForm(form === "name" ? null : "name"))}>
              {model.name === "Your model" ? "Name it" : "Rename"}
            </button>
            {newest && read.trades > 0 && (
              <button type="button" className={LINK} title="Changed how you trade? A new count starts from now, and this one is kept" onClick={() => (setText(""), setForm(form === "new" ? null : "new"))}>
                New model
              </button>
            )}
            {newest && read.trades === 0 && models.length > 1 && (
              <button type="button" className={LINK} onClick={() => (undoModel(), onPick(null))}>
                Undo
              </button>
            )}
          </div>
        )}
      </div>
      {form && (
        <form
          className="flex max-w-md flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="flex gap-2">
            <input autoFocus value={text} onChange={(event) => setText(event.target.value)} maxLength={40} placeholder={form === "new" ? "Name the new model" : "Name your model"} aria-label="The model's name" className={FIELD} />
            <button type="submit" className={PRIMARY} disabled={!text.trim()}>
              {form === "new" ? "Start at 0" : "Save"}
            </button>
          </div>
          {form === "new" && <p className="text-xs text-muted">Your next trade is its first. The {plural(read.trades, "trade")} here stay with {model.name}.</p>}
        </form>
      )}
      <div className="grid grid-cols-[repeat(50,minmax(0,1fr))] gap-x-[3px] gap-y-1.5 md:grid-cols-[repeat(100,minmax(0,1fr))]">
        {Array.from({ length: GOAL }, (_, i) => {
          const fact = shown[i];
          if (!fact) return <i key={i} className="h-7 rounded-[2px] bg-surface-2" aria-hidden />;
          const outcome = outcomeOf(fact.idea);
          const said = `${dateOf(fact.idea.date, today)} ${clockOf(fact.idea.entryTime)} ${fact.idea.symbol} ${fact.idea.side}, ${resultOf(fact, false).text}${fact.kept === false ? ", broke the plan" : ""}`;
          return (
            <button key={fact.idea.id} type="button" title={said} aria-label={said} onClick={() => open(fact.idea.id, list)} className="flex h-7 flex-col justify-end hover:opacity-70">
              <span className={`block w-full rounded-[2px] ${outcome === "win" ? "h-full bg-gain" : outcome === "loss" ? "h-1/2 bg-calm-bg" : "h-1/4 bg-calm-bg"} ${fact.kept === false ? "ring-1 ring-loss" : ""}`} />
            </button>
          );
        })}
      </div>
      <CountText read={read} />
      {tested && tested.rate !== null && (
        <p className="text-xs text-muted">
          Your backtests won {pct(tested.rate)} of {tested.wins + tested.losses}. {source === "live" ? "Live often runs lower, so they" : "They"} are kept apart from this count.
        </p>
      )}
    </section>
  );
}

function CountText({ read }: { read: ModelRead }) {
  const { rate, range, needs, wins, losses } = read;
  if (rate === null || !range) return <p className="text-sm text-muted">Each trade adds one. Ten say little and a hundred say a lot, so nothing is judged before then.</p>;
  const plan = read.asked > 0 && (
    <p className="text-lg">
      {read.kept} of {read.asked} by your plan.{read.kept === read.asked ? " That is the part you control." : ""}
    </p>
  );
  const between = `${pct(range[0])} to ${pct(range[1])}`;
  const need = needs !== null ? ` At the size of your wins and losses it needs ${pct(needs)}.` : "";
  return (
    <div className="flex flex-col gap-1">
      {plan}
      {read.stage === "early" ? (
        <p className="max-w-prose text-sm text-muted">
          Won {wins}, lost {losses}. Too few for one number: your real win rate could be anywhere from {between}.
        </p>
      ) : read.stage === "counting" ? (
        <p className="max-w-prose text-sm text-muted">
          Winning {pct(rate)}, likely somewhere from {between}.{need} The verdict waits for {GOAL}.
        </p>
      ) : (
        <p className="max-w-prose text-sm">
          {read.verdict === "works" ? "It works." : read.verdict === "loses" ? "It loses money as traded." : "Still too close to call."}{" "}
          <span className="text-muted">
            Winning {pct(rate)}, likely from {between}.{need}
          </span>
        </p>
      )}
    </div>
  );
}

const LENGTHS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const RATES = [25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85];
const STRETCHES = [20, 50, 100, 200] as const;

function LosingRuns({ trades, read }: { trades: Fact[]; read: ModelRead }) {
  const { source } = useJournal();
  const lives = useLossesLeft(source, trades);
  // An account already out of room is done: the runs are for those still trading
  const seenLeft = lives.find((n) => n > 0) ?? null;
  const whose = lives.filter((n) => n > 0).length > 1 ? "your tightest account" : "your account";
  const mine = read.plan === null ? null : Math.min(95, Math.max(5, Math.round(read.plan * 100)));
  const [row, setRow] = useState<number | null>(null);
  const [stretch, setStretch] = useState<number>(GOAL);
  const [losses, setLosses] = useState<number | null>(null);
  const left = losses ?? Math.max(1, seenLeft ?? LOSSES);
  const rate = row ?? mine ?? 50;
  const rows = useMemo(() => [...new Set([...RATES, ...(mine === null ? [] : [mine])])].sort((a, b) => a - b), [mine]);
  const table = useMemo(() => rows.map((w) => ({ w, odds: LENGTHS.map((k) => runOdds(w / 100, k, stretch)) })), [rows, stretch]);
  const run = useMemo(() => losingRun(trades), [trades]);
  const usual = usualRun(rate / 100, stretch);
  const early = read.plan !== null && read.wins + read.losses < EARLY;
  const rare = mine !== null && run.most > 1 && runKind(run.most, read.plan!, read.wins + read.losses) === "rare";
  return (
    <section className={CARD} aria-label="Losing runs">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-base font-semibold">Losing runs</h2>
        <p className="max-w-prose text-xl leading-snug" aria-live="polite">
          {usual < 1 ? `At ${rate}%, a loss in ${stretch} trades is unlikely.` : `At ${rate}%, expect ${usual === 1 ? "a loss" : `a run of about ${usual} losses`} somewhere in ${stretch} trades.`}{" "}
          {left > usual ? "" : left === usual ? `That is all ${whose} can take.` : `That is more than ${whose} can take.`}
        </p>
        <p className="max-w-prose text-sm text-muted">
          A run of {left}{seenLeft !== null && losses === null ? `, all ${whose} can take,` : ""} comes up {chanceText(runOdds(rate / 100, left, stretch))}.
          {row === null && early && ` Planned at ${rate}%, the low end of your range, until you have ${EARLY} trades.`}
          {row === null && mine === null && ` Shown at 50% until you have ${FIRST_FEW} trades won or lost.`}
        </p>
        {run.most > 0 && (
          <p className="text-sm text-muted">
            {run.now ? `Now: ${run.now} in a row. ` : ""}Longest so far: {run.most}.{rare && " That is rare for your win rate: worth a look at those trades."}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-xs">
        <span className="flex items-center gap-2">
          <span className="text-muted">In</span>
          <Segments label="Trades" value={stretch} options={STRETCHES.map((n) => ({ value: Number(n), name: String(n) }))} onPick={(n) => setStretch(Number(n))} />
          <span className="text-muted">trades</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="text-muted">Losses {whose} can take</span>
          <span className="flex items-center overflow-hidden rounded-lg border border-line">
            <button type="button" aria-label="One fewer" disabled={left <= 1} onClick={() => setLosses(left - 1)} className="px-2.5 py-1 hover:bg-surface-2 disabled:opacity-40">
              −
            </button>
            <span className="tabular min-w-6 text-center font-mono font-semibold">{left}</span>
            <button type="button" aria-label="One more" disabled={left >= 40} onClick={() => setLosses(left + 1)} className="px-2.5 py-1 hover:bg-surface-2 disabled:opacity-40">
              +
            </button>
          </span>
        </span>
        {(row !== null || losses !== null) && (
          <button type="button" className={LINK} onClick={() => (setRow(null), setLosses(null))}>
            Back to yours
          </button>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="tabular w-full min-w-[34rem] table-fixed border-separate border-spacing-[3px] text-center font-mono text-xs">
          <caption className="sr-only">Chance of at least one run of losses this long in {stretch} trades, by win rate</caption>
          <thead>
            <tr className="text-muted">
              <th scope="col" className="w-14 font-normal">
                Won
              </th>
              {LENGTHS.map((k) => (
                <th key={k} scope="col" className="font-normal">
                  {k}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.map(({ w, odds }) => (
              <tr key={w}>
                <th scope="row" className="p-0 font-normal">
                  <button
                    type="button"
                    aria-pressed={w === rate}
                    title={w === mine ? "Yours" : `See ${w}%`}
                    onClick={() => setRow(w === mine ? null : w)}
                    className={`w-full rounded py-1.5 ${w === rate ? "bg-brand font-semibold text-brand-ink" : w === mine ? "ring-1 ring-text" : "text-muted hover:bg-surface-2"}`}
                  >
                    {w}%
                  </button>
                </th>
                {odds.map((chance, i) => {
                  const strength = Math.round(6 + chance * 80);
                  return (
                    <td
                      key={LENGTHS[i]}
                      className={`rounded py-1.5 ${w === rate ? "outline outline-1 outline-text" : ""}`}
                      style={{ background: `color-mix(in srgb, var(${LENGTHS[i] >= left ? "--loss" : "--text"}) ${strength}%, var(--surface))`, color: chance > 0.75 ? "var(--surface)" : "var(--text)" }}
                    >
                      {Math.round(chance * 100)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="max-w-prose text-xs text-muted">Times in 100 that a run of losses this long comes up at least once. Red: a run {whose} could not take, starting from where it is now. Press a win rate to see it.</p>
    </section>
  );
}

/** Right after a loss taken by the plan: how normal the run is, and what the account can still take */
export function AfterLoss({ fact }: { fact: Fact }) {
  const { all, hidden, source } = useJournal();
  const { models: kept } = usePersistentStore(modelStore);
  const models = modelsOf(kept);
  // What the account can take is read now, so it is said on the latest trade only
  const latest = !all.some((f) => f.idea.exitTime > fact.idea.exitTime);
  const read = useMemo(() => {
    const own = models.find((_, i) => fact.idea.entryTime >= models[i].from && fact.idea.entryTime < (models[i + 1]?.from ?? Infinity)) ?? models[0];
    // As it stood when this one closed; another trade still to look back on is left unsaid
    const upTo = tradesOf(all, models, own.id).filter((f) => f === fact || (f.idea.exitTime <= fact.idea.exitTime && !hidden.has(f.idea.id)));
    return { run: losingRun(upTo).now, model: readModel(upTo) };
  }, [all, hidden, models, fact]);
  const one = useMemo(() => [fact], [fact]);
  const lives = useLossesLeft(source, one);
  const left = lives[0] ?? null;
  const whose = lives.length > 1 ? "Your tightest account" : "Your account";
  const { run, model } = read;
  if (!run) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
      <p>{runText(run, model.plan ?? 0.5, model.wins + model.losses)}</p>
      {left !== null && latest && (
        <div className="flex flex-col gap-1.5">
          <span className="flex flex-wrap gap-1" aria-hidden>
            {Array.from({ length: Math.min(left, 20) }, (_, i) => (
              <i key={i} className="size-3 rounded-[3px] bg-text" />
            ))}
          </span>
          <span className="text-xs text-muted">{left ? `${whose} can still take ${left === 1 ? "one full loss" : `${left} full losses`}.` : `${whose} has no full loss left to take.`}</span>
        </div>
      )}
    </div>
  );
}

const DONE = { kind: "losses", value: 1 } as const;

/** What the trader does once the day is green and once it is red */
export function WhenYouStop() {
  const { seen, all, hidden, source, today, makeRule, open } = useJournal();
  const { rules } = usePersistentStore(rulesStore);
  // A day with a result still hidden is left out whole
  const waiting = useMemo(() => new Set(all.filter((f) => hidden.has(f.idea.id)).map((f) => f.idea.date)), [all, hidden]);
  const habits = useMemo(() => stopHabits(seen.filter((f) => !waiting.has(f.idea.date)), source === "backtest" ? null : today), [seen, waiting, source, today]);
  const { green, red, ready } = habits;
  if (!green.stopped && !green.wentOn && !red.stopped && !red.wentOn) return null;
  const inR = red.taken.flatMap((f) => f.idea.r ?? []);
  const total = inR.reduce((s, r) => s + r, 0);
  const enough = inR.length >= HABIT;
  const ruled = rules.some((r) => sameRule(r, DONE));
  const share = (h: Habit) => Math.round((h.wentOn / (h.stopped + h.wentOn)) * 100);
  return (
    <section aria-label="When you stop" className={CARD}>
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">When you stop</h2>
        <p className="text-sm text-muted">
          {ready
            ? `Day green, you take another trade ${share(green)}% of the time. Day red, ${share(red)}%.`
            : `Counting for now. It means something once each side has happened ${HABIT} times.`}
        </p>
      </div>
      <StopBar name="Day green" habit={green} />
      <StopBar name="Day red" habit={red} />
      {inR.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <p>
            {plural(inR.length, "trade")} taken while red: <span className={`tabular font-mono ${total > 0 ? "text-gain" : "text-calm"}`}>{rText(total).replace("-", "−")}</span>
            {enough ? "." : ", too few to say."}
          </p>
          <button type="button" className={LINK} onClick={() => open(red.taken[0].idea.id, red.taken.map((f) => f.idea.id))}>
            See {inR.length === 1 ? "it" : "them"}
          </button>
        </div>
      )}
      {ready && enough && total < 0 && source !== "backtest" && (
        <div>
          {ruled ? (
            <p className="text-xs text-muted">Your rule covers this: done for the day after a loss.</p>
          ) : (
            <button type="button" className={BUTTON} onClick={() => makeRule(DONE)}>
              Make it a rule: done after a loss
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function StopBar({ name, habit }: { name: string; habit: Habit }) {
  const all = habit.stopped + habit.wentOn;
  return (
    <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 text-sm sm:grid-cols-[5rem_minmax(0,1fr)_12rem]">
      <span className="text-muted">{name}</span>
      <span className="flex h-3 gap-0.5 overflow-hidden rounded-sm bg-surface-2" aria-hidden>
        {habit.stopped > 0 && <i className="bg-text" style={{ width: `${(habit.stopped / all) * 100}%` }} />}
        {habit.wentOn > 0 && <i className="bg-warn" style={{ width: `${(habit.wentOn / all) * 100}%` }} />}
      </span>
      <span className="tabular col-start-2 text-xs text-muted sm:col-start-3 sm:text-right">{all ? `stopped ${habit.stopped} · went on ${habit.wentOn}` : "not yet"}</span>
    </div>
  );
}

