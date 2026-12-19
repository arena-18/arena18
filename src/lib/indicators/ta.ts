import { bucketStart } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";

// Building blocks that mirror Pine Script's ta.* functions, so indicators
// ported from TradingView read close to the original source.

export function sma(values: number[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= length) sum -= values[i - length];
    if (i >= length - 1) out[i] = sum / length;
  }
  return out;
}

export function ema(values: number[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < length) return out;
  const alpha = 2 / (length + 1);
  let seed = 0;
  for (let i = 0; i < length; i++) seed += values[i];
  let prev = seed / length;
  out[length - 1] = prev;
  for (let i = length; i < values.length; i++) {
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

export function highest(values: number[], length: number, index: number): number {
  let max = -Infinity;
  for (let i = Math.max(0, index - length + 1); i <= index; i++) max = Math.max(max, values[i]);
  return max;
}

export function lowest(values: number[], length: number, index: number): number {
  let min = Infinity;
  for (let i = Math.max(0, index - length + 1); i <= index; i++) min = Math.min(min, values[i]);
  return min;
}

export function trueRange(bars: Bar[]): number[] {
  return bars.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const prevClose = bars[i - 1].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prevClose),
      Math.abs(bar.low - prevClose),
    );
  });
}

/** Wilder's moving average, as used by Pine's ta.atr and ta.rsi */
export function rma(values: number[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < length) return out;
  let seed = 0;
  for (let i = 0; i < length; i++) seed += values[i];
  let prev = seed / length;
  out[length - 1] = prev;
  for (let i = length; i < values.length; i++) {
    prev = (prev * (length - 1) + values[i]) / length;
    out[i] = prev;
  }
  return out;
}

export function atr(bars: Bar[], length: number): (number | null)[] {
  return rma(trueRange(bars), length);
}

export function stdev(values: number[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = length - 1; i < values.length; i++) {
    let mean = 0;
    for (let j = i - length + 1; j <= i; j++) mean += values[j];
    mean /= length;
    let variance = 0;
    for (let j = i - length + 1; j <= i; j++) variance += (values[j] - mean) ** 2;
    out[i] = Math.sqrt(variance / length);
  }
  return out;
}

export interface HigherTimeframeBar extends Bar {
  /** Index of the first and last chart bar inside this higher-timeframe bar */
  firstIndex: number;
  lastIndex: number;
}

/**
 * Builds higher-timeframe bars from the chart's own bars (Pine:
 * request.security). Only meaningful when `timeframe` is above the chart's.
 */
export function higherTimeframe(
  bars: Bar[],
  chartTimeframe: Timeframe,
  timeframe: Timeframe,
): HigherTimeframeBar[] {
  if (timeframeSeconds(timeframe) <= timeframeSeconds(chartTimeframe)) return [];
  const out: HigherTimeframeBar[] = [];
  let current: HigherTimeframeBar | null = null;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const bucket = bucketStart(bar.time, timeframe);
    if (!current || current.time !== bucket) {
      current = { ...bar, time: bucket, firstIndex: i, lastIndex: i };
      out.push(current);
      continue;
    }
    if (bar.high > current.high) current.high = bar.high;
    if (bar.low < current.low) current.low = bar.low;
    current.close = bar.close;
    current.volume += bar.volume;
    current.lastIndex = i;
  }
  return out;
}

/** Pine's ta.rsi: Wilder's averages of the gains and losses from one value to the next */
export function rsi(values: number[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= length) return out;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }
  const up = rma(gains, length);
  const down = rma(losses, length);
  for (let i = 0; i < gains.length; i++) {
    const u = up[i];
    const d = down[i];
    if (u === null || d === null) continue;
    out[i + 1] = d === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / d);
  }
  return out;
}

/** An EMA of a series that starts with gaps (Pine's ta.ema on a value that is na at first) */
export function emaOf(values: (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const first = values.findIndex((v) => v !== null);
  if (first < 0) return out;
  const tail = ema(values.slice(first) as number[], length);
  for (let i = 0; i < tail.length; i++) out[first + i] = tail[i];
  return out;
}
