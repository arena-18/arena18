"use client";

import { useSyncExternalStore } from "react";
import { describeSymbol } from "@/lib/market/symbols";
import { createPersistentStore } from "@/lib/persistentStore";
import { DEFAULT_BOX, DEFAULT_GAP, DEFAULT_STYLES, DEFAULT_TEXT, type BoxLook, type Drawing, type DrawingKind, type GapLook, type Style, type TextLook } from "./model";

// Where drawings are kept: by market, saved like every other setting (serverStore.ts), with undo and redo for as long as
// the page is open. A market's full and micro contracts share one list (MES and ES trade at one price). A backtest
// keeps its own drawings per run, so marking up a day in 2023 never puts lines on today's chart.

export type Magnet = "near" | "strong" | "off";

interface Saved {
  /** Drawings by `drawingsKey` */
  markets: Record<string, Drawing[]>;
  /** The look each kind was last given, which the next of that kind starts with */
  styles: Partial<Record<DrawingKind, Style>>;
  magnet: Magnet;
  /** A tool stays picked after a drawing until Esc or the cursor */
  keepTool: boolean;
  /** Every drawing hidden at once, each keeping its own hidden mark */
  allHidden: boolean;
  /** The look the next box, gap and text start with (absent in data saved before them) */
  looks?: { box?: BoxLook; gap?: GapLook; text?: TextLook };
}

const saved = createPersistentStore<Saved>("sinktrades.drawings.v1", { markets: {}, styles: {}, magnet: "near", keepTool: false, allHidden: false });

/** The list a market's drawings are kept under: live, or one backtest run's */
export function drawingsKey(symbol: string, scope: string): string {
  return `${scope}:${describeSymbol(symbol).sim.key}`;
}

const HISTORY = 100;
const past = new Map<string, Drawing[][]>();
const future = new Map<string, Drawing[][]>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
saved.subscribe(tell);

const EMPTY: Drawing[] = [];

export function drawingsOf(key: string): Drawing[] {
  return saved.get().markets[key] ?? EMPTY;
}

/** A market's drawings changed: one step of undo. A drag is shown by the chart as it moves and saved once let go */
export function setDrawings(key: string, next: Drawing[]): void {
  const before = drawingsOf(key);
  if (next === before) return;
  pushPast(key, before);
  saved.set((s) => ({ ...s, markets: { ...s.markets, [key]: next } }));
}

function pushPast(key: string, list: Drawing[]): void {
  const stack = past.get(key) ?? [];
  stack.push(list);
  if (stack.length > HISTORY) stack.shift();
  past.set(key, stack);
  future.delete(key);
}

export function undo(key: string): boolean {
  const stack = past.get(key);
  const previous = stack?.pop();
  if (!previous) return false;
  const redo = future.get(key) ?? [];
  redo.push(drawingsOf(key));
  future.set(key, redo);
  saved.set((s) => ({ ...s, markets: { ...s.markets, [key]: previous } }));
  return true;
}

export function redo(key: string): boolean {
  const stack = future.get(key);
  const next = stack?.pop();
  if (!next) return false;
  const back = past.get(key) ?? [];
  back.push(drawingsOf(key));
  past.set(key, back);
  saved.set((s) => ({ ...s, markets: { ...s.markets, [key]: next } }));
  return true;
}

export function canUndo(key: string): boolean {
  return (past.get(key)?.length ?? 0) > 0;
}

export function canRedo(key: string): boolean {
  return (future.get(key)?.length ?? 0) > 0;
}

export function styleFor(kind: DrawingKind): Style {
  return saved.get().styles[kind] ?? DEFAULT_STYLES[kind];
}

/** The look a drawing was just given becomes its kind's next start, as TradingView remembers a tool's style */
export function rememberStyle(kind: DrawingKind, style: Style): void {
  saved.set((s) => ({ ...s, styles: { ...s.styles, [kind]: style } }));
}

/** The look the next box, gap or text starts with: the last one given to that kind */
export function boxLook(): BoxLook {
  return { ...DEFAULT_BOX, ...saved.get().looks?.box };
}
export function gapLook(): GapLook {
  return { ...DEFAULT_GAP, ...saved.get().looks?.gap };
}
export function textLook(): TextLook {
  return { ...DEFAULT_TEXT, ...saved.get().looks?.text };
}

export function rememberBoxLook(look: BoxLook): void {
  saved.set((s) => ({ ...s, looks: { ...s.looks, box: look } }));
}
export function rememberGapLook(look: Partial<GapLook>): void {
  saved.set((s) => ({ ...s, looks: { ...s.looks, gap: { ...DEFAULT_GAP, ...s.looks?.gap, ...look } } }));
}
export function rememberTextLook(look: TextLook): void {
  saved.set((s) => ({ ...s, looks: { ...s.looks, text: look } }));
}

export function drawingPrefs(): Pick<Saved, "magnet" | "keepTool" | "allHidden"> {
  const s = saved.get();
  return { magnet: s.magnet, keepTool: s.keepTool, allHidden: s.allHidden };
}

export function setDrawingPrefs(change: Partial<Pick<Saved, "magnet" | "keepTool" | "allHidden">>): void {
  saved.set((s) => ({ ...s, ...change }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDrawings(key: string): Drawing[] {
  return useSyncExternalStore(
    subscribe,
    () => drawingsOf(key),
    () => EMPTY,
  );
}

/** The magnet, kept-tool and all-hidden settings, as one value that changes only when one of them does */
let prefsCache: { key: string; value: ReturnType<typeof drawingPrefs> } | null = null;
function prefsNow(): ReturnType<typeof drawingPrefs> {
  const value = drawingPrefs();
  const key = `${value.magnet}|${value.keepTool}|${value.allHidden}`;
  if (prefsCache?.key !== key) prefsCache = { key, value };
  return prefsCache.value;
}
const DEFAULT_PREFS = { magnet: "near" as Magnet, keepTool: false, allHidden: false };

export function useDrawingPrefs(): ReturnType<typeof drawingPrefs> {
  return useSyncExternalStore(subscribe, prefsNow, () => DEFAULT_PREFS);
}

/** Whether undo or redo has anything, read when the history changes */
export function useHistory(key: string): { undo: boolean; redo: boolean } {
  const read = () => `${canUndo(key)}|${canRedo(key)}`;
  const value = useSyncExternalStore(subscribe, read, () => "false|false");
  const [u, r] = value.split("|");
  return { undo: u === "true", redo: r === "true" };
}
