import { pnlForMove, type SymbolInfo } from "../market/symbols";
import { rAt } from "./manage";
import { inMarketContracts } from "./sizing";
import type { Idea } from "./types";

// The trades the Risk-Sync card lists, as the trader reads them (29 Oct 2026: the account kept at the
// invalidation, still in after the other six were stopped, was overlooked: the card listed trades at its foot under the setup, and an idea
// armed with every account on leg 1 as two full cards). The idea and the account kept at the invalidation beside it
// (`Idea.wide`, armed a moment after it by `armL1`) are one trade, and running trades come first.

/** How far apart the two trades of one idea are armed at most: the second is sent as the first's answer comes back */
export const PAIR_MS = 15_000;

const LIVE = new Set<Idea["status"]>(["armed", "active", "closing"]);
export const isLive = (idea: Pick<Idea, "status">): boolean => LIVE.has(idea.status);

/**
 * A trade with no legs to speak of: every account in the same trade (copy trading with Risk-Sync off, 15 Dec 2026).
 * Screens then say nothing of legs: "Entry", the accounts by name, "Flatten every account".
 */
export const oneTrade = (legs: readonly { slot: number }[]): boolean => legs.every((l) => l.slot === 1);

export interface IdeaGroup {
  key: string;
  /** The idea, or for one armed with an account at the invalidation its other accounts' trade */
  main: Idea;
  /** The account kept at the invalidation, armed with it; null for a plain idea */
  wide: Idea | null;
  /** Any part of it still running */
  live: boolean;
}

/** The ideas as trades: each account kept at the invalidation with the idea it was armed beside, running ones first, newest first */
export function groupIdeas(ideas: readonly Idea[]): IdeaGroup[] {
  const partnerOf = new Map<string, Idea>();
  const taken = new Set<string>();
  for (const wide of ideas.filter((i) => i.wide).sort((a, b) => a.createdAt - b.createdAt)) {
    const main = ideas
      .filter(
        (i) =>
          !i.wide &&
          !partnerOf.has(i.id) &&
          i.symbol === wide.symbol &&
          i.side === wide.side &&
          Boolean(i.paper) === Boolean(wide.paper) &&
          i.createdAt <= wide.createdAt &&
          wide.createdAt - i.createdAt <= PAIR_MS,
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (main) {
      partnerOf.set(main.id, wide);
      taken.add(wide.id);
    }
  }
  const at = (g: IdeaGroup) => Math.max(g.main.createdAt, g.wide?.createdAt ?? 0);
  return ideas
    .filter((i) => !taken.has(i.id))
    .map((main): IdeaGroup => {
      const wide = partnerOf.get(main.id) ?? null;
      return { key: main.id, main, wide, live: isLive(main) || (wide !== null && isLive(wide)) };
    })
    .sort((a, b) => Number(b.live) - Number(a.live) || at(b) - at(a));
}

export interface IdeaResult {
  /** Every account's dollars: open at the price while it runs, from the fills once out; null when not known */
  dollars: number | null;
  /** The idea as one trade (ideaR.ts): leg 1's fill to the price now, or to where it went out, against the stop as armed */
  r: number | null;
}

/** How an idea stands: open at `market` while it runs, as it ended once out; nothing before leg 1 fills */
export function ideaResult(idea: Idea, market: SymbolInfo, price: number | null): IdeaResult {
  const filled = idea.legs.filter((l) => l.fillPrice !== null);
  if (filled.length === 0) return { dollars: null, r: null };
  if (isLive(idea)) {
    let dollars: number | null = 0;
    for (const leg of filled) {
      if (leg.status === "filled") dollars = price === null || dollars === null ? null : dollars + pnlForMove(market, idea.side, leg.fillPrice!, price, inMarketContracts(market, leg));
      else if (typeof leg.pnl === "number" && dollars !== null) dollars += leg.pnl;
      // What was taken off it on the way (once closed, its result holds it already)
      if (leg.status === "filled" && dollars !== null) dollars += leg.banked ?? 0;
    }
    return { dollars, r: price === null ? null : rAt(idea, price) };
  }
  const known = filled.every((l) => typeof l.pnl === "number");
  const dollars = known ? filled.reduce((sum, l) => sum + (l.pnl as number), 0) : null;
  // Where the deepest leg in went out, its lead account's exit (a leg's followers can leave a tick apart)
  const deepest = filled.filter((l) => l.exitPrice != null).sort((a, b) => b.slot - a.slot || Number(b.role === "primary") - Number(a.role === "primary"))[0];
  return { dollars, r: deepest?.exitPrice != null ? rAt(idea, deepest.exitPrice) : null };
}

/** When the idea's last leg went out, for a finished one */
export function outAt(idea: Idea): number | null {
  const times = idea.legs.map((l) => l.closedAt).filter((t): t is number => typeof t === "number");
  return times.length ? Math.max(...times) : null;
}
