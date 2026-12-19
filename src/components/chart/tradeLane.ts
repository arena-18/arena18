// The trade lane (16 Dec 2026: the position tool ran right across the page, over the
// candles): a planned trade and one that is on are drawn in a narrow lane right beside the last candle, the same
// width on every timeframe, and nothing of them is drawn over the candles. The chart keeps room for it past the last
// candle and the higher-timeframe panels move over, so it covers neither. Scrolled back in time, with no room beside the
// last candle, the lane sits at the chart's right edge as lines and tags alone, so the candles under it stay clear. Pure, so it is tested without a chart.

export interface Lane {
  left: number;
  right: number;
  /** Over the candles, with no room beside the last one: drawn as lines and tags alone, nothing tinted */
  over?: boolean;
}

/** The lane's width, and the space kept either side of it, in pixels */
export const LANE_PX = 204;
export const LANE_GAP = 12;
/** On a narrow chart the lane takes at most this share of it */
const MOST_SHARE = 0.42;
/** Tags keep clear of the legend along the chart's top */
export const TAGS_TOP = 34;

/** The lane's width on a chart this wide */
export const laneWidth = (width: number): number => (width > 0 ? Math.min(LANE_PX, Math.round(width * MOST_SHARE)) : LANE_PX);

/** Where the lane sits: just past the last candle's right edge (`candleRight`), or at the chart's right edge */
export function laneAt(candleRight: number | null, width: number): Lane {
  const w = laneWidth(width);
  const most = Math.max(0, width - w - 4);
  const left = candleRight === null ? most : Math.max(0, Math.min(Math.round(candleRight + LANE_GAP), most));
  // A few pixels of the gap given up is still beside the candles
  return candleRight === null || left < candleRight - 2 ? { left, right: left + w, over: true } : { left, right: left + w };
}

/**
 * Where each tag sits, its middle, for levels at `ys`: on its own line where there is room, else stepped clear of the
 * others away from `anchor` (the entry, whose tag stays put), and always within [min, max], so a level off the chart
 * keeps its tag at the edge.
 */
export function stackTags(ys: readonly number[], anchor: number, step: number, min = -Infinity, max = Infinity): number[] {
  const clamp = (y: number) => Math.min(max, Math.max(min, y));
  const order = ys.map((y, i) => ({ i, want: y, y: clamp(y) })).sort((a, b) => a.want - b.want || a.i - b.i);
  const at = order.findIndex((o) => o.i === anchor);
  if (at >= 0) {
    for (let k = at - 1; k >= 0; k--) order[k].y = Math.min(order[k].y, order[k + 1].y - step);
    for (let k = at + 1; k < order.length; k++) order[k].y = Math.max(order[k].y, order[k - 1].y + step);
  }
  // Pushed back in from an edge, the rest making room
  for (let k = 0; k < order.length; k++) order[k].y = Math.max(order[k].y, k ? order[k - 1].y + step : min);
  for (let k = order.length - 1; k >= 0; k--) order[k].y = Math.min(order[k].y, k < order.length - 1 ? order[k + 1].y - step : max);
  const out = new Array<number>(ys.length);
  for (const o of order) out[o.i] = o.y;
  return out;
}

/** Pixels from a candle's wick tip within which a level dragged over that candle catches it */
export const WICK_REACH = 12;

export interface WickCatch {
  price: number;
  /** "under the low", "at the high" */
  name: string;
  /** The wick tip itself, for the ring */
  tip: number;
}

/**
 * The level a drag over a candle catches: its high or low, whichever tip is nearer the pointer and within WICK_REACH. A
 * stop goes a tick past the tip (under a low for a long's stop, over a high for a short's), the entry and target on it.
 */
export function wickCatch(
  bar: { high: number; low: number },
  yOf: (price: number) => number | null,
  pointerY: number,
  part: "entry" | "stop" | "target",
  side: "long" | "short",
  tick: number,
): WickCatch | null {
  const hit = (["low", "high"] as const)
    .map((tip) => ({ tip, y: yOf(bar[tip]) }))
    .filter((t): t is { tip: "low" | "high"; y: number } => t.y !== null && Math.abs(t.y - pointerY) <= WICK_REACH)
    .sort((a, b) => Math.abs(a.y - pointerY) - Math.abs(b.y - pointerY))[0];
  if (!hit) return null;
  const tip = bar[hit.tip];
  if (part !== "stop") return { price: tip, name: `at the ${hit.tip}`, tip };
  const price = Number((tip + (side === "long" ? -tick : tick)).toFixed(6));
  return { price, name: `${side === "long" ? "under" : "over"} the ${hit.tip}`, tip };
}
