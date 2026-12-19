import type { Bar } from "./types";

// Inside the minute (13 Dec 2026, a user liked another backtester's 15-second replay; that app builds its 15-second bars
// from 1-minute data too, it says so on its own page). No seconds data is kept, so each real minute is played in four
// 15-second steps along a guessed path through its open, high, low and close: open, the extreme nearer the open, halfway
// across, the other extreme, the close (an up candle of equal reach goes to its low first, a down one to its high). Every
// price on the path traded in that minute, but the order and timing inside it are this app's guess. Fills and results
// are never read from the path: they stay on whole minutes (simulate.ts), so the guess only changes how the replay looks.

/** Seconds in one step inside the minute */
export const QUARTER = 15;
/** Steps in a minute */
export const QUARTERS = 4;

/** The five points of a minute's path: where each of its four 15-second steps starts and ends */
export function minutePath(bar: Pick<Bar, "open" | "high" | "low" | "close">): [number, number, number, number, number] {
  const { open, high, low, close } = bar;
  const toHigh = high - open;
  const toLow = open - low;
  const lowFirst = toLow < toHigh || (toLow === toHigh && close >= open);
  const first = lowFirst ? low : high;
  const second = lowFirst ? high : low;
  return [open, first, (first + second) / 2, second, close];
}

/** A minute as its four 15-second bars, each from one point of its path to the next */
export function quartersOf(bar: Bar): Bar[] {
  const path = minutePath(bar);
  const volume = bar.volume / QUARTERS;
  return [0, 1, 2, 3].map((i) => ({
    time: bar.time + i * QUARTER,
    open: path[i],
    close: path[i + 1],
    high: Math.max(path[i], path[i + 1]),
    low: Math.min(path[i], path[i + 1]),
    volume,
  }));
}

/** A minute as it stood `quarters` steps in (1 to 4): its open, the path's extremes so far, and the point reached */
export function partialMinute(bar: Bar, quarters: number): Bar {
  const q = Math.max(0, Math.min(QUARTERS, Math.round(quarters)));
  if (q >= QUARTERS) return bar;
  const seen = minutePath(bar).slice(0, q + 1);
  return { time: bar.time, open: seen[0], high: Math.max(...seen), low: Math.min(...seen), close: seen[q], volume: (bar.volume * q) / QUARTERS };
}

/** Whole 15-second steps of the minute holding `at` that have passed (0 on a whole minute) */
export function quartersIn(at: number): number {
  return Math.round((at - Math.floor(at / 60) * 60) / QUARTER);
}

const built = new WeakMap<readonly Bar[], Bar[]>();

/** Every minute as its four 15-second bars, worked out once for a list of minutes */
export function quarterBars(minutes: readonly Bar[]): Bar[] {
  let bars = built.get(minutes);
  if (!bars) {
    bars = minutes.flatMap(quartersOf);
    built.set(minutes, bars);
  }
  return bars;
}
