import type { Bar } from "@/lib/market/types";
import { tradeDay } from "@/lib/market/time";
import type { Drawing } from "./types";

// Indicators worked out on the newest bars only (22 Oct 2026: the live 1m chart was laggy). A 1m chart holds
// about 100,000 bars and Boom° and the IFVG ran over all of them on every price update, about 100 ms between them; their
// setups need a few days of bars, as TradingView's own Pine runs on the bars it has loaded (5,000 to 20,000)

/** Bars an entry model is worked out on: about 11 trading days of 1m bars, two months of 5m */
export const RECENT_BARS = 15_000;

/**
 * Where an indicator worked out on the newest `least` bars starts: the first bar of the trading day (from the 18:00
 * open) holding the bar `least` from the end, so the start moves once a day, not with every new bar, and what it shows
 * holds still in between. 0 when there are no more bars than that
 */
export function recentStart(bars: readonly Bar[], least: number = RECENT_BARS): number {
  let i = bars.length - least;
  if (i <= 0) return 0;
  const day = tradeDay(bars[i].time);
  while (i > 0 && tradeDay(bars[i - 1].time) === day) i -= 1;
  return i;
}

/** The bars from `time` on (the first at or after it) */
export function barsFromTime(bars: Bar[], time: number): Bar[] {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo ? bars.slice(lo) : bars;
}

/** Drawings placed on a window of bars, moved to the whole chart's bar indexes */
export function shiftDrawings(drawings: Drawing[], by: number): Drawing[] {
  if (!by) return drawings;
  return drawings.map((d) => (d.kind === "label" ? { ...d, x: d.x + by } : { ...d, x1: d.x1 + by, x2: d.x2 + by }));
}
