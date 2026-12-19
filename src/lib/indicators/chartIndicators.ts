"use client";

import { createPersistentStore, usePersistentStore } from "../persistentStore";
import { createInstance, getIndicator } from "./registry";
import type { LineStyles } from "./lineStyle";
import type { IndicatorInstance, Params } from "./types";

// Each chart's indicators, by its place on the Trade screen (chart 1, 2 or 3), so a chart keeps its own whatever market
// or timeframe it shows, and the folding tables folded.

export interface IndicatorSettings {
  /** Chart by chart, its indicators in the order added */
  charts: IndicatorInstance[][];
  /** The folding tables folded, by key */
  folded: string[];
}

export const indicatorStore = createPersistentStore<IndicatorSettings>("sinktrades.indicators.v1", { charts: [], folded: [] });

export function useIndicatorSettings(): IndicatorSettings {
  return usePersistentStore(indicatorStore);
}

/** A chart's indicators, leaving out any this version no longer has */
export function indicatorsOf(settings: IndicatorSettings, slot: number): IndicatorInstance[] {
  return (settings.charts[slot] ?? []).filter((i) => getIndicator(i.definitionId));
}

function withChart(charts: readonly IndicatorInstance[][], slot: number, list: IndicatorInstance[]): IndicatorInstance[][] {
  const next = charts.slice();
  while (next.length <= slot) next.push([]);
  next[slot] = list;
  return next;
}

/** An indicator added to a chart with its defaults */
export function addIndicator(charts: readonly IndicatorInstance[][], slot: number, definitionId: string): IndicatorInstance[][] {
  const def = getIndicator(definitionId);
  if (!def) return charts.slice();
  return withChart(charts, slot, [...(charts[slot] ?? []), createInstance(def)]);
}

export function removeIndicator(charts: readonly IndicatorInstance[][], slot: number, instanceId: string): IndicatorInstance[][] {
  return withChart(
    charts,
    slot,
    (charts[slot] ?? []).filter((i) => i.instanceId !== instanceId),
  );
}

/** One indicator changed: shown or hidden, its opacity, or some of its settings */
export function changeIndicator(
  charts: readonly IndicatorInstance[][],
  slot: number,
  instanceId: string,
  patch: { visible?: boolean; opacity?: number; params?: Params; lines?: LineStyles },
): IndicatorInstance[][] {
  return withChart(
    charts,
    slot,
    (charts[slot] ?? []).map((i) => (i.instanceId === instanceId ? { ...i, ...patch, params: patch.params ? { ...i.params, ...patch.params } : i.params } : i)),
  );
}

/** Its settings put back to the indicator's defaults */
export function resetIndicator(charts: readonly IndicatorInstance[][], slot: number, instanceId: string): IndicatorInstance[][] {
  return withChart(
    charts,
    slot,
    (charts[slot] ?? []).map((i) => {
      const def = getIndicator(i.definitionId);
      if (i.instanceId !== instanceId || !def) return i;
      const { lines: _styles, ...rest } = i;
      void _styles;
      return { ...rest, params: { ...def.defaults }, opacity: 1 };
    }),
  );
}

/** A chart's indicators put on other charts in place of theirs, each a copy of its own */
export function copyIndicators(charts: readonly IndicatorInstance[][], from: number, to: readonly number[]): IndicatorInstance[][] {
  let next = charts.slice();
  for (const slot of to) {
    if (slot === from) continue;
    const copies = (charts[from] ?? []).flatMap((i) => {
      const def = getIndicator(i.definitionId);
      return def ? [copyOf(i, def)] : [];
    });
    next = withChart(next, slot, copies);
  }
  return next;
}

/** A folding table folded, or opened again */
export function toggleFolded(folded: readonly string[], key: string): string[] {
  return folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key];
}

/** A request from a chart's legend to open an indicator's settings in the Indicators menu */
type EditRequest = { slot: number; instanceId: string };
const editListeners = new Set<(request: EditRequest) => void>();

export function requestIndicatorEdit(slot: number, instanceId: string): void {
  for (const listener of editListeners) listener({ slot, instanceId });
}

export function onIndicatorEdit(listener: (request: EditRequest) => void): () => void {
  editListeners.add(listener);
  return () => editListeners.delete(listener);
}

/** A fresh copy of an indicator under an id of its own, with its settings, look and eye */
function copyOf(i: Omit<IndicatorInstance, "instanceId">, def: NonNullable<ReturnType<typeof getIndicator>>): IndicatorInstance {
  return {
    ...createInstance(def),
    params: { ...i.params },
    visible: i.visible,
    ...(i.opacity !== undefined ? { opacity: i.opacity } : {}),
    ...(i.lines ? { lines: structuredClone(i.lines) } : {}),
  };
}

/** A chart's indicators put in place of another's (an Undo) */
export function setIndicators(charts: readonly IndicatorInstance[][], slot: number, list: IndicatorInstance[]): IndicatorInstance[][] {
  return withChart(charts, slot, list);
}

// Templates: a set of indicators with their settings and look, saved by name and put on any chart in one press

export interface IndicatorTemplate {
  id: string;
  name: string;
  indicators: Omit<IndicatorInstance, "instanceId">[];
}

export interface TemplateBook {
  templates: IndicatorTemplate[];
}

export const templateStore = createPersistentStore<TemplateBook>("sinktrades.indicatorTemplates.v1", { templates: [] });

export function useTemplates(): TemplateBook {
  return usePersistentStore(templateStore);
}

export const TEMPLATE_NAME_LENGTH = 40;

/** A chart's indicators saved as a template; one of the same name is replaced */
export function saveTemplate(book: TemplateBook, name: string, list: readonly IndicatorInstance[]): TemplateBook {
  const clean = name.trim().slice(0, TEMPLATE_NAME_LENGTH);
  if (!clean || !list.length) return book;
  const indicators = list.flatMap((i) => {
    if (!getIndicator(i.definitionId)) return [];
    const { instanceId: _id, ...rest } = i;
    void _id;
    return [structuredClone(rest)];
  });
  const same = book.templates.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  const template: IndicatorTemplate = { id: same?.id ?? `tpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, indicators };
  return { templates: same ? book.templates.map((t) => (t.id === same.id ? template : t)) : [...book.templates, template] };
}

export function deleteTemplate(book: TemplateBook, id: string): TemplateBook {
  return { templates: book.templates.filter((t) => t.id !== id) };
}

/** A template put on a chart in place of its indicators, each a fresh copy; any this version no longer has left out */
export function applyTemplate(charts: readonly IndicatorInstance[][], slot: number, template: IndicatorTemplate): IndicatorInstance[][] {
  const list = template.indicators.flatMap((i) => {
    const def = getIndicator(i.definitionId);
    return def ? [{ ...copyOf(i, def), params: { ...def.defaults, ...i.params } }] : [];
  });
  return withChart(charts, slot, list);
}
