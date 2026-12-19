import type { IndicatorInstance } from "../indicators/types";
import type { Timeframe } from "./types";
import type { Layout, Link, Pane } from "./workspace";

// Named layouts of the Trade screen: the charts and how they sit, what they share, the higher-timeframe candles and
// each chart's indicators. The one open saves itself as things change, so there is never a "save" to forget; another
// opens as it was left. Drawings stay with their market, not the layout.

export interface LayoutSnapshot {
  panes: Pane[];
  layout: Layout;
  active: number;
  link: Link;
  sync: boolean;
  htf: { on: boolean; tfs: Timeframe[] };
  /** Chart by chart, by its place on the screen */
  indicators: IndicatorInstance[][];
}

export interface SavedLayout extends LayoutSnapshot {
  id: string;
  name: string;
}

export interface LayoutBook {
  layouts: SavedLayout[];
  /** The layout open, which keeps what is on screen; null before the first is made */
  open: string | null;
}

/**
 * A layout's charts as another screen takes them (12 Dec 2026: a backtest run opens the trader's saved layouts): the
 * charts its arrangement shows, the one worked on among them
 */
export function chartsOf(l: Pick<LayoutSnapshot, "panes" | "layout" | "active" | "link">): { panes: Pane[]; layout: Layout; active: number; link: Link } {
  return { panes: l.panes.map((p) => ({ ...p })), layout: l.layout, active: Math.max(0, Math.min(l.active, l.panes.length - 1)), link: l.link };
}

/** The longest name a layout keeps */
export const NAME_LENGTH = 40;

const newId = () => `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function sameSnapshot(a: LayoutSnapshot, b: LayoutSnapshot): boolean {
  return JSON.stringify(snapshotOf(a)) === JSON.stringify(snapshotOf(b));
}

/** A layout's snapshot alone, without its name and id */
export function snapshotOf(l: LayoutSnapshot): LayoutSnapshot {
  return { panes: l.panes, layout: l.layout, active: l.active, link: l.link, sync: l.sync, htf: l.htf, indicators: l.indicators };
}

/** One chart on a market and timeframe with nothing on it but the higher-timeframe candles */
export function blankSnapshot(pane: Pane, htf: LayoutSnapshot["htf"]): LayoutSnapshot {
  return { panes: [pane], layout: "1", active: 0, link: "none", sync: true, htf, indicators: [] };
}

export function openLayout(book: LayoutBook): SavedLayout | null {
  return book.layouts.find((l) => l.id === book.open) ?? null;
}

/** "Layout 3": the first number not taken */
export function nextName(book: LayoutBook, base = "Layout"): string {
  const taken = new Set(book.layouts.map((l) => l.name));
  for (let n = book.layouts.length + 1; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

function cleanName(name: string, fallback: string): string {
  const trimmed = name.trim().slice(0, NAME_LENGTH);
  return trimmed || fallback;
}

/** What is on screen kept in the open layout; the book as it was when nothing changed or none is open */
export function keepInto(book: LayoutBook, snap: LayoutSnapshot): LayoutBook {
  const open = openLayout(book);
  if (!open || sameSnapshot(open, snap)) return book;
  return { ...book, layouts: book.layouts.map((l) => (l.id === open.id ? { ...l, ...snapshotOf(snap) } : l)) };
}

/** A new layout from a snapshot, opened */
export function addLayout(book: LayoutBook, snap: LayoutSnapshot, name?: string): LayoutBook {
  const layout: SavedLayout = { id: newId(), name: cleanName(name ?? "", nextName(book)), ...snapshotOf(snap) };
  return { layouts: [...book.layouts, layout], open: layout.id };
}

export function renameLayout(book: LayoutBook, id: string, name: string): LayoutBook {
  return { ...book, layouts: book.layouts.map((l) => (l.id === id ? { ...l, name: cleanName(name, l.name) } : l)) };
}

/** A layout taken away (never the last); taking the open one opens the one beside it */
export function deleteLayout(book: LayoutBook, id: string): LayoutBook {
  if (book.layouts.length <= 1) return book;
  const at = book.layouts.findIndex((l) => l.id === id);
  if (at < 0) return book;
  const layouts = book.layouts.filter((l) => l.id !== id);
  const open = book.open === id ? layouts[Math.min(at, layouts.length - 1)].id : book.open;
  return { layouts, open };
}

/** Layouts in a new order: `id` moved to `to` */
export function moveLayout(book: LayoutBook, id: string, to: number): LayoutBook {
  const from = book.layouts.findIndex((l) => l.id === id);
  if (from < 0) return book;
  const layouts = book.layouts.slice();
  const [item] = layouts.splice(from, 1);
  layouts.splice(Math.max(0, Math.min(to, layouts.length)), 0, item);
  return { ...book, layouts };
}
