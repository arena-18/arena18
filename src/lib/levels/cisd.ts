// This Source Code Form is subject to the terms of the Mozilla Public License,
// v. 2.0. If a copy of the MPL was not distributed with this file, You can
// obtain one at https://mozilla.org/MPL/2.0/.
//
// The CISD core level, from this app's rebuild of "GXV HTF Profiler-PRO" (c) Gregorius_XV & cdikici71 (its CISD
// formation's core level), as that app reads it since 12 Oct 2026 (the definition used: closing through the
// opposing candles of the leg which made a swing high or low). Copied here on 3 Dec 2026 for the relevant swings'
// failure-to-manipulate read; the rest of the GXV rebuild is not part of this edition.

import type { Bar } from "../market/types";

/** How far back a run into the extreme is read */
const CORE_SCANBACK_BARS = 120;
/** The run starts at the extreme's bar or within this many bars closing the other way before it */
const RUN_STARTS_WITHIN = 2;

/**
 * The level a CISD closes through, for an extreme at bar `locked`: the open of the whole consecutive run of
 * opposite-close candles of the leg that made it, consecutive into it however many (dojis neither join nor end the
 * run; the first candle closing the other way ends it). Down-close candles for a bullish CISD (their highest open),
 * up-close for a bearish one (lowest open).
 */
export function cisdCore(bars: readonly Bar[], dir: 1 | -1, locked: number): number | null {
  const accepted = (b: Bar) => (dir === 1 ? b.close < b.open : b.close > b.open);
  const opposite = (b: Bar) => (dir === 1 ? b.close > b.open : b.close < b.open);
  const left = Math.max(0, locked - CORE_SCANBACK_BARS);
  let level: number | null = null;
  let started = false;
  let skipped = 0;
  for (let k = accepted(bars[locked]) ? locked : locked - 1; k >= left; k--) {
    const bar = bars[k];
    if (!started && opposite(bar) && ++skipped > RUN_STARTS_WITHIN) break;
    if (accepted(bar)) {
      started = true;
      level = level === null ? bar.open : dir === 1 ? Math.max(level, bar.open) : Math.min(level, bar.open);
    } else if (started && opposite(bar)) break;
  }
  return level;
}
