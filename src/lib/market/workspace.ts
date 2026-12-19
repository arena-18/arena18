import { groupContaining, PRESET_GROUPS } from "./marketGroup";
import { inSize, sizeOf, type ContractSize, type Setup } from "./setups";
import type { Timeframe } from "./types";

// The Trade screen's charts: one to three side by side, in rows, or one large and two stacked. Each shows a market on a
// timeframe; one is worked on (traded, drawn on, its keys). Charts can share their timeframe (each a different market,
// as for SMTs) or their market (one market on several timeframes), and follow each other's crosshair and view.

export type Layout = "1" | "2" | "3" | "2r" | "3r" | "1+2";
export type Link = "none" | "timeframe" | "market";

export interface Pane {
  symbol: string;
  timeframe: Timeframe;
}

export const LAYOUTS: { key: Layout; name: string }[] = [
  { key: "1", name: "One chart" },
  { key: "2", name: "Two side by side" },
  { key: "3", name: "Three side by side" },
  { key: "2r", name: "Two in rows" },
  { key: "3r", name: "Three in rows" },
  { key: "1+2", name: "One large, two stacked" },
];

export const LINKS: { key: Link; name: string; hint: string }[] = [
  { key: "none", name: "Apart", hint: "Each chart its own market and timeframe" },
  { key: "timeframe", name: "Timeframe", hint: "Every chart on one timeframe, each its own market" },
  { key: "market", name: "Market", hint: "Every chart on one market, each its own timeframe" },
];

/** How many charts a layout shows */
export function countOf(layout: Layout): number {
  return layout === "1" ? 1 : layout === "2" || layout === "2r" ? 2 : 3;
}

/** Rows rather than columns, kept when a setup of another size is picked */
export const isRows = (layout: Layout): boolean => layout === "2r" || layout === "3r";

/** The layout for `count` charts, in rows if the one before was */
export function layoutFor(count: number, was: Layout): Layout {
  if (count <= 1) return "1";
  if (count === 2) return isRows(was) ? "2r" : "2";
  return isRows(was) ? "3r" : was === "1+2" ? "1+2" : "3";
}

/**
 * How a setup's markets sit when it is pressed: as the trader last arranged that setup, else a triad as one large and
 * two stacked (4 Dec 2026, for a 14" screen: three side by side left each chart a third of the width, while the market
 * worked on wants the most room) and a pair as the charts sat
 */
export function setupLayout(count: number, was: Layout, kept?: Layout): Layout {
  if (kept && countOf(kept) === count) return kept;
  return count === 3 ? "1+2" : layoutFor(count, was);
}

/** Longer timeframes, in order, for a chart of the same market added beside another */
const LADDER: Timeframe[] = ["1m", "3m", "5m", "15m", "1h", "4h", "1D"];

/**
 * The charts a layout shows: those kept, then as many more as it needs. A chart added is the next market of the first
 * chart's group not already shown, on its timeframe; with none left, the first chart's market on the next timeframe up.
 */
export function panesFor(kept: readonly Pane[], count: number): Pane[] {
  const out = kept.slice(0, count);
  const first = out[0] ?? { symbol: "MNQ", timeframe: "5m" };
  if (!out.length) out.push(first);
  while (out.length < count) {
    const group = groupContaining(PRESET_GROUPS, first.symbol, null);
    const next = group?.symbols.find((s) => !out.some((p) => p.symbol === s));
    if (next) {
      out.push({ symbol: next, timeframe: first.timeframe });
      continue;
    }
    const used = out.filter((p) => p.symbol === first.symbol).map((p) => p.timeframe);
    const higher = LADDER.slice(Math.max(0, LADDER.indexOf(first.timeframe))).find((tf) => !used.includes(tf));
    out.push({ symbol: first.symbol, timeframe: higher ?? first.timeframe });
  }
  return out;
}

/**
 * One chart changed. With the timeframe linked, a new timeframe goes to every chart; with the market linked, a new
 * market does.
 */
export function changePane(panes: readonly Pane[], index: number, patch: Partial<Pane>, link: Link): Pane[] {
  return panes.map((p, i) => {
    if (i === index) return { ...p, ...patch };
    let next = p;
    if (link === "timeframe" && patch.timeframe) next = { ...next, timeframe: patch.timeframe };
    if (link === "market" && patch.symbol) next = { ...next, symbol: patch.symbol };
    return next;
  });
}

/** A link switched on brings every chart at once onto the timeframe (or market) of the chart worked on */
export function linkPanes(panes: readonly Pane[], active: number, link: Link): Pane[] {
  const from = panes[active];
  if (!from) return [...panes];
  if (link === "timeframe") return panes.map((p) => ({ ...p, timeframe: from.timeframe }));
  if (link === "market") return panes.map((p) => ({ ...p, symbol: from.symbol }));
  return [...panes];
}

/** A setup's markets side by side on the timeframe of the chart worked on, in the size on screen (micros unless minis are) */
export function setupPanes(setup: Setup, panes: readonly Pane[], active: number): { panes: Pane[]; size: ContractSize } {
  const size = sizeOf(panes.map((p) => p.symbol)) ?? "micro";
  const timeframe = panes[active]?.timeframe ?? "5m";
  return { panes: setup[size].map((symbol) => ({ symbol, timeframe })), size };
}

/** Every chart's market in the other size: MES as ES and back */
export function resizePanes(panes: readonly Pane[], size: ContractSize): Pane[] {
  return panes.map((p) => ({ ...p, symbol: inSize(p.symbol, size) }));
}

/** Two markets whose prices are the same (one market, or its micro and full contract), so a crosshair's price carries across */
export function sharesPrice(a: string, b: string): boolean {
  return inSize(a, "mini") === inSize(b, "mini");
}
