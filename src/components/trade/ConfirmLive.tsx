"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

// Asks before a real account's order (2 Dec 2026): an entry asks unless one-click is on for this
// page's life; a move that adds risk (a stop widened) always asks; a move that takes risk off (break-even, a tighter
// stop, a target, cancelling, flattening) never asks. Enter confirms, Esc cancels.

export interface LiveAsk {
  title: string;
  lines: [string, string][];
  /** The confirm button's words, "Buy 2 MES" */
  action: string;
  tone: "gain" | "loss" | "warn";
  /** An entry: one-click can skip it, and the dialog offers to turn it on */
  entry?: boolean;
}

// One-click lasts until the page is closed or reloaded, never saved, so a real account always starts asking
let oneClick = false;
const listeners = new Set<() => void>();

export function setOneClick(on: boolean): void {
  oneClick = on;
  for (const listener of listeners) listener();
}

export function useOneClick(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => oneClick,
    () => false,
  );
}

interface Pending extends LiveAsk {
  resolve(ok: boolean): void;
}

/** `ask` resolves true once the trader confirms; `dialog` is rendered by the page; `open` while asking */
export function useLiveConfirm(): { ask(ask: LiveAsk): Promise<boolean>; dialog: ReactNode; open: boolean } {
  const [pending, setPending] = useState<Pending | null>(null);
  const ask = useCallback((question: LiveAsk) => {
    if (question.entry && oneClick) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => setPending({ ...question, resolve }));
  }, []);
  const finish = (ok: boolean, keepOneClick = false) => {
    if (!pending) return;
    if (ok && keepOneClick) setOneClick(true);
    pending.resolve(ok);
    setPending(null);
  };
  return { ask, open: pending !== null, dialog: pending ? <Dialog ask={pending} onDone={finish} /> : null };
}

function Dialog({ ask, onDone }: { ask: LiveAsk; onDone(ok: boolean, oneClick?: boolean): void }) {
  const [skip, setSkip] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    confirm.current?.focus();
    // Esc cancels, and no other key reaches the chart's shortcuts while asking
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        done.current(false);
      }
      if (event.key !== "Enter" && event.key !== "Tab" && event.key !== " ") event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const tone = ask.tone === "gain" ? "bg-gain-bg text-on-gain" : ask.tone === "loss" ? "bg-loss-bg text-on-loss" : "bg-warn text-bg";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onDone(false)}>
      <div role="dialog" aria-modal="true" aria-labelledby="live-ask" className="flex w-full max-w-sm flex-col gap-3 rounded-xl border border-line bg-surface p-4 text-[13px] shadow-xl">
        <div className="flex items-center gap-2">
          <span className="rounded bg-loss-bg px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-on-loss">Real</span>
          <h2 id="live-ask" className="font-semibold">
            {ask.title}
          </h2>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {ask.lines.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="tabular text-right font-mono">{value}</dd>
            </div>
          ))}
        </dl>
        {ask.entry && (
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={skip} onChange={(event) => setSkip(event.target.checked)} />
            Don&apos;t ask before entries again until I close this page
          </label>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={() => onDone(false)} className="flex-1 rounded-lg border border-line py-2 font-medium">
            Cancel
          </button>
          <button ref={confirm} type="button" onClick={() => onDone(true, skip)} className={`flex-1 rounded-lg py-2 font-semibold ${tone}`}>
            {ask.action}
          </button>
        </div>
      </div>
    </div>
  );
}
