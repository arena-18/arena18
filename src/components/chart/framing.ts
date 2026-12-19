// How the chart frames its candles: how wide a candle is on a timeframe never zoomed, and the prices fitted about them.

/** A candle's width on a timeframe the trader has not zoomed: bodies and wicks read at a glance */
export const FRAMED_PX = 6.5;
/** …with at least and at most this many of them, so a small chart still has its context and a wide one is not a wall */
export const LEAST_FRAMED = 50;
export const MOST_FRAMED = 140;
/** …and at least this wide where an indicator asks for a lot of room beside them */
export const LEAST_FRAMED_PX = 4;
/** A market with few candles yet (a weekly chart) is not blown up past this */
const WIDEST_FRAMED_PX = 14;

/**
 * Pixels a candle for the latest candles framed in `area` pixels (the chart less the room kept past the last one), of
 * `count` there are. 17 Dec 2026: 140 were framed whatever the width, 2.5px each on one of three charts.
 */
export function framedSpacing(area: number, count: number): number {
  const wanted = Math.min(MOST_FRAMED, Math.max(LEAST_FRAMED, area / FRAMED_PX));
  return Math.min(WIDEST_FRAMED_PX, Math.max(LEAST_FRAMED_PX, area / Math.max(1, Math.min(wanted, count))));
}

/**
 * The price range in which candles from `low` to `high` fill `fill` of the height, centred (2 Nov 2026, one
 * stretch shared by every chart, each fitting its own candles)
 */
export function fitToFill(low: number, high: number, fill: number): { min: number; max: number } {
  const span = (high - low) / fill;
  const mid = (low + high) / 2;
  return { min: mid - span / 2, max: mid + span / 2 };
}

/** How much of a framed trade's own height is left clear above and below it */
export const TRADE_FRAME_PAD = 0.25;

/**
 * The price range that frames a trade (15 Dec 2026: on a chart fitted to a wide day a trade's stop, entry and target
 * sat a few pixels apart, too close to grab): from its lowest level to its highest with `pad` of that height clear on
 * each side. null with fewer than two different levels.
 */
export function tradeFrame(levels: readonly (number | null | undefined)[], pad = TRADE_FRAME_PAD): { from: number; to: number } | null {
  const prices = levels.filter((p): p is number => typeof p === "number" && Number.isFinite(p));
  if (prices.length < 2) return null;
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  if (!(high > low)) return null;
  const room = (high - low) * pad;
  return { from: low - room, to: high + room };
}

/** Whether a price scale already shows `frame` (to within 2% of its height), so the same key puts the fit back */
export function showsFrame(shown: { from: number; to: number } | null, frame: { from: number; to: number }): boolean {
  if (!shown) return false;
  const slack = (frame.to - frame.from) * 0.02;
  return Math.abs(shown.from - frame.from) <= slack && Math.abs(shown.to - frame.to) <= slack;
}
