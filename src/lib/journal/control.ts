import type { Fact } from "./facts";
import { outcomeOf, weekStart } from "./ideas";

// What the trader controls (22 Dec 2026): not whether a trade wins, but whether the plan was kept, whether a loss stayed
// the size it was meant to be and whether a winner was left to its first target. Counts for the week, nothing scored.

/** Past 1R by this much is slippage and fees; further is a stop moved away or a loss held */
const NEAR_ONE = 1.15;
/** A winner out within this share of the way counts as at its target: a tick or two short is the fill */
const NEAR_TARGET = 0.05;

export interface Count {
  yes: number;
  of: number;
  /** Those that were not, oldest first */
  not: Fact[];
}

export interface Control {
  /** The week read, its Monday; the newest one with trades */
  week: string;
  plan: Count;
  losses: Count;
  targets: Count;
}

function count(facts: readonly Fact[], good: (f: Fact) => boolean): Count {
  const not = facts.filter((f) => !good(f));
  return { yes: facts.length - not.length, of: facts.length, not };
}

/** The target it went in with; null where there was none, or it was moved before the first was kept */
export const firstTargetOf = ({ idea }: Fact): number | null => (idea.firstTarget === undefined ? (idea.target ?? null) : idea.firstTarget);

/** Whether a winner got to its first target, its furthest part where it was closed in parts; null where that is not known */
export function reachedTarget(fact: Fact): boolean | null {
  const target = firstTargetOf(fact);
  if (target === null) return null;
  const d = fact.idea.side === "long" ? 1 : -1;
  const way = d * (target - fact.idea.entry);
  if (!(way > 0)) return null;
  const furthest = Math.max(...[fact.idea.exit, ...fact.exits.map((e) => e.price)].map((price) => d * (price - fact.idea.entry)));
  return furthest >= way * (1 - NEAR_TARGET);
}

/** The newest week with trades, up to this one; null with none */
export function controlOf(facts: readonly Fact[]): Control | null {
  const newest = facts.reduce<string | null>((late, f) => (late === null || f.idea.date > late ? f.idea.date : late), null);
  if (newest === null) return null;
  const week = weekStart(newest);
  const own = facts.filter((f) => weekStart(f.idea.date) === week);
  return {
    week,
    plan: count(own.filter((f) => f.kept !== undefined), (f) => f.kept === true),
    losses: count(own.filter((f) => f.idea.r !== null && outcomeOf(f.idea) === "loss"), (f) => f.idea.r! >= -NEAR_ONE),
    targets: count(own.filter((f) => outcomeOf(f.idea) === "win" && reachedTarget(f) !== null), (f) => reachedTarget(f) === true),
  };
}
