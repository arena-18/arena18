// Order flow kept from the live trade stream (26 Oct 2026, recording was started before building on it,
// from Stoic's sheets: delta, absorption and exhaustion at value edges). ProjectX marks each trade Buy or Sell
// (GatewayTrade's `type`, 0 and 1); whether that is the side that took liquidity is not in its docs, so the recorder also
// keeps where each trade printed against the best bid and ask (`aggressorOf`) until that is settled. A minute is kept as
// the volume bought and sold at each price, a footprint, in whole ticks from its lowest price.

/** The side a trade's mark gives: +1 Buy, −1 Sell, 0 none */
export type Side = 1 | -1 | 0;

export interface FootprintMinute {
  /** The minute's start, unix seconds */
  time: number;
  /** Its lowest price, in ticks */
  lo: number;
  /** Volume marked Buy, Sell and neither at each tick from `lo` up */
  buy: number[];
  sell: number[];
  other: number[];
}

/** ProjectX's TradeLogType: 0 Buy, 1 Sell; anything else unmarked */
export function sideOf(type: unknown): Side {
  return type === 0 ? 1 : type === 1 ? -1 : 0;
}

/** Adds a trade to its minute's footprint, making the minute or widening it as needed */
export function addTrade(minute: FootprintMinute | undefined, time: number, price: number, size: number, side: Side, tick: number): FootprintMinute {
  const at = Math.round(price / tick);
  const start = Math.floor(time / 60) * 60;
  const m = minute && minute.time === start ? minute : { time: start, lo: at, buy: [], sell: [], other: [] };
  if (at < m.lo) {
    const pad = new Array<number>(m.lo - at).fill(0);
    m.buy = [...pad, ...m.buy];
    m.sell = [...pad, ...m.sell];
    m.other = [...pad, ...m.other];
    m.lo = at;
  }
  const i = at - m.lo;
  for (const row of [m.buy, m.sell, m.other]) while (row.length <= i) row.push(0);
  if (side === 1) m.buy[i] += size;
  else if (side === -1) m.sell[i] += size;
  else m.other[i] += size;
  return m;
}

/** A minute as one line of its day's file: its rows trimmed of trailing zeros, `other` left out when empty */
export function lineOf(m: FootprintMinute): string {
  const trim = (row: number[]) => {
    let end = row.length;
    while (end > 0 && !row[end - 1]) end--;
    return row.slice(0, end);
  };
  const out: Record<string, unknown> = { t: m.time, lo: m.lo, b: trim(m.buy), s: trim(m.sell) };
  if (m.other.some((v) => v > 0)) out.o = trim(m.other);
  return JSON.stringify(out);
}

/** A day's file read back, minutes in time order, lines for one minute (written either side of a flush) added together */
export function parseLines(text: string): FootprintMinute[] {
  const byTime = new Map<number, FootprintMinute>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let row: { t: number; lo: number; b?: number[]; s?: number[]; o?: number[] };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row.t !== "number" || typeof row.lo !== "number") continue;
    let m = byTime.get(row.t);
    // Prices are kept in ticks, so they are added back on a grid of one
    const add = (values: number[] | undefined, side: Side) => {
      (values ?? []).forEach((v, i) => {
        if (v) m = addTrade(m, row.t, row.lo + i, v, side, 1);
      });
    };
    add(row.b, 1);
    add(row.s, -1);
    add(row.o, 0);
    if (m) byTime.set(row.t, m);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** A minute's delta: bought less sold */
export function deltaOf(m: FootprintMinute): number {
  return m.buy.reduce((a, b) => a + b, 0) - m.sell.reduce((a, b) => a + b, 0);
}

/** Where a trade printed against the best bid and ask: at or over the ask, at or under the bid, or between */
export function aggressorOf(price: number, bid: number, ask: number): "ask" | "bid" | "inside" {
  if (price >= ask) return "ask";
  if (price <= bid) return "bid";
  return "inside";
}

/** Each mark's trades by where they printed, to settle what ProjectX's Buy and Sell mean */
export interface SideCheck {
  since: number;
  buy: { ask: number; bid: number; inside: number };
  sell: { ask: number; bid: number; inside: number };
  /** Trades with no quote within QUOTE_FRESH_S, or no mark */
  noQuote: number;
  noSide: number;
}

export const QUOTE_FRESH_S = 2;

export function emptyCheck(since: number): SideCheck {
  return { since, buy: { ask: 0, bid: 0, inside: 0 }, sell: { ask: 0, bid: 0, inside: 0 }, noQuote: 0, noSide: 0 };
}

export function checkTrade(check: SideCheck, side: Side, price: number, quote: { bid: number; ask: number; at: number } | undefined, time: number): void {
  if (side === 0) {
    check.noSide++;
    return;
  }
  if (!quote || !(quote.bid > 0) || !(quote.ask > 0) || Math.abs(time - quote.at) > QUOTE_FRESH_S) {
    check.noQuote++;
    return;
  }
  check[side === 1 ? "buy" : "sell"][aggressorOf(price, quote.bid, quote.ask)]++;
}

/**
 * What the check says so far: "aggressor" when Buy trades print at the ask and Sell at the bid (the mark is the side that
 * took liquidity), "resting" when the other way round, null while too few or mixed (a 90% share of the two ends needed)
 */
export function checkReading(c: SideCheck, least = 500): "aggressor" | "resting" | null {
  const ends = c.buy.ask + c.buy.bid + c.sell.ask + c.sell.bid;
  if (ends < least) return null;
  const agree = (c.buy.ask + c.sell.bid) / ends;
  return agree >= 0.9 ? "aggressor" : agree <= 0.1 ? "resting" : null;
}

/** How the recording stands, for Settings */
export interface OrderflowStatus {
  recording: boolean;
  markets: string[];
  /** When the side check began, and what it says so far */
  since: number | null;
  reading: "aggressor" | "resting" | null;
  /** Buy and Sell trades at the ask and the bid, all markets together */
  buyAtAsk: number;
  buyAtBid: number;
  sellAtAsk: number;
  sellAtBid: number;
  /** Minutes written since the app started, and the newest one */
  written: number;
  lastMinute: number | null;
  error: string | null;
}

// ── On the chart: each candle's order flow from the recorded minutes, the heaviest
// prices in it as bubbles, and its delta as a shade of the candle ──

/** The markets recorded (the recorder's list, here so the chart knows which have order flow) */
export const ORDERFLOW_MARKETS = ["ES", "NQ", "YM", "RTY", "MES", "MNQ", "MYM", "M2K"];

/** A candle's order flow: the volume bought and sold at each row of `rowTicks` ticks, from row `lo` up */
export interface BarFlow {
  time: number;
  lo: number;
  buy: number[];
  sell: number[];
  /** Unmarked volume, all rows together */
  other: number;
}

/** Adds a minute's footprint to its candle's rows (a new candle when `flow` is undefined) */
export function addMinute(flow: BarFlow | undefined, barTime: number, m: FootprintMinute, rowTicks = 1): BarFlow {
  const rows = Math.max(m.buy.length, m.sell.length, m.other.length);
  if (!rows) return flow ?? { time: barTime, lo: Math.floor(m.lo / rowTicks), buy: [], sell: [], other: 0 };
  const first = Math.floor(m.lo / rowTicks);
  const last = Math.floor((m.lo + rows - 1) / rowTicks);
  const f = flow ?? { time: barTime, lo: first, buy: [], sell: [], other: 0 };
  if (first < f.lo) {
    const pad = new Array<number>(f.lo - first).fill(0);
    f.buy = pad.concat(f.buy);
    f.sell = pad.concat(f.sell);
    f.lo = first;
  }
  for (let r = f.buy.length; r <= last - f.lo; r++) {
    f.buy.push(0);
    f.sell.push(0);
  }
  for (let i = 0; i < rows; i++) {
    const r = Math.floor((m.lo + i) / rowTicks) - f.lo;
    f.buy[r] += m.buy[i] ?? 0;
    f.sell[r] += m.sell[i] ?? 0;
    f.other += m.other[i] ?? 0;
  }
  return f;
}

/** A row's price: its middle, so a row of several ticks sits between them */
export const rowPrice = (row: number, rowTicks: number, tick: number): number => (row * rowTicks + (rowTicks - 1) / 2) * tick;

/** Bought less sold */
export function flowDelta(f: BarFlow): number {
  let d = 0;
  for (let i = 0; i < f.buy.length; i++) d += f.buy[i] - f.sell[i];
  return d;
}

/** Every row's volume (bought and sold; unmarked volume has no row) */
export function flowVolume(f: BarFlow): number {
  let v = 0;
  for (let i = 0; i < f.buy.length; i++) v += f.buy[i] + f.sell[i];
  return v;
}

/** Index of the first minute at or after `time` */
export function minuteAtOrAfter(minutes: readonly FootprintMinute[], time: number): number {
  let lo = 0;
  let hi = minutes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (minutes[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The candles' order flow from `minutes` (in time order) between `from` and `to` (minute starts, `to` left out), each
 * minute in the candle `bucket` puts it in, onto `into` (a new map when not given)
 */
export function barFlows(
  minutes: readonly FootprintMinute[],
  bucket: (minute: number) => number,
  rowTicks: number,
  from = -Infinity,
  to = Infinity,
  into = new Map<number, BarFlow>(),
): Map<number, BarFlow> {
  for (let i = from === -Infinity ? 0 : minuteAtOrAfter(minutes, from); i < minutes.length; i++) {
    const m = minutes[i];
    if (m.time >= to) break;
    const time = bucket(m.time);
    into.set(time, addMinute(into.get(time), time, m, rowTicks));
  }
  return into;
}

/** A copy that can be added to without touching the original (a kept candle the live minutes add to) */
export const copyFlow = (f: BarFlow): BarFlow => ({ time: f.time, lo: f.lo, buy: f.buy.slice(), sell: f.sell.slice(), other: f.other });

/**
 * The least volume a row needs to be one of the heaviest `top` (a share, 0.02 the top 2%) of every row traded in
 * `flows`, and at least `least`; Infinity when nothing traded
 */
export function heavyCut(flows: Iterable<BarFlow>, top: number, least = 0): number {
  // Volumes are whole contracts, so they are counted rather than sorted
  const counts = new Map<number, number>();
  let n = 0;
  for (const f of flows) {
    for (let i = 0; i < f.buy.length; i++) {
      const v = f.buy[i] + f.sell[i];
      if (v <= 0) continue;
      counts.set(v, (counts.get(v) ?? 0) + 1);
      n++;
    }
  }
  if (!n) return Infinity;
  // The rows kept: at least one, the heaviest
  let keep = Math.max(1, Math.round(n * Math.min(1, Math.max(0, top))));
  const volumes = [...counts.keys()].sort((a, b) => b - a);
  let cut = volumes[0];
  for (const v of volumes) {
    cut = v;
    keep -= counts.get(v)!;
    if (keep <= 0) break;
  }
  return Math.max(cut, least, 1);
}

/** A heavy row shown as a bubble */
export interface FlowBubble {
  /** The candle's bar index, and its time */
  x: number;
  time: number;
  price: number;
  volume: number;
  /** The share of it bought, 0 to 1 */
  bought: number;
}

/** Each candle's rows at or over `cut` as bubbles, for the candles in `bars` (by time) */
export function bubblesOf(flows: Iterable<BarFlow>, barIndex: (time: number) => number | null, cut: number, rowTicks: number, tick: number): FlowBubble[] {
  const out: FlowBubble[] = [];
  for (const f of flows) {
    const x = barIndex(f.time);
    if (x === null) continue;
    for (let i = 0; i < f.buy.length; i++) {
      const volume = f.buy[i] + f.sell[i];
      if (volume < cut) continue;
      out.push({ x, time: f.time, price: rowPrice(f.lo + i, rowTicks, tick), volume, bought: f.buy[i] / volume });
    }
  }
  return out.sort((a, b) => a.x - b.x || a.price - b.price);
}

/** Which side a bubble's row went to: bought, sold, or neither by `share` (0.6: 60% or more) */
export function bubbleSide(bought: number, share: number): 1 | -1 | 0 {
  return bought >= share ? 1 : 1 - bought >= share ? -1 : 0;
}

/**
 * How strongly to shade a candle by its delta, 0 to 1: its delta against `ref`, a heavy delta for the market (the 90th
 * percentile of the candles' around it), times `strength` (1.5 by default)
 */
export function deltaShade(delta: number, ref: number, strength: number): number {
  if (!(ref > 0)) return delta ? 1 : 0;
  return Math.min(1, (strength * Math.abs(delta)) / ref);
}

/** The `p` quantile (0 to 1) of the candles' absolute deltas; 0 with none */
export function deltaRef(deltas: readonly number[], p = 0.9): number {
  if (!deltas.length) return 0;
  const sorted = deltas.map(Math.abs).sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}
