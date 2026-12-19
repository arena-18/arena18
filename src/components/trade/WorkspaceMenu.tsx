"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SETUPS, type ContractSize, type Setup } from "@/lib/market/setups";
import { LAYOUTS, LINKS, type Layout, type Link } from "@/lib/market/workspace";
import { HTF_CHOICES, MAX_PANEL_CANDLES, MIN_PANEL_CANDLES, panelCandlesOf, type HtfSettings } from "@/lib/htf/panels";
import { chartLook, GRID_MODES } from "@/lib/chartLook";
import { openChartStyle } from "@/components/chart/ChartStylePanel";
import { usePersistentStore } from "@/lib/persistentStore";

// The Charts menu on the Trade screen's bar: how many charts and how they sit, what they share, whether they follow
// each other, and the trader's setups (a triad or duo on screen in one press).

/** A layout drawn as its cells, 18 by 12 */
export function LayoutGlyph({ layout, className = "" }: { layout: Layout; className?: string }) {
  const cells: [number, number, number, number][] =
    layout === "1"
      ? [[0, 0, 18, 12]]
      : layout === "2"
        ? [
            [0, 0, 8.5, 12],
            [9.5, 0, 8.5, 12],
          ]
        : layout === "3"
          ? [
              [0, 0, 5.3, 12],
              [6.35, 0, 5.3, 12],
              [12.7, 0, 5.3, 12],
            ]
          : layout === "2r"
            ? [
                [0, 0, 18, 5.5],
                [0, 6.5, 18, 5.5],
              ]
            : layout === "3r"
              ? [
                  [0, 0, 18, 3.3],
                  [0, 4.35, 18, 3.3],
                  [0, 8.7, 18, 3.3],
                ]
              : [
                  [0, 0, 8.5, 12],
                  [9.5, 0, 8.5, 5.5],
                  [9.5, 6.5, 8.5, 5.5],
                ];
  return (
    <svg viewBox="0 0 18 12" width="18" height="12" className={className} aria-hidden>
      {cells.map(([x, y, w, h], i) => (
        <rect key={i} x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} rx="1" fill="none" stroke="currentColor" strokeWidth="1" />
      ))}
    </svg>
  );
}

interface Props {
  layout: Layout;
  link: Link;
  sync: boolean;
  /** The setup on screen and its size, if the charts show one */
  shown: { setup: Setup; size: ContractSize } | null;
  size: ContractSize;
  onLayout(layout: Layout): void;
  onLink(link: Link): void;
  onSync(sync: boolean): void;
  onSetup(setup: Setup): void;
  onSize(size: ContractSize): void;
  htf: HtfSettings;
  onHtf(htf: HtfSettings): void;
}

const chip = (on: boolean) => `rounded-md px-2 py-1 text-[12px] ${on ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`;

export function WorkspaceMenu({ layout, link, sync, shown, size, onLayout, onLink, onSync, onSetup, onSize, htf, onHtf }: Props) {
  const [open, setOpen] = useState(false);
  const look = usePersistentStore(chartLook);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  // Drawn over the page, as the bar scrolls sideways and would cut it off
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const place = () => {
      const r = button.current!.getBoundingClientRect();
      setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 300)), top: r.bottom + 6 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Charts: layout, link, setups"
        onClick={() => setOpen((o) => !o)}
        className={`flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] ${open ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
      >
        <LayoutGlyph layout={layout} />
        <span className="group-data-[t2]/bar:hidden">{shown ? shown.setup[shown.size].join(" · ") : "Charts"}</span>
      </button>
      {open &&
        at &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Charts"
            className="fixed z-50 w-[292px] rounded-lg border border-line bg-surface p-3 text-[12px] shadow-lg"
            style={{ left: at.left, top: at.top }}
          >
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">Setups</p>
            <div className="grid grid-cols-2 gap-1">
              {SETUPS.map((s) => {
                const on = shown?.setup.key === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      onSetup(s);
                      setOpen(false);
                    }}
                    className={`rounded-md border px-2 py-1.5 text-left ${on ? "border-accent bg-accent/10" : "border-line hover:bg-surface-2"}`}
                  >
                    <span className="block font-mono text-[11px] font-semibold">{s[size].join(" · ")}</span>
                    <span className="block text-[10px] text-muted">{s.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 flex items-center gap-1" role="group" aria-label="Contract size">
              {(["micro", "mini"] as const).map((s) => (
                <button key={s} type="button" aria-pressed={s === size} onClick={() => onSize(s)} className={chip(s === size)}>
                  {s === "micro" ? "Micro" : "Mini"}
                </button>
              ))}
            </div>

            <p className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wide text-muted">Layout</p>
            <div className="flex gap-1" role="group" aria-label="Layout">
              {LAYOUTS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  title={l.name}
                  aria-label={l.name}
                  aria-pressed={l.key === layout}
                  onClick={() => onLayout(l.key)}
                  className={`flex h-8 flex-1 items-center justify-center rounded-md ${l.key === layout ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
                >
                  <LayoutGlyph layout={l.key} />
                </button>
              ))}
            </div>

            <p className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wide text-muted">Charts share</p>
            <div className="flex gap-1" role="group" aria-label="Charts share">
              {LINKS.map((l) => (
                <button key={l.key} type="button" title={l.hint} aria-pressed={l.key === link} onClick={() => onLink(l.key)} className={chip(l.key === link)}>
                  {l.name}
                </button>
              ))}
            </div>
            <label className="mt-3 flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={sync} onChange={(event) => onSync(event.target.checked)} className="accent-[var(--accent)]" />
              <span>Crosshair and scrolling follow each other</span>
            </label>
            <label className="mt-3 flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={htf.on} onChange={(event) => onHtf({ ...htf, on: event.target.checked })} className="accent-[var(--accent)]" />
              <span>Higher-timeframe candles on the right</span>
            </label>
            {htf.on && (
              <div className="mt-1.5 flex gap-1 pl-5" role="group" aria-label="Higher timeframes">
                {HTF_CHOICES.map((tf) => {
                  const on = htf.tfs.includes(tf);
                  return (
                    <button
                      key={tf}
                      type="button"
                      aria-pressed={on}
                      onClick={() => onHtf({ ...htf, tfs: on ? htf.tfs.filter((t) => t !== tf) : [...htf.tfs, tf] })}
                      className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] ${on ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
                    >
                      {tf}
                    </button>
                  );
                })}
              </div>
            )}
            {htf.on && <CandleCount count={panelCandlesOf(htf.candles)} onCount={(candles) => onHtf({ ...htf, candles })} />}
            <p className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wide text-muted">Grid lines</p>
            <div className="flex gap-1" role="group" aria-label="Grid lines">
              {GRID_MODES.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={g.key === look.grid}
                  onClick={() => chartLook.set((l) => ({ ...l, grid: g.key }))}
                  className={chip(g.key === look.grid)}
                >
                  {g.name}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openChartStyle();
              }}
              className="mt-3 flex w-full items-center justify-between rounded-md border border-line px-2 py-1.5 text-[12px] hover:bg-surface-2"
            >
              Chart style…<span className="text-[11px] text-muted">candles, price line, colours</span>
            </button>
            <p className="mt-3 text-[11px] leading-snug text-muted">Click a chart to trade and draw on it · ⌥1-3 picks one</p>
          </div>,
          document.body,
        )}
    </>
  );
}

/** How many candles each higher-timeframe panel shows: − and + by one, 2 to 20 */
function CandleCount({ count, onCount }: { count: number; onCount(n: number): void }) {
  const step = "flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text disabled:opacity-30";
  return (
    <div className="mt-1.5 flex items-center gap-1.5 pl-5 text-[12px]" role="group" aria-label="Candles in each panel">
      <span className="text-muted">Candles each</span>
      <button type="button" className={step} disabled={count <= MIN_PANEL_CANDLES} onClick={() => onCount(count - 1)} aria-label="One candle fewer">
        −
      </button>
      <span className="tabular w-5 text-center font-mono">{count}</span>
      <button type="button" className={step} disabled={count >= MAX_PANEL_CANDLES} onClick={() => onCount(count + 1)} aria-label="One candle more">
        +
      </button>
    </div>
  );
}
