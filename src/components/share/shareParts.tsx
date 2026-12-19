"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FORMATS, type CardFormat, type CardView, type ShareLook } from "@/lib/share/card";
import { MONO, SANS, setCardFonts, type PaintOptions } from "./paintCard";

// Small parts the Share Studio's two tabs share: chips, switches, the cards' fonts and what a card shows.

export function Chips<T extends string | number>({ options, value, onChange, label }: { options: readonly { value: T; name: string; title?: string }[]; value: T; onChange(value: T): void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-2 py-1 text-xs ${o.value === value ? "bg-accent text-accent-text" : "border border-line text-muted hover:border-text hover:text-text"}`}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, onChange, children }: { on: boolean; onChange(on: boolean): void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
      <span>{children}</span>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--accent)]" />
    </label>
  );
}

export function Group({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line px-3 py-3 last:border-b-0">
      <div className="flex items-center justify-between">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const FORMAT_OPTIONS = (Object.keys(FORMATS) as CardFormat[]).map((value) => ({ value, name: FORMATS[value].name }));

/**
 * The app's fonts for the cards. Returns a number that changes once they are named and again once they are loaded, for
 * a painter to draw again on.
 */
export function useShareFonts(): number {
  const [ready, setReady] = useState(0);
  useEffect(() => {
    const css = getComputedStyle(document.body);
    setCardFonts(css.getPropertyValue("--font-geist-sans").trim(), css.getPropertyValue("--font-geist-mono").trim());
    setReady(1);
    let live = true;
    const loads = ["500", "600", "700"].flatMap((weight) => [document.fonts.load(`${weight} 20px ${SANS}`), document.fonts.load(`${weight} 20px ${MONO}`)]);
    Promise.allSettled(loads).then(() => live && setReady(2));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

/**
 * What a card shows. The trade's own card, the last, shows everything asked for; a card before it shows where the
 * trade sits and leaves the tags, the path and the result to the trade's card; a before card shows the plan, its tags
 * with it, and no path.
 */
export function showFor(look: ShareLook, view: Pick<CardView, "parts" | "before">, own: boolean): Pick<PaintOptions, "show" | "footer" | "measure" | "context"> {
  const { parts, before } = view;
  return {
    measure: look.measure,
    show: { box: parts.box, tags: (own || before) && parts.tags, path: own && parts.path, date: look.date, handle: true },
    footer: own || before,
    context: !own && !before,
  };
}

/** "MNQ-2026-12-08-1m" */
export function fileStem(view: CardView): string {
  const day = new Date(view.source.entryTime * 1000).toISOString().slice(0, 10);
  return `${view.symbol}-${day}-${view.tf}`;
}
