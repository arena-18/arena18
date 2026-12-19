// The trader's setups (6 Nov 2026):
// each a whole screen of markets side by side, named by its markets, in micros or minis. Until then the triads and the
// Dow + Russell sat in two menus (the group chips' ⋯ Groups and the Link menu), named "Index micros" and the like.

import { MINI_OF } from "@/lib/risksync/sizing";

export type SetupKey = "index" | "dow" | "energy" | "metals";
export type ContractSize = "micro" | "mini";

export interface Setup {
  key: SetupKey;
  name: string;
  micro: string[];
  mini: string[];
  /** The market group whose chips and keys follow it, by size */
  group: Record<ContractSize, string>;
}

export const SETUPS: Setup[] = [
  { key: "index", name: "Index triad", micro: ["MNQ", "MES", "MYM"], mini: ["NQ", "ES", "YM"], group: { micro: "Index micros", mini: "Index minis" } },
  { key: "dow", name: "Dow + Russell", micro: ["MYM", "M2K"], mini: ["YM", "RTY"], group: { micro: "Index micros", mini: "Index minis" } },
  { key: "energy", name: "Energy", micro: ["MCL", "RB", "HO"], mini: ["CL", "RB", "HO"], group: { micro: "Micro crude", mini: "Energy" } },
  { key: "metals", name: "Metals", micro: ["MGC", "SI"], mini: ["GC", "SI"], group: { micro: "Micro gold", mini: "Metals" } },
];

const MICRO_OF: Record<string, string> = Object.fromEntries(Object.entries(MINI_OF).map(([micro, mini]) => [mini, micro]));

/** A market in the other size: MES as ES and back; one with no other size (RB, HO, SI) as itself */
export function inSize(symbol: string, size: ContractSize): string {
  return size === "mini" ? (MINI_OF[symbol] ?? symbol) : (MICRO_OF[symbol] ?? symbol);
}

/** The size the markets on screen are in: micro with any micro, mini with any mini, else null (only RB, HO, SI) */
export function sizeOf(symbols: readonly string[]): ContractSize | null {
  if (symbols.some((s) => s in MINI_OF)) return "micro";
  if (symbols.some((s) => s in MICRO_OF)) return "mini";
  return null;
}

/** The setup the charts on screen show, in either size: the same markets, in any order; null for anything else */
export function setupShown(symbols: readonly string[]): { setup: Setup; size: ContractSize } | null {
  const have = [...symbols].sort().join(",");
  for (const setup of SETUPS) {
    for (const size of ["micro", "mini"] as const) {
      if ([...setup[size]].sort().join(",") === have) return { setup, size };
    }
  }
  return null;
}

/**
 * The setup a step away from the one on screen, round the list (5 Dec 2026, a user: quick switching between all the
 * pairs to check them out); from none, the first going forward and the last going back.
 */
export function stepSetup(shown: SetupKey | null, step: 1 | -1): Setup {
  const at = SETUPS.findIndex((s) => s.key === shown);
  if (at < 0) return step > 0 ? SETUPS[0] : SETUPS[SETUPS.length - 1];
  return SETUPS[(at + step + SETUPS.length) % SETUPS.length];
}
