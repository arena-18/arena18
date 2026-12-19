// The view carried from one market to the next on the same timeframe (11 Dec 2026, the trader on a 14" MacBook: one
// chart, the group's markets switched by key to check for SMTs, where each switch framed the latest candles at the
// default zoom and the swing being compared was gone). At the latest candles the zoom and the last candle's place are
// kept; back in history, the same stretch of time. The same day the timeframe keys (5 to 0) took it for another
// timeframe of the same market. Since 17 Dec 2026 each timeframe has a zoom of its own (lib/chartZoom.ts): at the latest
// candles the switch frames them afresh, and back in history the moment in the middle of the view stays in the middle, so
// the candle studied on 1m is where the eye is on 5m.

export type KeptView =
  /** Showing the latest candle: how many candles sit left of it, and the bars past it beyond the chart's own room */
  | { kind: "latest"; shown: number; past: number }
  /** Back in history: the moments at the left and right edges */
  | { kind: "span"; left: number; right: number }
  /** Back in history, for another timeframe: the moment in the middle of the view */
  | { kind: "moment"; middle: number };

export interface LogicalRange {
  from: number;
  to: number;
}

/**
 * What to keep of a view over `count` candles with `room` bars kept past the last, `momentOf` giving a logical
 * position's moment. Null with nothing to keep.
 */
export function keepView(
  range: LogicalRange | null,
  count: number,
  room: number,
  momentOf: (logical: number) => number,
  /** "times" for another market on the same timeframe, "moment" for another timeframe of the same market */
  how: "times" | "moment" = "times",
): KeptView | null {
  if (!range || count < 1 || !(range.to > range.from)) return null;
  const last = count - 1;
  if (how === "moment") return range.to >= last ? null : { kind: "moment", middle: momentOf((range.from + range.to) / 2) };
  if (range.to >= last) return { kind: "latest", shown: last - range.from, past: range.to - last - room };
  return { kind: "span", left: momentOf(range.from), right: momentOf(range.to) };
}

/** The kept view on `count` candles with their own `room`, a moment's `bars` bars across; null where it cannot be shown */
export function viewFor(kept: KeptView, count: number, room: number, logicalOf: (moment: number) => number, bars = 0): LogicalRange | null {
  if (count < 1) return null;
  const last = count - 1;
  const middle = kept.kind === "moment" ? logicalOf(kept.middle) : 0;
  const range =
    kept.kind === "latest"
      ? { from: last - kept.shown, to: last + room + kept.past }
      : kept.kind === "moment"
        ? { from: middle - bars / 2, to: middle + bars / 2 }
        : { from: logicalOf(kept.left), to: logicalOf(kept.right) };
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || !(range.to > range.from)) return null;
  // A stretch of time this market's candles do not reach (all before its first, or after its last) shows nothing
  if (range.to < 0 || range.from > last) return null;
  return range;
}

/**
 * A view centred on a moment may reach past the last candle on a longer timeframe, leaving the right of the chart
 * empty: moved back so it ends at the last candle and the chart's room, the zoom unchanged. `clamped` says it was.
 */
export function endAtLatest(range: LogicalRange, count: number, room: number): { range: LogicalRange; clamped: boolean } {
  const over = range.to - (count - 1 + room);
  return over > 0 ? { range: { from: range.from - over, to: range.to - over }, clamped: true } : { range, clamped: false };
}
