import type { RiskGroup } from "./client";
import type { Slot } from "./sizing";

// Moving accounts between the Risk-Sync legs (10 Oct 2026, the account setup reworked): a leg is its accounts in order,
// the first leading it (the slot's primary, whose fills the engine follows) and the rest following at the same entry.
// An account is in one leg at most; taking out a leg's lead hands the lead to the next account in it.

type Slots = RiskGroup["slots"];

/** A leg's accounts in order, its lead first */
export const membersOf = (slot: Slot): string[] => (slot.primary ? [slot.primary, ...slot.followers] : []);

const slotFrom = (members: string[]): Slot => ({ primary: members[0] ?? "", followers: members.slice(1) });

/** The leg (1-3) an account is in, or null */
export function legOf(slots: Slots, key: string): number | null {
  const index = slots.findIndex((slot) => membersOf(slot).includes(key));
  return index < 0 ? null : index + 1;
}

/**
 * The legs with only the accounts that can trade now (14 Dec 2026: a Combine TopstepX stopped listing was still sized
 * into the trade, at the group's default max, and its orders would have been refused): a leg whose lead is out led by
 * the next account in it
 */
export function onlyListed(slots: Slots, listed: (key: string) => boolean): Slots {
  return slots.map((slot) => slotFrom(membersOf(slot).filter(listed))) as Slots;
}

/** Every account in the group, leg by leg */
export function groupMembers(slots: Slots): string[] {
  return slots.flatMap(membersOf);
}

/** The legs with an account put in a leg (1-3) at its end, or taken out of every leg (null) */
export function moveAccount(slots: Slots, key: string, to: number | null): Slots {
  const lanes = slots.map((slot) => membersOf(slot).filter((k) => k !== key));
  if (to !== null && to >= 1 && to <= 3) lanes[to - 1].push(key);
  return lanes.map(slotFrom) as Slots;
}

/** The legs with an account made its leg's lead */
export function makeLead(slots: Slots, key: string): Slots {
  return slots.map((slot) => {
    const members = membersOf(slot);
    return members.includes(key) ? slotFrom([key, ...members.filter((k) => k !== key)]) : slot;
  }) as Slots;
}

/** Each of these accounts into one leg, in their order, keeping the leg's own accounts ahead of them */
export function moveAll(slots: Slots, keys: readonly string[], to: number): Slots {
  return keys.reduce((acc, key) => moveAccount(acc, key, to), slots);
}

/**
 * Why a group account is not among the accounts read now (3 Nov 2026: a Tradeify evaluation the signed-in Tradovate
 * login no longer listed read "signed out · sign in to Tradovate"): "signed-out" when it is a Tradovate account whose
 * login is not signed in (`logins`, the signed-in logins' ids, the middle of a key "tradovate:<login>:<account>"), else
 * "not-listed": its broker does not list it now (closed, reset to a new account, or moved to another login)
 */
export function whyMissing(key: string, logins: readonly string[]): "signed-out" | "not-listed" {
  const [platform, login] = key.split(":");
  return platform === "tradovate" && !logins.includes(login) ? "signed-out" : "not-listed";
}

/** Where a leg goes in, in words: leg 2 halfway to the stop on two legs, the legs at thirds on three */
export function legPlace(leg: number, count: 2 | 3): string {
  if (leg <= 1) return "at your entry";
  if (leg === 2) return count === 2 ? "halfway to the stop" : "a third of the way to the stop";
  return "two thirds of the way to the stop";
}

/** The accounts a leg can take: those on no leg first, then those on another leg, which it would move from */
export function addable(slots: Slots, keys: readonly string[], leg: number): { key: string; from: number | null }[] {
  const others = keys.map((key) => ({ key, from: legOf(slots, key) })).filter((a) => a.from !== leg);
  return [...others.filter((a) => a.from === null), ...others.filter((a) => a.from !== null)];
}

/** A mirror follower as the server keeps it (src/lib/copy/mirror.ts) */
export interface MirrorFollower {
  key: string;
  ratio: number;
  max: number;
  on: boolean;
}

interface Mirror {
  on: boolean;
  leader: string | null;
  followers: readonly MirrorFollower[];
}

type Dollars = Pick<RiskGroup, "slots" | "accounts" | "riskPerAccount" | "maxContracts">;

/** What an account risks a trade: its own, else the group's */
export const riskOf = (group: Pick<RiskGroup, "accounts" | "riskPerAccount">, key: string): number => group.accounts[key]?.risk ?? group.riskPerAccount;

/**
 * The mirror as the list says it (15 Dec 2026, the trader: an account copied from the Accounts page took its leader's
 * contracts, with no risk of its own, while one on a leg took its own dollars; copied accounts keep risk controls
 * of their own). The first account on leg 1 leads; leg 1's others follow, each at its dollars over the
 * lead's (Lucid at $400 with a lead at $200 copies at ×2), held to what the mirror allows. A trade placed in the broker's
 * platform has no stop the app can see, so the contracts are the lead's times that, not a size worked out from a stop.
 * Accounts on legs 2 and 3 take only trades armed in the app.
 */
export function mirrorFromList(group: Dollars, now: Pick<Mirror, "followers"> | null): { leader: string | null; followers: MirrorFollower[] } {
  const [leader, ...others] = membersOf(group.slots[0]);
  if (!leader) return { leader: null, followers: [] };
  const leadRisk = riskOf(group, leader);
  const followers = others.map((key) => {
    const ratio = leadRisk > 0 ? riskOf(group, key) / leadRisk : 1;
    return {
      key,
      ratio: Math.min(20, Math.max(0.1, Math.round(ratio * 100) / 100)),
      max: group.accounts[key]?.maxContracts ?? now?.followers.find((f) => f.key === key)?.max ?? group.maxContracts ?? 10,
      on: true,
    };
  });
  return { leader, followers };
}

/** Whether the mirror the server runs is the one the list asks for */
export function mirrorInStep(want: { leader: string | null; followers: readonly MirrorFollower[] }, now: Mirror): boolean {
  const flat = (m: { leader: string | null; followers: readonly MirrorFollower[] }) =>
    JSON.stringify([m.leader, m.followers.map((f) => [f.key, f.ratio, f.max, f.on]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))]);
  return now.on && flat(want) === flat({ leader: now.leader, followers: now.followers.filter((f) => f.key !== now.leader) });
}

/**
 * A mirror set up before the list drove it, taken onto the list: its leader made leg 1's lead and its followers put on
 * leg 1 after it, where each has a risk of its own. Null when it cannot be (no leader, or one sitting on leg 2 or 3)
 */
export function adoptMirror(slots: Slots, mirror: Pick<Mirror, "leader" | "followers">): Slots | null {
  if (!mirror.leader) return null;
  const at = legOf(slots, mirror.leader);
  if (at !== null && at !== 1) return null;
  let next = at === null ? moveAccount(slots, mirror.leader, 1) : slots;
  next = makeLead(next, mirror.leader);
  for (const f of mirror.followers) if (f.on && f.key !== mirror.leader && legOf(next, f.key) === null) next = moveAccount(next, f.key, 1);
  return next;
}
