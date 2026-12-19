// This Source Code Form is subject to the terms of the Mozilla Public License,
// v. 2.0. If a copy of the MPL was not distributed with this file, You can
// obtain one at https://mozilla.org/MPL/2.0/.
//
// From "GXV HTF Profiler-PRO" (c) Gregorius_XV & cdikici71 (MPL-2.0): the HTF
// SMT and PSP of each higher-timeframe candle against the one before it.
// Here the candles run oldest first (the original's run newest first).

/** What the readings need of a candle: its prices and when it opened */
export interface FlagCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  /** Open time, unix seconds */
  ot: number;
}

export interface FeatureFlags {
  /** This market and a correlated one disagree about taking the candle before's low */
  smtBull: boolean;
  /** ... about taking the candle before's high */
  smtBear: boolean;
  /** A bullish SMT where this market closed up and the correlated one down */
  pspBull: boolean;
  /** A bearish SMT where this market closed down and the correlated one up */
  pspBear: boolean;
}

const bodyDirection = (o: number, c: number) => (c > o ? 1 : c < o ? -1 : 0);

/** C1-C3 of the newest sequence: C1's index (oldest first), its way, whether C3 is labelled, and whether it is still in play */
export interface C123 {
  c1: number;
  /** A bullish sequence: C2 swept C1's low */
  bull: boolean;
  c3: boolean;
  /** "live" while its newest label is on the forming candle or the one just closed, "fading" one candle after */
  state: "live" | "fading" | "played";
}

/**
 * GXV's C1-C3 (its "C3 closure sweeps" off, its default): C2 takes C1's high (low) and closes back inside it. The
 * sequence labelled is the newest such one still standing: no later candle has closed back beyond the swept level, nor
 * traded beyond C2's extreme. C3 is labelled when the candle after C2 trades beyond C2's other extreme (a higher high
 * for a bullish sequence) and nothing since has traded beyond C3's extreme. "Only while in play" is this app's reading
 * (the original labels the newest sequence however old).
 */
export function c123Of(candles: readonly (FlagCandle & { closed: boolean })[]): C123 | null {
  let best: { c1: number; bull: boolean } | null = null;
  for (let i = 0; i + 1 < candles.length; i++) {
    const c1 = candles[i];
    const c2 = candles[i + 1];
    if (!c2.closed) continue;
    for (const high of [true, false]) {
      const swept = high ? c2.h > c1.h && c2.c < c1.h : c2.l < c1.l && c2.c > c1.l;
      if (!swept) continue;
      let standing = true;
      for (let k = i + 2; k < candles.length && standing; k++) {
        const c = candles[k];
        if (high ? c.c > c1.h || c.h > c2.h : c.c < c1.l || c.l < c2.l) standing = false;
      }
      if (standing && (!best || i > best.c1)) best = { c1: i, bull: !high };
    }
  }
  if (!best) return null;
  const { c1, bull } = best;
  const c2 = candles[c1 + 1];
  const c3c = candles[c1 + 2];
  let c3 = false;
  if (c3c && (bull ? c3c.h > c2.h : c3c.l < c2.l)) {
    c3 = true;
    for (let k = c1 + 3; k < candles.length; k++) if (bull ? candles[k].l < c3c.l : candles[k].h > c3c.h) c3 = false;
  }
  const newest = c1 + (c3 ? 2 : 1);
  const last = candles.length - 1;
  return { c1, bull, c3, state: newest >= last - 1 ? "live" : newest === last - 2 ? "fading" : "played" };
}

/**
 * HTF SMT and PSP for each candle against the one before it. SMT: this market and a correlated one disagree about
 * making a new high or low. PSP: an SMT where the two candles also closed in opposite directions. A candle with no
 * correlated candle at the same open, or the first, has none.
 */
export function featureFlags(candles: readonly FlagCandle[], pairs: readonly (readonly FlagCandle[])[]): FeatureFlags[] {
  const byOpen = pairs.map((list) => new Map(list.map((candle) => [candle.ot, candle])));
  return candles.map((source, index) => {
    const flags = { smtBull: false, smtBear: false, pspBull: false, pspBear: false };
    const previous = candles[index - 1];
    if (!previous) return flags;
    for (const list of byOpen) {
      const pair = list.get(source.ot);
      const pairPrevious = list.get(previous.ot);
      if (!pair || !pairPrevious) continue;
      const bull = (source.l < previous.l && pair.l > pairPrevious.l) || (source.l > previous.l && pair.l < pairPrevious.l);
      const bear = (source.h > previous.h && pair.h < pairPrevious.h) || (source.h < previous.h && pair.h > pairPrevious.h);
      const direction = bodyDirection(source.o, source.c);
      const pairDirection = bodyDirection(pair.o, pair.c);
      flags.smtBull ||= bull;
      flags.smtBear ||= bear;
      flags.pspBull ||= bull && direction === 1 && pairDirection === -1;
      flags.pspBear ||= bear && direction === -1 && pairDirection === 1;
    }
    return flags;
  });
}
