"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { download } from "@/components/share/exportVideo";
import type { Idea } from "@/lib/journal/ideas";
import { shiftWeek, weekScopes, weekSummary } from "@/lib/journal/weekCard";
import { createPersistentStore, usePersistentStore } from "@/lib/persistentStore";
import { UpdatesPrompt } from "@/components/UpdatesPrompt";
import { WEEK_H, WEEK_STYLES, WEEK_W, paintWeekCard, weekLabel, weekStyleOf, type WeekMoney } from "./weekCardPaint";

// The week card's sheet: the card as it will be posted, its style, who it covers, R or dollars, names or not, the
// handle, then copy or download. Its choices are kept for the next week.

const prefs = createPersistentStore<{ handle: string; money: WeekMoney; names: boolean; scope?: string; style?: string }>("sinktrades.share.week.v1", {
  handle: "",
  money: "r",
  names: false,
});

/** The page's font family from a next/font variable, for the canvas */
function family(variable: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.body).getPropertyValue(variable).trim();
  return v ? `${v}, ${fallback}` : fallback;
}

export function WeekCard({ ideas, monday: first, onClose }: { ideas: readonly Idea[]; monday: string; onClose(): void }) {
  const { handle, money, names, scope: savedScope, style: savedStyle } = usePersistentStore(prefs);
  const style = weekStyleOf(savedStyle);
  const [monday, setMonday] = useState(first);
  const scopes = useMemo(() => weekScopes(ideas, monday), [ideas, monday]);
  const choice = scopes.find((s) => s.key === savedScope) ?? scopes[0];
  const summary = useMemo(() => weekSummary(ideas, monday, choice.scope), [ideas, monday, choice]);
  const inR = summary.hasR;
  const shown: WeekMoney = inR ? money : "usd";
  // A week with no account to name (a backtest's) says nothing rather than "0 accounts"
  const detail = !choice.names.length ? "" : names ? choice.names.join(" · ") : choice.scope.kind === "account" ? "" : `${choice.names.length} account${choice.names.length === 1 ? "" : "s"}`;
  // One account picked with names hidden names nothing at all
  const chip = choice.scope.kind === "account" && !names ? "One account" : choice.label;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fontsReady, setFontsReady] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // The canvas draws with whatever is loaded, so the card waits for its three faces
    const faces = [`400 32px ${family("--font-geist-sans", "system-ui, sans-serif")}`, `900 32px ${family("--font-stencil", "Impact, sans-serif")}`, `900 32px ${family("--font-shoulders", "Impact, sans-serif")}`];
    Promise.all(faces.map((face) => document.fonts.load(face, "ARENA 18 +3.50R")))
      .catch(() => undefined)
      .then(() => live && setFontsReady(true));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    paintWeekCard(ctx, {
      summary,
      money: shown,
      style,
      handle,
      chip,
      detail,
      sans: family("--font-geist-sans", "system-ui, sans-serif"),
      brand: family("--font-stencil", "Impact, sans-serif"),
      head: family("--font-shoulders", "Impact, sans-serif"),
    });
  }, [summary, shown, style, handle, chip, detail, fontsReady]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const blob = () =>
    new Promise<Blob>((resolve, reject) => {
      // toBlob gives nothing back, so the card's absence is checked first (a fallback after it refused every picture)
      const card = canvas.current;
      if (!card) return reject(new Error("No card"));
      card.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the picture"))), "image/png");
    });
  const copy = async () => {
    try {
      // Safari wants the write started inside the click, with the picture still to come
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob() })]);
      setSaid("Copied");
    } catch {
      setSaid("Could not copy here. Use Download.");
    }
  };
  const save = async () => {
    try {
      download(await blob(), `week-${monday}${choice.key === "all" ? "" : `-${choice.label.replace(/[^A-Za-z0-9]+/g, "")}`}.png`);
      setSaid("Downloaded");
    } catch {
      setSaid("Could not make the picture.");
    }
  };

  const pill = (on: boolean) => `rounded-full border px-3 py-1.5 text-xs ${on ? "border-text bg-surface-2 font-semibold" : "border-line text-muted hover:text-text"}`;
  return (
    <div role="dialog" aria-modal="true" aria-label="Week card" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="flex max-h-full w-full min-w-0 max-w-4xl flex-col gap-5 overflow-y-auto rounded-2xl border border-line bg-surface p-5 md:flex-row" onClick={(e) => e.stopPropagation()}>
        <canvas ref={canvas} width={WEEK_W} height={WEEK_H} className="mx-auto block w-full min-w-0 max-w-[22rem] shrink-0 rounded-xl border border-line md:mx-0" aria-label={`Week card for ${weekLabel(monday)}`} role="img" />
        <div className="flex min-w-0 flex-1 flex-col gap-4 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-base font-semibold">Week card</span>
            <button type="button" onClick={onClose} className="ml-auto grid h-8 w-8 place-items-center rounded-lg text-muted hover:text-text" aria-label="Close">
              ×
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setMonday((m) => shiftWeek(m, -1))} className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted hover:text-text" aria-label="Week before">
              ‹
            </button>
            <span className="font-medium">Week of {weekLabel(monday)}</span>
            <button type="button" onClick={() => setMonday((m) => shiftWeek(m, 1))} className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted hover:text-text" aria-label="Week after">
              ›
            </button>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Style</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Style">
              {WEEK_STYLES.map((s) => (
                <button key={s.key} type="button" aria-pressed={s.key === style} onClick={() => prefs.set((p) => ({ ...p, style: s.key }))} className={pill(s.key === style)}>
                  {s.name}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Who it covers</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Who it covers">
              {scopes.map((s) => (
                <button key={s.key} type="button" aria-pressed={s.key === choice.key} onClick={() => prefs.set((p) => ({ ...p, scope: s.key }))} className={pill(s.key === choice.key)}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Result in</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Result in">
              {(
                [
                  ["r", "R"],
                  ["both", "R + $"],
                  ["usd", "$"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" disabled={!inR && k !== "usd"} aria-pressed={shown === k} onClick={() => prefs.set((p) => ({ ...p, money: k }))} className={`${pill(shown === k)} disabled:opacity-40`}>
                  {label}
                </button>
              ))}
            </div>
            {!inR && summary.entries.length > 0 && <span className="text-xs text-muted">In dollars: a trade this week had no stop, so no R.</span>}
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={names} onChange={(e) => prefs.set((p) => ({ ...p, names: e.target.checked }))} />
            Show account names
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Your handle</span>
            <input
              value={handle}
              onChange={(e) => prefs.set((p) => ({ ...p, handle: e.target.value.slice(0, 40) }))}
              placeholder="@yourhandle"
              className="rounded-lg border border-line bg-bg px-3 py-2"
            />
          </label>
          {summary.entries.length === 0 && <p className="text-xs text-muted">No trades this week for {choice.label}.</p>}
          <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
            <button type="button" onClick={copy} className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-text">
              Copy picture
            </button>
            <button type="button" onClick={save} className="rounded-lg border border-line px-4 py-2 font-semibold">
              Download
            </button>
            {said && <span className="text-xs text-muted">{said}</span>}
          </div>
          {/* Asked once a card has been made: a first win worth sharing */}
          {(said === "Copied" || said === "Downloaded") && <UpdatesPrompt />}
        </div>
      </div>
    </div>
  );
}
