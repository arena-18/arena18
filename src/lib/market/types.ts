/**
 * A chart timeframe: a whole number of minutes ("1m", "90m") or hours ("4h",
 * "7h") within a day, a day ("1D") or a week ("1W", added 1 Oct 2026: weeks
 * open Sunday 18:00 New York and are labelled with Monday's trade date, as
 * days are with theirs). Bars longer than an hour, or not a
 * whole part of one, are counted from the 18:00 New York session open and
 * start again at each open, as TradingView builds CME futures bars (the last
 * of a session can be short). Written as parseTimeframe gives it: minutes
 * that make whole hours are hours ("120m" is "2h").
 */
export type Timeframe = `${number}s` | `${number}m` | `${number}h` | "1D" | "1W";

/**
 * Bars shorter than a minute, in a backtest only (13 Dec 2026, a user liked another app's 15-second replay): built from
 * the 1-minute bars along a guessed path through each minute (subMinute.ts), as no seconds data is kept. Never asked
 * of a feed
 */
export const SECOND_TIMEFRAMES: Timeframe[] = ["15s", "30s"];

/** Whether a timeframe is shorter than a minute */
export const isSecondBar = (timeframe: Timeframe): boolean => timeframe.endsWith("s");

/** The standard timeframes, shortest first */
export const TIMEFRAMES: Timeframe[] = ["1m", "2m", "3m", "5m", "10m", "15m", "30m", "45m", "90m", "1h", "2h", "3h", "4h", "6h", "7h", "8h", "12h", "1D", "1W"];

/** The timeframes on the toolbar until the trader pins their own */
export const DEFAULT_PINNED: Timeframe[] = ["1m", "5m", "15m", "1h", "90m", "4h", "6h", "7h", "12h", "1D", "1W"];

/** Daily and weekly bars are labelled with a trade date (its midnight UTC), not a moment, and shown without a clock */
export function isDateBar(timeframe: Timeframe): boolean {
  return timeframe === "1D" || timeframe === "1W";
}

const SECONDS = new Map<string, number>();

/** Length of one bar in seconds (a day for 1D, a week for 1W) */
export function timeframeSeconds(timeframe: Timeframe): number {
  // Asked for every bar by the indicators' loops: parsed once a timeframe (22 Oct 2026, 4% of a 1m chart's time)
  let seconds = SECONDS.get(timeframe);
  if (seconds === undefined) {
    if (timeframe === "1D") seconds = 86400;
    else if (timeframe === "1W") seconds = 7 * 86400;
    else {
      const count = Number(timeframe.slice(0, -1));
      seconds = timeframe.endsWith("h") ? count * 3600 : timeframe.endsWith("s") ? count : count * 60;
    }
    SECONDS.set(timeframe, seconds);
  }
  return seconds;
}

/**
 * A timeframe from what the trader types: "90" or "90m" is 90 minutes, "7h"
 * (or "7H", "1.5h") hours, "1d" or "D" a day, "1w" or "W" a week; "60" is
 * "1h" and "24h" is "1D". Null for anything else, longer than a day, or more
 * than one week.
 */
export function parseTimeframe(text: string): Timeframe | null {
  if (/^\s*1?\s*w\s*$/i.test(text)) return "1W";
  const match = /^\s*(\d+(?:\.\d+)?)?\s*([mhd])?\s*$/i.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const count = match[1] === undefined ? 1 : Number(match[1]);
  const unit = (match[2] ?? "m").toLowerCase();
  const minutes = unit === "d" ? count * 1440 : unit === "h" ? count * 60 : count;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return null;
  if (minutes === 1440) return "1D";
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

/** Shortest first, each once */
export function sortTimeframes(list: Timeframe[]): Timeframe[] {
  return [...new Set(list)].sort((a, b) => timeframeSeconds(a) - timeframeSeconds(b));
}

export interface Bar {
  /** Bar open time, unix seconds. For 1D bars this is midnight UTC of the trade date; for 1W, of the week's Monday. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Quote {
  symbol: string;
  price: number;
  /** Unix milliseconds */
  time: number;
}

/** One trade as it printed, with the side ProjectX marks it (src/lib/market/orderflow.ts), for the chart's order flow */
export interface Print {
  symbol: string;
  price: number;
  size: number;
  /** Unix seconds, fractional */
  time: number;
  /** +1 Buy, −1 Sell, 0 unmarked */
  side: 1 | -1 | 0;
}

export type Unsubscribe = () => void;

/**
 * How a history is asked for: `background`, loaded ahead of need (timeframes the trader may pick next), behind anything
 * a chart needs now; `signal` calls it off; `recent`, only that many of the latest bars (the higher-timeframe panels,
 * which show a few candles and read some forty)
 */
export interface BarsOptions {
  background?: boolean;
  signal?: AbortSignal;
  recent?: number;
  /** A chart is waiting to show these: ahead of bars only held for comparing or for panels */
  first?: boolean;
}

/**
 * Everything the app knows about prices comes through this interface, so a
 * real-time provider (Databento, Tradovate market data, ...) can replace the
 * simulator without touching the chart, indicators, or broker code.
 */
export interface MarketDataFeed {
  readonly id: string;
  readonly label: string;
  /** "simulated" feeds must never be presented to the user as real prices. */
  readonly kind: "simulated" | "delayed" | "realtime";
  getBars(symbol: string, timeframe: Timeframe, options?: BarsOptions): Promise<Bar[]>;
  /** Delivers the forming bar on every update, and each bar's final state once it closes. */
  subscribeBars(
    symbol: string,
    timeframe: Timeframe,
    onBar: (bar: Bar) => void,
  ): Unsubscribe;
  subscribeQuote(symbol: string, onQuote: (quote: Quote) => void): Unsubscribe;
  /** Every trade with its side, where the feed has them (the live one; the simulator makes its own, labelled simulated) */
  subscribePrints?(symbol: string, onPrint: (print: Print) => void): Unsubscribe;
}
