import { candleCloseAt, formatCountdown, tfLabel, tfSeconds } from "@/lib/market/periods";
import { barOpenUtc } from "@/lib/market/time";
import type { Bar, Timeframe } from "@/lib/market/types";
import { c123Of, featureFlags, type C123, type FeatureFlags } from "./flags";

// Higher-timeframe candles beside price: for each chosen timeframe longer than the chart's, its last few candles drawn
// past the last bar at their real prices, with GXV's HTF SMT and PSP against the correlated markets, the fair value
// gaps still open among them, the last closed candle's 50% and the forming candle's open.

export const HTF_CHOICES: Timeframe[] = ["15m", "30m", "1h", "4h", "1D"];
export const HTF_DEFAULT: Timeframe[] = ["15m", "30m", "4h", "1D"];
/** Candles a panel shows, the last forming: 5 unless the trader picks another count (4 Dec 2026), 2 to 20 */
export const PANEL_CANDLES = 5;
export const MIN_PANEL_CANDLES = 2;
export const MAX_PANEL_CANDLES = 20;

/** The higher-timeframe candles as the trader set them: on, which timeframes, how many candles each */
export interface HtfSettings {
  on: boolean;
  tfs: Timeframe[];
  candles?: number;
}

/** A panel's candle count as kept, held to 2-20 */
export function panelCandlesOf(count: number | undefined): number {
  return typeof count === "number" && Number.isFinite(count) ? Math.round(Math.min(MAX_PANEL_CANDLES, Math.max(MIN_PANEL_CANDLES, count))) : PANEL_CANDLES;
}
/** Candles read for gaps: a gap left before the panel's first candle can still be open beside it */
const READ_CANDLES = 40;

export interface PanelCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  /** Open time, unix seconds */
  ot: number;
  closed: boolean;
}

/** A fair value gap still open: from the candle that left it (its index among the panel's candles) to the panel's end */
export interface PanelGap {
  from: number;
  top: number;
  bottom: number;
  bull: boolean;
}

export interface Panel {
  tf: Timeframe;
  label: string;
  /** Oldest first; the last is forming unless the market is shut */
  candles: PanelCandle[];
  /** Each candle's SMT and PSP against the one before */
  flags: FeatureFlags[];
  gaps: PanelGap[];
  /** The last closed candle's 50%, from that candle (its index) to the panel's end */
  mid: { from: number; price: number } | null;
  /** The forming candle's open, from it to the panel's end */
  open: { from: number; price: number } | null;
  /** Time left in the forming candle, "12:03"; null while the market is shut */
  left: string | null;
  /** GXV's C1-C3 of the newest sequence while in play, C1 by its index among the panel's candles */
  c123: C123 | null;
}

/**
 * The markets read against each other for SMT and PSP: the index triad (the Dow with the Russell too, the Russell with
 * the Dow), crude with its two refined products, gold with silver. Micros against micros, minis against minis.
 */
const FAMILIES: Record<string, string[]> = {
  MNQ: ["MES", "MYM"],
  MES: ["MNQ", "MYM"],
  MYM: ["MES", "MNQ", "M2K"],
  M2K: ["MYM"],
  NQ: ["ES", "YM"],
  ES: ["NQ", "YM"],
  YM: ["ES", "NQ", "RTY"],
  RTY: ["YM"],
  MCL: ["RB", "HO"],
  CL: ["RB", "HO"],
  RB: ["CL", "HO"],
  HO: ["CL", "RB"],
  MGC: ["SI"],
  GC: ["SI"],
  SI: ["GC"],
};

export function pairsOf(symbol: string): string[] {
  return FAMILIES[symbol] ?? [];
}

/** The chosen timeframes a chart shows panels for: those longer than its own, shortest first */
export function panelTimeframes(chosen: readonly Timeframe[], chart: Timeframe): Timeframe[] {
  const own = tfSeconds(chart) ?? 0;
  return [...chosen].filter((tf) => (tfSeconds(tf) ?? 0) > own).sort((a, b) => (tfSeconds(a) ?? 0) - (tfSeconds(b) ?? 0));
}

/** A timeframe's bars as candles, the last `count`, each closed once its period is over by `now` */
export function candlesOf(bars: readonly Bar[], tf: Timeframe, count: number, now: number): PanelCandle[] {
  const size = tfSeconds(tf) ?? 0;
  return bars.slice(-count).map((b, i, list) => {
    const ot = barOpenUtc(b.time, tf);
    return { o: b.open, h: b.high, l: b.low, c: b.close, ot, closed: i < list.length - 1 || now >= ot + size };
  });
}

/**
 * Fair value gaps among closed candles still open by the last candle: a bullish one where a candle's low is above the
 * high of the candle two before (the gap between them), shrinking as later candles trade into it, gone once one trades
 * through it. Indices are the candles'.
 */
export function openGaps(candles: readonly PanelCandle[]): PanelGap[] {
  const out: PanelGap[] = [];
  for (let i = 1; i + 1 < candles.length; i++) {
    const before = candles[i - 1];
    const after = candles[i + 1];
    if (!after.closed) continue;
    for (const bull of [true, false]) {
      let bottom = bull ? before.h : after.h;
      let top = bull ? after.l : before.l;
      if (top <= bottom) continue;
      let open = true;
      for (let k = i + 2; k < candles.length && open; k++) {
        const c = candles[k];
        if (bull) {
          if (c.l <= bottom) open = false;
          else top = Math.min(top, c.l);
        } else if (c.h >= top) open = false;
        else bottom = Math.max(bottom, c.h);
      }
      if (open && top > bottom) out.push({ from: i, top, bottom, bull });
    }
  }
  return out;
}

/** One panel from the timeframe's bars of this market and of each correlated one */
export function buildPanel(tf: Timeframe, bars: readonly Bar[], pairBars: readonly (readonly Bar[])[], now: number, count = PANEL_CANDLES): Panel | null {
  const read = candlesOf(bars, tf, READ_CANDLES, now);
  if (!read.length) return null;
  const skip = Math.max(0, read.length - count);
  const candles = read.slice(skip);
  const pairs = pairBars.map((list) => candlesOf(list, tf, READ_CANDLES, now));
  const flags = featureFlags(read, pairs).slice(skip);
  // Gaps left before the panel's first candle are drawn from its start
  const gaps = openGaps(read)
    .filter((g) => g.from + 1 >= skip)
    .map((g) => ({ ...g, from: Math.max(0, g.from - skip) }));
  const last = candles.length - 1;
  const forming = !candles[last].closed;
  const closedAt = forming ? last - 1 : last;
  const mid = closedAt >= 0 ? { from: closedAt, price: (candles[closedAt].h + candles[closedAt].l) / 2 } : null;
  const open = forming ? { from: last, price: candles[last].o } : null;
  const closes = forming ? candleCloseAt(now, tf) : null;
  const seq = c123Of(read);
  const c123 = seq && seq.state !== "played" && seq.c1 >= skip ? { ...seq, c1: seq.c1 - skip } : null;
  return { tf, label: tfLabel(tf), candles, flags, gaps, mid, open, left: closes === null ? null : formatCountdown(closes - now), c123 };
}
