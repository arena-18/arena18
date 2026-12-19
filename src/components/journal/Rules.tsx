"use client";

import { useEffect, useRef, useState } from "react";

import { breaks, ruleDays, ruleName, type RuleSeed } from "@/lib/journal/rules";
import { removeRule, rulesStore, saveRule } from "@/lib/journal/rulesStore";
import { valueOf } from "@/lib/journal/facts";
import { usePersistentStore } from "@/lib/persistentStore";
import { dayName } from "./JournalViews";
import { useJournal } from "./journalContext";
import { BUTTON, figure, plural, PRIMARY, Segments, toneOf } from "./parts";

const EXAMPLES: Record<RuleSeed["kind"], (seed: RuleSeed) => string> = {
  last: (seed) => `It is ${String(Math.floor(Number(seed.value) / 60)).padStart(2, "0")}:${String((Number(seed.value) % 60) + 12).padStart(2, "0")}.`,
  max: (seed) => `This would be your ${["first", "second", "third", "fourth", "fifth"][Number(seed.value)] ?? "next"} today.`,
  cool: () => "Your last loss was 6 minutes ago.",
  losses: (seed) => (seed.value === 1 ? "You have a loss today." : `You have ${seed.value} losses today.`),
  market: (seed) => `This is ${seed.value}.`,
  weekday: (seed) => `It is ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][Number(seed.value)]}.`,
};

/** A rule before it is made: what it would have done to the trades taken, and how it is kept */
export function RuleDialog({ seed, onClose }: { seed: RuleSeed; onClose(): void }) {
  const { all, money } = useJournal();
  const [stop, setStop] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    add.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const held = all.filter((f) => breaks(seed, f));
  const values = held.flatMap((f) => valueOf(f, money) ?? []);
  const total = values.reduce((s, v) => s + v, 0);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="rule-name" className="flex w-full max-w-md flex-col gap-5 rounded-2xl border border-line bg-bg p-6 shadow-xl">
        <h2 id="rule-name" className="text-xl font-semibold tracking-tight">
          {ruleName(seed)}
        </h2>
        <p className="text-sm">
          {values.length === 0 ? (
            "None of your trades so far would have broken it."
          ) : (
            <>
              It would have held back {plural(values.length, "trade")} so far. {values.length === 1 ? "It" : "Together they"} made <span className={`font-mono ${toneOf(total)}`}>{figure(total, money)}</span>.
            </>
          )}{" "}
          <span className="text-muted">That is looking back, not a promise.</span>
        </p>
        <Segments
          label="When a trade would break it"
          value={stop ? "stop" : "warn"}
          options={[
            { value: "warn", name: "Warn me", hint: "Says so beside the order" },
            { value: "stop", name: "Stop me", hint: "Holds the order until you say to place it anyway" },
          ]}
          onPick={(v) => setStop(v === "stop")}
        />
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted">On the Trade page you will see</span>
          <p className="rounded-lg bg-warn-bg px-3 py-2 text-xs text-warn">
            <b className="font-semibold">{ruleName(seed)}.</b> {EXAMPLES[seed.kind](seed)}
            {stop && " Placing waits until you press “Place it anyway”."}
          </p>
          <span className="text-xs text-muted">Only new trades. Your stops, targets and exits are never held.</span>
        </div>
        <div className="flex gap-2">
          <button
            ref={add}
            type="button"
            className={PRIMARY}
            onClick={() => {
              saveRule(seed, stop);
              onClose();
            }}
          >
            Add the rule
          </button>
          <button type="button" className={BUTTON} onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

/** The trader's rules, each with the newest days traded and which broke it */
export function RulesList() {
  const { seen, money } = useJournal();
  const { rules } = usePersistentStore(rulesStore);
  return (
    <section aria-label="Your rules" className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold">Your rules</h2>
        {rules.length > 0 && <span className="text-xs text-muted">your last 20 days traded</span>}
      </div>
      {rules.length === 0 && <p className="text-sm text-muted">None yet. Turn a pattern into one, and the Trade page watches it for you.</p>}
      {rules.map((rule) => {
        const days = ruleDays(rule, seen);
        const shown = new Set(days.map((d) => d.date));
        const broke = seen.filter((f) => shown.has(f.idea.date) && breaks(rule, f));
        const total = broke.flatMap((f) => valueOf(f, money) ?? []).reduce((s, v) => s + v, 0);
        const bad = days.filter((d) => !d.kept).length;
        return (
          <div key={rule.id} className="flex flex-col gap-1.5 border-b border-line py-3 last:border-b-0">
            <div className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">{ruleName(rule)}</span>
              <button type="button" onClick={() => saveRule(rule, !rule.stop)} title={rule.stop ? "Holds the order until you say to place it. Press to only be warned" : "Says so beside the order. Press to hold the order instead"} className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted hover:border-text hover:text-text">
                {rule.stop ? "Stops me" : "Warns me"}
              </button>
              <button type="button" onClick={() => removeRule(rule.id)} aria-label={`Remove: ${ruleName(rule)}`} title="Remove this rule" className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-surface-2 hover:text-text">
                ×
              </button>
            </div>
            {days.length > 0 && (
              <div className="flex gap-1" role="img" aria-label={`Broken on ${bad} of ${days.length} days`}>
                {days.map((d) => (
                  <i key={d.date} title={`${dayName(d.date)}: ${d.kept ? "kept" : "broken"}`} className={`h-2 w-2 rounded-full ${d.kept ? "bg-text/70" : "bg-transparent ring-[1.5px] ring-inset ring-loss"}`} />
                ))}
              </div>
            )}
            <span className="text-xs text-muted">
              {days.length === 0 ? "No days traded yet." : broke.length === 0 ? "Kept every day." : `Broken by ${plural(broke.length, "trade")}, ${figure(total, money)} in all.`}
            </span>
          </div>
        );
      })}
    </section>
  );
}

