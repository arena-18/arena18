import type { PlotLine } from "./types";

// The trader's own look for an indicator's plotted lines (the settings' Style section): each line's colour, thickness,
// dashes, or the line hidden, kept on the indicator by the line's id. A line with nothing set looks as the indicator
// draws it.

export type LineWidth = 1 | 2 | 3 | 4;

export interface LineStyle {
  color?: string;
  width?: LineWidth;
  dashed?: boolean;
  hidden?: boolean;
}

export type LineStyles = Record<string, LineStyle>;

/** A plotted line as the Style section lists it, before the trader's changes */
export interface PlottedLine {
  id: string;
  title: string;
  color: string;
  width: LineWidth;
  dashed: boolean;
  histogram: boolean;
}

export function plottedOf(line: PlotLine): PlottedLine {
  return { id: line.id, title: line.title, color: line.color, width: line.width ?? 2, dashed: !!line.dashed, histogram: line.style === "histogram" };
}

/** The lines as the trader set them, hidden ones left out. A colour set on a line with a colour a bar (volume's up and
 * down columns) paints every bar in it. */
export function styledLines(lines: readonly PlotLine[], styles: LineStyles | undefined): PlotLine[] {
  if (!styles) return lines.slice();
  return lines.flatMap((line) => {
    const s = styles[line.id];
    if (!s) return [line];
    if (s.hidden) return [];
    const next: PlotLine = { ...line };
    if (s.color) {
      next.color = s.color;
      delete next.colors;
    }
    if (s.width) next.width = s.width;
    if (s.dashed !== undefined) next.dashed = s.dashed;
    return [next];
  });
}

/** One line's style changed; a style back to nothing is dropped, and so is a list left empty */
export function withLineStyle(styles: LineStyles | undefined, id: string, patch: LineStyle): LineStyles | undefined {
  const merged: LineStyle = { ...styles?.[id], ...patch };
  // Dashes set false is kept (a dashed line made solid); hidden false is just shown
  for (const k of Object.keys(merged) as (keyof LineStyle)[]) if (merged[k] === undefined || (k === "hidden" && !merged[k])) delete merged[k];
  const next: LineStyles = { ...styles };
  if (Object.keys(merged).length) next[id] = merged;
  else delete next[id];
  return Object.keys(next).length ? next : undefined;
}

// Each indicator's plotted lines as the chart last worked them out, by its instance, for the Style section to list
type Listener = () => void;
const plotted = new Map<string, PlottedLine[]>();
const listeners = new Set<Listener>();

/** Kept by the chart each time it works an indicator out; told to the Style section only when they change */
export function notePlotted(instanceId: string, lines: PlottedLine[]): void {
  const was = plotted.get(instanceId);
  if (was && JSON.stringify(was) === JSON.stringify(lines)) return;
  plotted.set(instanceId, lines);
  for (const l of listeners) l();
}

export function plottedLinesOf(instanceId: string): PlottedLine[] | undefined {
  return plotted.get(instanceId);
}

export function onPlotted(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
