// A market key held is a look, not a switch (11 Dec 2026, the trader on one chart, checking the group's markets for
// SMTs): a quick press of 1-4 switches the chart as before; held, the market shows until the key is let go, then the
// chart goes back to the one it was on. Keys rolled one to the next without letting go are one look, so 2, 3 and 4
// can be run through and the chart still goes back. Timed by the events' own time stamps, as showing another market
// keeps the page busy a moment and a quick tap handled late would read as a hold.

/** A press at least this long is a look */
export const HOLD_TO_LOOK_MS = 300;

export interface Peek<Kept = unknown> {
  /** The market the chart was on, to go back to */
  from: string;
  /** When the first key went down (the event's time stamp) */
  at: number;
  /** The keys down now, by their place on the keyboard */
  keys: string[];
  /** Whatever the market held that a switch drops (its planned box), to put back with it */
  kept: Kept;
}

/** A market key went down while `shown` was on the chart: a look starts, or the one under way takes the key in */
export function peekDown<Kept>(peek: Peek<Kept> | null, code: string, shown: string, at: number, kept: Kept): Peek<Kept> {
  if (!peek) return { from: shown, at, keys: [code], kept };
  return peek.keys.includes(code) ? peek : { ...peek, keys: [...peek.keys, code] };
}

/**
 * A key came up. While another is still down the look goes on; with the last one up it ends: `back` is the market to
 * return to when it was held long enough to be a look, null when it was a tap and the chart stays where it is.
 */
export function peekUp<Kept>(peek: Peek<Kept> | null, code: string, at: number): { peek: Peek<Kept> | null; back: Peek<Kept> | null } {
  if (!peek || !peek.keys.includes(code)) return { peek, back: null };
  const keys = peek.keys.filter((k) => k !== code);
  if (keys.length) return { peek: { ...peek, keys }, back: null };
  return { peek: null, back: at - peek.at >= HOLD_TO_LOOK_MS ? peek : null };
}
