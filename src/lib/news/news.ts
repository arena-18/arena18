// US red folder news (6 Oct 2026, asked for "so we know when upcoming red folder news is", live and in backtesting):
// Forex Factory's high-impact USD events. Two sources, both Forex Factory's calendar:
//   - this week, Forex Factory's own export (nfs.faireconomy.media/ff_calendar_thisweek.json, times with New York's
//     offset; at most 2 requests in 5 minutes, refreshed hourly);
//   - every week before (and the rest of the year as scheduled), janickfarrell/newfac's daily scrape of the calendar
//     since 2007 (MIT; times in UTC, checked against summer and winter releases, and showing 2025's shutdown delays).
// Forex Factory's impact is kept as it is: "high" is the red folder, "medium" the orange one.

export type NewsImpact = "high" | "medium";

export interface NewsEvent {
  /** Unix seconds */
  at: number;
  title: string;
  impact: NewsImpact;
  forecast?: string;
  previous?: string;
  actual?: string;
}

/** Events at the same minute, as the chart marks them: "CPI", "NFP · Claims" */
export interface NewsMoment {
  at: number;
  /** Short names, red ones first */
  names: string[];
  impact: NewsImpact;
  events: NewsEvent[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** One CSV line's fields, quotes respected */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(field);
      field = "";
    } else field += ch;
  }
  out.push(field);
  return out;
}

const impactOf = (text: string): NewsImpact | null => (/^high/i.test(text) ? "high" : /^medium/i.test(text) ? "medium" : null);

/**
 * newfac's CSV (date "Thu Jan 2 2026", time "13:30" in UTC, currency, impact, event, actual, forecast, previous): the
 * USD events of high and medium impact with a time of day (all-day and tentative ones are left out)
 */
export function parseNewfac(text: string): NewsEvent[] {
  const out: NewsEvent[] = [];
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const [date, time, currency, impactText, title, actual, forecast, previous] = csvFields(line);
    if (currency !== "USD") continue;
    const impact = impactOf(impactText ?? "");
    const clock = /^(\d{1,2}):(\d{2})$/.exec(time ?? "");
    const day = /^\w{3} (\w{3}) (\d{1,2}) (\d{4})$/.exec(date ?? "");
    if (!impact || !clock || !day || !title) continue;
    const month = MONTHS.indexOf(day[1]);
    if (month < 0) continue;
    const at = Date.UTC(Number(day[3]), month, Number(day[2]), Number(clock[1]), Number(clock[2])) / 1000;
    out.push({ at, title, impact, ...(actual ? { actual } : {}), ...(forecast ? { forecast } : {}), ...(previous ? { previous } : {}) });
  }
  return out;
}

/** Forex Factory's weekly export: its USD events of high and medium impact */
export function parseFfWeek(value: unknown): NewsEvent[] {
  if (!Array.isArray(value)) return [];
  const out: NewsEvent[] = [];
  for (const e of value) {
    const r = e as Record<string, unknown> | null;
    if (!r || r.country !== "USD" || typeof r.title !== "string" || typeof r.date !== "string") continue;
    const impact = impactOf(String(r.impact ?? ""));
    const ms = Date.parse(r.date);
    if (!impact || !Number.isFinite(ms)) continue;
    const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const forecast = text(r.forecast);
    const previous = text(r.previous);
    out.push({ at: Math.round(ms / 1000), title: r.title, impact, ...(forecast ? { forecast } : {}), ...(previous ? { previous } : {}) });
  }
  return out;
}

/** The span a weekly export covers: from the Sunday before its first event (New York) to a week on */
export function weekSpan(events: readonly { at: number }[]): { from: number; to: number } | null {
  if (!events.length) return null;
  const first = Math.min(...events.map((e) => e.at));
  // Sunday 00:00 UTC before the first event, less a day, so the export's Sunday evening is inside it
  const day = Math.floor(first / 86_400);
  const weekday = (day + 4) % 7; // 1970-01-01 was a Thursday
  const sunday = (day - weekday) * 86_400;
  return { from: sunday - 86_400, to: sunday + 7 * 86_400 };
}

/** The history with the week's export in place of what the history had for that week */
export function mergeNews(history: readonly NewsEvent[], week: readonly NewsEvent[], span: { from: number; to: number } | null): NewsEvent[] {
  const kept = span ? history.filter((e) => e.at < span.from || e.at >= span.to) : [...history];
  return [...kept, ...week].sort((a, b) => a.at - b.at || a.title.localeCompare(b.title));
}

const SHORT: [RegExp, string][] = [
  [/Non-Farm Employment|Unemployment Rate|Average Hourly Earnings/i, "NFP"],
  [/^ADP/i, "ADP"],
  [/CPI/, "CPI"],
  [/PPI/, "PPI"],
  [/PCE/, "PCE"],
  [/Retail Sales/i, "Retail Sales"],
  [/FOMC Press Conference/i, "FOMC presser"],
  [/FOMC Meeting Minutes/i, "FOMC minutes"],
  [/FOMC Statement|Federal Funds Rate|FOMC Economic Projections|Fed Announcement/i, "FOMC"],
  [/Powell|Fed Chair/i, "Fed Chair"],
  [/ISM Manufacturing/i, "ISM Mfg"],
  [/ISM Services/i, "ISM Services"],
  [/Flash .*PMI/i, "Flash PMI"],
  [/JOLTS/i, "JOLTS"],
  [/Unemployment Claims/i, "Claims"],
  [/GDP/i, "GDP"],
  [/UoM/i, "UoM"],
  [/CB Consumer Confidence/i, "CB Confidence"],
  [/Employment Cost Index/i, "ECI"],
  [/Empire State/i, "Empire State"],
  [/Philly Fed/i, "Philly Fed"],
  [/President (\w+) Speaks/i, "$1"],
];

/** "CPI" for "Core CPI m/m", "NFP" for the jobs report's lines */
export function shortName(title: string): string {
  for (const [pattern, name] of SHORT) {
    const m = pattern.exec(title);
    if (m) return name.replace("$1", m[1] ?? "");
  }
  return title.replace(/ (m\/m|y\/y|q\/q)$/, "");
}

/** Events grouped by minute, oldest first; `medium` keeps the orange ones too */
export function newsMoments(events: readonly NewsEvent[], medium = false): NewsMoment[] {
  const byAt = new Map<number, NewsEvent[]>();
  for (const e of events) {
    if (e.impact !== "high" && !medium) continue;
    byAt.set(e.at, [...(byAt.get(e.at) ?? []), e]);
  }
  return [...byAt.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([at, list]) => {
      const ordered = [...list].sort((a, b) => (a.impact === b.impact ? 0 : a.impact === "high" ? -1 : 1));
      return { at, names: [...new Set(ordered.map((e) => shortName(e.title)))], impact: ordered.some((e) => e.impact === "high") ? "high" : "medium", events: ordered };
    });
}

/** The next red moment at or after `now` (one released in the last `grace` seconds still counts, as "now") */
export function nextNews(moments: readonly NewsMoment[], now: number, grace = 120): NewsMoment | null {
  return moments.find((m) => m.impact === "high" && m.at + grace > now) ?? null;
}

/** A trade's nearest red news: the last before `at` and the next after, within `reach` seconds, in minutes */
export interface NewsNear {
  before?: { name: string; minutes: number };
  after?: { name: string; minutes: number };
  /** A red event on its trading day (18:00 to 17:00) */
  day: boolean;
}

export function newsNear(moments: readonly NewsMoment[], at: number, dayStart: number, reach = 3 * 3600): NewsNear {
  const red = moments.filter((m) => m.impact === "high");
  const before = [...red].reverse().find((m) => m.at <= at && at - m.at <= reach);
  const after = red.find((m) => m.at > at && m.at - at <= reach);
  return {
    ...(before ? { before: { name: before.names.join(" · "), minutes: Math.round((at - before.at) / 60) } } : {}),
    ...(after ? { after: { name: after.names.join(" · "), minutes: Math.round((after.at - at) / 60) } } : {}),
    day: red.some((m) => m.at >= dayStart && m.at < dayStart + 23 * 3600),
  };
}

/** Within `minutes` of red news either side */
export function nearNews(near: NewsNear | undefined, minutes: number): boolean {
  return Boolean(near && ((near.before && near.before.minutes <= minutes) || (near.after && near.after.minutes <= minutes)));
}

/** Which days a practice session is dealt from (6 Oct 2026, asked for to practise FOMC days before trading one) */
export type NewsDayKind = "fomc-minutes" | "fomc-decision" | "fomc" | "red";

export const NEWS_DAYS: { kind: NewsDayKind; name: string; detail: string }[] = [
  { kind: "fomc-minutes", name: "FOMC minutes", detail: "14:00, three weeks after each meeting" },
  { kind: "fomc-decision", name: "FOMC decision", detail: "statement 14:00, press conference 14:30" },
  { kind: "fomc", name: "Any FOMC", detail: "minutes or decision" },
  { kind: "red", name: "Any red news", detail: "a red folder USD event that day" },
];

const isKind = (kind: NewsDayKind, title: string) =>
  kind === "red" ||
  (kind !== "fomc-decision" && /FOMC Meeting Minutes/i.test(title)) ||
  (kind !== "fomc-minutes" && /FOMC Statement|Federal Funds Rate/i.test(title));

const etParts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false });

/** The trade date (YYYY-MM-DD) of a moment: its New York date, the next one from the 18:00 open */
export function tradeDateOf(at: number): string {
  const parts = Object.fromEntries(etParts.formatToParts(at * 1000).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) < 18) return date;
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000);
  return next.toISOString().slice(0, 10);
}

/** A trade date's red news moments, in time order (a prop run's mornings, 25 Oct 2026); one after 18:00 is the next date's */
export function dayNews(moments: readonly NewsMoment[], date: string): NewsMoment[] {
  return moments.filter((m) => m.impact === "high" && tradeDateOf(m.at) === date);
}

/** The trade dates with a red event of this kind */
export function newsDayDates(moments: readonly NewsMoment[], kind: NewsDayKind): Set<string> {
  const out = new Set<string>();
  for (const m of moments) if (m.impact === "high" && m.events.some((e) => e.impact === "high" && isKind(kind, e.title))) out.add(tradeDateOf(m.at));
  return out;
}
