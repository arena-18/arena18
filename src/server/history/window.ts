import { aggregateBars } from "@/lib/market/aggregate";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import { SESSIONS, sessionsIn, WEEKDAYS, type SessionId } from "@/lib/practice/sessions";
import { archiveStamp, monthMinutes, monthsKept, readMinutes } from "../barArchive";

// Server only. Older history from the kept minutes (barArchive.ts, which
// holds ProjectX's minutes and any bought from Databento), for practising
// days older than what charts load: a window of any timeframe around a
// moment, built from the minutes the app's own way (aggregateBars), and the
// list of sessions the minutes cover, to deal practice sessions and prop
// runs from.

const DAY = 86_400;

/**
 * Bars of `timeframe` from the kept minutes: those before `end` (unix
 * seconds), reaching back `count` bars, or to `from` when given. A day's
 * hours shut and weekends are allowed for in how far back the minutes are read.
 */
export function historyWindow(symbol: string, timeframe: Timeframe, end: number, count: number, from?: number): Bar[] {
  const seconds = timeframeSeconds(timeframe);
  // A market trades about 23 hours on 5 days of 7: half again more calendar time than bars, and a long weekend
  const start = from ?? end - Math.ceil(count * seconds * 1.55) - 4 * DAY;
  const minutes = readMinutes(symbol, start, end);
  const bars = timeframe === "1m" ? minutes : aggregateBars(minutes, timeframe);
  return from === undefined ? bars.slice(-count) : bars;
}

const catalogs = new Map<string, { stamp: string; days: Record<SessionId, string[]> }>();

/**
 * The trade dates of every whole, traded session the kept minutes cover, by
 * session (as practice deals them: sessionsIn). Months are read one at a
 * time with the day before them, so a session across a month's edge counts.
 */
export function sessionDays(symbol: string, now = Date.now() / 1000): Record<SessionId, string[]> {
  const stamp = archiveStamp(symbol);
  const cached = catalogs.get(symbol);
  if (cached && cached.stamp === stamp) return cached.days;
  const found = Object.fromEntries(SESSIONS.map((s) => [s.id, new Set<string>()])) as Record<SessionId, Set<string>>;
  let tail: Bar[] = [];
  for (const month of monthsKept(symbol)) {
    const bars = [...tail, ...monthMinutes(symbol, month)];
    for (const preset of SESSIONS) for (const session of sessionsIn(bars, preset, WEEKDAYS, now)) found[preset.id].add(session.date);
    const last = bars[bars.length - 1]?.time ?? 0;
    tail = bars.filter((b) => b.time >= last - 2 * DAY);
  }
  const days = Object.fromEntries(SESSIONS.map((s) => [s.id, [...found[s.id]].sort()])) as Record<SessionId, string[]>;
  catalogs.set(symbol, { stamp, days });
  return days;
}
