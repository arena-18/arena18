import { formatMoney } from "../journal/stats";
import type { Limits } from "./sizing";

// Each account's loss limit a day (25 Oct 2026). Since 3 Dec 2026 only prop runs use it (limits are
// managed on the broker's side); live, paper and other practice have none. Before then: live and paper, an account down its limit since the 18:00 open
// takes no more trades until the next open; a Risk-Sync idea using it is refused whole, on the server as well as the card,
// and the card offers to take the account out of its leg. Practice and prop mornings count each account's own result in
// the session. Open positions keep their stops: it only stops new trades. A limit can be raised or lowered any time,
// the day it was reached too (3 Dec 2026: it had been held from rising that day). At $200 risk and a $50 buffer, $450 is about two full
// losses on one account.

export const DEFAULT_LOSS_LIMIT = 450;

/** An account's loss limit: its own, else the group's, else the default */
export function lossLimitOf(limits: Pick<Limits, "accounts" | "lossLimit"> | undefined, key: string): number {
  return limits?.accounts?.[key]?.lossLimit ?? limits?.lossLimit ?? DEFAULT_LOSS_LIMIT;
}

/** What an account made since the 18:00 open (or in the session): its balance against the day's first, null unknown */
export function dayResult(balance: number | null | undefined, start: number | null | undefined): number | null {
  return typeof balance === "number" && typeof start === "number" ? Math.round((balance - start) * 100) / 100 : null;
}

export interface LimitHit {
  key: string;
  name: string;
  /** Its result today, at or under minus its limit */
  today: number;
  limit: number;
  /** The leg it is in, where known */
  slot?: number;
}

/** The accounts at or past their loss limit, in the order given */
export function limitHits(
  accounts: readonly { key: string; name: string; today: number | null | undefined; slot?: number }[],
  limits: Pick<Limits, "accounts" | "lossLimit"> | undefined,
): LimitHit[] {
  return accounts.flatMap((a) => {
    const limit = lossLimitOf(limits, a.key);
    if (typeof a.today !== "number" || a.today > -limit) return [];
    return [{ key: a.key, name: a.name, today: a.today, limit, ...(a.slot !== undefined ? { slot: a.slot } : {}) }];
  });
}

/** "Lucid ·5521 (L2) is down $462.00 today, past its $450 loss limit" */
export function limitWords(hit: LimitHit): string {
  const leg = hit.slot !== undefined ? ` (L${hit.slot})` : "";
  return `${hit.name}${leg} is down ${formatMoney(-hit.today).replace("-", "")} today, ${hit.today === -hit.limit ? "at" : "past"} its ${formatMoney(hit.limit).replace(/\.00$/, "")} loss limit`;
}

/** The server's refusal of a trade using accounts at their limit */
export function limitRefusal(hits: readonly LimitHit[], session = "the 18:00 open"): string {
  return `${hits.map(limitWords).join("; ")}: no more trades on ${hits.length === 1 ? "it" : "them"} until ${session}. Nothing was sent.`;
}
