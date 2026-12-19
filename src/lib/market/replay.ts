import { marketOpen } from "./periods";
import { aggregateBars } from "./aggregate";
import { partialMinute, QUARTER, quarterBars, quartersIn } from "./subMinute";
import { barOpenUtc, bucketStart } from "./time";
import { isSecondBar, timeframeSeconds, type Bar, type Timeframe } from "./types";

// Bar replay: a chart as it stood at a moment in the past. Every bar closed
// by then shows as it closed, and the bar still forming is built from the
// 1-minute bars up to that moment, so a 1h or 4h candle grows minute by
// minute as it did live. Moments are whole minutes (unix seconds): the
// history has nothing finer, so what happened inside a minute cannot be
// replayed.

/** Index of the first bar at or after `time` (bars in time order) */
export function firstAtOrAfter(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The chart's bars as they stood at `at`: every bar closed by then, and the
 * one forming then built from `minutes` (the same market's 1-minute bars).
 * With no minutes (older than their history) the forming bar is left out.
 * A moment inside a minute (15-second steps, subMinute.ts) shows that minute
 * part-built along its guessed path, and bars under a minute (15s, 30s) are
 * built from that path.
 */
export function barsAt(bars: readonly Bar[], timeframe: Timeframe, at: number, minutes: readonly Bar[] | null): Bar[] {
  if (isSecondBar(timeframe)) {
    const quarters = minutes ? quarterBars(minutes) : bars;
    // The 15-second bars that had ended by then
    const shown = quarters.slice(0, firstAtOrAfter(quarters, at - QUARTER + 1));
    return timeframeSeconds(timeframe) === QUARTER ? shown : aggregateBars(shown, timeframe);
  }
  const inside = quartersIn(at);
  if (inside > 0) return partBuilt(bars, timeframe, at, minutes, inside);
  // The last minute shown is the one that ended at `at`
  if (timeframe === "1m") return bars.slice(0, firstAtOrAfter(bars, at - 59));
  const forming = bucketStart(at - 60, timeframe);
  const closed = firstAtOrAfter(bars, forming);
  const out = bars.slice(0, closed);
  // `at` is already in a later bar, so the one the last minute was in has closed
  if (bucketStart(at, timeframe) !== forming) {
    if (bars[closed]?.time === forming) out.push(bars[closed]);
    return out;
  }
  if (!minutes) return out;
  // A daily or weekly bar is labelled with its trade date's midnight UTC but opens at 18:00 New York the evening before
  // (13 Dec 2026: a backtest's forming daily candle opened at the 19:00 or 20:00 minute, off the chart's D.O.)
  const from = firstAtOrAfter(minutes, barOpenUtc(forming, timeframe));
  const to = firstAtOrAfter(minutes, at - 59);
  if (to <= from) return out;
  out.push(joined(minutes, from, to, forming, null));
  return out;
}

/** The bars at a moment `quarters` steps into a minute: closed ones, and the forming one to that point of the minute */
function partBuilt(bars: readonly Bar[], timeframe: Timeframe, at: number, minutes: readonly Bar[] | null, quarters: number): Bar[] {
  const minute = Math.floor(at / 60) * 60;
  const forming = bucketStart(minute, timeframe);
  const out = bars.slice(0, firstAtOrAfter(bars, forming));
  if (!minutes) return out;
  const from = timeframe === "1m" ? firstAtOrAfter(minutes, minute) : firstAtOrAfter(minutes, barOpenUtc(forming, timeframe));
  const to = firstAtOrAfter(minutes, minute);
  const now = minutes[to]?.time === minute ? partialMinute(minutes[to], quarters) : null;
  if (to <= from && !now) return out;
  out.push(joined(minutes, from, to, forming, now));
  return out;
}

/** Minutes `from` to `to` (and the minute under way) as one bar labelled `time` */
function joined(minutes: readonly Bar[], from: number, to: number, time: number, now: Bar | null): Bar {
  const parts = minutes.slice(from, to);
  if (now) parts.push(now);
  const bar: Bar = { ...parts[0], time };
  for (let i = 1; i < parts.length; i++) {
    const m = parts[i];
    if (m.high > bar.high) bar.high = m.high;
    if (m.low < bar.low) bar.low = m.low;
    bar.close = m.close;
    bar.volume += m.volume;
  }
  return bar;
}

/** A replay's bars of `timeframe` from its minutes: the minutes, the 15-second path, or minutes joined */
export function replayBars(minutes: readonly Bar[], timeframe: Timeframe): Bar[] {
  if (timeframe === "1m") return minutes as Bar[];
  if (isSecondBar(timeframe)) return timeframeSeconds(timeframe) === QUARTER ? quarterBars(minutes) : aggregateBars(quarterBars(minutes), timeframe);
  return aggregateBars(minutes as Bar[], timeframe);
}

/**
 * Older bars of the same timeframe put before a replay's own (built from its minutes): those before its first, and the
 * one they share joined, as the minutes can start inside a bar (a week, or a day before the window's 18:00)
 */
export function withOlder(older: readonly Bar[], bars: Bar[]): Bar[] {
  const first = bars[0];
  if (!older.length || !first) return bars;
  const before = older.filter((b) => b.time < first.time);
  const shared = older.find((b) => b.time === first.time);
  const joined = shared
    ? { time: first.time, open: shared.open, high: Math.max(shared.high, first.high), low: Math.min(shared.low, first.low), close: first.close, volume: shared.volume + first.volume }
    : first;
  return [...before, joined, ...bars.slice(1)];
}

/** The price at a moment, from the minutes: the close of the last minute, or the point reached inside the one under way */
export function priceAt(minutes: readonly Bar[], at: number): number | null {
  const inside = quartersIn(at);
  const minute = Math.floor(at / 60) * 60;
  if (inside > 0) {
    const i = firstAtOrAfter(minutes, minute);
    if (minutes[i]?.time === minute) return partialMinute(minutes[i], inside).close;
  }
  const i = firstAtOrAfter(minutes, minute - 59) - 1;
  return i >= 0 ? minutes[i].close : null;
}

/**
 * Whether the minute shown up to `at` traded (weekends and the 17:00-18:00 ET break did not; holidays are not known): the
 * minute ending at a whole-minute `at`, or the one under way inside a minute
 */
const minuteTraded = (at: number) => marketOpen(Math.ceil(at / 60) * 60 - 60);

/**
 * The next moment a step of `step` seconds (15, 30, or a whole number of minutes) from
 * `at` lands on, on that step's boundaries, passing over the hours the
 * market is shut so playing never sits through a weekend.
 */
export function stepAt(at: number, step: number, direction: 1 | -1): number {
  let next = direction > 0 ? (Math.floor(at / step) + 1) * step : (Math.ceil(at / step) - 1) * step;
  for (let guard = 0; guard < 20_000 && !minuteTraded(next); guard++) next += direction * step;
  return next;
}

/** A moment as the replay shows it: the whole minute it falls in, or the next one (`up`) so that minute is included */
export function replayMinute(unixSeconds: number, up = false): number {
  return (up ? Math.ceil(unixSeconds / 60) : Math.floor(unixSeconds / 60)) * 60;
}
