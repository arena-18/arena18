import { barOpenUtc, bucketStart } from "./time";
import { timeframeSeconds, type Bar, type Timeframe } from "./types";

// TradingView's Fixed Range Volume Profile (23 Oct 2026, asked for "just like the one TradingView has"): the volume traded
// at each price between two bars, its point of control and its value area. What TradingView's help page says
// (tradingview.com/support/solutions/43000707985, read 23 Oct 2026) is followed as written: the bars read are the
// timeframe one step below the chart's in 1, 5, 15, 30, 60, 240, 1D on futures charts, the chart's own where those do not
// reach; a bar closing above its open is up volume, at or below it down; "Number of rows" turns the row count into a whole
// number of ticks a row, rounded the way that gives the count nearest the one asked for. What it does not say is this
// app's reading, marked where it is done: how a bar's volume is spread over its range, how ties for the POC go, and how
// the value area grows.

/** The lower timeframes TradingView reads a profile from, shortest first */
export const PROFILE_TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1D"];

/**
 * The bars a profile on a `chart` chart reads, as TradingView does on futures: the timeframe one step below the chart's in
 * PROFILE_TIMEFRAMES (the longest shorter than it, for a chart's timeframe not in the list), or null for the chart's own.
 * A 1m chart reads its own bars: TradingView takes 1-second data there, which this app does not have
 */
export function profileTimeframe(chart: Timeframe): Timeframe | null {
  const seconds = timeframeSeconds(chart);
  let below: Timeframe | null = null;
  for (const tf of PROFILE_TIMEFRAMES) if (timeframeSeconds(tf) < seconds) below = tf;
  return below;
}

export type RowsLayout = "rows" | "ticks";

export interface ProfileInputs {
  /** "Number of rows" or "Ticks per row" */
  layout: RowsLayout;
  /** The row count, or the ticks a row */
  rowSize: number;
  /** The share of the volume the value area holds, in percent */
  valueArea: number;
}

/** A POC and value area as they stood at the close of one of the chart's bars */
export interface Developing {
  time: number;
  poc: number;
  vah: number;
  val: number;
}

export interface Profile {
  /** The range's lowest low and highest high */
  bottom: number;
  top: number;
  tick: number;
  /** Ticks a row */
  ticksPerRow: number;
  /** Each row's up and down volume, from the bottom */
  up: number[];
  down: number[];
  total: number;
  /** The row with the most volume, and its price */
  poc: number;
  pocPrice: number;
  /** The value area's rows (both included), and its top and bottom prices */
  vaLow: number;
  vaHigh: number;
  vah: number;
  val: number;
  /** The developing POC and value area, at the close of each of the chart's bars in the range */
  developing: Developing[];
}

/**
 * The ticks a row: whole ticks (TradingView's own rule). "Ticks per row" is the row size itself; "Number of rows" divides
 * the range by it and rounds up or down, whichever leaves the count of rows nearest the one asked for (more ticks a row,
 * so fewer rows, on a tie: this app's choice)
 */
export function ticksPerRow(levels: number, inputs: Pick<ProfileInputs, "layout" | "rowSize">): number {
  const size = Math.max(1, Math.round(inputs.rowSize));
  if (inputs.layout === "ticks") return size;
  const raw = levels / size;
  const rowsFor = (t: number) => Math.floor(levels / t) + 1;
  const low = Math.max(1, Math.floor(raw));
  const high = Math.max(1, Math.ceil(raw));
  return Math.abs(rowsFor(low) - size) < Math.abs(rowsFor(high) - size) ? low : high;
}

/**
 * The row with the most volume. A tie goes to the row nearest the middle of the range (this app's choice: TradingView
 * does not say), the lower of two as near
 */
export function pocOf(totals: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < totals.length; i++) if (beats(totals, i, best)) best = i;
  return best;
}

/** Whether row `i` is the POC over row `best`: more volume, or as much and nearer the middle (the lower if as near) */
function beats(totals: readonly number[], i: number, best: number): boolean {
  if (totals[i] !== totals[best]) return totals[i] > totals[best];
  const middle = (totals.length - 1) / 2;
  const [mine, theirs] = [Math.abs(i - middle), Math.abs(best - middle)];
  return mine < theirs || (mine === theirs && i < best);
}

/**
 * The value area: from the POC, the row above or the row below added, whichever traded more (the one above on a tie),
 * until it holds `share` of the volume. TradingView does not say how its value area grows; this is the usual reading
 */
export function valueAreaOf(totals: readonly number[], poc: number, share: number, sum = totals.reduce((a, b) => a + b, 0)): [number, number] {
  const target = sum * Math.min(1, Math.max(0, share));
  let [low, high] = [poc, poc];
  let held = totals[poc] ?? 0;
  while (held < target && (low > 0 || high < totals.length - 1)) {
    const above = high < totals.length - 1 ? totals[high + 1] : -1;
    const below = low > 0 ? totals[low - 1] : -1;
    if (above >= below) held += totals[++high];
    else held += totals[--low];
  }
  return [low, high];
}

/**
 * The first and one past the last of `bars` in the range, by the chart's bars they fall in: from the chart's bar at `from`
 * to its bar at `to`, both included (TradingView's #1 and #2), and none closing after `until` (a replay's moment)
 */
export function rangeIndexes(
  bars: readonly Bar[],
  barSeconds: number,
  chart: Timeframe,
  from: number,
  to: number,
  until: number | null = null,
): [number, number] {
  const [first, last] = [bucketStart(Math.min(from, to), chart), bucketStart(Math.max(from, to), chart)];
  // The chart's bar a bar falls in rises with time, so both ends are found by halving
  const firstAt = (test: (bar: Bar) => boolean) => {
    let [lo, hi] = [0, bars.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (test(bars[mid])) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const start = firstAt((b) => bucketStart(b.time, chart) >= first);
  let end = firstAt((b) => bucketStart(b.time, chart) > last);
  if (until !== null) end = Math.min(end, firstAt((b) => b.time + barSeconds > until));
  return [start, Math.max(start, end)];
}

/** Whether `bars` reach back to the start of the chart's bar at `from`, so a profile can be read from them */
export function reachesStart(bars: readonly Bar[], chart: Timeframe, from: number): boolean {
  return bars.length > 0 && bars[0].time <= barOpenUtc(bucketStart(from, chart), chart);
}

/**
 * The profile of `bars[start..end)`. Each bar's volume is spread evenly over the ticks from its low to its high (this
 * app's reading: TradingView does not say how it spreads a bar), up when it closed above its open, down otherwise.
 * `develop` gives the chart's bar each one falls in, for the developing POC (and value area, with `va`), left out
 * without it. Null with no volume to show
 */
export function buildProfile(
  bars: readonly Bar[],
  start: number,
  end: number,
  tick: number,
  inputs: ProfileInputs,
  develop?: { stepOf: (time: number) => number; va: boolean },
): Profile | null {
  if (end <= start || !(tick > 0)) return null;
  let [bottom, top] = [Infinity, -Infinity];
  for (let i = start; i < end; i++) {
    if (bars[i].low < bottom) bottom = bars[i].low;
    if (bars[i].high > top) top = bars[i].high;
  }
  if (!Number.isFinite(bottom) || !Number.isFinite(top)) return null;
  const levels = Math.max(0, Math.round((top - bottom) / tick));
  const per = ticksPerRow(levels, inputs);
  const count = Math.floor(levels / per) + 1;
  const up = new Array<number>(count).fill(0);
  const down = new Array<number>(count).fill(0);
  const totals = new Array<number>(count).fill(0);
  const share = inputs.valueArea / 100;
  const priceOf = (level: number) => bottom + Math.min(levels, level) * tick;
  const pocPrice = (row: number) => (priceOf(row * per) + priceOf(row * per + per - 1)) / 2;
  const developing: Developing[] = [];
  // The POC as the bars come in: only the rows a bar touched can overtake it, so it is kept bar by bar rather than
  // looked for again at each of the chart's bars (a week of 1m bars developing took 20 ms that way, 23 Oct 2026)
  let poc = 0;
  let total = 0;
  for (let i = start; i < end; i++) {
    const bar = bars[i];
    if (bar.volume > 0) {
      const from = Math.min(levels, Math.max(0, Math.round((bar.low - bottom) / tick)));
      const to = Math.min(levels, Math.max(from, Math.round((bar.high - bottom) / tick)));
      const each = bar.volume / (to - from + 1);
      const into = bar.close > bar.open ? up : down;
      for (let row = Math.floor(from / per); row <= Math.floor(to / per); row++) {
        const touched = Math.min(to, row * per + per - 1) - Math.max(from, row * per) + 1;
        into[row] += each * touched;
        totals[row] += each * touched;
        if (row !== poc && beats(totals, row, poc)) poc = row;
      }
      total += bar.volume;
    }
    // The developing POC and value area at the close of each of the chart's bars
    if (develop && total > 0 && (i === end - 1 || develop.stepOf(bars[i + 1].time) !== develop.stepOf(bar.time))) {
      const [low, high] = develop.va ? valueAreaOf(totals, poc, share, total) : [poc, poc];
      developing.push({ time: develop.stepOf(bar.time), poc: pocPrice(poc), vah: priceOf(high * per + per - 1), val: priceOf(low * per) });
    }
  }
  if (total <= 0) return null;
  const [vaLow, vaHigh] = valueAreaOf(totals, poc, share, total);
  return {
    bottom,
    top,
    tick,
    ticksPerRow: per,
    up,
    down,
    total,
    poc,
    pocPrice: pocPrice(poc),
    vaLow,
    vaHigh,
    vah: priceOf(vaHigh * per + per - 1),
    val: priceOf(vaLow * per),
    developing,
  };
}

/** A row's price band: its first tick to its last, each half a tick wider so rows meet */
export function rowBand(profile: Pick<Profile, "bottom" | "top" | "tick" | "ticksPerRow">, row: number): { low: number; high: number } {
  const { bottom, top, tick, ticksPerRow: per } = profile;
  const first = bottom + row * per * tick;
  const last = Math.min(top, bottom + (row * per + per - 1) * tick);
  return { low: first - tick / 2, high: last + tick / 2 };
}

/** Volume as TradingView writes it: 950, 12.4K, 3.21M */
export function formatVolume(volume: number): string {
  const v = Math.abs(volume);
  const sign = volume < 0 ? "−" : "";
  if (v >= 1e9) return `${sign}${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${sign}${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${sign}${(v / 1e3).toFixed(v >= 1e5 ? 0 : v >= 1e4 ? 1 : 2)}K`;
  return `${sign}${Math.round(v)}`;
}
