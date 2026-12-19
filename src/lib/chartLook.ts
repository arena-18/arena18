import { createPersistentStore } from "./persistentStore";
import { DEFAULT_STYLE, styleOf, type ChartStyle } from "./chartStyle";

// How every chart looks beyond the theme (4 Dec 2026): the grid behind the candles, both lines, one way or none.
// Shared by every chart of the Trade and Backtest pages. And since the same day the rest of the chart's style.

export type GridMode = "both" | "horz" | "vert" | "none";

export const GRID_MODES: { key: GridMode; name: string }[] = [
  { key: "both", name: "Both" },
  { key: "horz", name: "Horizontal" },
  { key: "vert", name: "Vertical" },
  { key: "none", name: "None" },
];

/** A style the trader saved under a name, to put back with one click */
export interface SavedStyle {
  id: string;
  name: string;
  style: ChartStyle;
  /** The grid it was saved with; left as it is when absent (looks saved before 16 Dec 2026) */
  grid?: GridMode;
}

/** Where the US red news lines are drawn down the chart */
export type NewsLines = "under15" | "all" | "off";

/** The US red news on the charts (5 Dec 2026): its lines, the legend's chip, the callouts before it and their sound */
export interface NewsPrefs {
  lines: NewsLines;
  chip: boolean;
  callout: boolean;
  sound: boolean;
}

export const DEFAULT_NEWS: NewsPrefs = { lines: "under15", chip: true, callout: true, sound: true };

export const newsPrefsOf = (look: ChartLook): NewsPrefs => ({ ...DEFAULT_NEWS, ...look.news });

/** Whether the news lines show on a timeframe of so many seconds */
export const newsLinesOn = (lines: NewsLines, seconds: number): boolean => lines === "all" || (lines === "under15" && seconds < 15 * 60);

export interface ChartLook {
  grid: GridMode;
  /** The chart style (chartStyle.ts); absent, the default */
  style?: ChartStyle;
  saved?: SavedStyle[];
  /** The news's prefs; absent, the defaults */
  news?: Partial<NewsPrefs>;
}

export const chartLook = createPersistentStore<ChartLook>("sinktrades.chartlook.v1", { grid: "both" });

/** The style in use, read whole */
export const lookStyle = (look: ChartLook): ChartStyle => (look.style ? styleOf(look.style) : DEFAULT_STYLE);

/** Changes the style in use */
export function setStyle(change: (style: ChartStyle) => ChartStyle): void {
  chartLook.set((look) => ({ ...look, style: styleOf(change(lookStyle(look))) }));
}

/** Which of the grid's lines show; anything unknown reads as both */
export function gridLines(mode: GridMode | undefined): { vert: boolean; horz: boolean } {
  return { vert: mode !== "horz" && mode !== "none", horz: mode !== "vert" && mode !== "none" };
}
