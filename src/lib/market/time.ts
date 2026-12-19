import { isDateBar, timeframeSeconds, type Timeframe } from "./types";

// Futures charts run on New York time: the session opens at 18:00 ET and the
// trade date rolls with it. Offsets are computed from the US DST rule directly
// because Intl is far too slow to call once per bar.

interface YearBounds {
  yearStart: number;
  yearEnd: number;
  dstStart: number;
  dstEnd: number;
}

// Bars arrive in time order, so remembering the last year looked up avoids
// building a Date for every bar.
let cachedYear: YearBounds | null = null;

function nthSundayUtc(year: number, month: number, n: number, utcHour: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const day = 1 + ((7 - first) % 7) + (n - 1) * 7;
  return Date.UTC(year, month, day, utcHour) / 1000;
}

function boundsFor(utcSeconds: number): YearBounds {
  if (cachedYear && utcSeconds >= cachedYear.yearStart && utcSeconds < cachedYear.yearEnd) {
    return cachedYear;
  }
  const year = new Date(utcSeconds * 1000).getUTCFullYear();
  cachedYear = {
    yearStart: Date.UTC(year, 0, 1) / 1000,
    yearEnd: Date.UTC(year + 1, 0, 1) / 1000,
    // 02:00 EST on the second Sunday of March, 02:00 EDT on the first Sunday of November
    dstStart: nthSundayUtc(year, 2, 2, 7),
    dstEnd: nthSundayUtc(year, 10, 1, 6),
  };
  return cachedYear;
}

/** Seconds to add to a UTC timestamp to get New York wall-clock time. */
export function etOffsetSeconds(utcSeconds: number): number {
  const { dstStart, dstEnd } = boundsFor(utcSeconds);
  return utcSeconds >= dstStart && utcSeconds < dstEnd ? -4 * 3600 : -5 * 3600;
}

/** Minutes since midnight, New York time. */
export function etMinuteOfDay(utcSeconds: number): number {
  const local = utcSeconds + etOffsetSeconds(utcSeconds);
  return Math.floor((((local % 86400) + 86400) % 86400) / 60);
}

/** New York calendar date as days since the unix epoch. */
export function etCalendarDay(utcSeconds: number): number {
  return Math.floor((utcSeconds + etOffsetSeconds(utcSeconds)) / 86400);
}

/** "2026-09-29" as days since the unix epoch; null when malformed. */
export function isoDateToDay(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? ms / 86_400_000 : null;
}

const SESSION_OPEN_SECONDS = 18 * 3600;

/**
 * Trade date as days since the unix epoch. The 18:00 ET open belongs to the
 * next calendar day's session.
 */
export function tradeDay(utcSeconds: number): number {
  const local = utcSeconds + etOffsetSeconds(utcSeconds);
  return Math.floor((local + 86400 - SESSION_OPEN_SECONDS) / 86400);
}

/** The Monday of the week holding trade date `day` (days since the epoch, which began on a Thursday) */
function mondayOf(day: number): number {
  const weekday = (((day + 4) % 7) + 7) % 7;
  return day - ((weekday + 6) % 7);
}

/** Start time of the bar that contains `utcSeconds`, in the app's bar-time convention. */
export function bucketStart(utcSeconds: number, timeframe: Timeframe): number {
  if (timeframe === "1D") return tradeDay(utcSeconds) * 86400;
  // A week opens with Monday's trade date, Sunday 18:00 New York, as periodOf's weeks do
  if (timeframe === "1W") return mondayOf(tradeDay(utcSeconds)) * 86400;
  const size = timeframeSeconds(timeframe);
  // A whole part of an hour falls on the clock, as the 18:00 open does
  if (3600 % size === 0) return Math.floor(utcSeconds / size) * size;
  // Anything else counts from the session's 18:00 ET open and starts again at the next (4h: 18:00, 22:00, 02:00 …; 90m: 18:00, 19:30 …)
  const open = barOpenUtc(tradeDay(utcSeconds) * 86400, "1D");
  return open + Math.floor((utcSeconds - open) / size) * size;
}

/** Real UTC second at which the bar labelled `barTime` begins trading. */
export function barOpenUtc(barTime: number, timeframe: Timeframe): number {
  if (!isDateBar(timeframe)) return barTime;
  // Trade date D opens at 18:00 ET on calendar day D-1
  const approx = barTime - 86400 + SESSION_OPEN_SECONDS;
  return approx - etOffsetSeconds(approx + 5 * 3600);
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** Seconds past the minute, for bars shorter than one (15s, 30s) */
  second?: number;
}

/** Wall-clock parts for a bar time: New York time intraday, the trade date for daily bars. */
export function barWallClock(barTime: number, timeframe: Timeframe): WallClock {
  const local = isDateBar(timeframe) ? barTime : barTime + etOffsetSeconds(barTime);
  const d = new Date(local * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

export function formatBarTime(barTime: number, timeframe: Timeframe): string {
  const w = barWallClock(barTime, timeframe);
  const date = `${w.day} ${MONTHS[w.month]} ${w.year}`;
  return isDateBar(timeframe) ? date : `${date} ${formatClock(w)} ET`;
}

/** A moment to the second in New York time, e.g. "29 Sep 19:31:12 ET" */
export function formatMomentET(unixMs: number): string {
  const seconds = Math.floor(unixMs / 1000);
  const d = new Date((seconds + etOffsetSeconds(seconds)) * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ET`;
}

/** "09:31", or "09:31:15" for a moment inside the minute */
export function formatClock(w: WallClock): string {
  return w.second ? `${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}` : `${pad(w.hour)}:${pad(w.minute)}`;
}

export function formatMonthDay(w: WallClock): string {
  return `${w.day} ${MONTHS[w.month]}`;
}

export function monthName(month: number): string {
  return MONTHS[month];
}

/** Parses "HH:MM" into minutes since midnight; returns null when malformed. */
export function parseClock(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}
