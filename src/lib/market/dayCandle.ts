import type { Bar } from "./types";

/**
 * The trading day's candle as the daily candle strip profiles it (12 Nov 2026, from a "Candle Profiling"
 * slide: the day's candle beside the intraday candles with its open, high, low and close dotted across): its OHLC from
 * the day's bars, which extreme came first and when. A day that made its high first is "OHLC" (open, high, low, close),
 * its low first "OLHC". On equal times (one bar made both) the bar's own direction decides: an up bar made its low first.
 */
export interface DayCandleRead {
  open: number;
  high: number;
  low: number;
  close: number;
  /** When the high and the low were first made (the bar's open time) */
  highAt: number;
  lowAt: number;
  profile: "OHLC" | "OLHC";
}

export function readDayCandle(bars: readonly Bar[]): DayCandleRead | null {
  if (!bars.length) return null;
  let high = -Infinity;
  let low = Infinity;
  let hi = 0;
  let lo = 0;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].high > high) {
      high = bars[i].high;
      hi = i;
    }
    if (bars[i].low < low) {
      low = bars[i].low;
      lo = i;
    }
  }
  const highFirst = hi < lo || (hi === lo && bars[hi].close < bars[hi].open);
  return {
    open: bars[0].open,
    high,
    low,
    close: bars[bars.length - 1].close,
    highAt: bars[hi].time,
    lowAt: bars[lo].time,
    profile: highFirst ? "OHLC" : "OLHC",
  };
}

/** One of the day's candles of a longer timeframe, built from the chart's bars (the daily candle on a key's 4H) */
export interface PartCandle {
  /** When it opens and is due to close (UTC seconds) */
  start: number;
  end: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Not closed by the last bar given */
  forming: boolean;
}

/**
 * The day's bars (oldest first, each `seconds` long) as candles of `periodSeconds` counted from the 18:00 open, as
 * periods.ts counts them (the last of a session short): null when the bars do not fit them whole
 */
export function partCandles(
  bars: readonly Bar[],
  seconds: number,
  periodSeconds: number,
  periodOfTime: (time: number) => { start: number; close: number } | null,
): PartCandle[] | null {
  if (!bars.length || seconds <= 0 || seconds > periodSeconds || periodSeconds % seconds !== 0) return null;
  const out: PartCandle[] = [];
  for (const bar of bars) {
    const period = periodOfTime(bar.time);
    if (!period) return null;
    const last = out[out.length - 1];
    if (last && last.start === period.start) {
      if (bar.high > last.high) last.high = bar.high;
      if (bar.low < last.low) last.low = bar.low;
      last.close = bar.close;
    } else {
      out.push({ start: period.start, end: period.close, open: bar.open, high: bar.high, low: bar.low, close: bar.close, forming: false });
    }
  }
  const tail = out[out.length - 1];
  tail.forming = bars[bars.length - 1].time + seconds < tail.end;
  return out;
}
