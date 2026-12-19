import { appendStalls } from "./perfLog";

// The server's own stalls (9 Oct 2026, after a chart switched from 1m to 5m in a backtest sat at "Loading chart" and a
// cold test copy answered nothing for 48 s while one route worked out the practice cracks): the server is one thread,
// so a long calculation holds up every request, a chart's bars included, and the Risk-Sync engine's timer. A timer
// every 250 ms that comes back a second or more late is kept in the stall log (.data/perf/<date>.jsonl) as page
// "server", with the requests that were being answered then (`busyWith`).

const EVERY_MS = 250;
const LAG_MS = 1_000;

interface Busy {
  busy: Map<number, string>;
  /** Requests that finished lately, with when: a stall is only seen once it is over, by when its request may be done */
  ended: { what: string; at: number }[];
  next: number;
}
const g = globalThis as typeof globalThis & { __sinktradesLagWatch?: boolean; __sinktradesBusy?: Busy };
const state: Busy = (g.__sinktradesBusy ??= { busy: new Map<number, string>(), ended: [], next: 0 } as Busy);

/** Marks a request as being worked on until the returned function is called, for the lag log */
export function busyWith(what: string): () => void {
  const id = state.next++;
  state.busy.set(id, what);
  return () => {
    state.busy.delete(id);
    state.ended.push({ what, at: performance.now() });
    if (state.ended.length > 50) state.ended.shift();
  };
}

export function startLagWatch(): void {
  if (g.__sinktradesLagWatch) return;
  g.__sinktradesLagWatch = true;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - EVERY_MS;
    last = now;
    if (late < LAG_MS) return;
    try {
      const during = [...state.busy.values(), ...state.ended.filter((e) => e.at >= now - late - EVERY_MS).map((e) => e.what)];
      appendStalls([{ at: new Date().toISOString(), ms: Math.round(late), page: "server", hidden: false, during: during.slice(0, 20).map((what) => [what, 0]) }]);
    } catch {
      // The log is a help, never a reason to fail
    }
  }, EVERY_MS).unref?.();
}
