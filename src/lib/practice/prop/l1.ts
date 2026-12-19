import { targetAtR } from "../../trading/positionPlan";
import { legEntries, THIRDS, type Placement } from "../../risksync/sizing";

// Where a prop run with every account on leg 1 puts its stops (29 Oct 2026: the box drawn at the invalidation,
// each account's stop where leg 2 would go, as equal division's leg 1, which a study of payout structures found paid
// most; and accounts kept at the invalidation with a target of their own, one until 2 Nov 2026). Armed, the trade goes in
// as two practice trades from one entry: the tight accounts', its target where the box's is, and the full-stop accounts'
// (`PracticeOrder.wide`).

export interface L1Setup {
  /** Every account's stop at leg 2's entry (a third of the way, or where it is dragged on the box); the box's stop otherwise */
  tight: boolean;
  /**
   * Accounts at the box's stop, their target pinned at this many R of their fill (2 Nov 2026: two at the
   * invalidation and one at L2's entry; one account until then, `account`, still read). `fullKeys` reads either
   */
  full?: { accounts?: string[]; account?: string; targetR: number };
  /**
   * The R of the box (its stop the invalidation) a new box's target starts pinned at during the run's mornings, the last
   * picked on a box there; `BEST_TARGET_R` when absent. The run's own, never the R boxes start at elsewhere
   */
  targetR?: number;
}

/** The accounts a setup keeps at the invalidation, in the order picked */
export const fullKeys = (full: L1Setup["full"] | null | undefined): string[] =>
  !full ? [] : full.accounts?.length ? full.accounts : full.account ? [full.account] : [];

/**
 * The best setup in a study of one long prop run (29 Oct 2026): stops at leg 2's
 * entry with the target 1.5R of the box (about $68,000 in six months, $26,500 stressed, against $21,900 at 1R), and one
 * account at the invalidation at 3R, the mix's best (Topstep slightly ahead; $57,100, the steadiest halves). New runs with
 * every account on leg 1 start with it
 */
export const BEST_TARGET_R = 1.5;
export const BEST_FULL_TARGET_R = 3;

/** The best setup for a run's accounts: Topstep's first account kept at the invalidation, where the run has one */
export function bestL1(accounts: readonly { key: string; plan: string }[]): L1Setup {
  const topstep = accounts.find((a) => a.plan.startsWith("topstep") || a.key.startsWith("topstepx:"));
  return { tight: true, targetR: BEST_TARGET_R, ...(topstep && accounts.length > 1 ? { full: { accounts: [topstep.key], targetR: BEST_FULL_TARGET_R } } : {}) };
}

/** A setup with only the accounts still in `members` kept at the invalidation */
export function withChosen(setup: L1Setup, members: readonly string[]): L1Setup {
  if (!setup.full) return setup;
  const keep = fullKeys(setup.full).filter((key) => members.includes(key));
  const { full, ...rest } = setup;
  return keep.length ? { ...rest, full: { accounts: keep, targetR: full.targetR } } : rest;
}

/** The R a run's new boxes start pinned at */
export const l1StartR = (setup: L1Setup | null | undefined): number => setup?.targetR ?? BEST_TARGET_R;

/** A Risk-Sync group's way in: every account on leg 1 unless set to its legs (29 Oct 2026, the default for live and paper) */
export const onL1 = (group: { structure?: "l1" | "legs" }): boolean => group.structure !== "legs";

/**
 * A group's setup with every account on leg 1: its own, else the best for its accounts (the first Topstep account kept at
 * the invalidation, or `fullFallback`, a paper group's stand-ins for the live group's). Null for a group on its legs
 */
export function groupL1(
  group: { structure?: "l1" | "legs"; l1?: L1Setup; slots: readonly { primary: string; followers: readonly string[] }[] },
  fullFallback: readonly string[] = [],
): L1Setup | null {
  if (!onL1(group)) return null;
  if (group.l1) return group.l1;
  const members = group.slots.flatMap((s) => (s.primary ? [s.primary, ...s.followers] : []));
  const best = bestL1(members.map((key) => ({ key, plan: "" })));
  const stand = fullFallback.filter((key) => members.includes(key));
  return best.full || !stand.length || members.length < 2 ? best : { ...best, full: { accounts: stand, targetR: BEST_FULL_TARGET_R } };
}

export interface L1Split {
  /** The tight accounts' stop: leg 2's entry, or the box's */
  stop: number;
  /** Their target pinned in R of their own stop, where the box's pinned one is; none for a box whose target is free */
  targetR?: number;
  /** The accounts on that stop, the first leading */
  accounts: string[];
  /** The accounts kept at the box's stop, the first leading, and their target */
  full: { accounts: string[]; targetR: number; target: number } | null;
}

/**
 * A box's trade split by the setup: null when there is nothing to split (no setup, no account but the one kept at the
 * invalidation, or a stop on the entry). `entry` is leg 1's price as it goes in, `members` leg 1's accounts in order.
 */
export function l1Split(
  setup: L1Setup | null,
  members: readonly string[],
  box: { entry: number; stop: number; targetR?: number; legs?: Placement },
  entry: number,
  tick: number,
): L1Split | null {
  if (!setup) return null;
  // At least one account stays on the tight stop: with every member picked, the last picked trades it
  const picked = fullKeys(setup.full).filter((key) => members.includes(key));
  const fullAt = picked.length >= members.length ? picked.slice(0, -1) : picked;
  const stop = setup.tight ? legEntries(entry, box.stop, tick, box.legs ?? THIRDS)[1] : box.stop;
  const near = Math.abs(entry - stop);
  if (!(near > 0) || (!setup.tight && !fullAt.length)) return null;
  return {
    stop,
    ...(box.targetR ? { targetR: Math.round(((box.targetR * Math.abs(entry - box.stop)) / near) * 100) / 100 } : {}),
    accounts: members.filter((key) => !fullAt.includes(key)),
    full: fullAt.length ? { accounts: fullAt, targetR: setup.full!.targetR, target: targetAtR(entry, box.stop, setup.full!.targetR, tick) } : null,
  };
}

/**
 * Where an account sits in a group as the pages that sort accounts by leg read it (29 Oct 2026; the Health page, its payouts and the journal kept the legs the group was last set to): with every
 * account on leg 1 each member is on leg 1, the one kept at the invalidation marked `full`; on its legs, the leg it is in
 */
export function laneOf(
  group: { structure?: "l1" | "legs"; l1?: L1Setup; slots: readonly { primary: string; followers: readonly string[] }[] },
  key: string | null,
): { leg: number | null; full: boolean } {
  const index = key ? group.slots.findIndex((s) => s.primary === key || s.followers.includes(key)) : -1;
  if (index < 0) return { leg: null, full: false };
  const setup = groupL1(group);
  return setup ? { leg: 1, full: key !== null && fullKeys(setup.full).includes(key) } : { leg: index + 1, full: false };
}
