import type { Drawing } from "../drawings/model";
import { drawingName } from "../drawings/model";
import type { AlertTarget } from "./alerts";

// The lines an alert can be set on, and their geometry as an alert keeps it

/** Whether a drawing can carry an alert: a horizontal line or ray, a trend line, an arrow */
export function alertable(drawing: Drawing): boolean {
  return drawing.kind === "hline" || drawing.kind === "trend" || drawing.kind === "arrow";
}

/** The line as an alert watches it, or null for a drawing that carries none */
export function lineTarget(drawing: Drawing, drawingsKey: string): AlertTarget | null {
  const base = { kind: "line" as const, drawingId: drawing.id, drawingsKey, name: drawingName(drawing) };
  if (drawing.kind === "hline") {
    const point = { time: drawing.from?.time ?? 0, price: drawing.price };
    return { ...base, a: point, b: point, extend: drawing.from ? "right" : "both" };
  }
  if (drawing.kind === "trend") return { ...base, a: pt(drawing.a), b: pt(drawing.b), extend: drawing.extend };
  if (drawing.kind === "arrow") return { ...base, a: pt(drawing.a), b: pt(drawing.b), extend: "none" };
  return null;
}

const pt = (p: { time: number; price: number }) => ({ time: p.time, price: p.price });

/** Whether the line's geometry as kept differs from the drawing as it is now */
export function lineMoved(target: AlertTarget, drawing: Drawing): boolean {
  if (target.kind !== "line") return false;
  const now = lineTarget(drawing, target.drawingsKey);
  return !now || JSON.stringify({ ...now, name: target.name }) !== JSON.stringify(target);
}
