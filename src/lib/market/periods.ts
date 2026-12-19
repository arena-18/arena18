import { barOpenUtc, etMinuteOfDay, etOffsetSeconds, tradeDay } from "./time";

// Period boundaries for any higher timeframe, following how TradingView
// builds CME futures bars: intraday bars are counted from the 18:00 New York
// session open, days are trade dates, weeks open on Sunday evening.

/** A timeframe as written in indicator settings: "15m", "90m", "4h", "D", "W", "M", "3M", "12M". */
export type PeriodTf = string;

const DAY = 86400;
/** Trading runs 18:00 to 17:00 New York; the last hour of each day is closed */
const SESSION_LENGTH = 23 * 3600;

interface ParsedTf {
  kind: "minutes" | "day" | "week" | "month";
  /** Minutes for intraday, months for monthly kinds */
  size: number;
}

const parsed = new Map<string, ParsedTf | null>();

function parse(tf: PeriodTf): ParsedTf | null {
  let result = parsed.get(tf);
  if (result !== undefined) return result;
  const minutes = /^(\d+)m$/.exec(tf);
  const hours = /^(\d+)[hH]$/.exec(tf);
  const months = /^(\d*)M$/.exec(tf);
  if (minutes) result = { kind: "minutes", size: Number(minutes[1]) };
  else if (hours) result = { kind: "minutes", size: Number(hours[1]) * 60 };
  else if (tf === "D" || tf === "1D") result = { kind: "day", size: 1 };
  else if (tf === "W" || tf === "1W") result = { kind: "week", size: 1 };
  else if (months) result = { kind: "month", size: Number(months[1] || 1) };
  else result = null;
  parsed.set(tf, result);
  return result;
}

export function isKnownTf(tf: PeriodTf): boolean {
  return parse(tf) !== null;
}

export function isDailyTf(tf: PeriodTf): boolean {
  return parse(tf)?.kind === "day";
}

/** Nominal length of one period in seconds; null for an unknown timeframe. */
export function tfSeconds(tf: PeriodTf): number | null {
  const p = parse(tf);
  if (!p) return null;
  if (p.kind === "minutes") return p.size * 60;
  if (p.kind === "day") return DAY;
  if (p.kind === "week") return 7 * DAY;
  return p.size * 30 * DAY;
}

/** "15m", "1H", "4H", "1D", "1W", "1M", "3M", as TradingView's GXV panes caption them */
export function tfLabel(tf: PeriodTf): string {
  const p = parse(tf);
  if (!p) return tf;
  if (p.kind === "minutes") return p.size % 60 === 0 ? `${p.size / 60}H` : `${p.size}m`;
  if (p.kind === "day") return "1D";
  if (p.kind === "week") return "1W";
  return `${p.size}M`;
}

/** UTC second at which the trade date `day` (days since epoch) opens: 18:00 New York the evening before. */
function sessionOpen(day: number): number {
  return barOpenUtc(day * DAY, "1D");
}

function monthIndex(day: number): number {
  const date = new Date(day * DAY * 1000);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function firstDayOfMonth(index: number): number {
  return Date.UTC(Math.floor(index / 12), index % 12, 1) / 1000 / DAY;
}

export interface Period {
  /** UTC second the period opens; also its identity (Pine: time(tf)) */
  start: number;
  /** UTC second the period is scheduled to close (Pine: time_close(tf)) */
  close: number;
}

export type DailyOpen = "session" | "midnight";

/**
 * The period of `tf` containing `utcSeconds`. `dailyOpen` moves the daily
 * boundary from the 18:00 session open to New York midnight.
 */
export function periodOf(
  utcSeconds: number,
  tf: PeriodTf,
  dailyOpen: DailyOpen = "session",
): Period | null {
  const p = parse(tf);
  if (!p) return null;

  if (p.kind === "day" && dailyOpen === "midnight") {
    const offset = etOffsetSeconds(utcSeconds);
    const start = Math.floor((utcSeconds + offset) / DAY) * DAY - offset;
    return { start, close: start + DAY };
  }

  const day = tradeDay(utcSeconds);
  const open = sessionOpen(day);
  /**
   * A period closes when its last session does, at 17:00, not when the next
   * one opens at 18:00. A bar inside that closed hour (only simulated data
   * has them) is given until the next open instead.
   */
  const closeBefore = (nextOpen: number) =>
    utcSeconds < nextOpen - (DAY - SESSION_LENGTH) ? nextOpen - (DAY - SESSION_LENGTH) : nextOpen;

  if (p.kind === "day") return { start: open, close: closeBefore(sessionOpen(day + 1)) };

  if (p.kind === "minutes") {
    const size = p.size * 60;
    const start = open + Math.floor((utcSeconds - open) / size) * size;
    return { start, close: Math.min(start + size, closeBefore(sessionOpen(day + 1))) };
  }

  if (p.kind === "week") {
    // 1970-01-01 was a Thursday; weeks are counted from Monday's trade date
    const weekday = (((day + 4) % 7) + 7) % 7;
    const monday = day - ((weekday + 6) % 7);
    return { start: sessionOpen(monday), close: closeBefore(sessionOpen(monday + 7)) };
  }

  const index = monthIndex(day);
  const first = Math.floor(index / p.size) * p.size;
  return {
    start: sessionOpen(firstDayOfMonth(first)),
    close: closeBefore(sessionOpen(firstDayOfMonth(first + p.size))),
  };
}

/**
 * Whether CME's equity index futures are trading: Sunday 18:00 to Friday
 * 17:00 New York, less the 17:00-18:00 halt each day. Exchange holidays are
 * not known here, so on one this still says open.
 */
export function marketOpen(utcSeconds: number): boolean {
  const weekday = new Date((utcSeconds + etOffsetSeconds(utcSeconds)) * 1000).getUTCDay();
  const minute = etMinuteOfDay(utcSeconds);
  if (weekday === 6) return false;
  if (weekday === 5 && minute >= 17 * 60) return false;
  if (weekday === 0 && minute < 18 * 60) return false;
  return minute < 17 * 60 || minute >= 18 * 60;
}

/** When the candle of `tf` trading at `utcSeconds` closes (the day's last one at 17:00), or null while the market is shut. */
export function candleCloseAt(utcSeconds: number, tf: PeriodTf): number | null {
  if (!marketOpen(utcSeconds)) return null;
  return periodOf(utcSeconds, tf)?.close ?? null;
}

/** Time left in a candle as a chart shows it: "0:42", "4:05", "1:04:05" */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
