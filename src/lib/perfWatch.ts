import { useLayoutEffect } from "react";
import { TRADE_HEADER } from "./trading/live";
import { heldStats } from "./market/barBook";

// The page's stalls (8 Oct 2026, after a live session where the chart froze while the trader managed a trade): a timer
// every 100 ms that comes back late means the page could not answer for that long. Each stall of STALL_MS or more is
// kept with the app's own timed work that ran inside it (performance measures named "sinktrades ...": a chart's
// indicators, the deck's other markets, the scan, a trade's structure), what was on screen, and whether a trade was
// on, and sent to the computer every minute (/api/perf). Timer drift works in Safari, which has no long-task events.

const EVERY_MS = 100;
const STALL_MS = 150;
const SEND_MS = 60_000;

interface Stall {
  at: string;
  ms: number;
  page: string;
  hidden: boolean;
  during: [string, number][];
  /** Every timed piece of work in it, by kind: milliseconds and how many */
  totals?: [string, number, number][];
  /** Not a stall: something the app noted for the log (a chart load that hung or failed, 9 Oct 2026) */
  note?: string;
  /** What the page held then (9 Oct 2026, freezes with little timed work in them): markets and timeframes, their bars,
   * and the memory in use where the browser says (Chrome) */
  held?: number;
  bars?: number;
  heapMb?: number;
}

/** The page's load at a stall, for telling a freeze from cleaning up memory */
function load(): Pick<Stall, "held" | "bars" | "heapMb"> {
  const { held, bars } = heldStats();
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return { held, bars, ...(memory ? { heapMb: Math.round(memory.usedJSHeapSize / 1_048_576) } : {}) };
}

let started = false;
const stalls: Stall[] = [];
const measures: { name: string; start: number; end: number }[] = [];

export function startPerfWatch(): void {
  if (started || typeof window === "undefined" || typeof performance === "undefined") return;
  started = true;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name.startsWith("sinktrades")) measures.push({ name: e.name.slice(11), start: e.startTime, end: e.startTime + e.duration });
      // Only the last minute or so is ever looked at
      if (measures.length > 2_000) measures.splice(0, measures.length - 1_000);
    }).observe({ type: "measure", buffered: false });
  } catch {
    // Without measure events the stalls are still kept, just without what ran
  }
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - EVERY_MS;
    last = now;
    // A hidden tab's timers are slowed by the browser on purpose: not a stall
    if (late < STALL_MS || document.hidden) return;
    const from = now - late - EVERY_MS;
    const all = measures.filter((m) => m.end >= from && m.start <= now).map((m): [string, number] => [m.name, Math.round(m.end - m.start)]);
    // The largest 20, and all of them summed by kind (13 Oct 2026: the first 20 hid what came after them in a long stall)
    const during = [...all].sort((a, b) => b[1] - a[1]).slice(0, 20);
    const sums = new Map<string, [number, number]>();
    for (const [name, ms] of all) {
      const kind = name.split(" ")[0];
      const sum = sums.get(kind) ?? [0, 0];
      sums.set(kind, [sum[0] + ms, sum[1] + 1]);
    }
    const totals = [...sums].map(([kind, [ms, n]]): [string, number, number] => [kind, ms, n]).sort((a, b) => b[1] - a[1]);
    stalls.push({ at: new Date().toISOString(), ms: Math.round(late), page: location.pathname, hidden: document.hidden, during, totals, ...load() });
    if (stalls.length > 200) stalls.shift();
  }, EVERY_MS);
  const send = (closing = false) => {
    if (!stalls.length) return;
    const body = JSON.stringify({ stalls: stalls.splice(0, stalls.length) });
    void fetch("/api/perf", { method: "POST", headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" }, body, keepalive: closing && body.length < 60_000 }).catch(() => {});
  };
  setInterval(() => send(), SEND_MS);
  window.addEventListener("pagehide", () => send(true));
}

/** Keeps a line in the stall log, sent with the stalls: for something that went wrong without freezing the page */
export function note(text: string): void {
  if (typeof window === "undefined") return;
  stalls.push({ at: new Date().toISOString(), ms: 0, page: location.pathname, hidden: document.hidden, during: [], note: text.slice(0, 1_500) });
  if (stalls.length > 200) stalls.shift();
}

/** Times `work` as a "sinktrades <name>" measure, for the stall log and the browser's performance tools */
export function timed<T>(name: string, work: () => T): T {
  const start = performance.now();
  try {
    return work();
  } finally {
    performance.measure(`sinktrades ${name}`, { start, end: performance.now() });
  }
}

/**
 * Times a component's render and commit, its children's included: from its render starting to its layout effect, as a
 * "sinktrades commit <name>" measure (React's own Profiler does nothing in a production build)
 */
export function useCommitTimer(name: string): void {
  // eslint-disable-next-line react-hooks/purity -- a timestamp for the stall log, not something the render reads
  const start = performance.now();
  useLayoutEffect(() => {
    performance.measure(`sinktrades commit ${name}`, { start, end: performance.now() });
  });
}
