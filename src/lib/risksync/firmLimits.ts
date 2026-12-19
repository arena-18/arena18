import type { LiveAccount } from "../trading/live";
import { guessSetup, type HealthSetup } from "../trading/health";
import { propPlan } from "../practice/prop/firms";
import { lotsAt } from "../practice/prop/rules";
import type { Limits } from "./sizing";

// Prop firm position limits this app knows, used as an account's max when the
// trader has not typed one. Only Topstep so far, from its help centre
// (checked 29 Sep 2026):
//
// - "Trading Combine Parameters": the most contracts held at once, per
//   account, is 5 / 10 / 15 for a $50K / $100K / $150K Combine.
// - "What is the Scaling Plan?": an Express Funded Account's limit rises with
//   its balance, from 2 lots ($50K) or 3 lots ($100K, $150K) below $1,500 up
//   to 5 / 10 / 15 lots. The level is set per session and shown on TopstepX's
//   Risk Settings page; this app cannot read it, so it uses 2 lots, the
//   lowest level of any size. The trader types a higher Max once they have it.
// - Both: micros count 10 to 1 against minis. Topstep may tighten limits
//   during extreme volatility, which this app cannot know.
//
// The account type comes from the TopstepX account name. The two patterns
// below match the names TopstepX gave its accounts when this was written ("50KTC-SKU-V2-...",
// "EXPRESS-V2-CT-..."); another naming falls back to the group's default.

const COMBINE_LOTS: Record<number, number> = { 50: 5, 100: 10, 150: 15 };
const EXPRESS_FLOOR_LOTS = 2;

/** Contracts of each symbol that make one mini lot, for the symbols this app trades */
const PER_LOT: Record<string, number> = {
  NQ: 1,
  ES: 1,
  YM: 1,
  RTY: 1,
  CL: 1,
  RB: 1,
  HO: 1,
  GC: 1,
  SI: 1,
  MNQ: 10,
  MES: 10,
  MYM: 10,
  M2K: 10,
  MCL: 10,
  MGC: 10,
};

/** Contracts of a symbol that make a number of mini lots (micros count 10 to a lot); a symbol this app does not know counts as a mini */
export function contractsForLots(symbol: string, lots: number): number {
  return lots * (PER_LOT[symbol] ?? 1);
}

export interface FirmLimit {
  contracts: number;
  /** Where the number comes from, for a tooltip */
  reason: string;
}

/**
 * A Tradovate account's limit (Lucid, Tradeify; 19 Oct 2026: a $200 risk on a tight stop wanted more than
 * the group's default 10, which these accounts fell back to): from its plan and stage as set on the Health page, else
 * guessed from its name (`guessSetup`), by the plan's lots (`PROP_PLANS`, the firms' pages; checked again 19 Oct 2026:
 * LucidFlex 50K evaluation 4 lots, funded 2 / 3 / 4 from $0 / $1,000 / $2,000 profit; Tradeify Select 50K evaluation 4,
 * funded 2 / 3 / 4 from $0 / $1,500 / $2,000 at the end of a day and kept once reached; Growth 4; micros 10 to a lot).
 * A funded plan's tier is read from the balance at the start of the trading day (`dayStart`, else the balance now, else
 * the lowest tier): the firms raise it only from the next day, so crossing a threshold today never sizes past it
 */
function planLimit(account: Pick<LiveAccount, "venue" | "name" | "balance">, symbol: string, setup: HealthSetup | null, dayStart: number | null): FirmLimit | null {
  const known = setup ?? guessSetup(account);
  const plan = known ? propPlan(known.plan) : null;
  if (!known || !plan) return null;
  const stage = known.stage === "funded" || !plan.evaluation ? plan.funded : plan.evaluation;
  const balance = dayStart ?? account.balance;
  // A paper account's balance is what it has made, so it is its profit as it stands
  const profit = balance === null ? -Infinity : account.venue === "paper" ? balance : balance - stage.start;
  const lots = lotsAt(stage, profit);
  const perLot = PER_LOT[symbol] ?? 1;
  const unit = perLot === 1 ? symbol : `${symbol} (10 per lot)`;
  const scales = stage.lots.length > 1;
  return {
    contracts: lots * perLot,
    reason: `${plan.firm} ${plan.name}, ${known.stage}: ${lots} lots = ${lots * perLot} ${unit}${
      scales ? ` (scales with profit; read from ${dayStart !== null ? "today's opening" : "the"} balance)` : ""
    }${setup ? "" : ". Guessed from its name: set its plan on the Health page"}`,
  };
}

/** The firm's limit for this account in this symbol, or null when this app does not know it. */
export function firmLimit(
  account: Pick<LiveAccount, "venue" | "name"> & { balance?: number | null },
  symbol: string,
  setup: HealthSetup | null = null,
  dayStart: number | null = null,
): FirmLimit | null {
  if (account.venue === "tradovate") return planLimit({ ...account, balance: account.balance ?? null }, symbol, setup, dayStart);
  // A plan set on the Accounts page wins (8 Dec 2026): a Topstep account's Express scaling by its profit, a paper account
  // played as its plan
  if (setup && (account.venue === "topstepx" || account.venue === "paper")) {
    return planLimit({ ...account, balance: account.balance ?? null }, symbol, setup, dayStart);
  }
  if (account.venue !== "topstepx") return null;
  const perLot = PER_LOT[symbol];
  if (perLot === undefined) return null;
  const unit = perLot === 1 ? symbol : `${symbol} (10 per lot)`;

  const combine = /^(\d+)KTC\b/i.exec(account.name);
  if (combine) {
    const size = Number(combine[1]);
    const lots = COMBINE_LOTS[size];
    if (lots === undefined) return null;
    return {
      contracts: lots * perLot,
      reason: `Topstep ${size}K Combine: ${lots} lots = ${lots * perLot} ${unit}`,
    };
  }
  if (/^EXPRESS\b/i.test(account.name)) {
    return {
      contracts: EXPRESS_FLOOR_LOTS * perLot,
      reason:
        `Topstep Express Funded: the Scaling Plan starts at ${EXPRESS_FLOOR_LOTS} lots = ` +
        `${EXPRESS_FLOOR_LOTS * perLot} ${unit}. If TopstepX Risk Settings shows more, type it here`,
    };
  }
  return null;
}

/**
 * The group's limits with each firm limit filled in for accounts that have no
 * Max of their own. A Max the trader typed always wins.
 */
export function withFirmLimits(
  limits: Limits,
  accounts: (Pick<LiveAccount, "key" | "venue" | "name"> & { balance?: number | null })[],
  symbol: string,
  /** The Health page's setups, by account name, and each account's balance at the start of the trading day, by key */
  setups: Record<string, HealthSetup> = {},
  dayStarts: Record<string, number> = {},
): Limits {
  const filled = { ...limits.accounts };
  for (const account of accounts) {
    if (filled[account.key]?.maxContracts) continue;
    const firm = firmLimit(account, symbol, setups[account.name] ?? null, dayStarts[account.key] ?? null);
    if (firm) filled[account.key] = { ...filled[account.key], maxContracts: firm.contracts };
  }
  return { ...limits, accounts: filled };
}

/**
 * Paper accounts with the live legs' limits (19 Oct 2026): each paper account in leg n with no Max of its own takes the max of the live group's leg n lead, its
 * own Max, else its firm's for this market (`liveLimits`, from `withFirmLimits`), else the live group's default. Worked out
 * per market, so 4 lots read 40 MES on MES and 4 ES on ES, and a funded account's tier follows it. `from` names the live
 * account each paper account follows, by key.
 */
export function mirrorLiveLimits(
  paperSlots: readonly { primary: string; followers: string[] }[],
  paperLimits: Limits,
  liveSlots: readonly { primary: string; followers: string[] }[],
  liveLimits: Limits,
): { limits: Limits; from: Record<string, string> } {
  const accounts = { ...paperLimits.accounts };
  const from: Record<string, string> = {};
  paperSlots.forEach((slot, index) => {
    const lead = liveSlots[index]?.primary;
    if (!slot.primary || !lead) return;
    const cap = liveLimits.accounts?.[lead]?.maxContracts ?? liveLimits.maxContracts ?? null;
    if (!cap) return;
    for (const key of [slot.primary, ...slot.followers]) {
      if (accounts[key]?.maxContracts) continue;
      accounts[key] = { ...accounts[key], maxContracts: cap };
      from[key] = lead;
    }
  });
  return { limits: { ...paperLimits, accounts }, from };
}

/** A group account not signed in now (a Tradovate login after a restart), as `firmLimit` needs it: its venue and last name */
export function standInAccount(key: string, name: string | undefined): Pick<LiveAccount, "key" | "venue" | "name"> | null {
  const venue = key.split(":")[0];
  return venue === "topstepx" || venue === "tradovate" ? { key, venue, name: name ?? key } : null;
}
