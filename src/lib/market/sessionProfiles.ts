import { etCalendarDay, etOffsetSeconds } from "./time";
import { timeframeSeconds, type Bar, type Timeframe } from "./types";
import { profileTimeframe } from "./volumeProfile";

// The sessions a volume profile is read over (24 Oct 2026, from a video: "We get these levels from 4
// profiles"): last week's, Sunday 18:00 to Friday 17:00; the overnight's, 18:00 to 09:30; New York's (RTH), 09:30 to
// 16:00; and the one developing now. All New York time; the most recently closed of each, its levels carried on. And the
// whole trading day, 18:00 to the 17:00 close (the same day, from Cammy Capital's forex video: "VP drawn from 5pm to 5pm
// EST daily", the daily settlement; CME futures do not trade from 17:00 to 18:00, so on them that is this).

export type SessionKind = "week" | "overnight" | "ny" | "day";

/** A session's span, [start, end) in unix seconds */
export interface SessionWindow {
  kind: SessionKind;
  start: number;
  end: number;
}

const OPEN = 18 * 60;
const BELL = 9 * 60 + 30;
const NY_CLOSE = 16 * 60;
/** The day's and the week's close: 17:00, the settlement */
const CLOSE = 17 * 60;

/** The unix moment of a New York wall time: a calendar day (days since the epoch) and minutes into it */
export function etMoment(day: number, minute: number): number {
  const wall = day * 86_400 + minute * 60;
  // New York is 4 or 5 hours behind: the offset read near the moment it names
  return wall - etOffsetSeconds(wall + 5 * 3600);
}

/** 0 Sunday to 6 Saturday, of a calendar day (the epoch's first day was a Thursday) */
const weekday = (day: number) => (((day + 4) % 7) + 7) % 7;
const isWeekday = (day: number) => weekday(day) >= 1 && weekday(day) <= 5;

function windowOn(kind: SessionKind, day: number): SessionWindow {
  if (kind === "ny") return { kind, start: etMoment(day, BELL), end: etMoment(day, NY_CLOSE) };
  // The overnight of trade date `day`, from the evening before (Sunday's for a Monday)
  if (kind === "overnight") return { kind, start: etMoment(day - 1, OPEN), end: etMoment(day, BELL) };
  // Trade date `day` whole, from the evening before to its close
  if (kind === "day") return { kind, start: etMoment(day - 1, OPEN), end: etMoment(day, CLOSE) };
  // The week opening on Sunday `day`
  return { kind, start: etMoment(day, OPEN), end: etMoment(day + 5, CLOSE) };
}

/**
 * The most recently closed sessions of a kind at `now`, newest first, `count` of them: weekdays' for New York, the
 * overnight and the day, Sundays' weeks. A holiday's has no bars, so the caller takes the first that has some
 */
export function closedSessions(kind: SessionKind, now: number, count = 4): SessionWindow[] {
  const today = etCalendarDay(now);
  const out: SessionWindow[] = [];
  if (kind === "week") {
    for (let sunday = today - weekday(today); out.length < count; sunday -= 7) {
      const window = windowOn(kind, sunday);
      if (window.end <= now) out.push(window);
    }
    return out;
  }
  for (let day = today; out.length < count && day > today - 30; day--) {
    if (!isWeekday(day)) continue;
    const window = windowOn(kind, day);
    if (window.end <= now) out.push(window);
  }
  return out;
}

export type DevelopMode = "ny" | "any" | "day";

/**
 * The session developing at `now`, or null: New York's while it trades ("ny", as the video draws it); with "any" the
 * overnight's too, from 18:00 until the bell; with "day" the whole trading day, from 18:00 to the 17:00 close
 */
export function developingSession(now: number, mode: DevelopMode): SessionWindow | null {
  const today = etCalendarDay(now);
  if (mode === "day") {
    for (const day of [today, today + 1]) {
      if (!isWeekday(day)) continue;
      const window = windowOn("day", day);
      if (now >= window.start && now < window.end) return window;
    }
    return null;
  }
  if (isWeekday(today)) {
    const ny = windowOn("ny", today);
    if (now >= ny.start && now < ny.end) return ny;
  }
  if (mode !== "any") return null;
  for (const day of [today, today + 1]) {
    if (!isWeekday(day)) continue;
    const overnight = windowOn("overnight", day);
    if (now >= overnight.start && now < overnight.end) return overnight;
  }
  return null;
}

/**
 * The bars a session profile reads on a `chart` chart: the timeframe one step below the chart's, as TradingView reads its
 * profiles on futures (profileTimeframe), but never longer than 30m, so the bell and New York's close fall on bar edges.
 * 1m on a 1m chart, so a replay reads a week and more of minutes as the chart's own do live (24 Oct 2026)
 */
export function sessionTimeframe(chart: Timeframe): Timeframe | null {
  const below = profileTimeframe(chart);
  if (below === null) return timeframeSeconds(chart) === 60 ? "1m" : null;
  return timeframeSeconds(below) > 1800 ? "30m" : below;
}

/**
 * The first and one past the last of `bars` in a session: opening in [start, end), and with `until` (a replay's moment)
 * none closing after it. Null when the bars do not reach back to its start, so a session they hold only part of reads as
 * none rather than as a wrong profile
 */
export function sessionIndexes(bars: readonly Bar[], barSeconds: number, window: Pick<SessionWindow, "start" | "end">, until: number | null = null): [number, number] | null {
  if (!bars.length || bars[0].time > window.start) return null;
  const firstAt = (test: (bar: Bar) => boolean) => {
    let [lo, hi] = [0, bars.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (test(bars[mid])) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const start = firstAt((b) => b.time >= window.start);
  let end = firstAt((b) => b.time >= window.end);
  if (until !== null) end = Math.min(end, firstAt((b) => b.time + barSeconds > until));
  return end > start ? [start, end] : null;
}

/** Whether bars of `seconds` can cut a session at its start and end: both on their edges, counted on the clock */
export function cutsSessions(seconds: number): boolean {
  return seconds <= 1800 && 1800 % seconds === 0;
}
