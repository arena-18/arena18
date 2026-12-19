import fs from "node:fs";
import path from "node:path";
import { mergeNews, parseFfWeek, parseNewfac, weekSpan, type NewsEvent } from "@/lib/news/news";
import { dataFile } from "./dataDir";

// Server only. US news from Forex Factory's calendar (src/lib/news/news.ts), kept in `.data/news/usd.json`:
//   - this week, Forex Factory's own export, read at most once an hour (it changes hourly, and it allows 2 requests in
//     5 minutes; a refusal comes back as an HTML page, which is never taken as the calendar);
//   - the history, janickfarrell/newfac's nightly scrape of the whole calendar since 2007, read at most once a day.
// Read when a page asks and the copy kept is stale; a failed read keeps the copy kept. Nothing is sent anywhere.

const WEEK_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const HISTORY_URL = "https://github.com/janickfarrell/newfac/releases/download/calendar-data/forexfactory_calendar.csv";
const WEEK_EVERY = 3600_000;
const HISTORY_EVERY = 24 * 3600_000;
/** After a failed read, wait this long before trying again */
const RETRY_AFTER = 10 * 60_000;

interface Kept {
  history: { fetchedAt: number; events: NewsEvent[] } | null;
  week: { fetchedAt: number; events: NewsEvent[]; span: { from: number; to: number } | null } | null;
}

interface State {
  kept: Kept | null;
  merged: NewsEvent[] | null;
  pending: Promise<void> | null;
  failedAt: { week: number; history: number };
  error: string | null;
}

const g = globalThis as unknown as { __sinktradesNews?: State };
const state: State = (g.__sinktradesNews ??= { kept: null, merged: null, pending: null, failedAt: { week: 0, history: 0 }, error: null });

const file = () => dataFile("news", "usd.json");

function load(): Kept {
  if (state.kept) return state.kept;
  try {
    state.kept = JSON.parse(fs.readFileSync(file(), "utf8")) as Kept;
  } catch {
    state.kept = { history: null, week: null };
  }
  return state.kept;
}

function save(kept: Kept): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(kept));
  fs.renameSync(tmp, file());
  state.kept = kept;
  state.merged = null;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { headers: { "User-Agent": "arena18 (personal trading app)" }, signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.text();
}

async function refresh(): Promise<void> {
  const kept = load();
  const now = Date.now();
  let next: Kept = kept;
  const weekStale = !kept.week || now - kept.week.fetchedAt > WEEK_EVERY;
  if (weekStale && now - state.failedAt.week > RETRY_AFTER) {
    try {
      const text = await fetchText(WEEK_URL);
      // A refusal is an HTML page, not the calendar
      if (!text.trimStart().startsWith("[")) throw new Error("Forex Factory turned the request away (too many in 5 minutes)");
      const events = parseFfWeek(JSON.parse(text));
      next = { ...next, week: { fetchedAt: now, events, span: weekSpan(events) } };
      state.error = null;
    } catch (error) {
      state.failedAt.week = now;
      state.error = `This week's calendar: ${(error as Error).message}`;
    }
  }
  const historyStale = !kept.history || now - kept.history.fetchedAt > HISTORY_EVERY;
  if (historyStale && now - state.failedAt.history > RETRY_AFTER) {
    try {
      const events = parseNewfac(await fetchText(HISTORY_URL));
      if (events.length < 1000) throw new Error("the history came back nearly empty");
      next = { ...next, history: { fetchedAt: now, events } };
    } catch (error) {
      state.failedAt.history = now;
      state.error = `The calendar's history: ${(error as Error).message}`;
    }
  }
  if (next !== kept) save(next);
}

/** The kept events, history and this week together; read again from the sources when stale (waits only when none are kept) */
export async function usdNews(): Promise<{ events: NewsEvent[]; weekAt: number | null; historyAt: number | null; error: string | null }> {
  const kept = load();
  const stale = !kept.week || !kept.history || Date.now() - kept.week.fetchedAt > WEEK_EVERY || Date.now() - kept.history.fetchedAt > HISTORY_EVERY;
  if (stale && !state.pending) {
    state.pending = refresh().finally(() => {
      state.pending = null;
    });
  }
  if (!kept.history && !kept.week && state.pending) await state.pending;
  const now = load();
  state.merged ??= mergeNews(now.history?.events ?? [], now.week?.events ?? [], now.week?.span ?? null);
  return { events: state.merged, weekAt: now.week?.fetchedAt ?? null, historyAt: now.history?.fetchedAt ?? null, error: state.error };
}
