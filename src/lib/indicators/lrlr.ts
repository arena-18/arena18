// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (LRLR, free)

import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { isForming } from "./ifvg";
import { runIncremental } from "./incremental";
import { recentStart } from "./recent";
import { AUTO_COLOR, resolveColor, type Drawing, type IndicatorDefinition, type InputSpec, type Params } from "./types";

// LRLR (12 Nov 2026, from its .pine): low resistance liquidity as lines. Each new swing high (low) of
// `piv` bars either side is tried with the last 24: of every pair, the straight line through the two that is shallow
// enough, has no later swing beyond it by more than the touch distance, and has the most swings within that distance
// (the newest last touch on a tie) becomes a line once it has `minTouch` touches. A line is run when a bar closes
// through it, and goes after `days` days unrun. Ported rule for rule from the Pine, on closed bars as its
// barstate.isconfirmed, with these differences, all this app's:
//   - it runs on the newest `RECENT_BARS` (as the IFVG and TZoneIN+ run), its ATR warmed from there;
//   - the Pine places and reads its lines by time, so a line's value at a bar is by the clock, hours the market is
//     shut included. That is kept for every rule; the line is drawn between its bars as TradingView draws it, its end
//     `ext` bars past the last touch at the price the Pine gives that end;
//   - ta.pivothigh's tie rule is not in the Pine: taken as TradingView's own (an equal high to the left rules a bar
//     out, an equal one to the right does not), from memory;
//   - the line is the chart's text colour by default, where the Pine draws black;
//   - a line left out by "Show only" that is then run stays hidden, as in the Pine, where it keeps the colour it had.

export const LRLR_ID = "lrlr";

/** Swings kept a side (the Pine's f_push) */
const KEPT = 24;
const ATR_LEN = 14;

export interface LrLine {
  /** 1 through swing highs, -1 through swing lows */
  dir: 1 | -1;
  /** The two swings the line goes through: times (unix seconds) and prices; `iA` the first's bar */
  tA: number;
  pA: number;
  iA: number;
  tB: number;
  pB: number;
  /** The last touch: its time and bar */
  tL: number;
  iL: number;
  touches: number;
  /** A bar closed through it (kept only with "Show lines already broken") */
  ran: boolean;
  ranT: number;
  /** The ATR when it was last drawn, which the Pine floats it off the wicks by */
  atr: number;
  /** Among the "Show only" newest when last read */
  shown: boolean;
}

interface Swings {
  p: number[];
  t: number[];
  i: number[];
}

export interface LrlrState {
  lines: LrLine[];
  hi: Swings;
  lo: Swings;
  /** Bars stepped, the first 14 true ranges' sum, and the ATR (null until 14 bars) */
  n: number;
  trSum: number;
  atr: number | null;
  prevClose: number;
  /** The Pine's Stats: lines dropped for the cap, and lines run */
  dropped: number;
  run: number;
}

interface Rules {
  piv: number;
  minTouch: number;
  touch: number;
  maxSlope: number;
  lines: number;
  days: number;
  side: string;
  maxVis: number;
  showRun: boolean;
  /** "Show only": how many live lines show */
  showN: number;
}

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clampInt = (v: unknown, fallback: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, fallback))));

function rulesOf(params: Params): Rules {
  const showN = String(params.showN ?? "all");
  return {
    piv: clampInt(params.piv, 3, 2, 15),
    minTouch: clampInt(params.minTouch, 3, 3, 9),
    touch: Math.max(0.02, num(params.touch, 0.15)),
    maxSlope: Math.max(0.1, num(params.maxSlope, 1.5)),
    lines: clampInt(params.lines, 2, 1, 6),
    days: clampInt(params.days, 5, 1, 30),
    side: String(params.side ?? "both"),
    maxVis: clampInt(params.maxVis, 8, 1, 40),
    showRun: params.showRun === true,
    showN: showN === "all" ? 1000 : clampInt(showN, 1000, 1, 4),
  };
}

/** The Pine's f_val: the line through (tA, pA) and (tB, pB) at time `t` */
export function lineAt(L: Pick<LrLine, "tA" | "pA" | "tB" | "pB">, t: number): number {
  return L.pA + ((L.pB - L.pA) * (t - L.tA)) / (L.tB - L.tA);
}

const emptySwings = (): Swings => ({ p: [], t: [], i: [] });
const emptyState = (): LrlrState => ({ lines: [], hi: emptySwings(), lo: emptySwings(), n: 0, trSum: 0, atr: null, prevClose: NaN, dropped: 0, run: 0 });
const cloneSwings = (s: Swings): Swings => ({ p: s.p.slice(), t: s.t.slice(), i: s.i.slice() });
const cloneState = (S: LrlrState): LrlrState => ({ ...S, lines: S.lines.map((l) => ({ ...l })), hi: cloneSwings(S.hi), lo: cloneSwings(S.lo) });

/**
 * ta.pivothigh / ta.pivotlow confirmed on bar `i`: the bar `n` back when no bar of the `n` before it is at or past it
 * and none of the `n` after is past it (the tie rule is from memory of TradingView's own; see the file's header)
 */
function pivotAt(bars: readonly Bar[], i: number, n: number, start: number, high: boolean): number | null {
  const p = i - n;
  if (p - n < start) return null;
  const v = high ? bars[p].high : bars[p].low;
  for (let j = p - n; j < p; j++) if (high ? bars[j].high >= v : bars[j].low <= v) return null;
  for (let j = p + 1; j <= i; j++) if (high ? bars[j].high > v : bars[j].low < v) return null;
  return v;
}

function push(s: Swings, p: number, t: number, i: number) {
  s.p.push(p);
  s.t.push(t);
  s.i.push(i);
  if (s.p.length > KEPT) {
    s.p.shift();
    s.t.shift();
    s.i.shift();
  }
}

/** The Pine's f_detect, on the bar a new swing of this side is confirmed */
function detect(S: LrlrState, dir: 1 | -1, s: Swings, R: Rules, chartSec: number) {
  // No ATR yet: the Pine's slope is na, so no pair passes
  if (S.atr === null) return;
  const atr = S.atr;
  const n = s.p.length;
  const tol = R.touch * atr;
  let bestA = -1;
  let bestB = -1;
  let bestC = 0;
  let bestL = 0;
  let bestI = -1;
  for (let a = 0; a < n - 1; a++) {
    for (let b = a + 1; b < n; b++) {
      const span = (s.t[b] - s.t[a]) / chartSec;
      const slope = (Math.abs(s.p[b] - s.p[a]) / span / atr) * 10;
      if (!(slope <= R.maxSlope)) continue;
      const pair = { tA: s.t[a], pA: s.p[a], tB: s.t[b], pB: s.p[b] };
      let c = 0;
      let last = 0;
      let lastI = -1;
      let bad = false;
      for (let k = a; k < n; k++) {
        const dv = s.p[k] - lineAt(pair, s.t[k]);
        if (dir > 0 ? dv > tol : dv < -tol) {
          bad = true;
          break;
        }
        if (Math.abs(dv) <= tol) {
          c += 1;
          last = s.t[k];
          lastI = s.i[k];
        }
      }
      if (!bad && (c > bestC || (c === bestC && last > bestL))) {
        bestC = c;
        bestA = a;
        bestB = b;
        bestL = last;
        bestI = lastI;
      }
    }
  }
  if (bestA < 0 || bestC < R.minTouch) return;
  // The live line from the same first swing is moved; the Pine keeps the last such
  let found: LrLine | undefined;
  for (const e of S.lines) if (e.dir === dir && e.tA === s.t[bestA] && !e.ran) found = e;
  if (found) {
    found.tB = s.t[bestB];
    found.pB = s.p[bestB];
    found.tL = bestL;
    found.iL = bestI;
    found.touches = bestC;
    found.atr = atr;
    return;
  }
  S.lines.push({ dir, tA: s.t[bestA], pA: s.p[bestA], iA: s.i[bestA], tB: s.t[bestB], pB: s.p[bestB], tL: bestL, iL: bestI, touches: bestC, ran: false, ranT: 0, atr, shown: true });
  let count = 0;
  let first = -1;
  S.lines.forEach((q, j) => {
    if (q.dir !== dir || q.ran) return;
    count += 1;
    if (first < 0) first = j;
  });
  if (count > R.lines && first >= 0) {
    S.lines.splice(first, 1);
    S.dropped += 1;
  }
}

/** One closed bar of the Pine's loop */
function stepBar(S: LrlrState, bars: readonly Bar[], i: number, start: number, R: Rules, chartSec: number) {
  const b = bars[i];
  // ta.atr(14): Wilder's average of the true range, the first bar's its range
  const tr = S.n === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - S.prevClose), Math.abs(b.low - S.prevClose));
  S.n += 1;
  if (S.n <= ATR_LEN) {
    S.trSum += tr;
    if (S.n === ATR_LEN) S.atr = S.trSum / ATR_LEN;
  } else S.atr = (S.atr! * (ATR_LEN - 1) + tr) / ATR_LEN;
  S.prevClose = b.close;

  const ph = pivotAt(bars, i, R.piv, start, true);
  const pl = pivotAt(bars, i, R.piv, start, false);
  if (ph !== null) push(S.hi, ph, bars[i - R.piv].time, i - R.piv);
  if (pl !== null) push(S.lo, pl, bars[i - R.piv].time, i - R.piv);

  // f_lrStep: a close through a live line runs it; one not run in `days` goes
  for (let j = S.lines.length - 1; j >= 0; j--) {
    const L = S.lines[j];
    if (L.ran) continue;
    const v = lineAt(L, b.time);
    if (L.dir > 0 ? b.close > v : b.close < v) {
      S.run += 1;
      if (R.showRun) {
        L.ran = true;
        L.ranT = b.time;
      } else S.lines.splice(j, 1);
    } else if (b.time - L.tA > R.days * 86400) S.lines.splice(j, 1);
  }

  if (ph !== null && R.side !== "lows") detect(S, 1, S.hi, R, chartSec);
  if (pl !== null && R.side !== "highs") detect(S, -1, S.lo, R, chartSec);

  // f_trimLines: the oldest run lines past the cap
  let ran = 0;
  for (const L of S.lines) if (L.ran) ran += 1;
  while (ran > R.maxVis) {
    const j = S.lines.findIndex((L) => L.ran);
    if (j < 0) break;
    S.lines.splice(j, 1);
    ran -= 1;
  }

  // f_vis: the live lines with the newest last touch show, up to "Show only"
  const picked = new Set<LrLine>();
  while (picked.size < R.showN) {
    let best: LrLine | null = null;
    for (const L of S.lines) if (!L.ran && !picked.has(L) && (!best || L.tL > best.tL)) best = L;
    if (!best) break;
    picked.add(best);
  }
  for (const L of S.lines) if (!L.ran) L.shown = picked.has(L);
}

/**
 * Runs the Pine's bar loop over `bars` from `start` (closed bars; the last is left out while `forming`). Kept between
 * runs by `runIncremental`, so a price update steps only the new bars
 */
export function lrlrRun(bars: Bar[], start: number, timeframe: Timeframe, params: Params, forming = false, key?: string): LrlrState {
  const R = rulesOf(params);
  const chartSec = timeframeSeconds(timeframe);
  const engine = {
    create: emptyState,
    clone: cloneState,
    step: (S: LrlrState, i: number, live: boolean) => {
      if (live && forming) return;
      stepBar(S, bars, i, start, R, chartSec);
    },
  };
  if (key) return runIncremental(key, bars, start, engine);
  const S = emptyState();
  for (let i = start; i < bars.length; i++) engine.step(S, i, i === bars.length - 1);
  return S;
}

const DASH: Record<string, number[] | undefined> = { solid: undefined, dashed: [6, 4], dotted: [2, 3] };

const inputs: InputSpec[] = [
  { key: "piv", label: "Swing strength (bars)", type: "number", min: 2, max: 15, step: 1, group: "Lines", hint: "Bars each side for the highs and lows the line connects." },
  { key: "minTouch", label: "Min touches", type: "number", min: 3, max: 9, step: 1, group: "Lines", hint: "Lines with fewer touches are not drawn." },
  { key: "touch", label: "Touch distance (ATR)", type: "number", min: 0.02, step: 0.01, group: "Lines", hint: "How close a swing must be to the line to count as a touch. Swings beyond the line by more than this cancel it." },
  { key: "maxSlope", label: "Max slope (ATR per 10 bars)", type: "number", min: 0.1, step: 0.1, group: "Lines", hint: "Steeper lines are skipped." },
  { key: "lines", label: "Max live lines per side", type: "number", min: 1, max: 6, step: 1, group: "Lines", hint: "The oldest live line is dropped." },
  { key: "days", label: "Line lasts (days)", type: "number", min: 1, max: 30, step: 1, group: "Lines", hint: "A line that has not been run is kept this long." },
  {
    key: "side",
    label: "Show",
    type: "select",
    group: "Lines",
    options: [
      { value: "both", label: "Both" },
      { value: "highs", label: "Highs" },
      { value: "lows", label: "Lows" },
    ],
    hint: "Highs lines connect swing highs. Lows lines connect swing lows.",
  },
  { key: "showN", label: "Show only", type: "select", group: "Lines", options: ["1", "2", "3", "4"].map((v) => ({ value: v, label: v })).concat({ value: "all", label: "All" }), hint: "How many lines show at once, newest touch first. Lines left out are still tracked." },
  { key: "showRun", label: "Show lines already broken", type: "boolean", group: "Run lines", hint: "Off removes a line once a bar closes through it." },
  { key: "maxVis", label: "Max run lines kept", type: "number", min: 1, max: 40, step: 1, group: "Run lines", hint: "Oldest removed first." },
  { key: "ext", label: "Extend past last touch (bars)", type: "number", min: 0, max: 30, step: 1, group: "Style" },
  { key: "float", label: "Float off the wicks (ATR)", type: "number", min: 0, step: 0.05, group: "Style", hint: "Draws the line this far from the candles, above highs and below lows. 0 puts it on the wicks." },
  { key: "color", label: "Line colour", type: "color", allowAuto: true, group: "Style" },
  { key: "width", label: "Line width", type: "number", min: 1, max: 4, step: 1, group: "Style" },
  { key: "style", label: "Line style", type: "select", group: "Style", options: ["Solid", "Dashed", "Dotted"].map((s) => ({ value: s.toLowerCase(), label: s })) },
];

const defaults: Params = {
  piv: 3,
  minTouch: 3,
  touch: 0.15,
  maxSlope: 1.5,
  lines: 2,
  days: 5,
  side: "both",
  showN: "all",
  showRun: false,
  maxVis: 8,
  ext: 8,
  float: 0.3,
  color: AUTO_COLOR,
  width: 1,
  style: "solid",
};

/** The settings the bar loop reads, for the incremental cache's key */
const ENGINE_KEYS = ["piv", "minTouch", "touch", "maxSlope", "lines", "days", "side", "showN", "showRun", "maxVis"];

export const lrlrIndicator: IndicatorDefinition = {
  id: LRLR_ID,
  name: "LRLR",
  description:
    "arleay's LRLR: low resistance liquidity as lines. A straight, shallow line through three or more swing highs (or lows) with none beyond it, floated off the wicks, gone once a bar closes through it or after a few days. Ported from its MPL-2.0 Pine (free script by @arleaynt).",
  inputs,
  defaults,
  summary: (params) => `${params.minTouch ?? 3}+ touches`,

  compute(ctx, params) {
    const { bars } = ctx;
    if (bars.length < 2) return {};
    const start = recentStart(bars);
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const forming = isForming(bars[last].time, ctx.timeframe, now);
    const key = `lrlr:${ctx.symbol.symbol}:${ctx.timeframe}:${bars[start].time}:${ENGINE_KEYS.map((k) => String(params[k])).join(",")}`;
    const S = lrlrRun(bars, start, ctx.timeframe, params, forming, key);

    const chartSec = timeframeSeconds(ctx.timeframe);
    const ext = clampInt(params.ext, 8, 0, 30);
    const float = Math.max(0, num(params.float, 0.3));
    const color = resolveColor(params.color, ctx.palette);
    const width = clampInt(params.width, 1, 1, 4);
    const dash = DASH[String(params.style)];
    const drawings: Drawing[] = [];
    let reach = 0;
    for (const L of S.lines) {
      if (!L.shown) continue;
      // The Pine's f_mk: from the first swing to `ext` bars past the last touch, floated off the wicks
      const off = L.dir * float * L.atr;
      const x2 = L.iL + ext;
      drawings.push({ kind: "line", x1: L.iA, y1: L.pA + off, x2, y2: lineAt(L, L.tL + ext * chartSec) + off, color, width, dash });
      reach = Math.max(reach, x2 - last);
    }
    return reach > 0 ? { drawings, rightPadding: reach + 1 } : { drawings };
  },
};
