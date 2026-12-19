// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (TZoneIN+, "TZN+ | @arleay", free)

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { tradeDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { isForming } from "./ifvg";
import { runIncremental } from "./incremental";
import { recentStart } from "./recent";
import { rma } from "./ta";
import { AUTO_COLOR, resolveColor, withAlpha, type Drawing, type IndicatorDefinition, type InputSpec, type Params, type TableOutput } from "./types";

// TZoneIN+ (5 Nov 2026, from its .pine): zones from a rolling volume profile. Every 10 closed bars the last
// 300 bars' volume is spread over 60 rows; its POC, VAH and VAL (primary) and its high and low volume nodes (secondary)
// become zones 9 NQ points tall, scaled to the market. Each zone counts taps, a turn inside it of 40 NQ points leaves a
// short frozen copy where it turned, closes through it to the other side are breaks, and it goes after 3 (5 for a strong
// one) or once it broke after a reaction. Only the nearest live zone above and below price is drawn, as four stacked
// layers so the middle reads darkest. Ported rule for rule from the Pine, with these differences, all this app's:
//   - bar_index counts from the first bar it runs on, the newest `RECENT_BARS` (as the IFVG and PSwingPlus run), so the
//     every-10-bars profile falls on different bars than on TradingView, whose bar_index counts from its own first bar;
//     zones from the same stretch of price sit within a row of each other, not on the same bars;
//   - the daily ATR that scales YM, RTY, RB and HO (markets the Pine has no number for) is built from the chart's own
//     bars by trading day, so it is there only once 15 days are loaded (the Pine's close / 30,000 until then);
//   - the zone, frozen and held colours are the chart's text colour by default, where the Pine draws black;
//   - the credit sits on the panel's last row only, not in every hover.

export const TZONE_ID = "tzone-in";

const BINS = 60;
const LOOK = 300;
const REFRESH = 10;
const VA_PCT = 70;
const HEIGHT = 9;
const VOL_K = 1.5;
const MERGE_GAP = 0.5;
/** The layers each zone is drawn as, as shares of its half height */
const LAYERS = [1, 0.68, 0.4, 0.16];
const TEXT_SIZE: Record<string, number> = { tiny: 9, small: 10, normal: 12, large: 14, huge: 18 };

export type ZoneKind = "POC" | "VAH" | "VAL" | "HVN" | "LVN";

export interface Zone {
  /** The chart's timeframe in minutes when it formed (every zone is the chart's own) */
  tf: number;
  c: number;
  top: number;
  bot: number;
  born: number;
  prim: boolean;
  strong: boolean;
  /** Price above it (1) or below it (-1) */
  side: 1 | -1;
  taps: number;
  breaks: number;
  reacts: number;
  inZ: boolean;
  /** Watching for a top (-1, price came up into it) or a bottom (1), 0 for neither */
  cdir: -1 | 0 | 1;
  ext: number;
  extBar: number;
  /** The turn stayed inside the zone */
  clean: boolean;
  waitDir: -1 | 0 | 1;
  tapBar: number;
  kind: ZoneKind;
}

/** A frozen copy left where price turned inside a zone, or a held zone from its tap to the turn */
export interface Mark {
  bar: number;
  x1: number;
  x2: number;
  c: number;
  top: number;
  bot: number;
  tf: number;
  ext: number;
  taps: number;
}

export interface TzoneState {
  zs: Zone[];
  frz: Mark[];
  held: Mark[];
}

/** The Pine's inputs, read once */
interface Rules {
  prim: boolean;
  sec: boolean;
  mult: number;
  brkN: number;
  brkS: number;
  rmBrk: boolean;
  rmNext: boolean;
  replace: boolean;
  maxTf: number;
  freeze: boolean;
  bounce: number;
  maxFrz: number;
  frzW: number;
  keep: boolean;
  maxHeld: number;
  inst: string;
}

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clampInt = (v: unknown, fallback: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, fallback))));

function rulesOf(params: Params): Rules {
  return {
    prim: params.prim !== false,
    sec: params.sec !== false,
    mult: Math.max(0.25, Math.min(5, num(params.mult, 1))),
    brkN: clampInt(params.brkN, 3, 1, 20),
    brkS: clampInt(params.brkS, 5, 1, 20),
    rmBrk: params.rmBrk !== false,
    rmNext: params.rmNext === true,
    replace: params.replace === true,
    maxTf: clampInt(params.maxTf, 15, 1, 30),
    freeze: params.freeze !== false,
    bounce: Math.max(1, num(params.bounce, 40)),
    maxFrz: clampInt(params.maxFrz, 10, 0, 25),
    frzW: clampInt(params.frzW, 10, 2, 100),
    keep: params.keep === true,
    maxHeld: clampInt(params.maxHeld, 10, 1, 30),
    inst: String(params.inst ?? "auto"),
  };
}

/** The Pine's own scale for a market, in NQ points (null for one it has no number for) */
function rootScale(symbol: string): number | null {
  if (symbol === "NQ" || symbol === "MNQ") return 1;
  if (symbol === "ES" || symbol === "MES") return 0.25;
  if (symbol === "GC" || symbol === "MGC") return 0.2;
  if (symbol === "CL" || symbol === "MCL") return 0.005;
  if (symbol === "SI" || symbol === "SIL") return 0.004;
  return null;
}

const INSTRUMENT_K: Record<string, number> = { nq: 1, es: 0.25, gc: 0.2, cl: 0.005, si: 0.004 };

/**
 * The scale on each bar: the instrument picked, else the market's own number, else the previous trading day's 14-day
 * ATR over 400 (Pine: request.security "D" ta.atr(14)[1] with lookahead, the day before's), else close / 30,000
 */
export function scaleAt(bars: readonly Bar[], symbol: string, inst: string, chart: Timeframe): (i: number) => number {
  const fixed = INSTRUMENT_K[inst] ?? rootScale(symbol);
  if (fixed !== null) return () => fixed;
  const sec = timeframeSeconds(chart);
  if (sec > 86400) return (i) => bars[i].close / 30000;
  // A day's scale reads the days before it only, so a price update (the same bars, the last one changing) keeps it
  const key = `${symbol}:${chart}:${bars[0]?.time}:${bars.length}`;
  let fromAtr = scales.get(key);
  if (!fromAtr) {
    fromAtr = dailyScale(bars, sec);
    scales.set(key, fromAtr);
    while (scales.size > 24) scales.delete(scales.keys().next().value!);
  }
  const atrK = fromAtr;
  return (i) => atrK(i) ?? bars[i].close / 30000;
}

const scales = new Map<string, (i: number) => number | null>();

/** Each bar's scale from the day before's ATR, null before 14 days are there */
function dailyScale(bars: readonly Bar[], sec: number): (i: number) => number | null {
  // Daily candles by trading day, and each day's ATR as of the day before
  const days: number[] = [];
  const daily: Bar[] = [];
  const dayOf = new Int32Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const d = sec === 86400 ? i : tradeDay(bars[i].time);
    if (days[days.length - 1] !== d) {
      days.push(d);
      daily.push({ ...bars[i] });
    } else {
      const c = daily[daily.length - 1];
      c.high = Math.max(c.high, bars[i].high);
      c.low = Math.min(c.low, bars[i].low);
      c.close = bars[i].close;
    }
    dayOf[i] = days.length - 1;
  }
  const tr = daily.map((b, j) => (j === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - daily[j - 1].close), Math.abs(b.low - daily[j - 1].close))));
  const atr = rma(tr, 14);
  return (i) => {
    const prev = dayOf[i] > 0 ? atr[dayOf[i] - 1] : null;
    return prev !== null ? prev / 400 : null;
  };
}

export interface ProfileNode {
  kind: ZoneKind;
  px: number;
  prim: boolean;
  strong: boolean;
}

/** The Pine's f_profile: the volume profile of `L` bars back from bar `i` and its nodes, in the order it makes them */
export function profileNodes(bars: readonly Bar[], i: number, L: number): ProfileNode[] {
  const out: ProfileNode[] = [];
  let hiP = bars[i].high;
  let loP = bars[i].low;
  for (let j = 0; j < L; j++) {
    hiP = Math.max(hiP, bars[i - j].high);
    loP = Math.min(loP, bars[i - j].low);
  }
  const step = (hiP - loP) / BINS;
  if (!(step > 0)) return out;
  const v = new Array<number>(BINS).fill(0);
  for (let j = 0; j < L; j++) {
    const b = bars[i - j];
    // Pine's int() truncates toward zero; these are never negative
    const b0 = Math.max(0, Math.min(BINS - 1, Math.trunc((b.low - loP) / step)));
    const b1 = Math.max(0, Math.min(BINS - 1, Math.trunc((b.high - loP) / step)));
    const part = (b.volume || 0) / (b1 - b0 + 1);
    for (let k = b0; k <= b1; k++) v[k] += part;
  }
  const sm = v.map((x, k) => (v[Math.max(0, k - 1)] + 2 * x + v[Math.min(BINS - 1, k + 1)]) / 4);
  const tot = v.reduce((a, b) => a + b, 0);
  const mean = tot / BINS;
  if (!(mean > 0)) return out;
  const poc = sm.indexOf(Math.max(...sm));
  out.push({ kind: "POC", px: loP + (poc + 0.5) * step, prim: true, strong: true });
  let lo = poc;
  let hi = poc;
  let acc = v[poc];
  while (acc < (tot * VA_PCT) / 100 && (lo > 0 || hi < BINS - 1)) {
    const up = hi < BINS - 1 ? v[hi + 1] : -1;
    const dn = lo > 0 ? v[lo - 1] : -1;
    if (up >= dn) {
      hi += 1;
      acc += up;
    } else {
      lo -= 1;
      acc += dn;
    }
  }
  out.push({ kind: "VAH", px: loP + (hi + 1) * step, prim: true, strong: false });
  out.push({ kind: "VAL", px: loP + lo * step, prim: true, strong: false });
  const w = Math.max(2, Math.trunc(BINS / 20));
  for (let b = w; b <= BINS - 1 - w; b++) {
    const x = sm[b];
    let mx = x;
    let mn = x;
    for (let j = b - w; j <= b + w; j++) {
      mx = Math.max(mx, sm[j]);
      mn = Math.min(mn, sm[j]);
    }
    if (x === mx && b !== poc && x >= 1.25 * mean) out.push({ kind: "HVN", px: loP + (b + 0.5) * step, prim: false, strong: x >= VOL_K * mean * 1.5 });
    if (x === mn && x <= 0.5 * mean) out.push({ kind: "LVN", px: loP + (b + 0.5) * step, prim: false, strong: x <= 0.25 * mean });
  }
  return out;
}

const emptyState = (): TzoneState => ({ zs: [], frz: [], held: [] });

const cloneState = (s: TzoneState): TzoneState => ({ zs: s.zs.map((z) => ({ ...z })), frz: s.frz.map((m) => ({ ...m })), held: s.held.map((m) => ({ ...m })) });

/** One closed bar of the Pine's loop (barstate.isconfirmed): the zones updated, then a profile every 10 bars */
function stepBar(S: TzoneState, bars: readonly Bar[], i: number, start: number, R: Rules, chartMin: number, k: number) {
  const b = bars[i];
  const bnc = R.bounce * k;

  const freezeAt = (z: Zone) => {
    if (S.frz.some((f) => Math.abs(f.bar - z.extBar) <= 1 && f.top >= z.bot && f.bot <= z.top) || R.maxFrz <= 0) return;
    const half = Math.trunc(R.frzW / 2);
    S.frz.push({ bar: z.extBar, x1: z.extBar - half, x2: z.extBar + R.frzW - half, c: z.c, top: z.top, bot: z.bot, tf: z.tf, ext: z.ext, taps: z.taps });
    if (S.frz.length > R.maxFrz) S.frz.shift();
  };
  const holdAt = (z: Zone) => {
    S.held.push({ bar: z.extBar, x1: z.tapBar, x2: Math.max(i, z.tapBar + 3), c: z.c, top: z.top, bot: z.bot, tf: z.tf, ext: z.ext, taps: z.taps });
    if (S.held.length > R.maxHeld) S.held.shift();
  };

  /** f_update: true when the zone is to be removed */
  const update = (z: Zone): boolean => {
    const ov = b.high >= z.bot && b.low <= z.top;
    if (ov && !z.inZ) {
      z.taps += 1;
      if (z.cdir === 0) {
        z.cdir = z.side === -1 ? -1 : 1;
        z.ext = z.cdir === -1 ? b.high : b.low;
        z.extBar = i;
        z.tapBar = i;
        z.clean = true;
      }
    }
    z.inZ = ov;
    let reacted = false;
    if (z.cdir === -1) {
      if (b.high > z.ext) {
        z.ext = b.high;
        z.extBar = i;
      }
      if (z.ext > z.top) z.clean = false;
      if (z.ext - b.low >= bnc) reacted = true;
    } else if (z.cdir === 1) {
      if (b.low < z.ext) {
        z.ext = b.low;
        z.extBar = i;
      }
      if (z.ext < z.bot) z.clean = false;
      if (b.high - z.ext >= bnc) reacted = true;
    }
    if (reacted) {
      z.reacts += 1;
      if (z.clean && R.keep) holdAt(z);
      else if (z.clean && R.freeze) freezeAt(z);
      z.waitDir = z.cdir;
      z.cdir = 0;
    }
    let brk = false;
    if (z.side === -1 && b.close > z.top) {
      z.side = 1;
      brk = true;
    } else if (z.side === 1 && b.close < z.bot) {
      z.side = -1;
      brk = true;
    }
    if (!brk) return false;
    z.breaks += 1;
    z.cdir = 0;
    return z.breaks >= (z.strong ? R.brkS : R.brkN) || (R.rmBrk && z.reacts > 0);
  };

  for (let j = S.zs.length - 1; j >= 0; j--) if (update(S.zs[j])) S.zs.splice(j, 1);

  if (R.rmNext && S.zs.length > 1) {
    for (let j = S.zs.length - 1; j >= 0; j--) {
      const z = S.zs[j];
      if (z.waitDir === 0) continue;
      const hit = S.zs.some((o, m) => m !== j && (z.waitDir === -1 ? o.top < z.bot : o.bot > z.top) && b.high >= o.bot && b.low <= o.top);
      if (hit) S.zs.splice(j, 1);
    }
  }

  const barIndex = i - start;
  if (barIndex % REFRESH !== 0) return;
  const L = Math.min(LOOK, barIndex);
  if (L < 30) return;
  const h = (HEIGHT * k * R.mult) / 2;
  for (const n of profileNodes(bars, i, L)) {
    // f_node
    if (!(n.prim ? R.prim : R.sec)) continue;
    if (S.zs.some((z) => z.kind === n.kind && Math.abs(z.c - n.px) <= h)) continue;
    const px = n.px;
    const side: 1 | -1 = b.close > px + h ? 1 : b.close < px - h ? -1 : b.close >= px ? 1 : -1;
    if (R.replace) {
      for (let j = S.zs.length - 1; j >= 0; j--) {
        const o = S.zs[j];
        if (o.tf === chartMin && o.top >= px - h && o.bot <= px + h) S.zs.splice(j, 1);
      }
    }
    S.zs.push({ tf: chartMin, c: px, top: px + h, bot: px - h, born: i, prim: n.prim, strong: n.strong, side, taps: 0, breaks: 0, reacts: 0, inZ: false, cdir: 0, ext: NaN, extBar: -1, clean: false, waitDir: 0, tapBar: -1, kind: n.kind });
    const mine = S.zs.filter((z) => z.tf === chartMin);
    if (mine.length > R.maxTf) S.zs.splice(S.zs.indexOf(mine[0]), 1);
  }
}

/**
 * Runs the Pine's bar loop over `bars` from `start` (closed bars; the last is left out while `forming`). Kept between
 * runs by `runIncremental`, so a price update steps only the new bars
 */
export function tzoneRun(bars: Bar[], start: number, symbol: SymbolInfo, timeframe: Timeframe, params: Params, forming = false, key?: string): TzoneState {
  const R = rulesOf(params);
  const chartMin = Math.trunc(timeframeSeconds(timeframe) / 60);
  const k = scaleAt(bars, symbol.symbol, R.inst, timeframe);
  const engine = {
    create: emptyState,
    clone: cloneState,
    step: (S: TzoneState, i: number, live: boolean) => {
      if (live && forming) return;
      stepBar(S, bars, i, start, R, chartMin, k(i));
    },
  };
  if (key) return runIncremental(key, bars, start, engine);
  const S = emptyState();
  for (let i = start; i < bars.length; i++) engine.step(S, i, i === bars.length - 1);
  return S;
}

const tfTxt = (m: number) => (m >= 240 ? "4H" : `${m}m`);
const tfRank = (m: number) => (m >= 240 ? 4 : m >= 30 ? 3 : m >= 15 ? 2 : m >= 5 ? 1 : 0);

export interface ShownZone {
  zone: Zone;
  /** Transparency 0-98, as the Pine sets it */
  tr: number;
}

/** The live zones drawn on the last bar: near enough, not merged into a nearer one, within each side's count */
export function shownZones(S: TzoneState, close: number, k: number, params: Params, last: number): ShownZone[] {
  const perSide = clampInt(params.perSide, 1, 0, 10);
  const hideFar = params.hideFar !== false;
  const far = Math.max(1, num(params.maxDist, 500)) * k;
  const hideWeak = params.hideWeak === true;
  const merge = params.merge !== false;
  const opac = clampInt(params.opac, 14, 2, 40);
  const cands = S.zs
    .filter((z) => (!hideFar || Math.abs(z.c - close) <= far) && !(hideWeak && !z.prim && !z.strong))
    .map((z) => ({ z, key: perSide > 0 ? -Math.abs(z.c - close) : tfRank(z.tf) * 1e8 + (z.strong ? 1e7 : 0) + (z.prim ? 1e6 : 0) + Math.min(last - z.born, 999999) }))
    .sort((a, b) => b.key - a.key);
  const budget = Math.trunc((480 - (S.frz.length + S.held.length) * 4) / 4);
  const accepted: Zone[] = [];
  let upN = 0;
  let dnN = 0;
  const out: ShownZone[] = [];
  for (const { z } of cands) {
    const gp = MERGE_GAP * (z.top - z.bot);
    const clash = merge && accepted.some((a) => z.bot <= a.top + gp && z.top >= a.bot - gp);
    const full = perSide > 0 && (z.c > close ? upN >= perSide : dnN >= perSide);
    if (clash || full || out.length >= budget) continue;
    if (z.c > close) upN += 1;
    else dnN += 1;
    accepted.push(z);
    out.push({ zone: z, tr: Math.max(0, Math.min(98, 100 - opac + (z.strong ? -4 : 0) + (z.prim ? 0 : 4))) });
  }
  return out;
}

const inputs: InputSpec[] = [
  { key: "prim", label: "Primary zones", type: "boolean", group: "Zones", hint: "Point of control and value area high / low." },
  { key: "sec", label: "Secondary zones", type: "boolean", group: "Zones", hint: "High and low volume nodes. Off for fewer zones." },
  { key: "hideWeak", label: "Hide light zones", type: "boolean", group: "Zones", hint: "Hides secondary zones that are not strong." },
  { key: "mult", label: "Zone width multiplier", type: "number", min: 0.25, max: 5, step: 0.25, group: "Zones", hint: "Scales the height of every zone." },

  { key: "perSide", label: "Live zones per side (0 = all)", type: "number", min: 0, max: 10, step: 1, group: "Display", hint: "Draws only the nearest zones above and below price. Frozen and held zones are not affected." },
  { key: "hideFar", label: "Hide zones far from price", type: "boolean", group: "Display" },
  { key: "maxDist", label: "Max distance (NQ points)", type: "number", min: 1, max: 100000, step: 50, group: "Display", hint: "Scaled to the market." },
  { key: "back", label: "Zone length behind price (candles)", type: "number", min: 1, max: 200, step: 1, group: "Display" },
  { key: "front", label: "Zone length in front of price (candles)", type: "number", min: 1, max: 200, step: 1, group: "Display" },

  { key: "brkN", label: "Breaks before removal (normal)", type: "number", min: 1, max: 20, step: 1, group: "Cleanup", hint: "Closes through the zone to the other side before it is removed." },
  { key: "brkS", label: "Breaks before removal (strong)", type: "number", min: 1, max: 20, step: 1, group: "Cleanup", hint: "The same, for zones formed on heavy volume." },
  { key: "rmBrk", label: "Remove reacted zone when it breaks", type: "boolean", group: "Cleanup" },
  { key: "rmNext", label: "Remove reacted zone at the next zone", type: "boolean", group: "Cleanup" },
  { key: "replace", label: "Replace overlapped zones", type: "boolean", group: "Cleanup", hint: "A new zone deletes older overlapping ones." },
  { key: "maxTf", label: "Max zones kept", type: "number", min: 1, max: 30, step: 1, group: "Cleanup", hint: "The oldest goes when a new one forms." },
  { key: "merge", label: "Merge overlapping zones", type: "boolean", group: "Cleanup", hint: "Overlapping zones draw once. Every zone is still tracked." },

  { key: "freeze", label: "Freeze zones that price tops or bottoms", type: "boolean", group: "Frozen zones", hint: "Leaves a short copy where price turned inside a zone." },
  { key: "bounce", label: "Min bounce to freeze (NQ points)", type: "number", min: 1, max: 10000, step: 5, group: "Frozen zones", hint: "Also counts as a reaction for cleanup." },
  { key: "maxFrz", label: "Max frozen zones kept", type: "number", min: 0, max: 25, step: 1, group: "Frozen zones" },
  { key: "frzW", label: "Frozen zone width (candles)", type: "number", min: 2, max: 100, step: 1, group: "Frozen zones" },

  { key: "keep", label: "Keep zones that held", type: "boolean", group: "Held zones", hint: "A zone tapped and turned from stays from the tap to the turn, in place of the frozen copy." },
  { key: "maxHeld", label: "Max held zones kept", type: "number", min: 1, max: 30, step: 1, group: "Held zones" },
  { key: "hTags", label: "Held zone tags", type: "boolean", group: "Held zones" },

  {
    key: "inst",
    label: "Instrument",
    type: "select",
    group: "Instrument",
    options: [{ value: "auto", label: "Auto" }, ...["NQ", "ES", "GC", "CL", "SI"].map((s) => ({ value: s.toLowerCase(), label: s }))],
    hint: "Converts the NQ point settings to this market. Auto reads the market; YM, RTY, RB and HO scale by the daily range.",
  },

  { key: "color", label: "Zone colour", type: "color", allowAuto: true, group: "Style" },
  { key: "frzColor", label: "Frozen zone colour", type: "color", allowAuto: true, group: "Style" },
  { key: "heldColor", label: "Held zone colour", type: "color", allowAuto: true, group: "Style" },
  { key: "opac", label: "Layer opacity", type: "number", min: 2, max: 40, step: 1, group: "Style", hint: "Each zone stacks four layers, so the middle reads darkest." },
  { key: "tags", label: "Zone tags", type: "boolean", group: "Style", hint: "Timeframe and tap count at the right end of each zone. Hover for details." },
  { key: "tagSize", label: "Tag size", type: "select", group: "Style", options: ["Tiny", "Small", "Normal", "Large", "Huge"].map((s) => ({ value: s.toLowerCase(), label: s })) },

  { key: "panel", label: "Show panel", type: "boolean", group: "Panel" },
  { key: "corner", label: "Corner", type: "select", group: "Panel", options: [{ value: "top-right", label: "Top right" }, { value: "bottom-right", label: "Bottom right" }, { value: "bottom-left", label: "Bottom left" }] },
];

const defaults: Params = {
  prim: true,
  sec: true,
  hideWeak: false,
  mult: 1,
  perSide: 1,
  hideFar: true,
  maxDist: 500,
  back: 10,
  front: 10,
  brkN: 3,
  brkS: 5,
  rmBrk: true,
  rmNext: false,
  replace: false,
  maxTf: 15,
  merge: true,
  freeze: true,
  bounce: 40,
  maxFrz: 10,
  frzW: 10,
  keep: false,
  maxHeld: 10,
  hTags: false,
  inst: "auto",
  color: AUTO_COLOR,
  frzColor: AUTO_COLOR,
  heldColor: AUTO_COLOR,
  opac: 14,
  tags: false,
  tagSize: "tiny",
  panel: true,
  corner: "top-right",
};

/** The settings the bar loop reads, for the incremental cache's key */
const ENGINE_KEYS = ["prim", "sec", "mult", "brkN", "brkS", "rmBrk", "rmNext", "replace", "maxTf", "freeze", "bounce", "maxFrz", "frzW", "keep", "maxHeld", "inst"];

export const tzoneInIndicator: IndicatorDefinition = {
  id: TZONE_ID,
  name: "TZoneIN+",
  description:
    "arleay's TZoneIN+: zones from a rolling volume profile (the last 300 bars, every 10): POC, VAH and VAL, and high and low volume nodes. Taps and breaks counted, a turn inside a zone leaves a frozen copy, the nearest zone above and below price drawn. Ported from its MPL-2.0 Pine.",
  inputs,
  defaults,
  summary: (params) => (Number(params.perSide) === 0 ? "all" : `${params.perSide ?? 1} a side`),

  compute(ctx, params) {
    const { palette, symbol, bars } = ctx;
    if (bars.length < 2) return {};
    const start = recentStart(bars);
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const forming = isForming(bars[last].time, ctx.timeframe, now);
    const key = `tzone:${symbol.symbol}:${ctx.timeframe}:${bars[start].time}:${ENGINE_KEYS.map((k) => String(params[k])).join(",")}`;
    const S = tzoneRun(bars, start, symbol, ctx.timeframe, params, forming, key);

    const close = bars[last].close;
    const k = scaleAt(bars, symbol.symbol, String(params.inst ?? "auto"), ctx.timeframe)(last);
    const opac = clampInt(params.opac, 14, 2, 40);
    const back = clampInt(params.back, 10, 1, 200);
    const front = clampInt(params.front, 10, 1, 200);
    const size = TEXT_SIZE[String(params.tagSize)] ?? 9;
    const zoneC = resolveColor(params.color, palette);
    const frzC = resolveColor(params.frzColor, palette);
    const heldC = resolveColor(params.heldColor, palette);
    const px = (p: number) => formatPrice(p, symbol);
    const drawings: Drawing[] = [];
    const layers = (x1: number, x2: number, c: number, h: number, color: string, tr: number) => {
      for (const f of LAYERS) drawings.push({ kind: "box", x1, x2, top: c + h * f, bottom: c - h * f, fill: withAlpha(color, (100 - tr) / 100) });
    };
    const tag = (x: number, y: number, text: string, color: string, hint: string[]): Drawing => ({ kind: "label", x, y, text, color, align: "left", baseline: "middle", size, bold: false, hint });

    for (const f of S.frz) layers(f.x1, f.x2, f.c, (f.top - f.bot) / 2, frzC, 100 - opac);
    for (const m of S.held) {
      layers(m.x1, m.x2, m.c, (m.top - m.bot) / 2, heldC, 100 - opac);
      if (params.hTags === true) drawings.push(tag(m.x2, m.c, `${tfTxt(m.tf)} held ·${m.taps}`, heldC, [`${tfTxt(m.tf)} zone ${px(m.c)} held on tap ${m.taps} · turn at ${px(m.ext)}`]));
    }
    if (params.tags === true) for (const f of S.frz) drawings.push(tag(f.x2, f.c, `${tfTxt(f.tf)} held`, frzC, [`${tfTxt(f.tf)} zone ${px(f.c)} held · turn at ${px(f.ext)}`]));

    const brkN = clampInt(params.brkN, 3, 1, 20);
    const brkS = clampInt(params.brkS, 5, 1, 20);
    const shown = shownZones(S, close, k, params, last);
    let up: { d: number; text: string } | null = null;
    let dn: { d: number; text: string } | null = null;
    for (const { zone: z, tr } of shown) {
      layers(last - back, last + front, z.c, (z.top - z.bot) / 2, zoneC, tr);
      if (params.tags === true) {
        drawings.push(
          tag(last + front, z.c, `${tfTxt(z.tf)} ${z.kind}${z.strong ? " +" : ""} ·${z.taps}`, withAlpha(zoneC, 0.8), [
            `${z.prim ? "primary" : "secondary"}${z.strong ? " strong" : ""} ${tfTxt(z.tf)} ${z.kind} ${px(z.c)}`,
            `zone ${px(z.bot)} - ${px(z.top)}`,
            `taps ${z.taps} · reactions ${z.reacts} · breaks ${z.breaks}/${z.strong ? brkS : brkN}`,
          ]),
        );
      }
      const text = `${tfTxt(z.tf)} ${px(z.c)} · ${z.taps} ${z.taps === 1 ? "tap" : "taps"}`;
      const d = z.c - close;
      if (d > 0 && (!up || d < up.d)) up = { d, text };
      if (d <= 0 && (!dn || -d < dn.d)) dn = { d: -d, text };
    }

    const tables: TableOutput[] = [];
    if (params.panel !== false) {
      const position = (["top-right", "bottom-right", "bottom-left"].includes(String(params.corner)) ? params.corner : "top-right") as TableOutput["position"];
      const { text, muted } = palette;
      tables.push({
        position,
        size: 10,
        rows: [
          [{ text: "▾ TZN+", bold: true, color: text }, { text: "Profile", color: muted }],
          [{ text: "Zones", color: muted }, { text: `${shown.length} shown · ${S.zs.length} tracked`, color: text }],
          [{ text: "Above", color: muted }, { text: up?.text ?? "none", color: text }],
          [{ text: "Below", color: muted }, { text: dn?.text ?? "none", color: text }],
          [{ text: "Credit", color: muted }, { text: "free · @arleaynt on X", color: muted }],
        ],
        fold: { key: TZONE_ID, rows: [[{ text: `▸ TZN+ · ${shown.length} shown`, color: text }]] },
      });
    }

    return { drawings, tables, rightPadding: front + (params.tags === true ? 8 : 1) };
  },
};
