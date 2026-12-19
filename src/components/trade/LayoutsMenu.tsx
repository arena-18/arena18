"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getIndicator } from "@/lib/indicators/registry";
import { NAME_LENGTH, openLayout, type SavedLayout } from "@/lib/market/layouts";
import { usePersistentStore } from "@/lib/persistentStore";
import { deleteSaved, layoutStore, layoutToShare, newLayout, openNth, openPrevious, openSaved, renameSaved } from "./layoutKeeper";
import { LoadLayout, ShareLayout } from "./ShareLayout";
import { LayoutGlyph } from "./WorkspaceMenu";

// The Layouts menu on the Trade screen's bar: the layouts kept, the one open ticked. Each saves itself as the charts,
// their indicators and what they share change; one press puts another on screen as it was left. With two or more, each
// is a tab on the bar too, Shift+1 to Shift+9 open them by their place and ` flips back to the one before (10 Dec 2026,
// the trader: switching quickly between their layout and others with different indicators).
//
// On a backtest run too (12 Dec 2026: saved layouts were wanted in a backtest): there a layout
// opened is handed to the run (`onto`), which takes its charts; its indicators are the ones every screen shares. The
// run's own chart changes stay with the run, so layouts are made, renamed and deleted on the Trade page only.

const PANEL_WIDTH = 280;
/** Layouts shown as tabs on the bar (folded into the menu only once the market chips go, t4); the rest are in the menu */
const TABS = 5;

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Shift+1 to Shift+9 a layout by its place, ` the one before; not while typing or a dialog is up */
function useLayoutKeys(onto?: (layout: SavedLayout) => void): void {
  const take = useRef(onto);
  take.current = onto;
  useEffect(() => {
    const hand = (layout: SavedLayout | null) => {
      if (layout) take.current?.(layout);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || typing(event.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const digit = /^Digit([1-9])$/.exec(event.code);
      if (event.shiftKey && digit) {
        event.preventDefault();
        return hand(openNth(Number(digit[1])));
      }
      if (!event.shiftKey && event.code === "Backquote") {
        event.preventDefault();
        hand(openPrevious());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function LayoutsMenu({ onto }: { /** Where a layout opened goes, on a screen other than the Trade page (a backtest run) */ onto?: (layout: SavedLayout) => void }) {
  const book = usePersistentStore(layoutStore);
  const open = openLayout(book);
  useLayoutKeys(onto);
  const pick = (id: string) => {
    const layout = openSaved(id);
    if (layout) onto?.(layout);
  };
  // Elsewhere than the Trade page the layouts are only opened
  const manage = !onto;
  const tabs = book.layouts.length > 1 ? book.layouts.slice(0, TABS) : [];
  const [shown, setShown] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  /** The panel's page: the layouts, one being shared, or a code being loaded */
  const [page, setPage] = useState<"list" | "load" | { share: SavedLayout }>("list");
  const share = (id: string) => {
    const layout = layoutToShare(id);
    if (layout) setPage({ share: layout });
  };
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!shown || !button.current) return;
    const place = () => {
      const r = button.current!.getBoundingClientRect();
      setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - PANEL_WIDTH - 8)), top: r.bottom + 6 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [shown]);

  useEffect(() => {
    if (!shown) {
      setRenaming(null);
      setConfirming(null);
      setPage("list");
      return;
    }
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setShown(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setShown(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [shown]);

  return (
    <>
      {tabs.length > 0 && (
        <div className="flex shrink-0 items-center gap-0.5 group-data-[t4]/bar:hidden" role="group" aria-label="Layouts">
          {tabs.map((l, i) => {
            const isOpen = l.id === book.open;
            return (
              <button
                key={l.id}
                type="button"
                aria-pressed={isOpen}
                onClick={() => pick(l.id)}
                title={`${l.name} · ⇧${i + 1}${isOpen ? "" : " · ` back to the last one"}`}
                className={`h-6 max-w-28 truncate rounded-md group-data-[t2]/bar:max-w-20 px-1.5 text-[11px] ${isOpen ? "bg-surface-2 text-text ring-1 ring-line" : "text-muted hover:bg-surface-2 hover:text-text"}`}
              >
                {l.name}
              </button>
            );
          })}
        </div>
      )}
      <button
        ref={button}
        type="button"
        aria-expanded={shown}
        aria-haspopup="dialog"
        title={manage ? "Layouts: each saves itself as you change it" : "Layouts: put a saved layout's charts and indicators on this run"}
        onClick={() => setShown((s) => !s)}
        className={`flex h-6 max-w-40 shrink-0 group-data-[t2]/bar:max-w-24 items-center gap-1.5 rounded-md px-1.5 text-[11px] ${shown ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
      >
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
          <path d="M1.5 6h13M6 6v7.5" />
        </svg>
        <span className={`truncate ${tabs.length ? "hidden group-data-[t4]/bar:inline" : ""}`}>{open?.name ?? "Layouts"}</span>
        {tabs.length > 0 && <span className="text-[9px] group-data-[t4]/bar:hidden" aria-hidden>▾</span>}
      </button>
      {shown &&
        at &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Layouts"
            className="fixed z-50 rounded-lg border border-line bg-surface p-2 text-[12px] shadow-lg"
            style={{ left: at.left, top: at.top, width: PANEL_WIDTH }}
          >
            {page === "load" ? (
              <LoadLayout onBack={() => setPage("list")} onLoaded={() => setShown(false)} />
            ) : page !== "list" ? (
              <ShareLayout layout={page.share} onBack={() => setPage("list")} />
            ) : (
              <>
                <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-muted">Layouts</p>
                <ul className="flex max-h-[50vh] flex-col overflow-y-auto">
                  {book.layouts.map((layout, place) => {
                    const isOpen = layout.id === book.open;
                    const count = layout.indicators.reduce((n, list, i) => (i < layout.panes.length ? n + list.filter((x) => getIndicator(x.definitionId)).length : n), 0);
                    return (
                      <li key={layout.id} className={`group flex items-center gap-1 rounded-md px-1 ${isOpen ? "bg-surface-2" : "hover:bg-surface-2"}`}>
                        {renaming === layout.id ? (
                          <input
                            autoFocus
                            defaultValue={layout.name}
                            maxLength={NAME_LENGTH}
                            aria-label="Layout name"
                            onFocus={(event) => event.target.select()}
                            onBlur={(event) => {
                              renameSaved(layout.id, event.target.value);
                              setRenaming(null);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                              if (event.key === "Escape") {
                                event.stopPropagation();
                                setRenaming(null);
                              }
                            }}
                            className="my-1 min-w-0 flex-1 rounded border border-accent bg-surface px-1.5 py-0.5 text-[12px] outline-none"
                          />
                        ) : (
                          <button
                            type="button"
                            aria-current={isOpen}
                            onClick={() => pick(layout.id)}
                            onDoubleClick={() => manage && setRenaming(layout.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
                            title={!manage ? "Put its charts and indicators on this run" : isOpen ? "Open · double-click to rename" : "Open this layout"}
                          >
                            <span className={`w-3 shrink-0 text-accent ${isOpen ? "" : "invisible"}`}>✓</span>
                            <LayoutGlyph layout={layout.layout} className="shrink-0 text-muted" />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-baseline gap-1.5">
                                <span className="truncate">{layout.name}</span>
                                {place < 9 && <kbd className="ml-auto shrink-0 font-mono text-[10px] text-muted">⇧{place + 1}</kbd>}
                              </span>
                              <span className="block truncate font-mono text-[10px] text-muted">
                                {layout.panes.map((p) => `${p.symbol} ${p.timeframe}`).join(" · ")}
                                {count ? ` · ${count} indicator${count === 1 ? "" : "s"}` : ""}
                              </span>
                            </span>
                          </button>
                        )}
                        {manage && renaming !== layout.id && (
                          <>
                            <button
                              type="button"
                              title="Share: copy a code of this layout to send"
                              aria-label={`Share ${layout.name}`}
                              onClick={() => share(layout.id)}
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:text-text focus:opacity-100 group-hover:opacity-100"
                            >
                              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M8 10V2M5 4.5 8 1.8l3 2.7M4 7.5H3v6.5h10V7.5h-1" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              title="Rename"
                              aria-label={`Rename ${layout.name}`}
                              onClick={() => setRenaming(layout.id)}
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:text-text focus:opacity-100 group-hover:opacity-100"
                            >
                              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
                                <path d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5Z" />
                              </svg>
                            </button>
                            {book.layouts.length > 1 &&
                              (confirming === layout.id ? (
                                <button
                                  type="button"
                                  onClick={() => deleteSaved(layout.id)}
                                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-loss hover:bg-loss/10"
                                >
                                  Delete?
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  title="Delete"
                                  aria-label={`Delete ${layout.name}`}
                                  onClick={() => setConfirming(layout.id)}
                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:text-loss focus:opacity-100 group-hover:opacity-100"
                                >
                                  ×
                                </button>
                              ))}
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {manage && (
                  <>
                  <div className="mt-1.5 flex gap-1 border-t border-line pt-1.5">
                    <button
                      type="button"
                      onClick={() => newLayout("blank")}
                      className="flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-2"
                      title="One chart on this market and timeframe, nothing on it"
                    >
                      + New layout
                    </button>
                    <button
                      type="button"
                      onClick={() => newLayout("copy")}
                      className="flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-2"
                      title="A copy of this layout to change"
                    >
                      Duplicate
                    </button>
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={!open}
                      onClick={() => open && share(open.id)}
                      className="flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-2"
                      title="Copy a code of the open layout to send to someone"
                    >
                      Share this one
                    </button>
                    <button
                      type="button"
                      onClick={() => setPage("load")}
                      className="flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-2"
                      title="Add a layout someone sent you"
                    >
                      Load a code
                    </button>
                  </div>
                  </>
                )}
                <p className="mt-1.5 px-1 text-[10px] leading-snug text-muted">
                  {manage
                    ? "Changes save to the open layout as you make them. Drawings stay with their market. ⇧1–9 opens a layout, ` the one before."
                    : "Puts a layout's charts and indicators on this run. Charts you change here stay with the run; indicators you change save to the open layout. Make and rename layouts on the Trade page. ⇧1–9 opens one, ` the one before."}
                </p>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
