import type { Bar } from "@/lib/market/types";
import { fillMinutes, monthMinutes, monthsKept, readMinutes } from "../barArchive";

// Server only. Older 1-minute bars bought from Databento (asked for 1 Oct
// 2026: ProjectX keeps only 60 days, and practice wants years), kept in the
// same monthly archive as ProjectX's minutes (barArchive.ts) and only where
// none is kept, so ProjectX's always win.
//
// Databento's historical HTTP API, as documented (read 1 Oct 2026):
// https://databento.com/docs/api-reference-historical. Basic auth with the
// key as the user name; dataset GLBX.MDP3 (CME Globex); schema ohlcv-1m, bars
// stamped at the start of their minute and none for a minute without a trade;
// continuous symbols such as MNQ.v.0 (the contract with the most volume the
// day before, unadjusted prices), which roll a day apart from this app's own
// stitching (rolls.ts: the most volume that day). Data is paid for by what is
// sent; metadata.get_cost says what a request costs and is free.
//
// The key lives in .env.local (DATABENTO_API_KEY), which the trader fills
// in. It is read only here, never logged, and never sent anywhere but
// Databento.

const BASE = "https://hist.databento.com/v0";
const DATASET = "GLBX.MDP3";
const SCHEMA = "ohlcv-1m";
/** ProjectX serves this many days of minutes; imports stop short of them */
const PROJECTX_DAYS = 59;
/** Months asked of Databento at once during an import */
const IMPORT_AT_ONCE = 4;
const DAY = 86_400;

export function databentoConfigured(): boolean {
  return Boolean(process.env.DATABENTO_API_KEY?.trim());
}

function authHeader(): string {
  const key = process.env.DATABENTO_API_KEY?.trim();
  if (!key) throw new Error("Paste your Databento key in Settings first.");
  return `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
}

/** Databento's continuous symbol for one of this app's markets: the front month by volume */
export const continuousSymbol = (symbol: string) => `${symbol}.v.0`;

const iso = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 19);
const floorDay = (unix: number) => Math.floor(unix / DAY) * DAY;

/** Databento's own words for a failed request, from the JSON body it sends with one */
async function failure(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown };
    const detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail ?? "");
    return `Databento ${response.status}: ${detail}`.slice(0, 300);
  } catch {
    return `Databento ${response.status}`;
  }
}

export interface ImportPlan {
  symbol: string;
  /** Unix seconds, whole UTC days: the years asked for, up to what is kept already */
  start: number;
  end: number;
}

const monthName = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 7);
const previousMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

/** Where the newest unbroken run of kept months begins (ProjectX's minutes, and any old ones joined up to them), unix seconds */
function keptRunStart(symbol: string): number | null {
  const months = monthsKept(symbol);
  if (!months.length) return null;
  let first = months.length - 1;
  while (first > 0 && months[first - 1] === previousMonth(months[first])) first -= 1;
  return monthMinutes(symbol, months[first])[0]?.time ?? null;
}

/**
 * What importing `years` of history would add for each market: every month
 * from then up to the kept minutes' newest run (or ProjectX's 60 days) that
 * holds no kept minute yet, back-to-back months as one stretch. So an import
 * stopped part way is taken up where it left off, nothing bought twice.
 */
export function importPlans(symbols: readonly string[], years: number, now = Date.now() / 1000): ImportPlan[] {
  const start = floorDay(now - years * 365.25 * DAY);
  return symbols.flatMap((symbol): ImportPlan[] => {
    const end = floorDay(Math.min(keptRunStart(symbol) ?? Infinity, now - PROJECTX_DAYS * DAY));
    if (end <= start) return [];
    const kept = new Set(monthsKept(symbol));
    // A kept month is skipped, except the days of the run's first month before it starts
    const missing = monthsOf(start, end).filter(([from, to]) => !kept.has(monthName(from)) || readMinutes(symbol, from, to).length === 0);
    const plans: ImportPlan[] = [];
    for (const [from, to] of missing) {
      const last = plans[plans.length - 1];
      if (last && last.end === from) last.end = to;
      else plans.push({ symbol, start: from, end: to });
    }
    return plans;
  });
}

/** What Databento would charge for these imports, in dollars (asking is free) */
export async function costOf(plans: readonly ImportPlan[]): Promise<{ total: number; bySymbol: { symbol: string; cost: number }[] }> {
  const bySymbol: { symbol: string; cost: number }[] = [];
  for (const plan of plans) {
    const query = new URLSearchParams({
      dataset: DATASET,
      symbols: continuousSymbol(plan.symbol),
      schema: SCHEMA,
      stype_in: "continuous",
      start: iso(plan.start),
      end: iso(plan.end),
    });
    const response = await fetch(`${BASE}/metadata.get_cost?${query}`, { headers: { Authorization: authHeader() } });
    if (!response.ok) throw new Error(await failure(response));
    const cost = Number(await response.text());
    if (!Number.isFinite(cost)) throw new Error("Databento sent a price this app could not read.");
    // A market's stretches add up to one price
    const known = bySymbol.find((b) => b.symbol === plan.symbol);
    if (known) known.cost += cost;
    else bySymbol.push({ symbol: plan.symbol, cost });
  }
  return { total: bySymbol.reduce((sum, s) => sum + s.cost, 0), bySymbol };
}

/** Databento's CSV of 1-minute bars (prices written out, times in nanoseconds) as this app's bars */
export function parseBars(csv: string): Bar[] {
  const lines = csv.split("\n");
  const header = lines[0]?.split(",") ?? [];
  const at = (name: string) => header.indexOf(name);
  const [t, o, h, l, c, v] = [at("ts_event"), at("open"), at("high"), at("low"), at("close"), at("volume")];
  if ([t, o, h, l, c, v].some((i) => i < 0)) throw new Error("Databento's file was not the 1-minute bars expected.");
  const bars: Bar[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cells = line.split(",");
    const bar = {
      // Nanoseconds since 1970, whole minutes: the seconds are all but the last nine digits
      time: Number(cells[t].slice(0, -9)),
      open: Number(cells[o]),
      high: Number(cells[h]),
      low: Number(cells[l]),
      close: Number(cells[c]),
      volume: Number(cells[v]),
    };
    if ([bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) bars.push(bar);
  }
  return bars;
}

/** One stretch of 1-minute bars from Databento: [start, end) */
async function fetchBars(symbol: string, start: number, end: number): Promise<Bar[]> {
  const body = new URLSearchParams({
    dataset: DATASET,
    symbols: continuousSymbol(symbol),
    schema: SCHEMA,
    stype_in: "continuous",
    start: iso(start),
    end: iso(end),
    encoding: "csv",
    compression: "none",
    pretty_px: "true",
  });
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${BASE}/timeseries.get_range`, { method: "POST", headers: { Authorization: authHeader() }, body });
    if (response.status === 429 && attempt < 5) {
      const wait = Number(response.headers.get("retry-after")) || 2;
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      continue;
    }
    if (!response.ok) throw new Error(await failure(response));
    return parseBars(await response.text());
  }
}

/** Each month (UTC) of a stretch, as [from, to) */
export function monthsOf(start: number, end: number): [number, number][] {
  const out: [number, number][] = [];
  let from = start;
  while (from < end) {
    const d = new Date(from * 1000);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
    const to = Math.min(next, end);
    out.push([from, to]);
    from = to;
  }
  return out;
}

// ── The import, one at a time, in the background ──

export interface ImportJob {
  state: "running" | "done" | "failed" | "cancelled";
  symbols: string[];
  current: string | null;
  /** Months fetched, of all */
  done: number;
  total: number;
  /** Minutes added to the archive */
  minutes: number;
  /** What Databento said it would cost when it was started */
  cost: number;
  errors: string[];
  startedAt: number;
  finishedAt: number | null;
}

const kept = globalThis as typeof globalThis & { sinktradesImport?: { job: ImportJob | null; cancel: boolean } };
const state = (kept.sinktradesImport ??= { job: null, cancel: false });

export function importJob(): ImportJob | null {
  return state.job;
}

export function cancelImport(): void {
  if (state.job?.state === "running") state.cancel = true;
}

/**
 * Imports the plans' minutes month by month, after checking the price again:
 * refused if Databento now asks more than the trader agreed to.
 */
export async function startImport(plans: readonly ImportPlan[], agreedCost: number): Promise<{ ok: true } | { ok: false; error: string }> {
  if (state.job?.state === "running") return { ok: false, error: "An import is already running." };
  if (!plans.length) return { ok: false, error: "Nothing to import: those years are already kept." };
  const { total } = await costOf(plans);
  if (total > agreedCost + 0.005) return { ok: false, error: `Databento now asks $${total.toFixed(2)}, more than the $${agreedCost.toFixed(2)} you agreed to. Check the price again.` };
  // Each market's newest months first, so a stopped import has the most recent years
  const months = plans
    .flatMap((plan) => monthsOf(plan.start, plan.end).map(([from, to]) => ({ symbol: plan.symbol, from, to })))
    .sort((a, b) => (a.symbol === b.symbol ? b.from - a.from : plans.findIndex((p) => p.symbol === a.symbol) - plans.findIndex((p) => p.symbol === b.symbol)));
  const job: ImportJob = { state: "running", symbols: plans.map((p) => p.symbol), current: null, done: 0, total: months.length, minutes: 0, cost: total, errors: [], startedAt: Date.now(), finishedAt: null };
  state.job = job;
  state.cancel = false;
  // A few months asked at once: each reply takes Databento several seconds, and its limits allow far more
  let next = 0;
  const worker = async () => {
    while (job.state === "running") {
      if (state.cancel) {
        job.state = "cancelled";
        return;
      }
      const month = months[next++];
      if (!month) return;
      job.current = month.symbol;
      try {
        // Fetched first: `job.minutes +=` around an await would add to a total read before it, losing other workers' counts
        const bars = await fetchBars(month.symbol, month.from, month.to);
        job.minutes += fillMinutes(month.symbol, bars);
      } catch (error) {
        job.errors.push(`${month.symbol} ${iso(month.from).slice(0, 7)}: ${error instanceof Error ? error.message : "failed"}`);
        // Something wrong with the key or the account stops it, rather than paying for nothing
        if (job.errors.length >= 5) job.state = "failed";
      }
      job.done += 1;
    }
  };
  void Promise.all(Array.from({ length: IMPORT_AT_ONCE }, worker)).then(() => {
    if (job.state === "running") job.state = "done";
    job.current = null;
    job.finishedAt = Date.now();
  });
  return { ok: true };
}
