import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { Bar } from "@/lib/market/types";
import { dataFile } from "./dataDir";

// Server only. ProjectX keeps 1-minute bars for about 60 days, so this keeps
// them for longer, for practising old sessions and longer minute charts (and
// holds older minutes imported from Databento, history/databento.ts): one
// gzipped file per market and month, .data/bars/<SYMBOL>/<YYYY-MM>.json.gz,
// each a list of [time, open, high, low, close, volume] in time order (months
// by UTC). Filled in by the server every few hours (startBarArchive) from the
// same history the charts load, so contract rolls are stitched the same way.

type Row = [number, number, number, number, number, number];

const marketDir = (symbol: string) => dataFile("bars", symbol);
const monthOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 7);
const toRow = (b: Bar): Row => [b.time, b.open, b.high, b.low, b.close, b.volume];
const toBar = ([time, open, high, low, close, volume]: Row): Bar => ({ time, open, high, low, close, volume });

function readMonth(symbol: string, month: string): Row[] {
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ path.join(marketDir(symbol), `${month}.json.gz`));
    return JSON.parse(zlib.gunzipSync(raw).toString("utf8")) as Row[];
  } catch {
    return [];
  }
}

function writeMonth(symbol: string, month: string, rows: Row[]): void {
  const dir = marketDir(symbol);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(/*turbopackIgnore: true*/ dir, `${month}.json.gz`);
  fs.writeFileSync(`${file}.tmp`, zlib.gzipSync(JSON.stringify(rows)));
  fs.renameSync(`${file}.tmp`, file);
}

/** The months kept for a market, oldest first */
export function monthsKept(symbol: string): string[] {
  try {
    return fs
      .readdirSync(/*turbopackIgnore: true*/ marketDir(symbol))
      .filter((f) => /^\d{4}-\d{2}\.json\.gz$/.test(f))
      .map((f) => f.slice(0, 7))
      .sort();
  } catch {
    return [];
  }
}

/** Bars by the month (UTC) they fall in; pushed, not copied, as a month holds some 30,000 */
function groupByMonth(bars: Bar[]): Map<string, Bar[]> {
  const byMonth = new Map<string, Bar[]>();
  for (const bar of bars) {
    const month = monthOf(bar.time);
    let list = byMonth.get(month);
    if (!list) byMonth.set(month, (list = []));
    list.push(bar);
  }
  return byMonth;
}

/**
 * Keeps closed 1-minute bars: each month's file gains the new minutes, and a
 * minute seen again takes the newer reading. Months with nothing new are left
 * alone. Returns how many minutes were added or changed.
 */
export function archiveMinutes(symbol: string, bars: Bar[]): number {
  const byMonth = groupByMonth(bars);
  let changed = 0;
  for (const [month, incoming] of byMonth) {
    const rows = new Map(readMonth(symbol, month).map((row) => [row[0], row]));
    let here = 0;
    for (const bar of incoming) {
      const row = toRow(bar);
      const old = rows.get(bar.time);
      if (old && old.every((v, i) => v === row[i])) continue;
      rows.set(bar.time, row);
      here += 1;
    }
    if (here === 0) continue;
    writeMonth(symbol, month, [...rows.values()].sort((a, b) => a[0] - b[0]));
    changed += here;
  }
  return changed;
}

/**
 * Adds minutes from another source (an imported history) only where none is
 * kept, so the minutes ProjectX gave (stitched the app's own way) always win.
 * Returns how many were added.
 */
export function fillMinutes(symbol: string, bars: Bar[]): number {
  const byMonth = groupByMonth(bars);
  let added = 0;
  for (const [month, incoming] of byMonth) {
    const rows = new Map(readMonth(symbol, month).map((row) => [row[0], row]));
    let here = 0;
    for (const bar of incoming) {
      if (rows.has(bar.time)) continue;
      rows.set(bar.time, toRow(bar));
      here += 1;
    }
    if (here === 0) continue;
    writeMonth(symbol, month, [...rows.values()].sort((a, b) => a[0] - b[0]));
    added += here;
  }
  return added;
}

/** Kept 1-minute bars of a market from `from` up to (not including) `to`, unix seconds */
export function readMinutes(symbol: string, from: number, to: number): Bar[] {
  const first = monthOf(from);
  const last = monthOf(Math.max(from, to - 1));
  const out: Bar[] = [];
  for (const month of monthsKept(symbol)) {
    if (month < first || month > last) continue;
    for (const row of readMonth(symbol, month)) if (row[0] >= from && row[0] < to) out.push(toBar(row));
  }
  return out;
}

/** A month's kept minutes, as bars */
export function monthMinutes(symbol: string, month: string): Bar[] {
  return readMonth(symbol, month).map(toBar);
}

/** A stamp that changes whenever a market's kept months change, for caching what is worked out from them */
export function archiveStamp(symbol: string): string {
  return monthsKept(symbol)
    .map((month) => {
      try {
        const stat = fs.statSync(/*turbopackIgnore: true*/ path.join(marketDir(symbol), `${month}.json.gz`));
        return `${month}:${stat.size}:${stat.mtimeMs}`;
      } catch {
        return month;
      }
    })
    .join(",");
}

/** The first and last minute kept for a market (unix seconds), or null when none are */
export function archiveSpan(symbol: string): { first: number; last: number } | null {
  const months = monthsKept(symbol);
  if (!months.length) return null;
  const first = readMonth(symbol, months[0])[0]?.[0];
  const lastRows = readMonth(symbol, months[months.length - 1]);
  const last = lastRows[lastRows.length - 1]?.[0];
  return first === undefined || last === undefined ? null : { first, last };
}

// ── Filling it in ──

/** How often the server adds the latest minutes */
const ARCHIVE_EVERY_MS = 6 * 3_600_000;
/** Minutes asked for once a market's archive is up to date: about two trading days */
const RECENT_MINUTES = 3_000;

const kept = globalThis as typeof globalThis & { sinktradesBarArchive?: { timer: ReturnType<typeof setInterval>; running: boolean } };

/**
 * Adds every charted market's latest closed minutes to the archive now and
 * every few hours: all 60 days the first time, the last two days after. Only
 * with ProjectX as the live feed. Started once, from the server's startup hook.
 */
export function startBarArchive(symbols: () => string[], load: (symbol: string, recent?: number) => Promise<Bar[]>): void {
  if (kept.sinktradesBarArchive) return;
  const state = { timer: setInterval(() => void run(), ARCHIVE_EVERY_MS), running: false };
  kept.sinktradesBarArchive = state;
  const run = async () => {
    if (state.running) return;
    state.running = true;
    try {
      for (const symbol of symbols()) {
        try {
          const span = archiveSpan(symbol);
          const upToDate = span !== null && Date.now() / 1000 - span.last < 2 * 86_400;
          const bars = await load(symbol, upToDate ? RECENT_MINUTES : undefined);
          // The minute still forming is left for the next run
          const closed = bars.filter((b) => b.time + 60 <= Date.now() / 1000);
          archiveMinutes(symbol, closed);
        } catch (error) {
          console.warn(`Archiving ${symbol} minutes failed`, error instanceof Error ? error.message : error);
        }
      }
    } finally {
      state.running = false;
    }
  };
  // A minute after the server starts, once the charts' own first loads are done
  setTimeout(() => void run(), 60_000);
}
