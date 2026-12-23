import type { Stage } from "../practice/prop/rules";

// What sizing an account for so many full losses means (22 Dec 2026). An evaluation and a funded account are different
// jobs: an evaluation costs its fee, so it can be pushed, and a funded one holds the payouts, so it is sized to last. The
// trader picks how many losses each is sized for; this only says what that number does. Nothing is blocked by it.

/** Full losses each kind of account is sized for until the trader picks */
export const EVAL_LOSSES = 5;
export const FUNDED_LOSSES = 10;
export const LEAST_LOSSES = 2;
export const MOST_LOSSES = 40;

export const clampLosses = (n: number): number => Math.min(MOST_LOSSES, Math.max(LEAST_LOSSES, Math.round(n)));

/** Dollars a trade risks when the drawdown is split into so many full losses */
export const riskOf = (stage: Pick<Stage, "drawdown">, losses: number): number => stage.drawdown.amount / losses;

/** The average win assumed until the trader has a few of their own, in R */
export const USUAL_WIN = 1.5;

const PATHS = 4000;
/** Trades after which an evaluation still going is left as not passed */
const MOST_TRADES = 600;

/** The same draws every time, so a number on screen never flickers */
export function draws(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PassOdds {
  /** The chance it reaches its target before its floor */
  pass: number;
  /** Trades it takes when it does, on average; null when none did */
  trades: number | null;
}

/**
 * A fresh evaluation played from its start, `losses` full losses to its drawdown: the chance it passes, and in how many
 * trades. The floor follows the highest balance a trade closed at and stops at its lock, as the firm's end-of-day one does
 * with a trade a day. Trades are independent, a loss is one R; fees, daily limits and consistency are left out.
 */
export function passOdds(stage: Pick<Stage, "target" | "drawdown">, win: number, winR: number, losses: number): PassOdds | null {
  const { target, drawdown } = stage;
  if (target === null || !(losses > 0) || !(winR > 0)) return null;
  const risk = drawdown.amount / losses;
  const next = draws(18);
  let passed = 0;
  let taken = 0;
  for (let path = 0; path < PATHS; path++) {
    let balance = 0;
    let floor = -drawdown.amount;
    for (let n = 1; n <= MOST_TRADES; n++) {
      balance += next() < win ? winR * risk : -risk;
      // A cent's room for the sums, so the last loss of five is the fifth
      if (balance <= floor + 0.01) break;
      if (balance >= target - 0.01) {
        passed += 1;
        taken += n;
        break;
      }
      if (drawdown.trail !== "static") floor = Math.min(drawdown.lockAt ?? Infinity, Math.max(floor, balance - drawdown.amount));
    }
  }
  return { pass: passed / PATHS, trades: passed ? Math.round(taken / passed) : null };
}
