import { barsAt } from "./replay";
import { tradeDay } from "./time";
import type { Bar, Timeframe } from "./types";

// Groups of correlated markets a chart flips between (keys 1-4) and can
// draw over itself. The chart uses the group its market is in, so moving to
// crude brings up the energy group. A market can be in more than one group
// (RB and HO are in both energy groups); the group last used wins.

export interface MarketGroup {
  name: string;
  symbols: string[];
}

/** The most markets a group holds: each is kept loaded, and keys 1-4 pick them */
export const MAX_GROUP = 4;

/**
 * Before the trader changes them. The index trio for SMT, with the Russell
 * fourth: it tracks small caps, so it is the loosest of the four (most often
 * compared with ES). Energy is crude with its two refined products; there is
 * no micro RBOB or heating oil Topstep allows (CME lists MRB and MHO, Topstep
 * does not permit them: checked 30 Sep 2026), so micro crude sits with the
 * full-size ones, whose chart is the same.
 */
export const PRESET_GROUPS: MarketGroup[] = [
  { name: "Index micros", symbols: ["MNQ", "MES", "MYM", "M2K"] },
  { name: "Index minis", symbols: ["NQ", "ES", "YM", "RTY"] },
  { name: "Energy", symbols: ["CL", "RB", "HO"] },
  { name: "Micro crude", symbols: ["MCL", "RB", "HO"] },
  { name: "Metals", symbols: ["GC", "SI"] },
  { name: "Micro gold", symbols: ["MGC", "SI"] },
];

/** The group a chart showing `symbol` uses: the one last used when it holds the market, else the first that does */
export function groupContaining(groups: MarketGroup[], symbol: string, lastUsed: string | null): MarketGroup | null {
  const last = groups.find((g) => g.name === lastUsed);
  if (last?.symbols.includes(symbol)) return last;
  return groups.find((g) => g.symbols.includes(symbol)) ?? null;
}

/** A name for a new group that none has yet: "My group", "My group 2", … */
export function newGroupName(groups: MarketGroup[]): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? "My group" : `My group ${n}`;
    if (!groups.some((g) => g.name === name)) return name;
  }
}

/**
 * A market's move since the session's 18:00 ET open, as a fraction (0.0042
 * is +0.42%), from its bars on any timeframe; at `at` in a replay (bars
 * closed by then). Null with no bars.
 */
export function sessionChange(bars: readonly Bar[], timeframe: Timeframe, at: number | null): number | null {
  const shown = at === null ? bars : barsAt(bars as Bar[], timeframe, at, null);
  const last = shown[shown.length - 1];
  if (!last) return null;
  const day = tradeDay(last.time);
  let first = shown.length - 1;
  while (first > 0 && tradeDay(shown[first - 1].time) === day) first -= 1;
  const open = shown[first].open;
  return open > 0 ? last.close / open - 1 : null;
}
