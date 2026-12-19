import { bucketStart } from "./time";
import type { Bar, Timeframe } from "./types";

/** Combines bars into a coarser timeframe using the app's bar-time convention. */
export function aggregateBars(bars: Bar[], timeframe: Timeframe): Bar[] {
  const out: Bar[] = [];
  let current: Bar | null = null;
  for (const bar of bars) {
    const time = bucketStart(bar.time, timeframe);
    if (!current || current.time !== time) {
      current = { ...bar, time };
      out.push(current);
      continue;
    }
    if (bar.high > current.high) current.high = bar.high;
    if (bar.low < current.low) current.low = bar.low;
    current.close = bar.close;
    current.volume += bar.volume;
  }
  return out;
}

/** Folds one trade into the bar it belongs to, starting a new bar when its period has passed. */
export function applyTrade(
  last: Bar | undefined,
  timeframe: Timeframe,
  trade: { time: number; price: number; size: number },
): Bar | null {
  const time = bucketStart(trade.time, timeframe);
  // A trade older than the bar being built arrived out of order; it cannot be placed
  if (last && time < last.time) return null;
  if (!last || time > last.time) {
    return {
      time,
      // Futures bars open where the previous one closed unless the market gapped
      open: trade.price,
      high: trade.price,
      low: trade.price,
      close: trade.price,
      volume: trade.size,
    };
  }
  return {
    time,
    open: last.open,
    high: Math.max(last.high, trade.price),
    low: Math.min(last.low, trade.price),
    close: trade.price,
    volume: last.volume + trade.size,
  };
}
