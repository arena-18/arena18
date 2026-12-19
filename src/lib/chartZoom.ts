import { createPersistentStore } from "./persistentStore";
import type { Timeframe } from "./market/types";

// Each timeframe's own zoom (17 Dec 2026: one candle count was carried to every timeframe, so a zoom that suited 1m
// had to be put right on 1h and again on the way back). What the trader's hand sets on a timeframe is that timeframe's
// from then on, on every chart of the Trade and Backtest pages; one never zoomed takes the chart's own framing
// (components/chart/framing.ts).

/** A chart's zoom on a timeframe */
export interface Zoom {
  /** Pixels a candle, so a wider chart shows more of them at the same width; the chart's own framing when absent */
  px?: number;
  /** How much of the height the candles in view fill, 0-1, set by dragging the price scale; the plain fit when absent */
  fill?: number;
}

export interface ChartZoom {
  /** The candles' width is every chart's on that timeframe; a price stretch is the chart's it was made on, by its place */
  byTimeframe: Partial<Record<Timeframe, { px?: number; fills?: Record<string, number> }>>;
}

export const chartZoom = createPersistentStore<ChartZoom>("sinktrades.chartzoom.v1", { byTimeframe: {} });

const LEAST_PX = 1.5;
const MOST_PX = 40;
/** Candles squeezed under this share of the height are unreadable, and at this share or more it is the plain fit */
const LEAST_FILL = 0.12;
const PLAIN_FILL = 0.97;

const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));

/** The zoom kept for a chart (its place on the page) on a timeframe, anything unreadable left out */
export function zoomOf(state: ChartZoom, timeframe: Timeframe, slot: number): Zoom {
  const kept = state.byTimeframe?.[timeframe];
  const fill = kept?.fills?.[slot];
  return {
    ...(Number.isFinite(kept?.px) ? { px: clamp(kept!.px!, LEAST_PX, MOST_PX) } : {}),
    ...(Number.isFinite(fill) && fill! < PLAIN_FILL ? { fill: Math.max(LEAST_FILL, fill!) } : {}),
  };
}

/** The state with a chart's zoom on a timeframe changed: a number sets that part, null puts it back to the chart's own */
export function withZoom(state: ChartZoom, timeframe: Timeframe, slot: number, change: { px?: number | null; fill?: number | null }): ChartZoom {
  const kept = state.byTimeframe[timeframe] ?? {};
  let px = kept.px;
  const fills = { ...kept.fills };
  if (change.px !== undefined) px = change.px === null ? undefined : Number(clamp(change.px, LEAST_PX, MOST_PX).toFixed(2));
  if (change.fill !== undefined) {
    if (change.fill === null || change.fill >= PLAIN_FILL) delete fills[slot];
    else fills[slot] = Number(Math.max(LEAST_FILL, change.fill).toFixed(3));
  }
  const byTimeframe = { ...state.byTimeframe };
  const some = Object.keys(fills).length > 0;
  if (px === undefined && !some) delete byTimeframe[timeframe];
  else byTimeframe[timeframe] = { ...(px === undefined ? {} : { px }), ...(some ? { fills } : {}) };
  return { ...state, byTimeframe };
}
