// What a change in a market's position sounds like (2 Dec 2026, trade management stage 4): in or added to, out at a
// gain, out at a loss, or out about where it went in. Read from the position before and after, so it works the same
// for paper and for a real account, whose fills come later than its position.

export type FillSound = "entry" | "win" | "loss" | "flat";

export interface Held {
  /** Signed: positive is long */
  qty: number;
  avg: number;
}

/**
 * The sound for a position going from `before` to `after`, or null when nothing changed. A position closed or cut is
 * judged at `exitPrice` (the newest fill, else the price) against the average it was held at: a tick or more its way
 * is a gain, a tick or more against it a loss, anything closer about even. A reverse sounds as its exit.
 */
export function soundFor(before: Held | null, after: Held | null, exitPrice: number | null, tick: number): FillSound | null {
  const was = before?.qty ?? 0;
  const now = after?.qty ?? 0;
  if (was === now) return null;
  if (was === 0 || (Math.sign(now) === Math.sign(was) && Math.abs(now) > Math.abs(was))) return "entry";
  if (!before || exitPrice === null) return "flat";
  const made = Math.sign(was) * (exitPrice - before.avg);
  // Half a tick's leeway, as prices come in floating point
  if (made >= tick * 0.5) return "win";
  if (made <= -tick * 0.5) return "loss";
  return "flat";
}
