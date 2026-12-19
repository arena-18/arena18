"use client";

import { useCallback, useEffect, useState } from "react";
import { SYMBOLS } from "@/lib/market/symbols";
import { TRADE_HEADER } from "@/lib/trading/live";

// Settings: older minute history from Databento for backtests, on each person's own account. What is
// kept for each market, the markets and years to add, what Databento asks
// for them (free to check), and buying only on the trader's own click, with
// the price agreed sent along so the server refuses a higher one.

interface Span {
  first: number;
  last: number;
}
interface Job {
  state: "running" | "done" | "failed" | "cancelled";
  symbols: string[];
  current: string | null;
  done: number;
  total: number;
  minutes: number;
  cost: number;
  errors: string[];
}
interface Status {
  configured: boolean;
  job: Job | null;
  kept: { symbol: string; span: Span | null }[];
}
interface Quote {
  plans: { symbol: string; start: number; end: number }[];
  total: number;
  bySymbol: { symbol: string; cost: number }[];
  /** What was asked, so a changed choice needs a new price */
  key: string;
}

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const YEARS = [1, 2, 3, 5];
const DEFAULT_MARKETS = ["MNQ", "MES"];
const dollars = (n: number) => `$${n.toFixed(2)}`;

async function post<T>(action: string, body: unknown): Promise<T & { ok: boolean; error?: string }> {
  const response = await fetch(`/api/history/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
    body: JSON.stringify(body),
  });
  return response.json();
}

export function HistoryImport({ refreshKey = 0 }: { refreshKey?: number }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [markets, setMarkets] = useState<string[]>(DEFAULT_MARKETS);
  const [years, setYears] = useState(2);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    const reply = (await fetch("/api/history/status").then((r) => r.json())) as Status & { ok: boolean };
    if (reply.ok) setStatus(reply);
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load, refreshKey]);
  const running = status?.job?.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 2_000);
    return () => clearInterval(timer);
  }, [running, load]);

  const key = `${[...markets].sort().join(",")}:${years}`;
  const fresh = quote?.key === key ? quote : null;
  const toggle = (symbol: string) => setMarkets((list) => (list.includes(symbol) ? list.filter((s) => s !== symbol) : [...list, symbol]));
  const check = async () => {
    setBusy(true);
    setProblem(null);
    const reply = await post<Omit<Quote, "key">>("cost", { symbols: markets, years }).catch(() => ({ ok: false, error: "The app could not be reached." }) as const);
    setBusy(false);
    if (!reply.ok || !("total" in reply)) return setProblem(reply.error ?? "No price came back.");
    setQuote({ ...reply, key });
  };
  const buy = async () => {
    if (!fresh) return;
    if (!window.confirm(`Buy ${years} year${years === 1 ? "" : "s"} of 1-minute history for ${fresh.plans.map((p) => p.symbol).join(", ")} from Databento for about ${dollars(fresh.total)}? It is charged to your Databento account (its free credits first).`)) return;
    setBusy(true);
    setProblem(null);
    const reply = await post<object>("import", { symbols: markets, years, agreedCost: Math.ceil(fresh.total * 100) / 100 }).catch(() => ({ ok: false, error: "The app could not be reached." }));
    setBusy(false);
    if (!reply.ok) setProblem(reply.error ?? "It did not start.");
    setQuote(null);
    void load();
  };

  if (!status) return <p className="text-xs text-muted">Reading what is kept…</p>;
  const job = status.job;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {status.kept
          .filter((k) => k.span)
          .map((k) => (
            <span key={k.symbol}>
              <span className="font-semibold">{k.symbol}</span>
              <span className="text-muted">
                {" "}
                from {day.format(k.span!.first * 1000)} ({Math.round((k.span!.last - k.span!.first) / 86_400)} days)
              </span>
            </span>
          ))}
        {!status.kept.some((k) => k.span) && <span className="text-muted">No history kept yet. Backtests run on simulated prices until there is.</span>}
      </div>

      {!status.configured ? null : (
        <>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">Markets</span>
            <div className="flex flex-wrap gap-1">
              {SYMBOLS.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  aria-pressed={markets.includes(s.symbol)}
                  onClick={() => toggle(s.symbol)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${markets.includes(s.symbol) ? "bg-text text-surface" : "bg-surface-2 text-muted hover:text-text"}`}
                >
                  {s.symbol}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted">Years back</span>
            <div role="radiogroup" aria-label="Years back" className="flex gap-0.5 rounded-lg bg-surface-2 p-0.5">
              {YEARS.map((y) => (
                <button
                  key={y}
                  type="button"
                  role="radio"
                  aria-checked={years === y}
                  onClick={() => setYears(y)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold ${years === y ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}
                >
                  {y}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => void check()} disabled={busy || running || !markets.length} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:bg-surface-2 disabled:opacity-40">
              Check the price
            </button>
          </div>
          {fresh && (
            <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-xs">
              {fresh.plans.length === 0 ? (
                <p className="text-muted">Those years are already kept for every market picked.</p>
              ) : (
                <>
                  <ul className="flex flex-col gap-0.5 tabular">
                    {fresh.bySymbol.map(({ symbol, cost }) => {
                      // A market can have more than one stretch to fill (an import stopped part way)
                      const own = fresh.plans.filter((p) => p.symbol === symbol);
                      return (
                        <li key={symbol} className="flex justify-between gap-2">
                          <span>
                            <span className="font-semibold">{symbol}</span>
                            <span className="text-muted">
                              {" "}
                              {day.format(own[0].start * 1000)} to {day.format(own[own.length - 1].end * 1000)}
                              {own.length > 1 ? `, the ${own.length} stretches not kept yet` : ""}
                            </span>
                          </span>
                          <span>{dollars(cost)}</span>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="font-semibold">Databento asks {dollars(fresh.total)} in all, taken from your free credits first.</p>
                  <button type="button" onClick={() => void buy()} disabled={busy || running} className="self-start rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-text disabled:opacity-40">
                    Buy and keep it for {dollars(fresh.total)}
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {job && (
        <div className="flex flex-col gap-1 rounded-xl bg-surface-2 px-3 py-2 text-xs">
          <span className="font-semibold">
            {job.state === "running" ? `Importing ${job.current ?? ""}…` : job.state === "done" ? "Import finished" : job.state === "cancelled" ? "Import stopped" : "Import failed"}
            <span className="font-normal text-muted">
              {" "}
              · {job.done} of {job.total} months · {job.minutes.toLocaleString("en-US")} minutes added · {dollars(job.cost)}
            </span>
          </span>
          <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
            <div className="h-full bg-text" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} />
          </div>
          {job.errors.map((e) => (
            <span key={e} className="text-loss">
              {e}
            </span>
          ))}
          {running && (
            <button type="button" onClick={() => void post("cancel", {}).then(() => load())} className="self-start rounded-lg px-2 py-0.5 font-semibold text-muted hover:text-text">
              Stop
            </button>
          )}
        </div>
      )}
      {problem && <p className="text-xs text-loss">{problem}</p>}
    </div>
  );
}
