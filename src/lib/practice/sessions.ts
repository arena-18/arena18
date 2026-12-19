import { firstAtOrAfter } from "../market/replay";
import { barOpenUtc } from "../market/time";
import type { Bar } from "../market/types";

// Practice sessions: a stretch of one past trading day to trade again on the
// chart, picked by the trader's filters (which session, which weekdays). Times
// are counted from the trade date's 18:00 New York open, so a session keeps to
// its hours whatever the clocks do.

export type SessionId = "ny" | "ny-am" | "ny-pm" | "london" | "asia" | "day";

export interface SessionPreset {
  id: SessionId;
  name: string;
  /** "09:30 to 12:00" */
  hours: string;
  /** Minutes after the 18:00 open: where the replay starts (context first), the bell, and the end */
  from: number;
  bell: number;
  end: number;
  /** Minutes after the 18:00 open up to which a day must have traded to count (so a half day closing at 13:15 does); its end when absent */
  tradedTo?: number;
}

const at = (hour: number, minute = 0) => ((hour - 18 + 24) % 24) * 60 + minute;

export const SESSIONS: SessionPreset[] = [
  // The whole New York session, to the 17:00 close (24 Oct 2026: a prop run's morning stopping at 11:59
  // "should never happen", asking to backtest the entire session). Its days are NY AM's: a day counts on its morning
  { id: "ny", name: "New York", hours: "09:30 to 17:00, from 08:00", from: at(8), bell: at(9, 30), end: at(17), tradedTo: at(12) },
  // The morning alone: the drills, the studies and sessions practised before read it. No longer dealt for practice
  { id: "ny-am", name: "NY AM", hours: "09:30 to 12:00, from 08:00", from: at(8), bell: at(9, 30), end: at(12) },
  { id: "ny-pm", name: "NY PM", hours: "13:30 to 16:00, from 12:00", from: at(12), bell: at(13, 30), end: at(16) },
  { id: "london", name: "London", hours: "03:00 to 08:00, from 02:00", from: at(2), bell: at(3), end: at(8) },
  { id: "asia", name: "Asia", hours: "20:00 to 24:00, from 18:00", from: at(18), bell: at(20), end: at(24) },
  // The whole trading day, the 18:00 open to the 17:00 close (3 Dec 2026, a backtest's choice); a day counts on its morning
  { id: "day", name: "Whole day", hours: "18:00 to 17:00", from: at(18), bell: at(9, 30), end: at(17), tradedTo: at(12) },
];

export function sessionPreset(id: SessionId): SessionPreset {
  return SESSIONS.find((s) => s.id === id) ?? SESSIONS[0];
}

/** The sessions practice and prop runs deal: New York whole, its afternoon, London and Asia */
export const PRACTICE_SESSIONS: SessionPreset[] = SESSIONS.filter((s) => s.id !== "ny-am" && s.id !== "day");

/** The sessions a backtest can trade, in the order offered (NY PM since 12 Dec 2026: "any part of the day") */
export const BACKTEST_SESSIONS: SessionId[] = ["ny", "ny-am", "ny-pm", "london", "asia", "day"];

/**
 * The times worth jumping to along each session's timeline, New York time, the ones that matter most first: where the
 * timeline is too narrow for them all, the later ones in a list are the ones left out (roomyChips in playback.ts).
 * 10:00 on New York's since 12 Dec 2026, asked for by the trader.
 */
const CHIPS: Record<SessionId, string[]> = {
  ny: ["09:30", "08:00", "10:00", "12:00", "16:00", "14:00", "11:00", "13:30", "15:00"],
  "ny-am": ["09:30", "08:00", "10:00", "11:00", "10:30", "11:30", "09:00"],
  "ny-pm": ["13:30", "12:00", "14:00", "15:00", "14:30", "13:00"],
  london: ["03:00", "02:00", "05:00", "07:00", "04:00", "06:00"],
  asia: ["20:00", "18:00", "22:00", "21:00", "23:00", "19:00"],
  day: ["09:30", "18:00", "03:00", "08:00", "12:00", "16:00", "20:00", "10:00", "14:00", "00:00"],
};

/**
 * A session's chips as moments, the most important first: each time counted from the session's own 18:00 open, so the
 * clocks' changes never move them
 */
export function sessionChips(session: Pick<PracticeSession, "preset" | "start">): { label: string; at: number }[] {
  const open = session.start - sessionPreset(session.preset).from * 60;
  return CHIPS[session.preset].map((label) => {
    const [h, m] = label.split(":").map(Number);
    return { label, at: open + at(h, m) * 60 };
  });
}

/** The session practice deals for a choice: NY AM, kept from before, is now the whole New York session */
export const practicePreset = (id: SessionId): SessionId => (id === "ny-am" ? "ny" : id);

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WEEKDAY_NAMES: Record<Weekday, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday" };
export const weekdayName = (day: Weekday) => WEEKDAY_NAMES[day];

export interface PracticeSession {
  preset: SessionId;
  /** The trade date, YYYY-MM-DD */
  date: string;
  weekday: Weekday;
  /** Unix seconds: replay starts, bell, end */
  start: number;
  bell: number;
  end: number;
}

/** The weekday of a trade date (days since the epoch), or null at the weekend */
export function weekdayOf(day: number): Weekday | null {
  const index = new Date(day * 86_400_000).getUTCDay();
  return index >= 1 && index <= 5 ? WEEKDAYS[index - 1] : null;
}

/** A trade date's session: its times from that date's 18:00 open the evening before */
export function sessionOn(day: number, preset: SessionPreset): PracticeSession | null {
  const weekday = weekdayOf(day);
  if (!weekday) return null;
  const open = barOpenUtc(day * 86_400, "1D");
  return {
    preset: preset.id,
    date: new Date(day * 86_400_000).toISOString().slice(0, 10),
    weekday,
    start: open + preset.from * 60,
    bell: open + preset.bell * 60,
    end: open + preset.end * 60,
  };
}

/** Of the minutes a session should trade from its bell to its end, how many must be there (a holiday has few) */
const ENOUGH = 0.6;

/**
 * Every session of a kind the minutes cover, on the weekdays asked for,
 * oldest first: whole (from its start to its end), finished before `now`,
 * and traded (not a holiday).
 */
export function sessionsIn(minutes: readonly Bar[], preset: SessionPreset, weekdays: readonly Weekday[], now: number): PracticeSession[] {
  if (!minutes.length) return [];
  const bars = minutes as Bar[];
  const first = bars[0].time;
  const last = bars[bars.length - 1].time + 60;
  const out: PracticeSession[] = [];
  const firstDay = Math.floor(first / 86_400);
  const lastDay = Math.ceil(last / 86_400) + 1;
  for (let day = firstDay; day <= lastDay; day++) {
    const session = sessionOn(day, preset);
    if (!session || !weekdays.includes(session.weekday)) continue;
    if (session.start < first || session.end > last || session.end > now) continue;
    const tradedTo = preset.tradedTo === undefined ? session.end : session.start - preset.from * 60 + preset.tradedTo * 60;
    const traded = firstAtOrAfter(bars, tradedTo) - firstAtOrAfter(bars, session.bell);
    if (traded < ((tradedTo - session.bell) / 60) * ENOUGH) continue;
    out.push(session);
  }
  return out;
}

/**
 * Every session of a kind: those found in the minutes loaded, and those on
 * the trade dates the kept minutes cover (the server's catalog, which reaches
 * back as far as the history kept), finished before `now`, oldest first.
 */
export function sessionsFrom(dates: readonly string[], preset: SessionPreset, loaded: readonly PracticeSession[], now: number): PracticeSession[] {
  const byDate = new Map(loaded.map((s) => [s.date, s]));
  for (const date of dates) {
    if (byDate.has(date)) continue;
    const session = sessionOn(Date.parse(`${date}T00:00:00Z`) / 86_400_000, preset);
    if (session && session.end <= now) byDate.set(date, session);
  }
  return [...byDate.values()].sort((a, b) => a.start - b.start);
}

/** A practised session's key, so the same one is not dealt twice before the rest (a NY AM one as its day's New York) */
export const sessionKey = (symbol: string, session: Pick<PracticeSession, "preset" | "date">) => `${symbol}:${practicePreset(session.preset)}:${session.date}`;

/** One not practised yet when any are left, else any; `random` is in [0, 1) */
export function dealSession(sessions: PracticeSession[], symbol: string, practised: ReadonlySet<string>, random: number): PracticeSession | null {
  const fresh = sessions.filter((s) => !practised.has(sessionKey(symbol, s)));
  const pool = fresh.length ? fresh : sessions;
  return pool.length ? pool[Math.min(pool.length - 1, Math.floor(random * pool.length))] : null;
}
