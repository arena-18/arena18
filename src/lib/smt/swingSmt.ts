import type { Bar } from "../market/types";

// Brought across from the trader's own platform on 4 Dec 2026, for the Day map's clean SMT lines.
//
// Swing SMTs on the chart's own timeframe (14 Oct 2026: the chart did not pick up an SMT between the
// 08:50 and 09:45 5m candles). GXV's SMT engine only compares each of its SMT timeframes' candles with
// the one before (did this 30m candle take the last one's high, and did the markets disagree), so two swing highs an
// hour apart on the 5m, the way the trader reads an SMT by eye, never meet in it. This reads them: each swing high
// (low) on this market against the earlier swings within LOOKBACK bars that still stand on the way (no high between
// reaches the line joining them), and each compared market's high on the same candles (a few candles either side, as two
// markets' swings can be minutes apart); one market past its earlier swing and another short of it is an SMT. This app's
// reading, not GXV's: the swing's strength, the lookback, the bar either side and "standing" are its numbers.
//
// The reach and the window are by time since 25 Nov 2026 (the trader's NQ 1m: 08:30 high 25,587.75, 10:00 lower high
// 25,509.75, YM past its 08:30 high only at 10:06 while NQ and ES held; the 5m caught it, the 1m did not): 36 bars was
// 36 minutes on the 1m against 3 hours on the 5m, and one bar either side missed YM's high six minutes after NQ's.
// `swingReach` gives at least REACH_SECONDS back and SLACK_SECONDS either side, never under the bar counts before.

/** Bars each side a swing's high (low) must be at or past */
export const SWING_STRENGTH = 2;
/** How far back an earlier swing is looked for, in bars */
export const SWING_LOOKBACK = 36;
/** A compared market's swing may be this many bars off this market's, at least */
export const SWING_SLACK = 1;
/** How far back an earlier swing is looked for, at least, in time */
export const REACH_SECONDS = 3 * 3600;
/** How far off this market's swing a compared market's may be, at least, in time */
export const SLACK_SECONDS = 10 * 60;

/** The lookback and the window either side, in bars, for bars of `barSeconds`: by time, never under the bar counts */
export function swingReach(barSeconds: number): { lookback: number; slack: number } {
  if (!(barSeconds > 0)) return { lookback: SWING_LOOKBACK, slack: SWING_SLACK };
  return { lookback: Math.max(SWING_LOOKBACK, Math.ceil(REACH_SECONDS / barSeconds)), slack: Math.max(SWING_SLACK, Math.floor(SLACK_SECONDS / barSeconds)) };
}

export interface SwingPair {
  name: string;
  bars: readonly Bar[];
  /** Read upside down (a market that moves against this one) */
  inverse?: boolean;
}

export interface SwingSmt {
  /** -1 at the highs (bearish), 1 at the lows (bullish) */
  dir: 1 | -1;
  /** The two swings on this market: bar indexes and their highs (lows) */
  a: number;
  b: number;
  aPrice: number;
  bPrice: number;
  /** This market went past its earlier swing (and some compared one did not), or held it (and some went past) */
  ownTook: boolean;
  /** The markets that went past the earlier swing and those that held it, this one included, each with its two prices */
  took: { name: string; from: number; to: number }[];
  held: { name: string; from: number; to: number }[];
  /** A later bar went past the further of the two swings: the SMT has been run */
  voided: boolean;
}

/** Whether bar `i` is a swing high (dir -1) or low (1): at or past the `strength` bars either side, past those before */
function isSwing(bars: readonly Bar[], i: number, dir: 1 | -1, strength: number): boolean {
  if (i < strength || i + strength >= bars.length) return false;
  const v = dir === -1 ? bars[i].high : -bars[i].low;
  for (let k = 1; k <= strength; k++) {
    const before = dir === -1 ? bars[i - k].high : -bars[i - k].low;
    const after = dir === -1 ? bars[i + k].high : -bars[i + k].low;
    if (before >= v || after > v) return false;
  }
  return true;
}

/** A swing past every bar within `strength` either side, a tie with any of them none */
function strictSwing(bars: readonly Bar[], i: number, dir: 1 | -1, strength: number): boolean {
  if (i < strength || i + strength >= bars.length) return false;
  const v = dir === -1 ? bars[i].high : -bars[i].low;
  for (let k = 1; k <= strength; k++) {
    if ((dir === -1 ? bars[i - k].high : -bars[i - k].low) >= v) return false;
    if ((dir === -1 ? bars[i + k].high : -bars[i + k].low) >= v) return false;
  }
  return true;
}

/**
 * The swing SMTs on `bars` (this market, `ownName`, oldest first) against `pairs` (the compared markets on the same timeframe,
 * matched by bar time), for swings from `from` on, oldest first. For each later swing, of the earlier swings it can be
 * joined to the one where the markets disagree that is furthest out (the highest high, the lowest low)
 */
export function swingSmts(
  bars: readonly Bar[],
  pairs: readonly SwingPair[],
  ownName: string,
  from = 0,
  lookback = SWING_LOOKBACK,
  strength = SWING_STRENGTH,
  slack = SWING_SLACK,
): SwingSmt[] {
  const usable = pairs.filter((p) => p.bars.length);
  if (!usable.length || bars.length < strength * 2 + 2) return [];
  const firstTime = bars[Math.max(0, from - lookback - slack)].time;
  const byTime = usable.map((p) => {
    const at = new Map<number, number>();
    for (let i = firstAtOrAfter(p.bars, firstTime); i < p.bars.length; i++) at.set(p.bars[i].time, i);
    return at;
  });
  const out: SwingSmt[] = [];
  for (const dir of [-1, 1] as const) {
    const level = (b: Bar) => (dir === -1 ? b.high : b.low);
    /** Past `than` the trade's way: higher for highs, lower for lows */
    const past = (v: number, than: number) => (dir === -1 ? v > than : v < than);
    // A compared market's high (low) around this market's bar `i`, upside down for an inverse one; null where it has none
    const theirs = (k: number, i: number): number | null => {
      const pair = usable[k];
      let best: number | null = null;
      for (let j = i - slack; j <= i + slack; j++) {
        const at = bars[j] ? byTime[k].get(bars[j].time) : undefined;
        if (at === undefined) continue;
        const b = pair.bars[at];
        const v = pair.inverse ? (dir === -1 ? -b.low : -b.high) : level(b);
        if (best === null || past(v, best)) best = v;
      }
      return best;
    };
    const swings: number[] = [];
    for (let i = Math.max(strength, from - lookback); i < bars.length - strength; i++) if (isSwing(bars, i, dir, strength)) swings.push(i);
    for (const b of swings) {
      if (b < from) continue;
      let best: SwingSmt | null = null;
      for (const a of swings) {
        if (a >= b || b - a > lookback) continue;
        const pa = level(bars[a]);
        const pb = level(bars[b]);
        // It stands on the way: nothing between reaches the line joining them
        let clear = true;
        for (let i = a + 1; i < b && clear; i++) {
          const line = pa + ((pb - pa) * (i - a)) / (b - a);
          if (!past(line, level(bars[i]))) clear = false;
        }
        if (!clear) continue;
        const ownTook = past(pb, pa);
        const took: SwingSmt["took"] = [];
        const held: SwingSmt["held"] = [];
        (ownTook ? took : held).push({ name: ownName, from: pa, to: pb });
        usable.forEach((pair, k) => {
          const fa = theirs(k, a);
          const fb = theirs(k, b);
          if (fa === null || fb === null) return;
          const shown = { name: pair.name, from: pair.inverse ? -fa : fa, to: pair.inverse ? -fb : fb };
          (past(fb, fa) ? took : held).push(shown);
        });
        if (!took.length || !held.length) continue;
        // Of those that disagree, the earlier swing furthest out
        if (best && !past(pa, best.aPrice)) continue;
        best = { dir: dir === -1 ? -1 : 1, a, b, aPrice: pa, bPrice: pb, ownTook, took, held, voided: false };
      }
      if (!best) continue;
      const far = past(best.aPrice, best.bPrice) ? best.aPrice : best.bPrice;
      for (let i = b + 1; i < bars.length; i++) {
        if (past(level(bars[i]), far)) {
          best.voided = true;
          break;
        }
      }
      out.push(best);
    }
  }
  return out.sort((x, y) => x.b - y.b || x.dir - y.dir);
}

/**
 * SMTs as a clean chart pairs them (4 Dec 2026, matched to the trader's TradingView screenshots: YM on 3 Nov 2026, its
 * 01:39 → 05:06 and 06:24 → 06:33 highs named NQ/ES, and SI against gold): each swing (past every bar within `strength`
 * either side, a tie none, as TradingView's pivots; 1 a three-candle fractal; ties made 05:57 → 06:09 one he does not draw) paired with the last earlier swing still past it, the one it failed to take, within `reach` bars;
 * an SMT when a compared market took its own swing there (read within `slack` bars) while this one failed. Of the SMTs
 * against one earlier swing, only the newest is kept: each later failure replaces the line. This app's reading of what
 * his charts draw; his indicator is closed.
 */
export function pairedSmts(bars: readonly Bar[], pairs: readonly SwingPair[], ownName: string, from = 0, reach = 160, strength = 1, slack = 1): SwingSmt[] {
  const usable = pairs.filter((p) => p.bars.length);
  if (!usable.length || bars.length < strength * 2 + 2) return [];
  // Only the compared markets' bars from the first swing read on (10 Dec 2026: all of them, 20,000 on a live 1m chart, were
  // put in a map four times a second)
  const firstTime = bars[Math.max(0, Math.max(strength, from - reach) - slack)].time;
  const byTime = usable.map((p) => {
    const at = new Map<number, number>();
    for (let i = firstAtOrAfter(p.bars, firstTime); i < p.bars.length; i++) at.set(p.bars[i].time, i);
    return at;
  });
  const out: SwingSmt[] = [];
  for (const dir of [-1, 1] as const) {
    const level = (b: Bar) => (dir === -1 ? b.high : b.low);
    const past = (v: number, than: number) => (dir === -1 ? v > than : v < than);
    const theirs = (k: number, i: number): number | null => {
      const pair = usable[k];
      let best: number | null = null;
      for (let j = i - slack; j <= i + slack; j++) {
        const at = bars[j] ? byTime[k].get(bars[j].time) : undefined;
        if (at === undefined) continue;
        const b = pair.bars[at];
        const v = pair.inverse ? (dir === -1 ? -b.low : -b.high) : level(b);
        if (best === null || past(v, best)) best = v;
      }
      return best;
    };
    const swings: number[] = [];
    for (let i = Math.max(strength, from - reach); i < bars.length - strength; i++) if (strictSwing(bars, i, dir, strength)) swings.push(i);
    /** The newest SMT against each earlier swing */
    const byEarlier = new Map<number, SwingSmt>();
    for (let n = 0; n < swings.length; n++) {
      const b = swings[n];
      if (b < from) continue;
      const pb = level(bars[b]);
      // The last earlier swing still past this one: the one it failed to take
      let a: number | null = null;
      for (let m = n - 1; m >= 0 && b - swings[m] <= reach; m--) {
        if (!past(pb, level(bars[swings[m]]))) {
          a = swings[m];
          break;
        }
      }
      if (a === null) continue;
      const pa = level(bars[a]);
      const took: SwingSmt["took"] = [];
      const held: SwingSmt["held"] = [{ name: ownName, from: pa, to: pb }];
      usable.forEach((pair, k) => {
        const fa = theirs(k, a);
        const fb = theirs(k, b);
        if (fa === null || fb === null || !past(fb, fa)) return;
        took.push({ name: pair.name, from: pair.inverse ? -fa : fa, to: pair.inverse ? -fb : fb });
      });
      if (!took.length) continue;
      byEarlier.set(a, { dir: dir === -1 ? -1 : 1, a, b, aPrice: pa, bPrice: pb, ownTook: false, took, held, voided: false });
    }
    for (const smt of byEarlier.values()) {
      // Run once a later bar goes past the earlier swing, the further of the two
      for (let i = smt.b + 1; i < bars.length; i++) {
        if (past(level(bars[i]), smt.aPrice)) {
          smt.voided = true;
          break;
        }
      }
      out.push(smt);
    }
  }
  return out.sort((x, y) => x.b - y.b || x.dir - y.dir);
}

/** The first bar at or after `time`, by its place (bars oldest first) */
function firstAtOrAfter(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
