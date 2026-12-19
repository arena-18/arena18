import type { Bar } from "../market/types";

// Pine scripts run once per bar and carry state forward. Indicators ported
// that way would have to replay the whole chart on every price tick, so this
// keeps the state reached at the last closed bar and only replays what is new.
// A chart replay steps back as well as forward, so a few earlier states are
// kept near the end too, and a step back starts from the nearest of them.

export interface BarEngine<S> {
  create(): S;
  /** Advances the state by one bar. `live` marks the still-forming last bar. */
  step(state: S, index: number, live: boolean): void;
  /**
   * False while a closed bar's inputs may still change (for example another
   * market's bar for the same minute has not been delivered yet). Such bars
   * are replayed on every run instead of being baked into the kept state.
   */
  isFinal?(index: number): boolean;
  /**
   * A copy of the state, made on every run for the forming bar: an engine
   * with a large state gives one written out by hand, several times quicker
   * than structuredClone (5 Oct 2026, as copying GXV's panes was most of each
   * price update's work). Default structuredClone.
   */
  clone?(state: S): S;
}

interface Entry {
  firstTime: number;
  startIndex: number;
  /** Bars before this index have been stepped through as closed */
  processed: number;
  state: unknown;
  /** Copies of the state at earlier `processed` points near the end, oldest first */
  checkpoints: { processed: number; state: unknown }[];
}

/**
 * Enough for every chart's indicators on each market of the group, so flipping back to one picks up where it was.
 * GXV alone keeps about 15 a market with its crack radar (5 Oct 2026: 48 then made three charts and the warm-up
 * push each other's states out, so switching market started GXV from nothing and froze the page). 200 until 22 Oct
 * 2026: the Scan's markets, the deck's and the charts' pushed each other out, and every Scan run worked GXV out from
 * nothing (about 80 ms, a hitch every few seconds)
 */
const MAX_ENTRIES = 500;
/** A copy of the state is kept every this many bars, for the last few of them */
const CHECKPOINT_EVERY = 120;
const CHECKPOINTS_KEPT = 10;
const cache = new Map<string, Entry>();

/**
 * A time limit on the bars stepped (2 Nov 2026: timeframe switches slow on every pane, GXV's first run on a
 * timeframe 100-500 ms a chart, about 1.5 s on 1m, and three charts at once): while one is set, `runIncremental` stops
 * stepping once it has passed, keeping how far it got, and the run is marked short, its result of no use. Checked every
 * DEADLINE_EVERY steps.
 */
let deadline: { at: number; short: boolean } | null = null;
const DEADLINE_EVERY = 64;
/** Thrown by a run cut short, and caught by `withDeadline` */
const CUT = new Error("cut short by withDeadline");

/**
 * Runs `work` with the bars it steps held to `ms`: `done` when nothing was cut short (its result is then exactly what it
 * would have been), else the steps made so far are kept, `work` stops where it was cut, and the next run picks up there.
 * Whatever a run cut short throws is taken as not done.
 */
export function withDeadline<T>(ms: number, work: () => T): { done: true; result: T } | { done: false } {
  const outer = deadline;
  const mine = { at: performance.now() + ms, short: false };
  deadline = mine;
  try {
    const result = work();
    return mine.short ? { done: false } : { done: true, result };
  } catch (error) {
    if (mine.short) return { done: false };
    throw error;
  } finally {
    deadline = outer;
  }
}

/**
 * State after stepping through bars `startIndex..last`, with the last bar
 * stepped as live. `key` must change whenever anything that affects the
 * result changes (symbol, timeframe, settings, which related data is loaded).
 */
export function runIncremental<S>(
  key: string,
  bars: Bar[],
  startIndex: number,
  engine: BarEngine<S>,
): S {
  const copy = (state: unknown) => (engine.clone ? engine.clone(state as S) : structuredClone(state));
  const last = bars.length - 1;
  let entry = cache.get(key);
  // State replayed from further back is still valid; from later is not
  if (entry && (entry.firstTime !== bars[0].time || entry.startIndex > startIndex)) entry = undefined;
  // The chart ends earlier than before (a replay stepping back): from the nearest kept state at or before its end
  if (entry && entry.processed > last) {
    let checkpoint: Entry["checkpoints"][number] | undefined;
    for (const c of entry.checkpoints) if (c.processed <= last) checkpoint = c;
    entry = checkpoint && {
      ...entry,
      processed: checkpoint.processed,
      state: copy(checkpoint.state),
      checkpoints: entry.checkpoints.filter((c) => c.processed <= checkpoint.processed),
    };
  }
  if (!entry) {
    entry = { firstTime: bars[0].time, startIndex, processed: startIndex, state: engine.create(), checkpoints: [] };
  }
  // Refresh insertion order so the least recently used entry is evicted first
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);

  const state = entry.state as S;
  let next = entry.processed;
  // Looked at every DEADLINE_EVERY steps, so a run with fewer to go always finishes and each run gets somewhere
  const limit = deadline;
  while (next < last && (engine.isFinal?.(next) ?? true)) {
    if (limit && (next - entry.processed) % DEADLINE_EVERY === DEADLINE_EVERY - 1 && performance.now() >= limit.at) {
      limit.short = true;
      entry.processed = next;
      // The rest of the work would only run on a half-stepped state and be thrown away: it stops here
      throw CUT;
    }
    engine.step(state, next, false);
    next += 1;
    if (next % CHECKPOINT_EVERY === 0 && last - next < CHECKPOINT_EVERY * CHECKPOINTS_KEPT) {
      entry.checkpoints.push({ processed: next, state: copy(state) });
      if (entry.checkpoints.length > CHECKPOINTS_KEPT) entry.checkpoints.shift();
    }
  }
  entry.processed = next;

  const live = copy(state) as S;
  for (let i = next; i < last; i++) engine.step(live, i, false);
  engine.step(live, last, true);
  return live;
}

/** For tests: forget everything. */
export function resetIncrementalCache(): void {
  cache.clear();
}
