// The engine in this file is a port of CantoLab's "IFVG Ultimate+" (https://github.com/cantolab/IFVG-Ultimate-Dodgy),
// whose README gives its licence as: "MIT. Do whatever you want with it. Just don't sell it."
// Copyright (c) CantoLab. The notice and the MIT License's text are in licenses/IFVG-Ultimate-Plus.txt.

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { marketOpen } from "../market/periods";
import { bucketStart, etMinuteOfDay, parseClock, tradeDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { higherTimeframe, sma } from "./ta";
import { barsFromTime, recentStart, shiftDrawings } from "./recent";
import {
  AUTO_COLOR,
  resolveColor,
  withAlpha,
  type Drawing,
  type IndicatorDefinition,
  type InputSpec,
  type Params,
} from "./types";

/** Displacement, the app's own reading: a candle at least DISP_RANGE times the average range of the DISP_BARS before it, its body at least DISP_BODY of its range */
const DISP_RANGE = 2;
const DISP_BARS = 20;
const DISP_BODY = 0.6;

// The IFVG model: an FVG made on the way into a swing, then a candle closing back through it (the inversion), entered
// at that close, the stop past the swing (or the gap), break even at the swing the leg came from.
//
// The engine is a port of Canto Lab's "IFVG Ultimate+" (Pine v6, MIT; github.com/cantolab/IFVG-Ultimate-Dodgy).
// Ported rule for rule: the 3-bar swing a leg starts from, the gaps collected along it (the deepest one, or a run of
// them in Series), the freeze while the leg pauses, the inversion within 6 or 15 candles, the B.E check, the HTF
// fractal sweeps ("$$$") and HTF FVG zones, Wick / Body / IFVG stops, RR projections, the setups kept. This app's
// changes, each said where it is made:
//   - the wick and body stops are read up to the confirming candle; the original also reads the candle after it, which
//     on a closed chart is a candle after the entry (on a live chart it grows tick by tick, and the stop with it);
//   - losing setups are shown unless "Hide losing setups" is on (the original hides them by default, after they lose);
//   - the stop, B.E and RR lines are display switches only (in the original, hiding the stop or B.E line also stops
//     the setup ever being stopped or reaching B.E);
//   - ties between equal highs or lows in a 3-bar swing go to the newer bar: Pine's ta.lowestbars does not say;
//   - alerts and the watermark are left out.
//
// This app's filters, off by default, none of them in the original: displacement (the confirming candle at least
// DISP_RANGE times the usual range with a DISP_BODY body), a time window, setups a day at most, ES and NQ aligned (the
// other index confirming an IFVG the same way within ALIGN_BARS candles up to the entry), and a target at the nearest
// HTF fractal high (low) not yet taken, run to with the stop at entry once B.E is reached.

/** Candidates kept per side and HTF swing points kept, as the original's MAX_TRACKED_SETUPS and MAX_SWING_HISTORY */
const MAX_TRACKED = 50;
const MAX_SWINGS = 50;
/** The entry, B.E and RR lines run this many bars from the confirming candle, the stop line 3 past the next */
const ENTRY_LENGTH = 9;
const STOP_PAST = 3;
/** HTF FVG labels sit this many bars past the last */
const HTF_LABEL_OFFSET = 3;
/** The other index's IFVG counts as agreeing within this many candles before the entry (this app's) */
export const ALIGN_BARS = 5;
/** The index each is checked against for "ES & NQ aligned" */
export const ALIGN_PAIR: Record<string, string> = { MES: "MNQ", MNQ: "MES", ES: "NQ", NQ: "ES" };

export type IfvgTimeframe = Timeframe | "1M";

export interface IfvgOptions {
  /** Series merges back-to-back gaps into one */
  mode: "single" | "series";
  bias: "neutral" | "bullish" | "bearish";
  /** Inversions within 15 candles of the gap, else 6 */
  extended: boolean;
  /** Leave out setups whose confirming close already reached B.E */
  requireBe: boolean;
  /** Only setups whose leg swept an HTF swing */
  requireSweep: boolean;
  /** Only setups whose gap overlaps an HTF FVG */
  requireHtfFvg: boolean;
  stop: "wick" | "body" | "ifvg";
  /** The HTF whose fractal swings are swept, and whose FVGs are drawn */
  sweepTf: IfvgTimeframe | null;
  fvgTf: Timeframe | null;
  rr: number[];
  /** Setups kept on the chart, newest; 0 all */
  history: number;
  hideLosing: boolean;
  // This app's filters
  displacement: boolean;
  /** Minutes of the New York day the confirming candle must close in */
  window: { start: number; end: number } | null;
  /** Setups a trading day at most; 0 no limit */
  maxPerDay: number;
  /** "rr": a fixed target at `targetR` times the risk */
  target: "none" | "liquidity" | "rr";
  targetR?: number;
  /**
   * At B.E: the setup is done (the original), it runs to its target with the stop at entry, or "none", B.E is not
   * managed and the setup runs to its stop or target
   */
  afterBe: "done" | "run" | "none";
  /** Only gaps this many points tall, top to bottom (this app's) */
  gapSize?: { min: number; max: number } | null;
  /**
   * A last say on each setup once the built-in filters pass (before the setups a day are counted): a line of why it
   * counts, kept as `IfvgSetup.note`, or null to leave it out
   */
  accept?: (c: { dir: 1 | -1; swingBar: number; bar3: number; bar1: number; entryBar: number }) => string | null;
  /** The other index's confirmations, when its agreement is required: each confirming candle's time and side */
  aligned: { time: number; dir: 1 | -1 }[] | null;
  /**
   * Also read the last bar's close as it stands (this app's, 2 Nov 2026: show the IFVG before the candle
   * closes while it is still through the gap): what would confirm if the last bar closed now, in `pending`
   */
  readLast?: boolean;
}

export const DEFAULT_OPTIONS: IfvgOptions = {
  mode: "single",
  bias: "neutral",
  extended: true,
  requireBe: true,
  requireSweep: false,
  requireHtfFvg: false,
  stop: "wick",
  sweepTf: "1h",
  fvgTf: "1h",
  rr: [1, 2],
  history: 2,
  hideLosing: false,
  displacement: false,
  window: null,
  maxPerDay: 0,
  target: "none",
  afterBe: "done",
  aligned: null,
};

export type IfvgOutcome = "open" | "stop" | "be" | "target" | "scratch";

export interface IfvgSetup {
  /** 1 a bullish IFVG (long), -1 bearish */
  dir: 1 | -1;
  /** The gap's three candles (oldest, newest), its prices, and the bar the inversion was seen on */
  bar3: number;
  bar1: number;
  top: number;
  bottom: number;
  confirmBar: number;
  /** The confirming candle and its close, the entry */
  entryBar: number;
  entry: number;
  stop: number;
  stopBar: number;
  /** The swing the leg came from: break even */
  be: number;
  beBar: number;
  /** Its leg swept an HTF swing */
  swept: boolean;
  /** The confirming candle's volume above its 20-bar average (the original's ●) */
  volume: boolean;
  /** The next HTF swing its way not yet taken, when a target is asked for */
  target: { price: number; bar: number } | null;
  outcome: IfvgOutcome;
  /** The bar it reached B.E on, and the bar it ended on */
  beAt: number | null;
  endAt: number | null;
  /** The HTF FVG it overlapped */
  zone: HtfZone | null;
  /** What `accept` said of it */
  note?: string;
}

export interface HtfZone {
  dir: 1 | -1;
  /** The bar the HTF gap's middle candle opened on */
  from: number;
  top: number;
  bottom: number;
  mitigated: boolean;
  attached: number;
}

export interface SweepLine {
  /** 1 lows swept (before a long), -1 highs */
  dir: 1 | -1;
  price: number;
  from: number;
  to: number;
}

export interface IfvgResult {
  /** Every setup that passed, oldest first */
  all: IfvgSetup[];
  /** Those kept on the chart, as the original's setup records */
  shown: IfvgSetup[];
  sweeps: SweepLine[];
  /** HTF FVG zones not mitigated, oldest first */
  zones: HtfZone[];
  /** With `readLast`, the setups the last bar's close would confirm as it stands now (gone once it is back inside) */
  pending: IfvgSetup[];
}

interface Candidate {
  bar1: number;
  bar3: number;
  top: number;
  bottom: number;
  swingBar: number;
  swingPrice: number;
  confirmed: boolean;
  swept: boolean;
}

/** One leg tracker (the original's ict_TrackLine): `isLow` follows a leg up from a swing low, whose gaps make shorts */
interface Track {
  isLow: boolean;
  originPrice: number | null;
  originBar: number | null;
  frozen: boolean;
  frozenPrice: number;
  freezeBar: number;
  live: Candidate | null;
  clusterLast1: number;
  sweep: SweepLine | null;
}

interface SwingPoint {
  y: number;
  bar: number;
}

/** Calendar month of the trading day, for the original's "1M" sweep timeframe */
function monthOf(time: number): number {
  const date = new Date(tradeDay(time) * 86_400_000);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function bucketOf(time: number, tf: IfvgTimeframe): number {
  return tf === "1M" ? monthOf(time) : bucketStart(time, tf);
}

/** The original's HTF for its FVG zones (f_getMappedHTF) */
export function autoFvgTf(chart: Timeframe): Timeframe {
  const map: Partial<Record<Timeframe, Timeframe>> = { "1m": "15m", "3m": "30m", "5m": "1h", "15m": "4h", "30m": "4h", "1h": "1D", "4h": "1W", "1D": "1W" };
  return map[chart] ?? "1h";
}

/** The original's HTF for its sweeps (autoHTF): anything not listed sweeps monthly swings */
export function autoSweepTf(chart: Timeframe): IfvgTimeframe {
  const map: Partial<Record<Timeframe, IfvgTimeframe>> = { "1m": "15m", "3m": "30m", "5m": "1h", "15m": "4h", "1h": "1D", "4h": "1W" };
  return map[chart] ?? "1M";
}

/** The original's "1,2": ratios, anything not a number skipped */
export function parseRatios(text: string): number[] {
  return text
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** The extreme at i-1 of bars i-2..i (Pine: ta.lowestbars(3) == -1); a tie goes to the newer bar (a guess) */
function lowPivot(bars: Bar[], i: number): boolean {
  return i >= 2 && bars[i - 1].low <= bars[i - 2].low && bars[i - 1].low < bars[i].low;
}
function highPivot(bars: Bar[], i: number): boolean {
  return i >= 2 && bars[i - 1].high >= bars[i - 2].high && bars[i - 1].high > bars[i].high;
}

/** The setups on `bars` of timeframe `chart` (the last may be forming), bar by bar as the original runs */
export function ifvgSetups(bars: Bar[], chart: Timeframe, options: Partial<IfvgOptions> = {}): IfvgResult {
  const o: IfvgOptions = { ...DEFAULT_OPTIONS, ...options };
  const grace = o.extended ? 15 : 6;
  const bullOn = o.bias !== "bearish";
  const bearOn = o.bias !== "bullish";
  const volumeAvg = sma(
    bars.map((b) => b.volume),
    20,
  );
  const seconds = timeframeSeconds(chart);
  const sizeOk = (top: number, bottom: number) => !o.gapSize || (top - bottom >= o.gapSize.min - 1e-9 && top - bottom <= o.gapSize.max + 1e-9);

  // ── HTF swings swept (the original's sweep detector) ──
  type HtfCandle = { high: number; highBar: number; low: number; lowBar: number };
  const htfCandles: HtfCandle[] = [];
  let cur: HtfCandle | null = null;
  const swingHighs: SwingPoint[] = [];
  const swingLows: SwingPoint[] = [];
  const addPoint = (set: SwingPoint[], y: number, bar: number) => {
    set.push({ y, bar });
    if (set.length > MAX_SWINGS) set.shift();
  };
  /** Every point the price went past, removed; the most extreme of them returned */
  const findSweep = (set: SwingPoint[], price: number, isHigh: boolean): SwingPoint | null => {
    let found: SwingPoint | null = null;
    for (let k = set.length - 1; k >= 0; k--) {
      const pt = set[k];
      if (isHigh ? price > pt.y : price < pt.y) {
        if (!found || (isHigh ? pt.y > found.y : pt.y < found.y)) found = pt;
        set.splice(k, 1);
      }
    }
    return found;
  };

  // ── HTF FVG zones, from the chart's own bars: as live, a gap of three closed HTF candles appears as the next opens ──
  const htf = o.fvgTf ? higherTimeframe(bars, chart, o.fvgTf) : [];
  const htfIndexOf = new Int32Array(bars.length).fill(-1);
  htf.forEach((candle, k) => {
    for (let j = candle.firstIndex; j <= candle.lastIndex; j++) htfIndexOf[j] = k;
  });
  const zones: HtfZone[] = [];
  const maxZones = 3;
  const trimZones = () => {
    let k = 0;
    while (zones.length > maxZones && k < zones.length) {
      if (zones[k].attached <= 0) zones.splice(k, 1);
      else k += 1;
    }
  };

  // ── The legs and their gaps ──
  const validBullish: Candidate[] = [];
  const validBearish: Candidate[] = [];
  const tracks: Track[] = [true, false].map((isLow) => ({
    isLow,
    originPrice: null,
    originBar: null,
    frozen: false,
    frozenPrice: NaN,
    freezeBar: -10,
    live: null,
    clusterLast1: -10,
    sweep: null,
  }));
  const sweeps: SweepLine[] = [];
  const all: IfvgSetup[] = [];
  const records: IfvgSetup[] = [];
  let active: IfvgSetup[] = [];
  const perDay = new Map<number, number>();
  /** Gaps in the order the original's arrays keep them, for the Series merge and the "deeper gap" swap */
  const push = (arr: Candidate[], c: Candidate) => {
    arr.push(c);
    if (arr.length > MAX_TRACKED) arr.shift();
    return c;
  };

  const trackLine = (t: Track, i: number, arr: Candidate[], swept: SwingPoint | null) => {
    const isLow = t.isLow;
    const prev = bars[i - 1];
    const pivotOrigin = isLow ? lowPivot(bars, i) : highPivot(bars, i);
    const pivotOpp = isLow ? highPivot(bars, i) : lowPivot(bars, i);
    const oppSrc = prev ? (isLow ? prev.high : prev.low) : NaN;
    const fvgHere = i >= 3 && (isLow ? prev.low > bars[i - 3].high : prev.high < bars[i - 3].low);
    if (pivotOrigin) {
      t.originPrice = isLow ? prev.low : prev.high;
      t.originBar = i - 1;
      t.frozen = false;
      t.frozenPrice = NaN;
      t.freezeBar = -10;
      t.live = null;
      t.clusterLast1 = -10;
      t.sweep = null;
    }
    if (t.originBar === null || t.originPrice === null) return;
    if (t.frozen && (isLow ? oppSrc > t.frozenPrice : oppSrc < t.frozenPrice)) t.frozen = false;
    const fvgTop = fvgHere ? (isLow ? prev.low : bars[i - 3].low) : NaN;
    const fvgBottom = fvgHere ? (isLow ? bars[i - 3].high : prev.high) : NaN;
    // A gap outside the size asked for is never a candidate, so a deeper one cannot replace one in it
    if ((!t.frozen || i === t.freezeBar + 1) && i - 3 >= t.originBar - 1 && fvgHere && sizeOk(fvgTop, fvgBottom)) {
      const bar1 = i - 1;
      const top = fvgTop;
      const bottom = fvgBottom;
      if (t.live && !t.live.confirmed && !arr.includes(t.live)) {
        t.live = null;
        t.clusterLast1 = -10;
      }
      const fresh = (): Candidate => ({ bar1, bar3: i - 3, top, bottom, swingBar: t.originBar!, swingPrice: t.originPrice!, confirmed: false, swept: false });
      if (!t.live) {
        t.live = push(arr, fresh());
        t.clusterLast1 = bar1;
      } else if (!t.live.confirmed) {
        if (o.mode === "series" && bar1 === t.clusterLast1 + 1) {
          t.live.top = Math.max(t.live.top, top);
          t.live.bottom = Math.min(t.live.bottom, bottom);
          t.live.bar1 = bar1;
          t.clusterLast1 = bar1;
        } else if (isLow ? top > t.live.top : bottom < t.live.bottom) {
          const old = arr.indexOf(t.live);
          if (old >= 0) arr.splice(old, 1);
          t.live = push(arr, fresh());
          t.clusterLast1 = bar1;
        }
      }
    }
    if (swept) {
      if (!t.sweep) {
        t.sweep = { dir: isLow ? -1 : 1, price: swept.y, from: swept.bar, to: i };
        sweeps.push(t.sweep);
        if (sweeps.length > 100) sweeps.shift();
      } else {
        if (isLow ? swept.y > t.sweep.price : swept.y < t.sweep.price) {
          t.sweep.price = swept.y;
          t.sweep.from = swept.bar;
        }
        t.sweep.to = i;
      }
    } else if (t.sweep) t.sweep.to = i;
    if (t.live) t.live.swept = t.sweep !== null;
    if (!t.frozen && pivotOpp) {
      t.frozen = true;
      t.frozenPrice = oppSrc;
      t.freezeBar = i;
    }
  };

  const isDisplacement = (k: number, dir: 1 | -1): boolean => {
    const from = Math.max(0, k - DISP_BARS);
    if (k - from < 5) return false;
    let sum = 0;
    for (let j = from; j < k; j++) sum += bars[j].high - bars[j].low;
    const usual = sum / (k - from);
    const b = bars[k];
    const range = b.high - b.low;
    return usual > 0 && range >= DISP_RANGE * usual && Math.abs(b.close - b.open) >= DISP_BODY * range && Math.sign(b.close - b.open) === dir;
  };

  const pending: IfvgSetup[] = [];
  /** `last`: the last bar read as if it closed now, its setups kept apart in `pending` */
  const checkIfvg = (arr: Candidate[], sourceBearish: boolean, i: number, last = false) => {
    const prev = bars[i - 1];
    for (let k = arr.length - 1; k >= 0; k--) {
      const e = arr[k];
      if (e.confirmed) continue;
      const trigger = sourceBearish ? prev.close > e.top : prev.close < e.bottom;
      if (!trigger) {
        if (i - e.bar1 > grace) arr.splice(k, 1);
        continue;
      }
      e.confirmed = true;
      const dir: 1 | -1 = sourceBearish ? 1 : -1;
      const entry = prev.close;
      if (o.requireBe && (dir === 1 ? entry >= e.swingPrice : entry <= e.swingPrice)) continue;
      if (o.requireSweep && !e.swept) continue;
      // The original attaches the newest overlapping zone, mitigated or not
      let zone: HtfZone | null = null;
      for (const z of zones) if (!(e.bottom > z.top || e.top < z.bottom)) zone = z;
      if (o.requireHtfFvg && !zone) continue;
      // This app's filters
      if (o.displacement && !isDisplacement(i - 1, dir)) continue;
      if (o.window) {
        // The confirming candle's close, in minutes of the New York day
        const minute = (etMinuteOfDay(prev.time) + seconds / 60) % 1440;
        if (minute <= o.window.start || minute > o.window.end) continue;
      }
      if (o.aligned && !o.aligned.some((a) => a.dir === dir && a.time <= prev.time && a.time >= prev.time - ALIGN_BARS * seconds)) continue;
      // Series can merge gaps past the size
      if (!sizeOk(e.top, e.bottom)) continue;
      const note = o.accept ? o.accept({ dir, swingBar: e.swingBar, bar3: e.bar3, bar1: e.bar1, entryBar: i - 1 }) : undefined;
      if (note === null) continue;
      const day = tradeDay(prev.time);
      if (o.maxPerDay > 0 && (perDay.get(day) ?? 0) >= o.maxPerDay) continue;
      perDay.set(day, (perDay.get(day) ?? 0) + 1);

      // The stop: the leg's extreme from the gap's last candle to the confirming one (the original reads one candle more)
      let stopBar = e.bar1;
      for (let j = e.bar1; j <= i - 1; j++) if (dir === 1 ? bars[j].low < bars[stopBar].low : bars[j].high > bars[stopBar].high) stopBar = j;
      const sb = bars[stopBar];
      const wick = dir === 1 ? sb.low : sb.high;
      const body = (dir === 1) === sb.close > sb.open ? sb.open : sb.close;
      const stop = o.stop === "wick" ? wick : o.stop === "body" ? body : dir === 1 ? e.bottom : e.top;

      let target: IfvgSetup["target"] = null;
      if (o.target === "rr" && stop !== entry) target = { price: entry + dir * Math.abs(entry - stop) * (o.targetR ?? 1), bar: i - 1 };
      if (o.target === "liquidity") {
        for (const pt of dir === 1 ? swingHighs : swingLows) {
          if (dir === 1 ? pt.y <= entry : pt.y >= entry) continue;
          if (!target || (dir === 1 ? pt.y < target.price : pt.y > target.price)) target = { price: pt.y, bar: pt.bar };
        }
      }
      const setup: IfvgSetup = {
        dir,
        bar3: e.bar3,
        bar1: e.bar1,
        top: e.top,
        bottom: e.bottom,
        confirmBar: i,
        entryBar: i - 1,
        entry,
        stop,
        stopBar,
        be: e.swingPrice,
        beBar: e.swingBar,
        swept: e.swept,
        volume: (volumeAvg[i - 1] ?? Infinity) < prev.volume,
        target,
        outcome: "open",
        beAt: null,
        endAt: null,
        zone,
        ...(note ? { note } : {}),
      };
      if (last) {
        pending.push(setup);
        continue;
      }
      if (zone) zone.attached += 1;
      all.push(setup);
      active.push(setup);
      records.push(setup);
      while (o.history > 0 && records.length > o.history) {
        const oldest = records.shift()!;
        active = active.filter((s) => s !== oldest);
        detach(oldest);
      }
    }
  };

  const detach = (s: IfvgSetup) => {
    if (s.zone) s.zone.attached -= 1;
  };

  const end = (s: IfvgSetup, outcome: IfvgOutcome, i: number) => {
    s.outcome = outcome;
    s.endAt = i;
    detach(s);
    active = active.filter((t) => t !== s);
    if (outcome === "stop" && o.hideLosing) {
      const k = records.indexOf(s);
      if (k >= 0) records.splice(k, 1);
    }
  };

  /** The original's ict_ManageTrades: the stop first, then B.E; with a target, it too, and the run after B.E */
  const manage = (i: number) => {
    const bar = bars[i];
    for (const s of [...active]) {
      const reached = (price: number) => (s.dir === 1 ? bar.high >= price : bar.low <= price);
      const through = (price: number) => (s.dir === 1 ? bar.low <= price : bar.high >= price);
      if (o.afterBe === "none") {
        // The stop first, as a candle reaching both counts
        if (through(s.stop)) end(s, "stop", i);
        else if (s.target && reached(s.target.price)) end(s, "target", i);
      } else if (s.beAt === null) {
        if (through(s.stop)) end(s, "stop", i);
        else if (s.target && reached(s.target.price)) end(s, "target", i);
        else if (reached(s.be)) {
          s.beAt = i;
          if (o.afterBe === "done" || !s.target) end(s, "be", i);
        }
      } else if (s.beAt < i) {
        // Its stop at entry from the candle after B.E, a candle reaching both counted as out at entry
        if (through(s.entry)) end(s, "scratch", i);
        else if (s.target && reached(s.target.price)) end(s, "target", i);
      }
    }
  };

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    // Sweep detector: the HTF candle just finished joins the list, and a fractal of its last three becomes a swing
    if (o.sweepTf) {
      const changed = i > 0 && bucketOf(bar.time, o.sweepTf) !== bucketOf(bars[i - 1].time, o.sweepTf);
      if (!cur) cur = { high: bar.high, highBar: i, low: bar.low, lowBar: i };
      else if (changed) {
        htfCandles.push(cur);
        if (htfCandles.length > MAX_SWINGS + 5) htfCandles.shift();
        cur = { high: bar.high, highBar: i, low: bar.low, lowBar: i };
      } else {
        if (bar.high > cur.high) {
          cur.high = bar.high;
          cur.highBar = i;
        }
        if (bar.low < cur.low) {
          cur.low = bar.low;
          cur.lowBar = i;
        }
      }
      const n = htfCandles.length;
      if (changed && n >= 3) {
        const mid = htfCandles[n - 2];
        if (mid.high >= htfCandles[n - 3].high && mid.high >= htfCandles[n - 1].high) addPoint(swingHighs, mid.high, mid.highBar);
        if (mid.low <= htfCandles[n - 3].low && mid.low <= htfCandles[n - 1].low) addPoint(swingLows, mid.low, mid.lowBar);
      }
    }
    const lowSwept = o.sweepTf ? findSweep(swingLows, bar.low, false) : null;
    const highSwept = o.sweepTf ? findSweep(swingHighs, bar.high, true) : null;

    // HTF FVG: on the first bar of each HTF candle, the three before it
    const k = htfIndexOf[i];
    if (k >= 3 && (i === 0 || htfIndexOf[i - 1] !== k)) {
      const [c3, c2, c1] = [htf[k - 3], htf[k - 2], htf[k - 1]];
      if (c1.low > c3.high) zones.push({ dir: 1, from: c2.firstIndex, top: c1.low, bottom: c3.high, mitigated: false, attached: 0 });
      if (c1.high < c3.low) zones.push({ dir: -1, from: c2.firstIndex, top: c3.low, bottom: c1.high, mitigated: false, attached: 0 });
      trimZones();
    }
    for (const z of zones) if (!z.mitigated && (z.dir === 1 ? bar.low < z.bottom : bar.high > z.top)) z.mitigated = true;

    if (i === 0) continue;
    if (bearOn) trackLine(tracks[0], i, validBullish, highSwept);
    if (bullOn) trackLine(tracks[1], i, validBearish, lowSwept);
    if (bearOn) checkIfvg(validBullish, false, i);
    if (bullOn) checkIfvg(validBearish, true, i);
    manage(i);
  }
  // The loop reads each bar's close from the bar after it, so the last bar's close is read here, after everything else
  if (o.readLast && bars.length >= 4) {
    if (bearOn) checkIfvg(validBullish, false, bars.length, true);
    if (bullOn) checkIfvg(validBearish, true, bars.length, true);
  }

  return { all, shown: records, sweeps, zones: zones.filter((z) => !z.mitigated), pending };
}

// ── The indicator ──

const TF_CHOICES = ["auto", "15m", "30m", "1h", "4h", "1D", "1W"];

const inputs: InputSpec[] = [
  { key: "mode", label: "Detection", type: "select", group: "Setups", options: [{ value: "single", label: "Single" }, { value: "series", label: "Series" }], hint: "Series joins back-to-back gaps into one." },
  { key: "bias", label: "Bias", type: "select", group: "Setups", options: [{ value: "neutral", label: "Neutral" }, { value: "bullish", label: "Bullish" }, { value: "bearish", label: "Bearish" }] },
  { key: "extended", label: "Allow 7-15 candle IFVGs", type: "boolean", group: "Setups", hint: "Off: the gap must invert within 6 candles." },
  { key: "requireBe", label: "Skip if the close already reached B.E", type: "boolean", group: "Setups" },
  { key: "requireSweep", label: "Only with an HTF sweep", type: "boolean", group: "Setups", hint: "The leg into the swing took an HTF swing high or low ($$$)." },
  { key: "requireHtfFvg", label: "Only inside an HTF FVG", type: "boolean", group: "Setups" },
  { key: "history", label: "Setups shown", type: "number", min: 0, max: 50, step: 1, group: "Setups", hint: "The newest, running or done. 0 shows every one." },
  { key: "hideLosing", label: "Hide losing setups", type: "boolean", group: "Setups", hint: "Takes a setup off once it is stopped, as the original does. It hides losers after they lose: off shows what you would have seen live." },

  { key: "displacement", label: "Displacement through the gap", type: "boolean", group: "Filters", hint: "The candle closing through is at least twice the usual range, its body 60% of it (this app's reading)." },
  { key: "windowOn", label: "Only in a time window", type: "boolean", group: "Filters" },
  { key: "windowStart", label: "From (ET)", type: "time", group: "Filters" },
  { key: "windowEnd", label: "To (ET)", type: "time", group: "Filters" },
  { key: "maxPerDay", label: "Setups a day at most", type: "number", min: 0, max: 20, step: 1, group: "Filters", hint: "0: no limit." },
  { key: "aligned", label: "ES & NQ aligned", type: "boolean", group: "Filters", hint: `The other index (MES/MNQ, ES/NQ) had an IFVG the same way within ${ALIGN_BARS} candles up to the entry.` },

  { key: "stop", label: "Stop", type: "select", group: "Trade", options: [{ value: "wick", label: "Wick (the leg's extreme)" }, { value: "body", label: "Body" }, { value: "ifvg", label: "Past the IFVG" }] },
  { key: "target", label: "Target", type: "select", group: "Trade", options: [{ value: "none", label: "None (RR lines only)" }, { value: "liquidity", label: "Next HTF liquidity" }] },
  { key: "afterBe", label: "At break even", type: "select", group: "Trade", options: [{ value: "done", label: "The setup is done" }, { value: "run", label: "Runs to target, stop at entry" }] },
  { key: "rr", label: "RR projections", type: "text", group: "Trade", placeholder: "1,2" },
  { key: "showStop", label: "Stop line", type: "boolean", group: "Trade" },
  { key: "showBe", label: "Break even line", type: "boolean", group: "Trade" },
  { key: "showRr", label: "RR lines", type: "boolean", group: "Trade" },

  { key: "sweepTf", label: "Liquidity timeframe", type: "select", group: "Liquidity", options: TF_CHOICES.map((v) => ({ value: v, label: v === "auto" ? "Auto" : v })), hint: "Auto: 1m 15m, 3m 30m, 5m 1h, 15m 4h, 1h daily, 4h weekly, others monthly." },
  { key: "showSweeps", label: "Show sweeps", type: "boolean", group: "Liquidity" },
  { key: "sweepsShown", label: "Sweeps shown", type: "number", min: 1, max: 50, step: 1, group: "Liquidity" },
  { key: "sweepText", label: "Sweep label", type: "text", group: "Liquidity" },

  { key: "fvgTf", label: "HTF FVG timeframe", type: "select", group: "HTF FVG", options: TF_CHOICES.map((v) => ({ value: v, label: v === "auto" ? "Auto" : v })), hint: "Auto: 1m 15m, 3m 30m, 5m 1h, 15m and 30m 4h, 1h daily, 4h and daily weekly, others 1h." },
  { key: "showHtfFvg", label: "Show HTF FVGs", type: "boolean", group: "HTF FVG" },

  { key: "labelText", label: "Label text", type: "text", group: "Look" },
  { key: "longColor", label: "Long color", type: "color", group: "Look" },
  { key: "shortColor", label: "Short color", type: "color", group: "Look" },
  { key: "boxColor", label: "IFVG box", type: "color", allowAuto: true, group: "Look" },
  { key: "beColor", label: "Break even", type: "color", group: "Look" },
  { key: "targetColor", label: "Target", type: "color", group: "Look" },
];

/** Canto Lab's defaults, but for losing setups, which are shown */
const ifvgDefaults: Params = {
  mode: "single",
  bias: "neutral",
  extended: true,
  requireBe: true,
  requireSweep: false,
  requireHtfFvg: false,
  history: 2,
  hideLosing: false,
  displacement: false,
  windowOn: false,
  windowStart: "09:30",
  windowEnd: "12:00",
  maxPerDay: 0,
  aligned: false,
  stop: "wick",
  target: "none",
  afterBe: "done",
  rr: "1,2",
  showStop: true,
  showBe: true,
  showRr: true,
  sweepTf: "auto",
  showSweeps: true,
  sweepsShown: 4,
  sweepText: "$$$",
  fvgTf: "auto",
  showHtfFvg: true,
  labelText: "IFVG",
  longColor: "#2962ff",
  shortColor: "#f23645",
  boxColor: AUTO_COLOR,
  beColor: "#ff9800",
  targetColor: "#22ab94",
};

function optionsOf(params: Params, chart: Timeframe): Omit<IfvgOptions, "aligned"> {
  const sweepTf = params.sweepTf === "auto" || !params.sweepTf ? autoSweepTf(chart) : (String(params.sweepTf) as Timeframe);
  const fvgTf = params.fvgTf === "auto" || !params.fvgTf ? autoFvgTf(chart) : (String(params.fvgTf) as Timeframe);
  const start = parseClock(String(params.windowStart ?? ""));
  const endAt = parseClock(String(params.windowEnd ?? ""));
  return {
    mode: params.mode === "series" ? "series" : "single",
    bias: params.bias === "bullish" || params.bias === "bearish" ? params.bias : "neutral",
    extended: params.extended !== false,
    requireBe: params.requireBe !== false,
    requireSweep: params.requireSweep === true,
    requireHtfFvg: params.requireHtfFvg === true,
    stop: params.stop === "body" || params.stop === "ifvg" ? params.stop : "wick",
    // An HTF no longer than the chart's has nothing to read
    sweepTf: sweepTf === "1M" || timeframeSeconds(sweepTf) > timeframeSeconds(chart) ? sweepTf : null,
    fvgTf: timeframeSeconds(fvgTf) > timeframeSeconds(chart) ? fvgTf : null,
    rr: parseRatios(String(params.rr ?? "")),
    history: Math.max(0, Math.round(Number(params.history) || 0)),
    hideLosing: params.hideLosing === true,
    displacement: params.displacement === true,
    window: params.windowOn === true && start !== null && endAt !== null && start < endAt ? { start, end: endAt } : null,
    maxPerDay: Math.max(0, Math.round(Number(params.maxPerDay) || 0)),
    target: params.target === "liquidity" ? "liquidity" : "none",
    afterBe: params.afterBe === "run" ? "run" : "done",
  };
}

/** A bar opening at `barTime` is still forming at `now`: the market is open and `now` falls in it */
export function isForming(barTime: number, tf: Timeframe, now: number): boolean {
  return marketOpen(now) && bucketStart(now, tf) === barTime;
}

export function clock(time: number): string {
  const m = etMinuteOfDay(time);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export const OUTCOME_TEXT: Record<IfvgOutcome, string> = {
  open: "Running",
  stop: "Stopped",
  be: "Reached B.E",
  target: "Target hit",
  scratch: "Out at entry after B.E",
};

/**
 * One setup's drawings. `forming`: the candle closing through has not closed yet, so it is drawn dashed and goes if price
 * comes back inside; `tag`: added to its label (a finished setup's result)
 */
export function setupDrawings(s: IfvgSetup, bars: Bar[], symbol: SymbolInfo, params: Params, rr: number[], boxColor: string, muted: string, forming = false, tag = ""): Drawing[] {
  const out: Drawing[] = [];
  const price = (p: number) => formatPrice(p, symbol);
  const lc = String(s.dir === 1 ? params.longColor : params.shortColor);
  const lost = s.outcome === "stop";
  const live = s.outcome === "open";
  const x1 = s.entryBar;
  const x2 = x1 + ENTRY_LENGTH;
  const label = (x: number, y: number, text: string, color: string, hint?: string[]): Drawing => ({
    kind: "label",
    x: x + 0.4,
    y,
    text,
    color,
    align: "left",
    baseline: "middle",
    size: 10,
    bold: false,
    ...(hint ? { hint } : {}),
  });
  out.push({ kind: "box", x1: s.bar3, x2: s.confirmBar, top: s.top, bottom: s.bottom, fill: boxColor, ...(forming ? { border: withAlpha(lc, 0.6), dash: [4, 3] } : {}) });
  const entryColor = lost ? muted : lc;
  out.push({ kind: "line", x1, y1: s.entry, x2, y2: s.entry, color: entryColor, width: 1, ...(forming ? { dash: [4, 3] } : {}) });
  const risk = Math.abs(s.entry - s.stop);
  const side = s.dir === 1 ? "above" : "below";
  const end = forming
    ? `Forming: the ${clock(bars[s.entryBar].time)} candle is ${side} the gap so far. It confirms at its close if it stays ${side}; back inside, it goes`
    : s.endAt !== null ? `${OUTCOME_TEXT[s.outcome]} ${clock(bars[s.endAt].time)}` : s.beAt !== null ? `Running · B.E ${clock(bars[s.beAt].time)}, stop at entry` : "Running";
  const hint = [
    `${params.labelText}${s.dir === 1 ? "+" : "-"} ${s.dir === 1 ? "long" : "short"} · ${clock(bars[s.entryBar].time)} close${forming ? " (not closed yet)" : ""}`,
    `${forming ? "Entry now " : "Entry "}${price(s.entry)} · stop ${price(s.stop)} (${price(risk)} pts) · B.E ${price(s.be)}`,
    ...(s.target ? [`Target ${price(s.target.price)} (${(Math.abs(s.target.price - s.entry) / (risk || 1)).toFixed(1)}R)`] : []),
    end,
    s.note ?? `${s.swept ? "Swept HTF liquidity" : "No HTF sweep"}${s.zone ? " · inside an HTF FVG" : ""}${s.volume ? " · volume above average" : ""}`,
  ];
  out.push(label(x2, s.entry, `${params.labelText}${s.dir === 1 ? "+" : "-"}${s.volume ? " ●" : ""}${forming ? " forming" : ""}${tag}`, entryColor, hint));
  if (!live) return out;
  // Running to its target after B.E, its stop is at entry
  if (params.showStop !== false && s.beAt === null) {
    out.push({ kind: "line", x1: s.stopBar, y1: s.stop, x2: s.confirmBar + STOP_PAST, y2: s.stop, color: muted, width: 1, dash: [1, 3] });
    out.push(label(s.confirmBar + STOP_PAST, s.stop, "SL", muted));
  }
  if (params.showBe !== false && s.beAt === null) {
    const be = String(params.beColor);
    out.push({ kind: "line", x1: s.beBar, y1: s.be, x2, y2: s.be, color: be, width: 1 });
    out.push(label(x2, s.be, "B.E", be));
  }
  if (params.showRr !== false && risk > 0 && s.beAt === null) {
    for (const r of rr) {
      const y = s.entry + s.dir * risk * r;
      out.push({ kind: "line", x1, y1: y, x2, y2: y, color: muted, width: 1, dash: [4, 3] });
      out.push(label(x2, y, `${r}R`, muted));
    }
  }
  if (s.target) {
    const tc = String(params.targetColor);
    out.push({ kind: "line", x1: s.target.bar, y1: s.target.price, x2, y2: s.target.price, color: tc, width: 1, dash: [6, 3] });
    out.push(label(x2, s.target.price, "TP", tc));
  }
  return out;
}

function makeIndicator(id: string, name: string, description: string, defaults: Params): IndicatorDefinition {
  return {
    id,
    name,
    description,
    inputs,
    defaults,
    summary: (params) =>
      [params.mode === "series" ? "Series" : "Single", params.stop === "ifvg" ? "IFVG stop" : params.stop === "body" ? "body stop" : null, params.target === "liquidity" ? "to liquidity" : null]
        .filter(Boolean)
        .join(" · "),

    relatedSymbols(symbol, params) {
      const pair = ALIGN_PAIR[symbol.symbol];
      return params.aligned === true && pair ? [pair] : [];
    },

    compute(ctx, params) {
      const { palette, symbol } = ctx;
      // On the newest bars only (recent.ts), its drawings moved back to the chart's bar indexes at the end
      const start = recentStart(ctx.bars);
      const bars = start ? ctx.bars.slice(start) : ctx.bars;
      if (bars.length < 4) return {};
      const base = optionsOf(params, ctx.timeframe);
      let aligned: IfvgOptions["aligned"] = null;
      const pair = ALIGN_PAIR[symbol.symbol];
      if (params.aligned === true && pair) {
        // Any IFVG of its own the same way (B.E still to come), whatever this chart's other filters; until its bars are
        // in, nothing agrees
        const pairBars = barsFromTime(ctx.related?.[pair] ?? [], bars[0].time);
        const own = { ...base, requireSweep: false, requireHtfFvg: false, displacement: false, window: null, maxPerDay: 0, history: 0 };
        aligned = pairBars.length > 3 ? ifvgSetups(pairBars, ctx.timeframe, own).all.map((s) => ({ time: pairBars[s.entryBar].time, dir: s.dir })) : [];
      }
      const result = ifvgSetups(bars, ctx.timeframe, { ...base, aligned, readLast: true });
      const muted = palette.muted;
      const boxColor = withAlpha(params.boxColor === AUTO_COLOR ? resolveColor(AUTO_COLOR, palette) : String(params.boxColor), 0.14);
      const last = bars.length - 1;
      const drawings: Drawing[] = [];

      if (params.showHtfFvg !== false && base.fvgTf) {
        for (const z of result.zones) {
          const color = z.dir === 1 ? String(params.longColor) : String(params.shortColor);
          const mid = (z.top + z.bottom) / 2;
          drawings.push({ kind: "box", x1: z.from, x2: last, top: z.top, bottom: z.bottom, fill: withAlpha(color, 0.08), border: withAlpha(color, 0.25), role: "gap" });
          drawings.push({ kind: "line", x1: z.from, y1: mid, x2: last, y2: mid, color: withAlpha(color, 0.45), width: 1, dash: [1, 3], role: "gapMid" });
          drawings.push({ kind: "label", x: last + HTF_LABEL_OFFSET, y: z.dir === 1 ? z.bottom : z.top, text: `${base.fvgTf} FVG`, color: withAlpha(color, 0.8), align: "center", baseline: z.dir === 1 ? "top" : "bottom", size: 10, bold: false, role: "gapLabel" });
        }
      }
      if (params.showSweeps !== false && base.sweepTf) {
        const shown = Math.max(1, Math.round(Number(params.sweepsShown) || 4));
        for (const sw of result.sweeps.slice(-shown)) {
          const color = sw.dir === 1 ? String(params.longColor) : String(params.shortColor);
          drawings.push({ kind: "line", x1: sw.from, y1: sw.price, x2: sw.to, y2: sw.price, color: withAlpha(color, 0.7), width: 1, dash: [1, 3] });
          drawings.push({ kind: "label", x: sw.to + 0.4, y: sw.price, text: String(params.sweepText ?? "$$$"), color: withAlpha(color, 0.8), align: "left", baseline: "middle", size: 10, bold: false, hint: [`${base.sweepTf} ${sw.dir === 1 ? "low" : "high"} swept`, formatPrice(sw.price, symbol)] });
        }
      }
      for (const s of result.shown) drawings.push(...setupDrawings(s, bars, symbol, params, base.rr, boxColor, muted));
      // The last bar's close read as it stands: dashed while that candle is still forming, as confirmed once it has closed
      // (a shut market's last candle, which the engine otherwise reads only when the next bar comes)
      const forming = isForming(bars[last].time, ctx.timeframe, ctx.now ?? Date.now() / 1000);
      for (const s of result.pending) drawings.push(...setupDrawings(s, bars, symbol, params, base.rr, boxColor, muted, forming));

      const furthest = [...result.shown, ...result.pending].reduce((m, s) => Math.max(m, s.entryBar + ENTRY_LENGTH + 4), 0);
      return { drawings: shiftDrawings(drawings, start), rightPadding: Math.max(0, furthest - last) };
    },
  };
}

export const ifvgIndicator = makeIndicator(
  "ifvg",
  "IFVG",
  "Inversion FVGs, ported from Canto Lab's open-source IFVG Ultimate+ (MIT): the gap on the leg into a swing, entered on the close back through it, stop at the leg's extreme, break even at the swing it came from, 1R and 2R projections, HTF sweeps and FVGs. Losing setups are shown (the original hides them).",
  ifvgDefaults,
);
