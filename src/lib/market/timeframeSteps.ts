import { sortTimeframes, timeframeSeconds, type Timeframe } from "./types";

// Stepping through the trader's favourite timeframes (the starred ones in the
// toolbar) with Q and W, or a swipe on a phone (2 Oct 2026).

/**
 * The favourite one step shorter (-1) or longer (1) than `current`; from a
 * timeframe that is not a favourite, the nearest favourite that way. Null at
 * either end.
 */
export function stepTimeframe(favourites: readonly Timeframe[], current: Timeframe, direction: 1 | -1): Timeframe | null {
  const list = sortTimeframes([...new Set(favourites)]);
  const seconds = timeframeSeconds(current);
  if (direction > 0) return list.find((t) => timeframeSeconds(t) > seconds) ?? null;
  return [...list].reverse().find((t) => timeframeSeconds(t) < seconds) ?? null;
}
