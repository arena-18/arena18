import { pnlForMove, type SymbolInfo } from "../market/symbols";
import { inMarketContracts, legEntries, legStops, sizeIdeaAccount, sizeText } from "./sizing";
import type { Idea, IdeaLeg } from "./types";

// A running Risk-Sync trade as the chart draws it: each leg's entry, size,
// dollars at risk and to gain, and R, with the stop and target where they
// are or where the trader is dragging them.
//
// With moved levels, sizes follow what the engine does when the trader moves
// them (engine.ts reprice): filled legs keep their contracts; legs not filled
// yet are sized again to the same dollars at the new stop, and a resting leg
// the new stop is past would be cancelled. Legs waiting on leg 1 go in at
// their placement (even thirds unless placed) from leg 1 toward the stop, so
// they move with it.
//
// Risk styles (10 Oct 2026): in equal division a leg with a stop of its own
// (the next leg's entry) is counted to that stop, and a moved stop is the last
// leg's; decreasing sizes legs not yet filled at leg 1's distance.

export type LegState = "filled" | "resting" | "waiting";

export interface LegView {
  slot: number;
  state: LegState;
  entry: number;
  /** Every account in the leg: its primary, then followers; counted in the market's own contracts (a mini is ten micros) */
  contracts: number[];
  /** Each account's size as it goes in: "3" in the market's contract, "1 ES" in its mini (option C) */
  sizes: string[];
  names: string[];
  risk: number;
  /** Null without a target */
  reward: number | null;
  rr: number | null;
  /** Profit or loss now on the filled accounts, given a market price; null when none has filled */
  open: number | null;
  /** Its own stop: the shared one, or in equal division the next leg's entry */
  stop: number;
}

/** A leg already out at a loss while the trade runs on (equal division's stopped legs), for the ladder */
export interface SpentLeg {
  slot: number;
  entry: number;
  stop: number;
  /** What it lost, from its fills, else counted to its stop */
  pnl: number;
  /** The same in R at its own stop distance (−1 stopped at it) */
  r: number | null;
}

export interface IdeaView {
  stop: number;
  target: number | null;
  /** Legs still in play, by slot */
  legs: LegView[];
  risk: number;
  reward: number | null;
  /** The whole trade's reward over its risk */
  rr: number | null;
  /** Legs out at a loss while the trade runs on */
  spent: SpentLeg[];
}

const IN_PLAY: ReadonlySet<IdeaLeg["status"]> = new Set(["filled", "resting", "waiting"]);

export function viewIdea(
  idea: Idea,
  info: SymbolInfo,
  levels: { stop?: number; target?: number | null } = {},
  market: number | null = null,
): IdeaView {
  const stop = levels.stop ?? idea.stop;
  const target = levels.target === undefined ? idea.target : levels.target;
  const moved = stop !== idea.stop;
  const sign = idea.side === "long" ? 1 : -1;
  const leader = idea.legs.find((l) => l.slot === 1 && l.role === "primary");
  const leaderEntry = leader ? (leader.fillPrice ?? leader.entry) : idea.legs[0]?.entry;
  const planned = leaderEntry === undefined ? null : legEntries(leaderEntry, stop, info.tickSize, idea.placement);
  const plannedStops = planned ? legStops(planned, stop, idea.legs.map((l) => l.slot), idea.style) : [stop, stop, stop];
  /** A leg's own stop: in equal division the next leg's entry (the last leg's the shared stop), else the shared stop */
  const stopOf = (leg: IdeaLeg) => (idea.style === "equal" ? (leg.stop ?? plannedStops[leg.slot - 1]) : stop);

  // Each account's contracts counted in the market's own (a leg in minis ten micros a contract), so the dollars below hold;
  // `text` is what it goes in as, for the tags ("3 ES")
  const sized = (leg: IdeaLeg, entry: number): { n: number; text: string } => {
    const as = (one: { contracts: number; symbol?: string }) => ({ n: inMarketContracts(info, one), text: sizeText(one) });
    if (leg.status === "filled") return as(leg);
    if (sign * (entry - stop) <= 0) return { n: 0, text: "0" };
    if (leg.status === "resting" && !moved) return as(leg);
    const from = idea.style === "decreasing" && leg.slot > 1 && leaderEntry !== undefined ? leaderEntry : entry;
    const fit = sizeIdeaAccount(info, idea, leg.account, Math.abs(from - stopOf(leg)));
    return as({ contracts: fit.contracts, ...(fit.mini ? { symbol: fit.mini } : {}) });
  };

  const legs: LegView[] = [];
  for (const slot of [1, 2, 3]) {
    const members = idea.legs.filter((l) => l.slot === slot && IN_PLAY.has(l.status));
    if (members.length === 0) continue;
    const primary = members.find((l) => l.role === "primary") ?? members[0];
    const state: LegState = primary.status === "filled" ? "filled" : primary.status === "resting" ? "resting" : "waiting";
    const entry =
      state === "filled"
        ? (primary.fillPrice ?? primary.entry)
        : state === "waiting" && planned
          ? planned[slot - 1]
          : primary.entry;
    // Each account from its own fill, since followers can fill a tick apart
    const entries = members.map((leg) => (leg.status === "filled" ? (leg.fillPrice ?? leg.entry) : entry));
    const fits = members.map((leg, i) => sized(leg, entries[i]));
    const contracts = fits.map((f) => f.n);
    if (contracts.every((n) => n === 0)) continue;
    const own = stopOf(primary);
    const risk = members.reduce((sum, leg, i) => sum - pnlForMove(info, idea.side, entries[i], stopOf(leg), contracts[i]), 0);
    const reward =
      target === null ? null : members.reduce((sum, _, i) => sum + pnlForMove(info, idea.side, entries[i], target, contracts[i]), 0);
    const rr = target === null || entry === own ? null : Math.abs(target - entry) / Math.abs(entry - own);
    const filled = members.map((leg, i) => (leg.status === "filled" ? i : -1)).filter((i) => i >= 0);
    const open =
      market === null || filled.length === 0
        ? null
        : filled.reduce((sum, i) => sum + pnlForMove(info, idea.side, entries[i], market, contracts[i]), 0);
    const sizes = fits.map((f) => f.text);
    legs.push({ slot, state, entry, contracts, sizes, names: members.map((l) => l.accountName), risk, reward, rr, open, stop: own });
  }
  // Equal division: a leg stopped (all its accounts out) while the trade runs on
  const spent: SpentLeg[] = [];
  for (const slot of [1, 2, 3]) {
    const members = idea.legs.filter((l) => l.slot === slot);
    if (!members.length || !members.every((l) => l.status === "closed" || l.status === "cancelled" || l.status === "refused")) continue;
    const closed = members.filter((l) => l.status === "closed" && l.fillPrice !== null);
    if (!closed.length) continue;
    const own = stopOf(closed[0]);
    const pnl = closed.reduce((sum, l) => sum + (typeof l.pnl === "number" ? l.pnl : pnlForMove(info, idea.side, l.fillPrice!, l.exitPrice ?? own, inMarketContracts(info, l))), 0);
    const fill = closed[0].fillPrice!;
    const out = closed[0].exitPrice ?? own;
    const width = Math.abs(fill - own);
    const r = width > 0 ? ((idea.side === "long" ? 1 : -1) * (out - fill)) / width : null;
    if (pnl < 0) spent.push({ slot, entry: fill, stop: own, pnl, r });
  }

  const risk = legs.reduce((sum, l) => sum + l.risk, 0);
  const reward = target === null ? null : legs.reduce((sum, l) => sum + (l.reward ?? 0), 0);
  return { stop, target, legs, risk, reward, rr: reward === null || risk <= 0 ? null : reward / risk, spent };
}
