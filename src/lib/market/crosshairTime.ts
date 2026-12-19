import { barOpenUtc } from "./time";
import { timeframeSeconds, type Bar, type Timeframe } from "./types";

// Synced crosshairs across charts of different markets and timeframes. The
// chart the trader points at says which moment is under the pointer (not
// just which of its bars), and every other chart shows its own bar in effect
// at that moment. So a 5m chart moves a 1m chart minute by minute rather than
// in 5-minute jumps, and a quiet market with no trade in some minute keeps
// showing its last bar instead of flickering off.

/**
 * The real moment (unix seconds) under a logical position on a chart: bar
 * `round(logical)`, and how far across it the pointer is. Right of the last
 * bar, it runs on at the bar's length. Null left of the first bar.
 */
export function momentAt(bars: Bar[], logical: number, timeframe: Timeframe): number | null {
  if (bars.length === 0 || !Number.isFinite(logical)) return null;
  const i = Math.round(logical);
  if (i < 0) return null;
  const size = timeframeSeconds(timeframe);
  const last = bars.length - 1;
  const across = Math.min(0.999, Math.max(0, logical - i + 0.5));
  // Past the last bar, whole bars run on from it
  const beyond = Math.max(0, i - last);
  return barOpenUtc(bars[Math.min(i, last)].time, timeframe) + (beyond + across) * size;
}

/**
 * The bar in effect at a moment: the last one to open at or before it.
 * -1 before the first bar, or after the last bar has ended and the moment is
 * still ahead of `now` (the future, right of the chart).
 */
export function barAtMoment(bars: Bar[], moment: number, timeframe: Timeframe, now: number): number {
  if (bars.length === 0 || !Number.isFinite(moment)) return -1;
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (barOpenUtc(bars[mid].time, timeframe) <= moment) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found === bars.length - 1) {
    const ends = barOpenUtc(bars[found].time, timeframe) + timeframeSeconds(timeframe);
    if (moment >= ends && moment > now) return -1;
  }
  return found;
}

