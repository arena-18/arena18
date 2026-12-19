import { describeSymbol, roundToTick, type SymbolInfo } from "../market/symbols";

// Risk-Sync ("risk sink"): the Building Position method, as the trade
// copier this app replaces ran it (ported here rule for rule).
//
// Fix the stop and the dollars each account risks, and let size fall out of
// how deep the entry is. Leg 1 enters first; legs 2 and 3 enter at even
// thirds of the way from leg 1 toward the stop, so they need more contracts
// for the same dollars and earn more at the same target.
//
//   per contract risk = |entry - stop| x point value
//   contracts         = floor(risk / per contract risk), rounded up one when
//                       that still stays within risk + buffer
//   R:R               = |target - entry| / |entry - stop|

export type Side = "long" | "short";

/**
 * How the legs are sized and stopped (10 Oct 2026, from the Risk Sink notes; chosen on the Risk-Sync card and
 * kept with the group). Every style enters at the same places and shares the target:
 *   - building (the Building Position method, the copier's, the default): every account risks its dollars to the shared stop, so the
 *     deeper legs take more contracts;
 *   - decreasing: every account takes the contracts its dollars buy at leg 1's distance to the stop, so the deeper legs
 *     risk less (at thirds about ⅔ and ⅓ of leg 1);
 *   - equal division: each leg's stop is the next leg's entry ("stopped, enter the next account"), the last leg's the
 *     shared stop, every account risking its dollars over its own part, so one leg is in at a time.
 */
export type RiskStyle = "building" | "decreasing" | "equal";
export const RISK_STYLES: RiskStyle[] = ["building", "decreasing", "equal"];
export const RISK_STYLE_NAMES: Record<RiskStyle, string> = { building: "Building", decreasing: "Decreasing", equal: "Equal division" };

/**
 * Each leg's own stop (index 0 is leg 1): in equal division the next used leg's entry, the deepest used leg the shared
 * stop; in the other styles the shared stop for all
 */
export function legStops(entries: readonly number[], stop: number, used: readonly number[], style: RiskStyle | undefined): [number, number, number] {
  if (style !== "equal") return [stop, stop, stop];
  const slots = [...new Set(used)].sort();
  return [1, 2, 3].map((slot) => {
    const next = slots.find((s) => s > slot);
    return next === undefined ? stop : entries[next - 1];
  }) as [number, number, number];
}

/** The distance an account in this leg is sized at: its own entry to its own stop, or leg 1's to the stop when decreasing */
export function sizingDistance(style: RiskStyle | undefined, slot: number, entries: readonly number[], stops: readonly number[], stop: number): number {
  if (style === "decreasing") return Math.abs(entries[0] - stop);
  return Math.abs(entries[slot - 1] - stops[slot - 1]);
}

/** One slot: the account that enters there, plus follower accounts at the same entry */
export interface Slot {
  primary: string;
  followers: string[];
}

export interface Flag {
  level: "error" | "warn";
  message: string;
  /** 1, 2 or 3 when the flag is about one leg */
  leg: number | null;
  /**
   * About one account's size, which moves with the price on a market entry: a leg held to its contract limit
   * ("capped") or too small for one contract ("small"). Shown as one steady line rather than a notice each, so the card
   * does not jump as they come and go (5 Oct 2026)
   */
  kind?: "capped" | "small";
}

/** One account's own settings, in place of the group's */
export interface AccountSettings {
  /** Dollars this account risks instead of the group's risk per account */
  risk?: number;
  /** The most contracts this account may hold, e.g. a prop firm's limit */
  maxContracts?: number;
  /** Dollars it may lose in a trading day before it takes no more trades (lossLimit.ts), instead of the group's */
  lossLimit?: number;
}

export interface Limits {
  /** By account key */
  accounts?: Record<string, AccountSettings>;
  /** The cap for accounts without their own; null for none */
  maxContracts?: number | null;
  /** The loss limit a day for accounts without their own (lossLimit.ts); DEFAULT_LOSS_LIMIT when absent */
  lossLimit?: number;
}

/** The dollars an account risks and the most contracts it may take. */
export function accountLimits(
  limits: Limits | undefined,
  account: string,
  riskPerAccount: number,
): { risk: number; cap: number | null } {
  const own = limits?.accounts?.[account];
  const risk = own?.risk !== undefined && own.risk > 0 ? own.risk : riskPerAccount;
  const capSetting = own?.maxContracts !== undefined && own.maxContracts > 0 ? own.maxContracts : limits?.maxContracts;
  return { risk, cap: capSetting !== undefined && capSetting !== null && capSetting > 0 ? Math.floor(capSetting) : null };
}

/**
 * Contracts for one account: its dollars at the leg's per-contract risk,
 * then held to its cap. A capped account risks less than its budget.
 */
export function sizeAccount(
  perContractRisk: number,
  risk: number,
  buffer: number,
  cap: number | null,
): { contracts: number; capped: boolean } {
  const contracts = bufferedContracts(risk, perContractRisk, buffer);
  return cap !== null && contracts > cap ? { contracts: cap, capped: true } : { contracts, capped: false };
}

/**
 * Minis in place of micros (19 Oct 2026): each micro market's full-size contract, ten micros to one, at the same prices
 * and ticks. One contract kind a leg, never both. An account's cap, counted in micros (its firm's lots × 10), holds the
 * minis to a tenth of it. Since 8 Dec 2026 an account takes
 * the minis when they fit its risk, within its buffer either way ($150 to $250 on a $200 risk with a $50 buffer), and cost
 * less in commissions than the micros; else the micros closest to its risk, or the minis where they come as close.
 */
export const MINI_OF: Record<string, string> = { MES: "ES", MNQ: "NQ", MYM: "YM", M2K: "RTY", MCL: "CL", MGC: "GC" };

/**
 * What a mini costs in commissions, counted in micros: the firms' round turns (firms.ts, read 1 Oct 2026) put one at
 * 3.1 micros (Topstep $3.78 against $1.22), 3.2 (Tradeify $5.76 against $1.82) and 3.5 (Lucid $3.50 against $1); the
 * dearest is taken, so a mini is only called cheaper where it is at every firm
 */
export const MINI_FEE_IN_MICROS = 3.5;

export interface SizedAccount {
  contracts: number;
  capped: boolean;
  /** The mini it goes in as, or null for the market's own contract */
  mini: string | null;
}

/**
 * An account's contracts in the market's own contract, or in its mini when `mini` is given and the minis fit (the
 * rule above). `perContract` and `cap` are in the market's own contracts; `mini.ratio` is how many of those make one
 */
export function sizeWithMinis(
  perContract: number,
  risk: number,
  buffer: number,
  cap: number | null,
  mini: { symbol: string; ratio: number } | null,
): SizedAccount {
  const own = sizeAccount(perContract, risk, buffer, cap);
  if (!mini || !(perContract > 0)) return { ...own, mini: null };
  const big = sizeAccount(perContract * mini.ratio, risk, buffer, cap === null ? null : Math.floor(cap / mini.ratio));
  const bigRisk = big.contracts * perContract * mini.ratio;
  const ownRisk = own.contracts * perContract;
  if (big.contracts < 1 || bigRisk > risk + buffer + 1e-6) return { ...own, mini: null };
  // Within the buffer of the risk and cheaper in commissions than the micros (a mini costing MINI_FEE_IN_MICROS of them)
  const fits = bigRisk >= risk - buffer - 1e-6;
  const cheaper = big.contracts * MINI_FEE_IN_MICROS < own.contracts;
  const closer = own.contracts < 1 || Math.abs(bigRisk - risk) <= Math.abs(ownRisk - risk) + 1e-6;
  return (fits && cheaper) || closer ? { ...big, mini: mini.symbol } : { ...own, mini: null };
}

/** How many of the market's own contracts one of `symbol` is (10 for a mini against its micro; 1 for the market itself) */
export function contractRatio(market: SymbolInfo, symbol: string | undefined): number {
  if (!symbol || symbol === market.symbol) return 1;
  return Math.round(pointValue(describeSymbol(symbol)) / pointValue(market));
}

/** A leg's contracts counted in the market's own (a leg in minis: ten micros a contract), for dollars worked out on the market */
export function inMarketContracts(market: SymbolInfo, leg: { contracts: number; symbol?: string }): number {
  return leg.contracts * contractRatio(market, leg.symbol);
}

/** A leg's size as the trader reads it: "3 ES" for one in minis, the count alone in the market's own contract */
export function sizeText(leg: { contracts: number; symbol?: string }): string {
  return leg.symbol ? `${leg.contracts} ${leg.symbol}` : String(leg.contracts);
}

/** Several legs' contracts added up by kind, as the trader reads them: "5" in the market's own alone, "2 ES + 4 MES" */
export function sizesText(market: SymbolInfo, legs: readonly { contracts: number; symbol?: string }[]): string {
  const by = new Map<string, number>();
  for (const leg of legs) by.set(leg.symbol ?? market.symbol, (by.get(leg.symbol ?? market.symbol) ?? 0) + leg.contracts);
  if (by.size <= 1 && !legs.some((l) => l.symbol)) return String(by.get(market.symbol) ?? 0);
  return [...by].map(([symbol, n]) => `${n} ${symbol}`).join(" + ");
}

/**
 * One account sized at a distance to its stop as a running idea sizes it: its own dollars (or the idea's) and cap, in the
 * market's mini where it fits when the idea uses minis. For the engine's legs 2 and 3 and repricing, and the chart's view
 */
export function sizeIdeaAccount(
  market: SymbolInfo,
  idea: { limits?: Limits; riskPerAccount: number; buffer: number; minis?: boolean },
  account: string,
  distance: number,
): SizedAccount {
  const { risk, cap } = accountLimits(idea.limits, account, idea.riskPerAccount);
  const mini = idea.minis ? (MINI_OF[market.symbol] ?? null) : null;
  return sizeWithMinis(distance * pointValue(market), risk, idea.buffer, cap, mini ? { symbol: mini, ratio: contractRatio(market, mini) } : null);
}

export interface SizedLeg {
  /** 1 = leader, 2, 3 */
  slot: number;
  account: string;
  role: "primary" | "follower";
  entry: number;
  /** In `symbol` when it goes in as minis, else in the market's own contract */
  contracts: number;
  /** The mini it goes in as (option C); absent, the market's own contract */
  symbol?: string;
  /** The dollars this account was sized to risk */
  budget: number;
  /** Held down to the account's maximum contracts */
  capped: boolean;
  /** Dollars lost if its stop is hit */
  risk: number;
  /** Its own stop: the shared stop, or in equal division the next leg's entry */
  stop: number;
  /** Dollars made if the target is hit, or 0 with no target */
  reward: number;
  rr: number;
}

export interface Sizing {
  ok: boolean;
  legs: SizedLeg[];
  flags: Flag[];
}

/** A typed stop or target further than this from the entry is taken as a typo */
export const MAX_STOP_PCT = 3;

/** Dollars one point is worth on one contract */
export function pointValue(info: SymbolInfo): number {
  return (info.tickValue / info.tickSize);
}

/**
 * Where legs 2 and 3 sit, as fractions of the way from leg 1's entry to the
 * stop. The method's rule is even thirds; a trader can place them on levels
 * before arming, within the limits below. Kept as fractions, so the legs land
 * where they were meant even when leg 1 fills a little away from its price.
 */
export type Placement = [number, number];
export const THIRDS: Placement = [1 / 3, 2 / 3];
/** Legs 2 and 3 stay this far off leg 1, this far from each other, and no deeper than this */
export const PLACEMENT_MIN = 0.05;
export const PLACEMENT_GAP = 0.05;
export const PLACEMENT_MAX = 0.9;

/**
 * Two legs (2 Nov 2026: Risk-Sync on two accounts, leg 2's entry halfway between leg 1's and the stop): even
 * halves, as three legs are even thirds. The second figure is leg 3's, which has no account on two legs
 */
export const HALVES: Placement = [0.5, 0.75];

/** The even placement for a group trading this many legs: halves on two, thirds on three */
export const evenPlacement = (legs: 2 | 3): Placement => (legs === 2 ? HALVES : THIRDS);

/** Leg 2 (and leg 3 on three legs) where the even placement puts it */
export function isEven(placement: Placement | null | undefined, legs: 2 | 3): boolean {
  if (legs === 3) return isThirds(placement);
  return Boolean(placement) && Math.abs(placement![0] - HALVES[0]) < 1e-6;
}

export function isThirds(placement: Placement | null | undefined): boolean {
  return !placement || (Math.abs(placement[0] - THIRDS[0]) < 1e-6 && Math.abs(placement[1] - THIRDS[1]) < 1e-6);
}

/**
 * A placement kept within the limits: in order, off leg 1, clear of the
 * stop. The leg being dragged moves as asked; the other only if it must.
 */
export function clampPlacement(placement: Placement, moving?: 2 | 3): Placement {
  const within = (f: number) => Math.min(PLACEMENT_MAX, Math.max(PLACEMENT_MIN, f));
  let [second, third] = [within(placement[0]), within(placement[1])];
  if (third - second < PLACEMENT_GAP) {
    if (moving === 2) third = second + PLACEMENT_GAP;
    else second = third - PLACEMENT_GAP;
  }
  if (third > PLACEMENT_MAX) {
    third = PLACEMENT_MAX;
    second = Math.min(second, third - PLACEMENT_GAP);
  }
  if (second < PLACEMENT_MIN) {
    second = PLACEMENT_MIN;
    third = Math.max(third, second + PLACEMENT_GAP);
  }
  const round = (f: number) => Math.round(f * 10_000) / 10_000;
  return [round(second), round(third)];
}

/** Where the three legs enter: leg 1's price, then legs 2 and 3 toward the stop (even thirds unless placed), on the tick. */
export function legEntries(entry1: number, stop: number, tickSize: number, placement: Placement = THIRDS): [number, number, number] {
  const distance = stop - entry1;
  return [
    roundToTick(entry1, tickSize),
    roundToTick(entry1 + distance * placement[0], tickSize),
    roundToTick(entry1 + distance * placement[1], tickSize),
  ];
}

/**
 * Contracts for a dollar risk: the count whose risk is closest to it, never past risk + buffer ("risk $200, fine up to
 * $250"), so a shallow leg with few contracts is not stuck well under its risk, nor put well over it.
 */
export function bufferedContracts(risk: number, perContractRisk: number, buffer: number): number {
  if (!(perContractRisk > 0)) return 0;
  // The small allowance keeps 176.25 / 58.75 from coming out as 2.9999
  const floor = Math.floor(risk / perContractRisk + 1e-9);
  const up = floor + 1;
  if (floor * perContractRisk >= risk - 1e-9 || up * perContractRisk > risk + buffer + 1e-9) return Math.max(floor, 0);
  // Closest to the risk (8 Dec 2026): one more contract only when
  // that lands nearer the risk than one fewer, or when one fewer is none; an even split stays under. The copier's rule,
  // which always took the one more within the buffer, put $240 on a $200 risk where $192 was nearer
  if (floor === 0) return up;
  return up * perContractRisk - risk < risk - floor * perContractRisk - 1e-9 ? up : floor;
}

const money = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

function onTick(price: number, tick: number): boolean {
  const ticks = price / tick;
  return Math.abs(ticks - Math.round(ticks)) < 1e-6;
}

/**
 * Sizes every account in every slot, and checks the idea the way the copier
 * does. Errors block arming; warnings are shown.
 */
export function sizeRiskSync(input: {
  info: SymbolInfo;
  side: Side;
  /** Leg 1's entry: its limit or stop price, or the market price for a market entry */
  entry1: number;
  stop: number;
  target: number | null;
  riskPerAccount: number;
  buffer: number;
  slots: (Slot | null)[];
  /** Per-account risk and contract caps */
  limits?: Limits;
  /** Where legs 2 and 3 sit; even thirds when left out */
  placement?: Placement;
  /** How the legs are sized and stopped; building when left out */
  style?: RiskStyle;
  /** An account's name, for messages */
  nameOf?: (account: string) => string;
  /** The market's mini, when the group uses minis where they fit (option C) */
  mini?: SymbolInfo | null;
}): Sizing {
  const { info, side, entry1, stop, target, riskPerAccount, buffer } = input;
  const nameOf = input.nameOf ?? ((account: string) => account);
  const tick = info.tickSize;
  const pv = pointValue(info);
  const sign = side === "long" ? 1 : -1;
  const flags: Flag[] = [];
  const legs: SizedLeg[] = [];

  if (!input.slots[0]?.primary) flags.push({ level: "error", message: "Choose the account for leg 1.", leg: 1 });
  if (!(riskPerAccount > 0)) flags.push({ level: "error", message: "Enter the risk per account.", leg: null });
  if (!onTick(stop, tick)) flags.push({ level: "error", message: `The stop is not on a ${tick} tick.`, leg: null });
  if (target !== null && !onTick(target, tick)) {
    flags.push({ level: "error", message: `The target is not on a ${tick} tick.`, leg: null });
  }

  const entries = legEntries(entry1, stop, tick, input.placement);
  const usedSlots = input.slots.slice(0, 3).flatMap((slot, i) => (slot?.primary ? [i + 1] : []));
  const stops = legStops(entries, stop, usedSlots, input.style);
  // Typo guard, measured from the entry furthest from each price
  for (const [label, price] of [["Stop", stop], ["Target", target]] as const) {
    if (price === null) continue;
    const far = Math.max(...entries.map((e) => Math.abs(e - price)));
    const reference = entries.find((e) => Math.abs(e - price) === far)!;
    const pct = (far / reference) * 100;
    if (pct > MAX_STOP_PCT) {
      flags.push({
        level: "error",
        message: `${label} ${price} is ${far.toFixed(2)} points (${pct.toFixed(1)}%) from the entry. Check it for a missing decimal or digit.`,
        leg: null,
      });
    }
  }
  if (target !== null && sign * (target - stop) <= 0) {
    flags.push({
      level: "error",
      message: `A ${side}'s target must be ${side === "long" ? "above" : "below"} the stop.`,
      leg: null,
    });
  }

  const seen = new Set<string>();
  input.slots.slice(0, 3).forEach((slot, index) => {
    if (!slot?.primary) return;
    const leg = index + 1;
    const entry = entries[index];
    if (sign * (entry - stop) <= 0) {
      flags.push({ level: "error", message: `Leg ${leg}: a ${side} entry must be ${side === "long" ? "above" : "below"} the stop.`, leg });
    }
    if (target !== null && sign * (target - entry) <= 0) {
      flags.push({ level: "error", message: `Leg ${leg}: the target is not beyond the entry.`, leg });
    }
    const own = stops[index];
    const distance = Math.abs(entry - own);
    // What each contract risks to this leg's own stop, and what an account's dollars are sized at
    const lossPerContract = distance * pv;
    const perContract = sizingDistance(input.style, leg, entries, stops, stop) * pv;
    const targetDistance = target === null ? 0 : Math.abs(target - entry);
    for (const [account, role] of [[slot.primary, "primary"], ...slot.followers.map((f) => [f, "follower"])] as [
      string,
      "primary" | "follower",
    ][]) {
      if (!account) continue;
      if (seen.has(account)) {
        flags.push({ level: "error", message: "The same account is in the group twice.", leg });
        continue;
      }
      seen.add(account);
      const { risk, cap } = accountLimits(input.limits, account, riskPerAccount);
      const ratio = input.mini ? pointValue(input.mini) / pv : 1;
      const { contracts, capped, mini } = sizeWithMinis(perContract, risk, buffer, cap, input.mini ? { symbol: input.mini.symbol, ratio } : null);
      const size = mini ? ratio : 1;
      if (distance > 0 && contracts < 1) {
        flags.push({
          level: "error",
          message: `Leg ${leg} · ${nameOf(account)}: ${money(risk)} is not enough for one contract (${money(perContract)} each).`,
          leg,
          kind: "small",
        });
      }
      if (capped) {
        flags.push({
          level: "warn",
          message: `Leg ${leg} · ${nameOf(account)}: held to its limit of ${mini ? `${contracts} ${mini}` : `${cap} contracts`}, so it risks ${money(contracts * lossPerContract * size)}, not ${money(risk)}.`,
          leg,
          kind: "capped",
        });
      }
      legs.push({
        slot: leg,
        account,
        role,
        entry,
        contracts,
        ...(mini ? { symbol: mini } : {}),
        budget: risk,
        capped,
        risk: Math.round(contracts * lossPerContract * size * 100) / 100,
        stop: own,
        reward: Math.round(contracts * targetDistance * pv * size * 100) / 100,
        rr: distance > 0 && target !== null ? Math.round((targetDistance / distance) * 100) / 100 : 0,
      });
    }
  });

  // Deeper legs should step toward the stop; the method allows stacking them, so only a warning
  const used = [...new Set(legs.map((l) => l.slot))].sort();
  for (let i = 1; i < used.length; i++) {
    const previous = entries[used[i - 1] - 1];
    const current = entries[used[i] - 1];
    if (sign * (current - previous) >= 0) {
      flags.push({ level: "warn", message: `Leg ${used[i]} is not deeper than leg ${used[i - 1]}: the stop is too close to split.`, leg: used[i] });
    }
  }

  return { ok: !flags.some((f) => f.level === "error"), legs, flags };
}
