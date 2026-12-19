"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePersistentStore } from "@/lib/persistentStore";
import { blankCustomPlan, checkCustomPlan, type CustomPlanInput } from "@/lib/practice/prop/customPlan";
import { planGroups, propPlan } from "@/lib/practice/prop/firms";
import { hidePlan, newPlanId, offeredPlans, planStore, savePlan } from "@/lib/practice/prop/planStore";
import type { Trail } from "@/lib/practice/prop/rules";

// Picking a prop plan: the firms this app has read, then the trader's own plans, then "Your own plan…", which opens
// a form for any firm's rules (customPlan.ts). The plan picked, when it is the trader's own, can be edited from here.

const NEW = "__new";

export function PlanSelect(props: { value: string; onChange(id: string): void; id?: string; ariaLabel?: string; withFirm?: boolean; className?: string }) {
  const book = usePersistentStore(planStore);
  const [editing, setEditing] = useState<CustomPlanInput | null>(null);
  const picked = propPlan(props.value);
  const offered = offeredPlans(book);
  // A plan put away is still listed where it is the one in use
  const own = picked?.custom && !offered.some((p) => p.id === picked.id) ? [...offered, picked] : offered;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <select
        id={props.id}
        aria-label={props.ariaLabel}
        value={props.value}
        onChange={(e) => (e.target.value === NEW ? setEditing(blankCustomPlan(newPlanId())) : props.onChange(e.target.value))}
        className={props.className ?? "min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1.5"}
      >
        {planGroups(own).map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.custom || props.withFirm ? `${p.firm} · ${p.name}` : p.name}
              </option>
            ))}
          </optgroup>
        ))}
        <optgroup label="Another firm">
          <option value={NEW}>＋ Your own plan…</option>
        </optgroup>
      </select>
      {picked?.custom ? (
        <button
          type="button"
          onClick={() => setEditing(book.plans.find((p) => p.id === picked.id) ?? null)}
          className="shrink-0 rounded-md border border-line px-2 py-1.5 text-xs hover:bg-surface-2"
        >
          Edit
        </button>
      ) : null}
      {editing ? (
        <PlanDialog
          plan={editing}
          isNew={!book.plans.some((p) => p.id === editing.id)}
          onClose={() => setEditing(null)}
          onSave={(plan) => {
            savePlan(plan);
            props.onChange(plan.id);
            setEditing(null);
          }}
          onHide={() => {
            hidePlan(editing.id);
            setEditing(null);
          }}
        />
      ) : null}
    </span>
  );
}

type Form = Record<"firm" | "name" | "size" | "target" | "maxLoss" | "dailyLoss" | "consistency" | "minDays" | "lots" | "winningDays" | "winningDay" | "buffer" | "minPayout" | "maxPayout" | "payoutConsistency" | "split" | "feeMicro" | "feeMini", string>;

const text = (value: number | null) => (value === null ? "" : String(value));
const number = (value: string) => Number(value.replace(/[$,%\s]/g, ""));
const optional = (value: string) => (value.trim() === "" ? null : number(value));

function PlanDialog(props: { plan: CustomPlanInput; isNew: boolean; onSave(plan: CustomPlanInput): void; onClose(): void; onHide(): void }) {
  const p = props.plan;
  const [form, setForm] = useState<Form>({
    firm: p.firm, name: p.name, size: text(p.size), target: text(p.target ?? 3_000), maxLoss: text(p.maxLoss), dailyLoss: text(p.dailyLoss), consistency: text(p.consistency),
    minDays: text(p.minDays), lots: text(p.lots), winningDays: text(p.winningDays), winningDay: text(p.winningDay), buffer: text(p.buffer), minPayout: text(p.minPayout),
    maxPayout: text(p.maxPayout), payoutConsistency: text(p.payoutConsistency), split: text(p.split), feeMicro: text(p.feeMicro), feeMini: text(p.feeMini),
  });
  const [evaluation, setEvaluation] = useState(p.target !== null);
  const [trail, setTrail] = useState<Trail>(p.trail);
  const [lock, setLock] = useState(p.lockAt === null ? "never" : String(p.lockAt));
  const [breach, setBreach] = useState(p.dailyBreach);
  const [tried, setTried] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const built: CustomPlanInput = {
    id: p.id,
    firm: form.firm,
    name: form.name,
    size: number(form.size),
    target: evaluation ? number(form.target) : null,
    maxLoss: number(form.maxLoss),
    trail,
    lockAt: lock === "never" ? null : Number(lock),
    dailyLoss: optional(form.dailyLoss),
    dailyBreach: breach,
    consistency: optional(form.consistency),
    minDays: number(form.minDays),
    lots: number(form.lots),
    winningDays: number(form.winningDays),
    winningDay: number(form.winningDay),
    buffer: number(form.buffer),
    minPayout: number(form.minPayout),
    maxPayout: optional(form.maxPayout),
    payoutConsistency: optional(form.payoutConsistency),
    split: number(form.split),
    feeMicro: number(form.feeMicro),
    feeMini: number(form.feeMini),
  };
  const problems = checkCustomPlan(built);
  const field = (key: keyof Form, label: string, unit: "$" | "%" | "" = "$", hint?: string, placeholder?: string) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted">{label}</span>
      <span className="flex items-center rounded-md border border-line px-2 focus-within:border-accent">
        {unit === "$" ? <span className="text-muted">$</span> : null}
        <input
          ref={key === "firm" ? first : undefined}
          inputMode={key === "firm" || key === "name" ? "text" : "decimal"}
          value={form[key]}
          placeholder={placeholder}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
          className={`w-full min-w-0 bg-transparent py-1.5 outline-none ${key === "firm" || key === "name" ? "" : "tabular pl-1 font-mono"}`}
        />
        {unit === "%" ? <span className="text-muted">%</span> : null}
      </span>
      {hint ? <span className="text-[11px] leading-snug text-muted">{hint}</span> : null}
    </label>
  );
  const select = (label: string, value: string, onChange: (value: string) => void, options: [string, string][], hint?: string) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-surface px-2 py-1.5">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      {hint ? <span className="text-[11px] leading-snug text-muted">{hint}</span> : null}
    </label>
  );

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="own-plan-title"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!problems.length) props.onSave(built);
        }}
        className="flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line bg-surface text-sm shadow-2xl"
      >
        <div className="border-b border-line px-5 py-3">
          <h2 id="own-plan-title" className="text-base font-semibold">
            {props.isNew ? "Your own plan" : "Edit your plan"}
          </h2>
          <p className="mt-0.5 text-xs text-muted">Type your firm&apos;s rules from its own page. The backtest then passes, fails and pays this account by them.</p>
        </div>
        <div className="flex flex-col gap-5 overflow-y-auto px-5 py-4">
          <Group title="The account">
            <div className="grid grid-cols-3 gap-3">
              {field("firm", "Firm", "", undefined, "Apex")}
              {field("name", "Plan", "", undefined, "50K")}
              {field("size", "Account size")}
            </div>
          </Group>
          <Group title="Maximum loss">
            <div className="grid grid-cols-3 gap-3">
              {field("maxLoss", "Amount")}
              {select("It follows", trail, (v) => setTrail(v as Trail), [["eod", "The end-of-day balance"], ["intraday", "The highest equity, live"], ["static", "Nothing: it is fixed"]])}
              {trail === "static" ? <span /> : select("It stops rising", lock, setLock, [["0", "At the starting balance"], ["100", "$100 above the start"], ["never", "Never"]])}
            </div>
            <div className="grid grid-cols-3 gap-3">
              {field("dailyLoss", "Daily loss limit", "$", "Leave empty for none.", "none")}
              {select("Reaching it", breach, (v) => setBreach(v as "fail" | "stop"), [["stop", "Stops the day"], ["fail", "Fails the account"]])}
              {field("lots", "Contracts", "", "Minis at once. Micros count 10 to a mini.")}
            </div>
          </Group>
          <Group
            title="Evaluation"
            aside={
              <label className="flex items-center gap-1.5 text-xs font-normal normal-case tracking-normal text-muted">
                <input type="checkbox" checked={evaluation} onChange={(e) => setEvaluation(e.target.checked)} />
                This plan has one
              </label>
            }
          >
            {evaluation ? (
              <div className="grid grid-cols-3 gap-3">
                {field("target", "Profit target")}
                {field("minDays", "Days before a pass", "")}
                {field("consistency", "Best day at most", "%", "Of the profit, to pass. Empty for none.", "none")}
              </div>
            ) : (
              <p className="text-xs text-muted">Funded from the first day.</p>
            )}
          </Group>
          <Group title="Payouts">
            <div className="grid grid-cols-3 gap-3">
              {field("winningDays", "Winning days first", "")}
              {field("winningDay", "A winning day makes")}
              {field("buffer", "Buffer", "$", "Profit that stays in the account.")}
            </div>
            <div className="grid grid-cols-4 gap-3">
              {field("minPayout", "Smallest")}
              {field("maxPayout", "Largest", "$", undefined, "none")}
              {field("payoutConsistency", "Best day at most", "%", undefined, "none")}
              {field("split", "Your split", "%")}
            </div>
          </Group>
          <Group title="Fees a round turn">
            <div className="grid grid-cols-3 gap-3">
              {field("feeMicro", "A micro")}
              {field("feeMini", "A mini")}
            </div>
          </Group>
          <p className="text-xs leading-relaxed text-muted">
            The funded account keeps the same maximum loss, daily limit and contracts. Not modelled: contracts that scale with profit, payout caps that change by payout, and rules about news or hours.
          </p>
          {tried && problems.length ? (
            <ul className="rounded-md border border-loss px-3 py-2 text-xs text-loss" role="alert">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          {props.isNew ? null : (
            <button type="button" onClick={props.onHide} title="No longer offered for new runs. Runs and accounts on it keep its rules." className="rounded-md px-2 py-1.5 text-xs text-muted hover:text-text">
              Put away
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={props.onClose} className="rounded-md border border-line px-3 py-1.5">
            Cancel
          </button>
          <button type="submit" className="rounded-md bg-accent px-3 py-1.5 font-semibold text-accent-text">
            Save plan
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

function Group(props: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 flex w-full items-center justify-between text-xs font-semibold uppercase tracking-wider">
        {props.title}
        {props.aside}
      </legend>
      {props.children}
    </fieldset>
  );
}
