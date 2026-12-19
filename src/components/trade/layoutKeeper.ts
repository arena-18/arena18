"use client";

import { HTF_DEFAULT } from "@/lib/htf/panels";
import { indicatorStore } from "@/lib/indicators/chartIndicators";
import { addLayout, blankSnapshot, deleteLayout, keepInto, openLayout, renameLayout, snapshotOf, type LayoutBook, type LayoutSnapshot, type SavedLayout } from "@/lib/market/layouts";
import { chartLook } from "@/lib/chartLook";
import { foldedWith, freeName, takeLook, type SharedLayout } from "@/lib/market/shareLayout";
import { createPersistentStore } from "@/lib/persistentStore";
import { tradeSettings } from "./TradeScreen";

// Keeps the open layout in step with the Trade screen: a change to the charts, what they share, the higher-timeframe
// candles or any chart's indicators is saved into it a moment later. Opening another puts it on screen as it was left.

export const layoutStore = createPersistentStore<LayoutBook>("sinktrades.layouts.v1", { layouts: [], open: null });

/** A change is kept this long after the last one, so a burst of them saves once */
const KEEP_AFTER_MS = 400;

/** The Trade screen as it stands, as a layout */
function onScreen(): LayoutSnapshot {
  const s = tradeSettings.get();
  const panes = s.panes?.length ? s.panes : [{ symbol: s.symbol, timeframe: s.timeframe }];
  return {
    panes,
    layout: s.layout ?? "1",
    active: Math.min(s.active ?? 0, panes.length - 1),
    link: s.link ?? "none",
    sync: s.sync !== false,
    htf: s.htf ?? { on: true, tfs: HTF_DEFAULT },
    indicators: indicatorStore.get().charts,
  };
}

/** A layout put on screen */
function show(snap: LayoutSnapshot): void {
  const active = Math.min(snap.active, snap.panes.length - 1);
  tradeSettings.set((s) => ({
    ...s,
    panes: snap.panes,
    layout: snap.layout,
    active,
    link: snap.link,
    sync: snap.sync,
    htf: snap.htf,
    symbol: snap.panes[active].symbol,
    timeframe: snap.panes[active].timeframe,
  }));
  indicatorStore.set((s) => ({ ...s, charts: snap.indicators }));
}

let timer: ReturnType<typeof setTimeout> | null = null;
let users = 0;
let stops: (() => void)[] = [];

/** What is on screen saved into the open layout now, rather than in a moment */
function flush(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  layoutStore.set((book) => keepInto(book, onScreen()));
}

function later(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, KEEP_AFTER_MS);
}

/** Started by the Trade screen while it is open; the first time, what is on screen becomes "Layout 1" */
export function startLayoutKeeper(): () => void {
  users += 1;
  if (users === 1) {
    if (!openLayout(layoutStore.get())) {
      const book = layoutStore.get();
      layoutStore.set(book.layouts.length ? { ...book, open: book.layouts[0].id } : addLayout(book, onScreen()));
      const open = openLayout(layoutStore.get());
      if (open && book.layouts.length) show(open);
    }
    stops = [tradeSettings.subscribe(later), indicatorStore.subscribe(later)];
  }
  return () => {
    users -= 1;
    if (users > 0) return;
    if (timer) flush();
    for (const stop of stops) stop();
    stops = [];
  };
}

/** The layout open before the one on screen, for the key that flips back to it */
let previous: string | null = null;

/**
 * Another layout on screen, the one open kept first. Gives the layout now open (the one asked for, also when it was
 * open already), for a screen other than the Trade page to take its charts from; null when there is no such layout.
 */
export function openSaved(id: string): SavedLayout | null {
  flush();
  const book = layoutStore.get();
  const layout = book.layouts.find((l) => l.id === id);
  if (!layout) return null;
  if (book.open === id) return layout;
  previous = book.open;
  layoutStore.set({ ...book, open: id });
  show(layout);
  return layout;
}

/** The nth layout (from 1) on screen, as the menu lists them */
export function openNth(n: number): SavedLayout | null {
  const layout = layoutStore.get().layouts[n - 1];
  return layout ? openSaved(layout.id) : null;
}

/** Back to the layout open before this one (10 Dec 2026, the trader: quick switching between layouts) */
export function openPrevious(): SavedLayout | null {
  const book = layoutStore.get();
  const back = previous && book.layouts.some((l) => l.id === previous) ? previous : book.layouts.find((l) => l.id !== book.open)?.id;
  return back ? openSaved(back) : null;
}

/** A new layout: blank (one chart on the market and timeframe worked on), or a copy of the one open */
export function newLayout(kind: "blank" | "copy"): void {
  flush();
  const now = onScreen();
  const pane = now.panes[now.active] ?? now.panes[0];
  const book = layoutStore.get();
  const from = openLayout(book);
  const snap = kind === "copy" ? snapshotOf(now) : blankSnapshot(pane, now.htf);
  layoutStore.set(addLayout(book, snap, kind === "copy" && from ? `${from.name} copy` : undefined));
  show(snap);
}

/** A layout as it stands now, the open one with what is on screen, to send as a code */
export function layoutToShare(id: string): SavedLayout | null {
  if (users > 0) flush();
  return layoutStore.get().layouts.find((l) => l.id === id) ?? null;
}

/** Someone's layout added beside the trader's own and opened; with `look`, their candles and colours too */
export function addShared(shared: SharedLayout, look: boolean): void {
  flush();
  const name = freeName(layoutStore.get(), shared.name);
  layoutStore.set((book) => addLayout(book, shared.snap, name));
  show(shared.snap);
  indicatorStore.set((s) => ({ ...s, folded: foldedWith(s.folded, shared) }));
  const theirs = shared.look;
  if (look && theirs) chartLook.set((l) => takeLook(l, theirs, name));
}

export function renameSaved(id: string, name: string): void {
  layoutStore.set((book) => renameLayout(book, id, name));
}

/** A layout taken away; when it was open, the one beside it goes on screen */
export function deleteSaved(id: string): void {
  flush();
  const book = layoutStore.get();
  const next = deleteLayout(book, id);
  if (next === book) return;
  layoutStore.set(next);
  const open = openLayout(next);
  if (open && book.open !== next.open) show(open);
}
