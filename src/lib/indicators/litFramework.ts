// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (LIT Framework, free)

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { tradeDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { clock, isForming } from "./ifvg";
import { runIncremental } from "./incremental";
import { recentStart } from "./recent";
import {
  AUTO_COLOR,
  fadeColor,
  resolveColor,
  type BoxDrawing,
  type Drawing,
  type IndicatorDefinition,
  type InputSpec,
  type LabelDrawing,
  type LineDrawing,
  type Params,
  type TableCell,
  type TableOutput,
} from "./types";

// LIT Framework (24 Nov 2026, from arleay's .pine, "lit-framework.pine", as a 1:1 copy): a level of
// liquidity swept (swing highs and lows of the 15m-1H, tagged external or internal, internal ones only inside an order
// block or gap, and the previous day's and week's), then the 3m-15m structure broken back (a close through the last
// swing of the run past the level, the close before not through it), then the order block of the smallest of 1m-15m
// at the extreme with its 50%, the close level inside its far half, the range's far side, the protected high or low it
// leaves and, in Full, the OTE lines. Ported block by block in the Pine's order on closed bars (barstate.isconfirmed),
// building its 1m-1H candles from the chart's bars as the Pine does. This app's, where the Pine cannot be followed or
// is read here:
//   - it runs on the newest `RECENT_BARS` (as the IFVG and LRLR run), its ATR (the protected arcs' lift) warmed there;
//   - the previous day's and week's high and low (its request.security "D" and "W" with [1] and lookahead) are built
//     from the chart's bars, the day from the 18:00 open and the week from Sunday's, their time the first bar's;
//   - times are drawn on the chart's bars: a time between two bars sits that far into the bar, one past the last bar
//     that many bars on, one in a gap (17:00-18:00, a weekend) on the next bar;
//   - the lines and labels are the chart's text colour by default ("Lines" on Auto), where the Pine draws black;
//   - prices are written as the app writes them (with thousands separators), where format.mintick has none;
//   - the panel has no tooltips (tables here take none), and its invisible watermark characters are left out; the
//     credit row and the credit line in the labels' hovers are kept.

export const LIT_ID = "lit-framework";

const MIN = 60;
const HR = 3600;
const HANDLE = "@arleaynt";
const CR = `free script by ${HANDLE} · if you paid for this, you were scammed :(`;
const GREY = "#787B86";
/** The Pine's Agg keeps this many closed candles */
const AGG_KEEP = 150;
const ATR_LEN = 14;

// ---- State, as the Pine's types (na is NaN) ----

interface Agg {
  mins: number;
  /** The candle's length in seconds (the Pine's ms) */
  secs: number;
  ok: boolean;
  live: boolean;
  pid: number;
  lastClose: number;
  o: number;
  h: number;
  l: number;
  c: number;
  t: number;
  ao: number[];
  ah: number[];
  al: number[];
  ac: number[];
  at: number[];
}

export interface Pool {
  /** 1 a high, -1 a low */
  dir: 1 | -1;
  p: number;
  t: number;
  t0: number;
  kind: "EXT" | "INT" | "PD" | "PW";
  zone: boolean;
  far: number;
  farT: number;
  takenT: number;
}

interface Zone {
  tf: number;
  kind: "OB" | "FVG";
  dir: 1 | -1;
  top: number;
  bot: number;
  t: number;
}

interface Piv {
  p: number;
  t: number;
  tf: number;
}

export interface Prot {
  dir: 1 | -1;
  p: number;
  t: number;
  opp: number;
  far: number;
  /** 0 protected, 1 weak, 2 taken out */
  state: 0 | 1 | 2;
  endT: number;
  lift: number;
}

export interface Setup {
  /** 1 a low swept (bullish), -1 a high swept */
  dir: 1 | -1;
  /** 0 waiting for the break, 1 broken with an open block, 3 no break in time, 4 done */
  state: 0 | 1 | 3 | 4;
  lvl: number;
  lvlT: number;
  kind: string;
  armT: number;
  armBar: number;
  ext: number;
  extT: number;
  peak: number;
  run: number;
  runT: number;
  far: number;
  farT: number;
  rangeEndT: number;
  confT: number;
  endT: number;
  why: string;
  poiTop: number;
  poiBot: number;
  poiT: number;
  poiTf: number;
  closeLvl: number;
  closeTf: number;
  oteLo: number;
  oteHi: number;
  tapped: boolean;
  live: boolean;
}

export interface LitCounts {
  raw: number;
  armed: number;
  broken: number;
  capped: number;
  bias: number;
  blocked: string;
  lastLH: number;
  lastLL: number;
}

export interface LitState {
  a1: Agg;
  a3: Agg;
  a5: Agg;
  a15: Agg;
  a30: Agg;
  a60: Agg;
  pools: Pool[];
  zones: Zone[];
  sHi: Piv[];
  sLo: Piv[];
  msnr: Piv[];
  prots: Prot[];
  setups: Setup[];
  X: LitCounts;
  /** ta.atr(14): bars stepped, the first 14 true ranges' sum, the ATR (NaN until 14 bars), the close before */
  atrN: number;
  atrSum: number;
  atr: number;
  prevClose: number;
  /** The previous day's and week's time the last bar read (the Pine's pdt[1], pwt[1]) */
  pdt: number;
  pwt: number;
}

const na = (v: number) => Number.isNaN(v);

function newAgg(mins: number, chartSec: number): Agg {
  return {
    mins,
    secs: Math.max(mins * 60, chartSec),
    ok: mins * 60 >= chartSec && (mins * 60) % chartSec === 0,
    live: false,
    pid: 0,
    lastClose: NaN,
    o: NaN,
    h: NaN,
    l: NaN,
    c: NaN,
    t: NaN,
    ao: [],
    ah: [],
    al: [],
    ac: [],
    at: [],
  };
}

const cloneAgg = (a: Agg): Agg => ({ ...a, ao: a.ao.slice(), ah: a.ah.slice(), al: a.al.slice(), ac: a.ac.slice(), at: a.at.slice() });

function emptyState(chartSec: number): LitState {
  return {
    a1: newAgg(1, chartSec),
    a3: newAgg(3, chartSec),
    a5: newAgg(5, chartSec),
    a15: newAgg(15, chartSec),
    a30: newAgg(30, chartSec),
    a60: newAgg(60, chartSec),
    pools: [],
    zones: [],
    sHi: [],
    sLo: [],
    msnr: [],
    prots: [],
    setups: [],
    X: { raw: 0, armed: 0, broken: 0, capped: 0, bias: 0, blocked: "", lastLH: NaN, lastLL: NaN },
    atrN: 0,
    atrSum: 0,
    atr: NaN,
    prevClose: NaN,
    pdt: NaN,
    pwt: NaN,
  };
}

function cloneState(S: LitState): LitState {
  return {
    ...S,
    a1: cloneAgg(S.a1),
    a3: cloneAgg(S.a3),
    a5: cloneAgg(S.a5),
    a15: cloneAgg(S.a15),
    a30: cloneAgg(S.a30),
    a60: cloneAgg(S.a60),
    pools: S.pools.map((p) => ({ ...p })),
    zones: S.zones.map((z) => ({ ...z })),
    sHi: S.sHi.map((p) => ({ ...p })),
    sLo: S.sLo.map((p) => ({ ...p })),
    msnr: S.msnr.map((p) => ({ ...p })),
    prots: S.prots.map((p) => ({ ...p })),
    setups: S.setups.map((s) => ({ ...s })),
    X: { ...S.X },
  };
}

// ---- Settings ----

interface Rules {
  structTf: number;
  structSw: number;
  wait: number;
  maxSetups: number;
  liqTf: number;
  liqSw: number;
  extBars: number;
  age: number;
  needZone: boolean;
  zoneHrs: number;
  pd: boolean;
  pw: boolean;
  poiTf: string;
  minBlock: number;
  pend: number;
  msnr: boolean;
}

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clampInt = (v: unknown, fallback: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, fallback))));
const oneOf = (v: unknown, options: number[], fallback: number) => (options.includes(Number(v)) ? Number(v) : fallback);

function rulesOf(params: Params): Rules {
  return {
    structTf: oneOf(params.structTf, [3, 5, 15], 3),
    structSw: clampInt(params.structSw, 2, 1, 6),
    wait: clampInt(params.wait, 120, 5, 1440),
    maxSetups: clampInt(params.maxSetups, 8, 1, 20),
    liqTf: oneOf(params.liqTf, [15, 30, 60], 30),
    liqSw: clampInt(params.liqSw, 3, 1, 10),
    extBars: clampInt(params.extBars, 48, 5, 140),
    age: clampInt(params.age, 0, 0, 2880),
    needZone: params.needZone !== false,
    zoneHrs: clampInt(params.zoneHrs, 72, 1, 240),
    pd: params.pd !== false,
    pw: params.pw !== false,
    poiTf: String(params.poiTf ?? "smallest"),
    minBlock: Math.max(0, num(params.minBlock, 0)),
    pend: clampInt(params.pend, 24, 1, 120),
    msnr: params.msnr !== false,
  };
}

/** The Pine's chartOk: a minutes chart the structure and liquidity timeframes are whole multiples of */
export function chartFits(timeframe: Timeframe, params: Params): boolean {
  const R = rulesOf(params);
  const chartSec = timeframeSeconds(timeframe);
  const structSec = R.structTf * 60;
  const liqSec = R.liqTf * 60;
  return chartSec > 0 && chartSec < 86400 && chartSec % 60 === 0 && chartSec <= structSec && structSec % chartSec === 0 && liqSec % chartSec === 0;
}

// ---- The previous day's and week's high and low (request.security "D" and "W", [1] with lookahead) ----

interface Period {
  key: number;
  high: number;
  low: number;
  time: number;
}

export interface PriorPeriods {
  /** Each trade day's and week's (Monday's trade date), oldest first */
  days: Period[];
  weeks: Period[];
}

const weekOf = (day: number) => day - (((((day + 4) % 7) + 7) % 7) + 6) % 7;

/** The days and weeks of `bars[from..to)` */
export function priorPeriods(bars: readonly Bar[], from: number, to: number): PriorPeriods {
  const P: PriorPeriods = { days: [], weeks: [] };
  const add = (list: Period[], key: number, b: Bar) => {
    const last = list[list.length - 1];
    if (last && last.key === key) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
    } else {
      list.push({ key, high: b.high, low: b.low, time: b.time });
    }
  };
  for (let i = from; i < to; i++) {
    const day = tradeDay(bars[i].time);
    add(P.days, day, bars[i]);
    add(P.weeks, weekOf(day), bars[i]);
  }
  return P;
}

/** The last period before the one holding `key`, as the chart's bars hold it (null for none) */
function before(list: Period[], key: number): Period | null {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].key < key) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? list[lo - 1] : null;
}

const periodCache = new Map<string, PriorPeriods>();

/**
 * The days and weeks every bar from `start` may read as its previous: from 15 days before `start` to the last trade
 * day's start (the last day is never anyone's previous), kept while the last trade day stays the same
 */
function periodsFor(bars: readonly Bar[], start: number, symbol: string, timeframe: Timeframe): PriorPeriods {
  const last = bars.length - 1;
  const lastDay = tradeDay(bars[last].time);
  let to = last;
  while (to > 0 && tradeDay(bars[to - 1].time) === lastDay) to -= 1;
  const reach = bars[start].time - 15 * 86400;
  let from = start;
  while (from > 0 && bars[from - 1].time >= reach) from -= 1;
  const key = `${symbol}:${timeframe}:${bars[from].time}:${lastDay}`;
  let P = periodCache.get(key);
  if (!P) {
    P = priorPeriods(bars, from, to);
    periodCache.set(key, P);
    while (periodCache.size > 32) periodCache.delete(periodCache.keys().next().value!);
  }
  return P;
}

// ---- The Pine's helpers ----

/** Agg.keep(): the candle closed into the kept ones */
function keep(a: Agg) {
  a.ao.push(a.o);
  a.ah.push(a.h);
  a.al.push(a.l);
  a.ac.push(a.c);
  a.at.push(a.t);
  if (a.at.length > AGG_KEEP) {
    a.ao.shift();
    a.ah.shift();
    a.al.shift();
    a.ac.shift();
    a.at.shift();
  }
  a.live = false;
}

/** Agg.feed(): one closed chart bar into the candle; true when it closed it */
function feed(a: Agg, b: Bar, timeClose: number): boolean {
  let closed = false;
  const pid = Math.floor(b.time / a.secs);
  if (a.live && (pid !== a.pid || b.time !== a.lastClose)) a.live = false;
  if (b.time % a.secs === 0) {
    a.o = b.open;
    a.h = b.high;
    a.l = b.low;
    a.t = b.time;
    a.pid = pid;
    a.live = true;
  }
  if (a.live) {
    a.h = Math.max(a.h, b.high);
    a.l = Math.min(a.l, b.low);
    a.c = b.close;
    a.lastClose = timeClose;
    if (timeClose % a.secs === 0) {
      keep(a);
      closed = true;
    }
  }
  return closed;
}

/** pivotOf: the kept candle `k` from the newest when no candle within `k` either side is past it (1 highs, -1 lows, ±2 closes) */
function pivotOf(a: Agg, k: number, kind: number): [number, number] {
  const n = a.at.length;
  if (n < 2 * k + 1) return [NaN, NaN];
  const src = kind === 1 ? a.ah : kind === -1 ? a.al : a.ac;
  const m = n - 1 - k;
  const v = src[m];
  for (let i = m - k; i <= m + k; i++) {
    if (i === m) continue;
    const w = src[i];
    if (kind > 0 ? w > v : w < v) return [NaN, NaN];
  }
  return [v, a.at[m]];
}

function inZone(S: LitState, zdir: number, p: number, t: number): boolean {
  for (const z of S.zones) if (z.dir === zdir && z.t < t && p <= z.top && p >= z.bot) return true;
  return false;
}

function addZones(S: LitState, a: Agg) {
  const n = a.at.length;
  if (n < 3) return;
  const o2 = a.ao[n - 2];
  const h2 = a.ah[n - 2];
  const l2 = a.al[n - 2];
  const c2 = a.ac[n - 2];
  const c1 = a.ac[n - 1];
  const h1 = a.ah[n - 1];
  const l1 = a.al[n - 1];
  const h3 = a.ah[n - 3];
  const l3 = a.al[n - 3];
  const t2 = a.at[n - 2];
  if (c2 < o2 && c1 > h2) S.zones.push({ tf: a.mins, kind: "OB", dir: 1, top: h2, bot: l2, t: t2 });
  if (c2 > o2 && c1 < l2) S.zones.push({ tf: a.mins, kind: "OB", dir: -1, top: h2, bot: l2, t: t2 });
  if (l1 > h3) S.zones.push({ tf: a.mins, kind: "FVG", dir: 1, top: l1, bot: h3, t: t2 });
  if (h1 < l3) S.zones.push({ tf: a.mins, kind: "FVG", dir: -1, top: l3, bot: h1, t: t2 });
}

function addPools(S: LitState, a: Agg, R: Rules) {
  const n = a.at.length;
  const m = n - 1 - R.liqSw;
  const i0 = Math.max(0, m - R.extBars);
  const [ph, pht] = pivotOf(a, R.liqSw, 1);
  const [pl, plt] = pivotOf(a, R.liqSw, -1);
  if (!na(ph)) {
    let outer = m >= R.extBars;
    for (let i = i0; i < m; i++) if (a.ah[i] > ph) outer = false;
    let back = a.al[m];
    let backT = pht;
    for (let i = m; i < n; i++) {
      if (a.al[i] < back) {
        back = a.al[i];
        backT = a.at[i];
      }
    }
    S.pools.push({ dir: 1, p: ph, t: pht, t0: pht, kind: outer ? "EXT" : "INT", zone: inZone(S, -1, ph, pht), far: back, farT: backT, takenT: NaN });
    S.X.lastLH = ph;
  }
  if (!na(pl)) {
    let outer = m >= R.extBars;
    for (let i = i0; i < m; i++) if (a.al[i] < pl) outer = false;
    let back = a.ah[m];
    let backT = plt;
    for (let i = m; i < n; i++) {
      if (a.ah[i] > back) {
        back = a.ah[i];
        backT = a.at[i];
      }
    }
    S.pools.push({ dir: -1, p: pl, t: plt, t0: plt, kind: outer ? "EXT" : "INT", zone: inZone(S, 1, pl, plt), far: back, farT: backT, takenT: NaN });
    S.X.lastLL = pl;
  }
}

function addCloseLevels(S: LitState, a: Agg) {
  const [ch, cht] = pivotOf(a, 2, 2);
  const [cl, clt] = pivotOf(a, 2, -2);
  if (!na(ch)) S.msnr.push({ p: ch, t: cht, tf: a.mins });
  if (!na(cl)) S.msnr.push({ p: cl, t: clt, tf: a.mins });
}

function dropKind(S: LitState, k: string) {
  for (let i = S.pools.length - 1; i >= 0; i--) if (S.pools[i].kind === k) S.pools.splice(i, 1);
}

/** The newest swing before `t` */
function lastPiv(arr: Piv[], t: number): Piv | null {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i].t < t) return arr[i];
  return null;
}

function setRun(S: LitState, s: Setup) {
  const q = lastPiv(s.dir === 1 ? S.sHi : S.sLo, s.extT);
  if (!q) return;
  const newer = na(s.runT) || q.t > s.runT;
  const side = s.dir === 1 ? q.p > s.ext : q.p < s.ext;
  if (newer && side) {
    s.run = q.p;
    s.runT = q.t;
  }
}

/** The last opposite candle at the extreme, of the three up to it */
function findPoi(a: Agg, s: Setup): [number, number, number] {
  let top = NaN;
  let bot = NaN;
  let pt = NaN;
  const n = a.at.length;
  const busy = a.live && a.t <= s.extT;
  if (a.ok && n > 0 && !busy) {
    let idx = -1;
    const lo = Math.max(0, n - 60);
    for (let i = n - 1; i >= lo; i--) {
      if (idx === -1 && a.at[i] <= s.extT) idx = i;
    }
    if (idx >= 0) {
      const j0 = Math.max(0, idx - 2);
      for (let j = idx; j >= j0; j--) {
        const opp = s.dir === 1 ? a.ac[j] < a.ao[j] : a.ac[j] > a.ao[j];
        if (na(pt) && opp) {
          top = s.dir === 1 ? a.ah[j] : Math.max(a.ah[j], s.ext);
          bot = s.dir === 1 ? Math.min(a.al[j], s.ext) : a.al[j];
          pt = a.at[j];
        }
      }
    }
  }
  return [top, bot, pt];
}

function tryPoi(a: Agg, s: Setup, R: Rules): boolean {
  if (!na(s.poiT)) return false;
  const [zt, zb, zi] = findPoi(a, s);
  if (na(zi) || !(zt > zb && zt - zb >= R.minBlock)) return false;
  s.poiTop = zt;
  s.poiBot = zb;
  s.poiT = zi;
  s.poiTf = a.mins;
  return true;
}

function noteSetup(S: LitState, s: Setup, R: Rules) {
  const d = s.dir;
  const mid = (s.poiTop + s.poiBot) / 2;
  if (R.msnr) {
    for (const q of S.msnr) {
      const inside = q.p <= s.poiTop && q.p >= s.poiBot;
      const deeper = (q.p - mid) * d < 0;
      const better = na(s.closeLvl) || (q.p - s.closeLvl) * d > 0;
      if (inside && deeper && better) {
        s.closeLvl = q.p;
        s.closeTf = q.tf;
      }
    }
  }
  for (let i = S.prots.length - 1; i >= 0; i--) {
    const q = S.prots[i];
    if (q.dir === d && q.state !== 2 && q.t < s.lvlT && (q.p - s.ext) * d < 0) {
      s.oteLo = q.p;
      s.oteHi = q.far;
      break;
    }
  }
}

function confirmSetup(S: LitState, s: Setup, b: Bar, R: Rules, arcLift: number): string {
  s.state = 1;
  s.confT = b.time;
  if ((s.peak - s.far) * s.dir >= 0) s.rangeEndT = b.time;
  const scan = R.poiTf === "smallest";
  if (scan || R.poiTf === "1") tryPoi(S.a1, s, R);
  if (scan || R.poiTf === "3") tryPoi(S.a3, s, R);
  if (scan || R.poiTf === "5") tryPoi(S.a5, s, R);
  if (scan || R.poiTf === "15") tryPoi(S.a15, s, R);
  if (na(s.poiT)) {
    s.why = "NO BLOCK";
    s.state = 4;
    s.endT = b.time;
  } else noteSetup(S, s, R);
  S.X.broken += 1;
  let sameExtreme = false;
  for (const q of S.prots) if (q.dir === s.dir && q.t === s.extT && q.p === s.ext) sameExtreme = true;
  if (!sameExtreme) {
    const protection: 0 | 1 = (s.peak - s.far) * s.dir > 0 ? 1 : 0;
    S.prots.push({ dir: s.dir, p: s.ext, t: s.extT, opp: s.far, far: s.peak, state: protection, endT: NaN, lift: arcLift });
    if (S.prots.length > 24) S.prots.shift();
  }
  return s.why;
}

// ---- One closed bar of the Pine's `if chartOk and barstate.isconfirmed` block ----

function stepBar(S: LitState, bars: readonly Bar[], i: number, R: Rules, chartSec: number, tick: number, P: PriorPeriods) {
  const b = bars[i];
  const time = b.time;
  const timeClose = time + chartSec;
  const { high, low, close } = b;

  // ta.atr(14) and arcLift
  const tr = S.atrN === 0 ? high - low : Math.max(high - low, Math.abs(high - S.prevClose), Math.abs(low - S.prevClose));
  S.atrN += 1;
  if (S.atrN <= ATR_LEN) {
    S.atrSum += tr;
    if (S.atrN === ATR_LEN) S.atr = S.atrSum / ATR_LEN;
  } else S.atr = (S.atr * (ATR_LEN - 1) + tr) / ATR_LEN;
  S.prevClose = close;
  const arcLift = Math.max((na(S.atr) ? 0 : S.atr) * 0.33, tick * 4);

  // The previous day's and week's, and whether they are new on this bar
  const day = tradeDay(time);
  const pdP = before(P.days, day);
  const pwP = before(P.weeks, weekOf(day));
  const pdt = pdP ? pdP.time : NaN;
  const pwt = pwP ? pwP.time : NaN;
  const freshD = !na(pdt) && (na(S.pdt) || pdt !== S.pdt);
  const freshW = !na(pwt) && (na(S.pwt) || pwt !== S.pwt);
  S.pdt = pdt;
  S.pwt = pwt;

  if (S.a1.ok) feed(S.a1, b, timeClose);
  const c3 = S.a3.ok && feed(S.a3, b, timeClose);
  const c5 = S.a5.ok && feed(S.a5, b, timeClose);
  const c15 = S.a15.ok && feed(S.a15, b, timeClose);
  const c30 = S.a30.ok && feed(S.a30, b, timeClose);
  const c60 = S.a60.ok && feed(S.a60, b, timeClose);
  const aS = R.structTf === 3 ? S.a3 : R.structTf === 5 ? S.a5 : S.a15;
  const aL = R.liqTf === 15 ? S.a15 : R.liqTf === 30 ? S.a30 : S.a60;
  const sClosed = R.structTf === 3 ? c3 : R.structTf === 5 ? c5 : c15;
  const lClosed = R.liqTf === 15 ? c15 : R.liqTf === 30 ? c30 : c60;

  if (c5) addZones(S, S.a5);
  if (c15) addZones(S, S.a15);
  if (c30) addZones(S, S.a30);
  if (c60) addZones(S, S.a60);
  for (let z = S.zones.length - 1; z >= 0; z--) {
    const Z = S.zones[z];
    const gone = Z.dir === 1 ? close < Z.bot : close > Z.top;
    if (gone || time - Z.t > R.zoneHrs * HR) S.zones.splice(z, 1);
  }
  while (S.zones.length > 80) S.zones.shift();

  if (R.msnr) {
    if (c15) addCloseLevels(S, S.a15);
    if (c60) addCloseLevels(S, S.a60);
    while (S.msnr.length > 80) S.msnr.shift();
  }

  if (sClosed) {
    const [sph, spt] = pivotOf(aS, R.structSw, 1);
    const [spl, slt] = pivotOf(aS, R.structSw, -1);
    if (!na(sph)) S.sHi.push({ p: sph, t: spt, tf: 0 });
    if (!na(spl)) S.sLo.push({ p: spl, t: slt, tf: 0 });
    while (S.sHi.length > 40) S.sHi.shift();
    while (S.sLo.length > 40) S.sLo.shift();
  }

  if (lClosed) {
    const liqClose = aL.ac[aL.ac.length - 1];
    if (!na(S.X.lastLH) && liqClose > S.X.lastLH) {
      S.X.bias = 1;
      S.X.lastLH = NaN;
    }
    if (!na(S.X.lastLL) && liqClose < S.X.lastLL) {
      S.X.bias = -1;
      S.X.lastLL = NaN;
    }
    addPools(S, aL, R);
  }

  if (R.pd && freshD && pdP) {
    dropKind(S, "PD");
    S.pools.push({ dir: 1, p: pdP.high, t: time, t0: pdt, kind: "PD", zone: false, far: low, farT: time, takenT: NaN });
    S.pools.push({ dir: -1, p: pdP.low, t: time, t0: pdt, kind: "PD", zone: false, far: high, farT: time, takenT: NaN });
  }
  if (R.pw && freshW && pwP) {
    dropKind(S, "PW");
    S.pools.push({ dir: 1, p: pwP.high, t: time, t0: pwt, kind: "PW", zone: false, far: low, farT: time, takenT: NaN });
    S.pools.push({ dir: -1, p: pwP.low, t: time, t0: pwt, kind: "PW", zone: false, far: high, farT: time, takenT: NaN });
  }

  for (const q of S.prots) {
    if (q.state === 2) continue;
    const broke = q.dir === 1 ? low < q.p : high > q.p;
    if (broke) {
      q.state = 2;
      q.endT = time;
    } else {
      q.far = q.dir === 1 ? Math.max(q.far, high) : Math.min(q.far, low);
      const taken = q.dir === 1 ? high > q.opp : low < q.opp;
      if (q.state === 0 && !na(q.opp) && taken) q.state = 1;
    }
  }

  for (const s of S.setups) {
    if (s.state === 0 && i > s.armBar) {
      const newExt = s.dir === 1 ? low < s.ext : high > s.ext;
      if (newExt) {
        s.ext = s.dir === 1 ? low : high;
        s.extT = time;
        s.peak = s.dir === 1 ? high : low;
      } else s.peak = s.dir === 1 ? Math.max(s.peak, high) : Math.min(s.peak, low);
      if (newExt || sClosed) setRun(S, s);
      let brk = false;
      const closedBars = aS.ac.length;
      if (sClosed && !newExt && !na(s.run) && closedBars >= 2) {
        const structureClose = aS.ac[closedBars - 1];
        const priorClose = aS.ac[closedBars - 2];
        const adjacent = aS.at[closedBars - 1] - aS.at[closedBars - 2] === aS.secs;
        brk = adjacent && (structureClose - s.run) * s.dir > 0 && (priorClose - s.run) * s.dir <= 0;
      }
      if (timeClose - s.armT > R.wait * MIN) {
        s.state = 3;
        s.why = "NO BREAK";
        s.endT = time;
      } else if (brk) {
        const note = confirmSetup(S, s, b, R, arcLift);
        if (note !== "") S.X.blocked = `${note} ${clock(time)}`;
      }
    } else if (s.state === 1 && time > s.confT) {
      const mid = (s.poiTop + s.poiBot) / 2;
      const broke = s.dir === 1 ? low < s.poiBot : high > s.poiTop;
      const tap = s.dir === 1 ? low <= mid : high >= mid;
      if (na(s.rangeEndT) && (s.dir === 1 ? high >= s.far : low <= s.far)) s.rangeEndT = time;
      const done = time - s.confT >= R.pend * HR ? "EXPIRED" : broke ? "TAKEN OUT" : tap ? "TAPPED 50%" : "";
      if (done !== "") {
        s.state = 4;
        s.why = done;
        s.endT = time;
        s.tapped = done === "TAPPED 50%";
      }
    }
    s.live = s.state <= 1;
  }

  let liveCount = 0;
  for (const s of S.setups) if (s.live) liveCount += 1;
  for (const p of S.pools) {
    if (!na(p.takenT)) continue;
    const d = -p.dir as 1 | -1;
    const taken = d === 1 ? low < p.p : high > p.p;
    if (taken) {
      p.takenT = time;
      const touched = d === 1 ? high >= p.p : low <= p.p;
      if (touched) S.X.raw += 1;
      if (!touched) S.X.blocked = "GAP THROUGH";
      else if (time - p.t0 < R.age * MIN) S.X.blocked = "YOUNG LEVEL";
      else if (R.needZone && p.kind === "INT" && !p.zone) S.X.blocked = "NO ZONE";
      else if (liveCount >= R.maxSetups) {
        S.X.capped += 1;
        S.X.blocked = "SWEEP CAP";
      } else {
        const s: Setup = {
          dir: d,
          state: 0,
          lvl: p.p,
          lvlT: p.t,
          kind: p.kind,
          armT: time,
          armBar: i,
          ext: d === 1 ? low : high,
          extT: time,
          peak: d === 1 ? high : low,
          run: NaN,
          runT: NaN,
          far: p.far,
          farT: p.farT,
          rangeEndT: NaN,
          confT: NaN,
          endT: NaN,
          why: "",
          poiTop: NaN,
          poiBot: NaN,
          poiT: NaN,
          poiTf: 0,
          closeLvl: NaN,
          closeTf: 0,
          oteLo: NaN,
          oteHi: NaN,
          tapped: false,
          live: true,
        };
        setRun(S, s);
        S.setups.push(s);
        S.X.armed += 1;
        liveCount += 1;
      }
    } else {
      const farther = d === 1 ? high : low;
      if ((farther - p.far) * d > 0) {
        p.far = farther;
        p.farT = time;
      }
    }
  }

  let oldest = 0;
  while (S.setups.length > 80 && oldest < S.setups.length) {
    if (S.setups[oldest].live) oldest += 1;
    else S.setups.splice(oldest, 1);
  }
  for (let j = S.pools.length - 1; j >= 0; j--) {
    const p = S.pools[j];
    if (!na(p.takenT) && time - p.takenT > 24 * HR) S.pools.splice(j, 1);
  }
  while (S.pools.length > 60) {
    let discard = 0;
    for (let j = 0; j < S.pools.length; j++) {
      const k = S.pools[j].kind;
      if (k !== "PD" && k !== "PW") {
        discard = j;
        break;
      }
    }
    S.pools.splice(discard, 1);
  }
}

/**
 * Runs the Pine's bar loop over `bars` from `start` (closed bars; the last is left out while `forming`). Kept between
 * runs by `runIncremental` under `key`, so a price update steps only the new bars
 */
export function litRun(bars: Bar[], start: number, timeframe: Timeframe, symbol: SymbolInfo, params: Params, forming = false, key?: string): LitState {
  const R = rulesOf(params);
  const chartSec = timeframeSeconds(timeframe);
  const P = periodsFor(bars, start, symbol.symbol, timeframe);
  const engine = {
    create: () => emptyState(chartSec),
    clone: cloneState,
    step: (S: LitState, i: number, live: boolean) => {
      if (live && forming) return;
      stepBar(S, bars, i, R, chartSec, symbol.tickSize, P);
    },
  };
  if (key) return runIncremental(key, bars, start, engine);
  const S = engine.create();
  for (let i = start; i < bars.length; i++) engine.step(S, i, i === bars.length - 1);
  return S;
}

// ---- Drawing (the Pine's `if barstate.islast and showDraw`) ----

const tfName = (m: number) => (m === 60 ? "1H" : `${m}m`);
const sideName = (d: number) => (d === 1 ? "low" : "high");

type Slot = "left" | "right" | "up" | "down";

interface ChartTag {
  anchor: number;
  level: number;
  caption: string;
  ink: string;
  details: string;
  slot: Slot;
}

const TEXT_PX: Record<string, number> = { tiny: 9, small: 10, normal: 12, large: 15, huge: 19 };
const DASH: (number[] | undefined)[] = [undefined, [6, 4], [2, 3]];
const LOOK_HOURS: Record<string, number> = { day: 24, week: 168, month: 744 };
/** The Pine's max_lines_count, max_labels_count and max_boxes_count: the oldest made go first */
const MAX_LINES = 400;
const MAX_LABELS = 400;
const MAX_BOXES = 50;

/** Time to a bar position: that far into the bar it falls in, past the last bar that many bars on */
function timeToX(bars: readonly Bar[], chartSec: number) {
  const n = bars.length;
  return (t: number): number => {
    if (t >= bars[n - 1].time) return n - 1 + (t - bars[n - 1].time) / chartSec;
    if (t <= bars[0].time) return (t - bars[0].time) / chartSec;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo + Math.min(1, (t - bars[lo].time) / chartSec);
  };
}

function nearest(S: LitState, side: number, k: number, close: number): Pool[] {
  const cand: { p: Pool; d: number }[] = [];
  for (const p of S.pools) if (p.dir === side && na(p.takenT)) cand.push({ p, d: Math.abs(p.p - close) });
  cand.sort((a, b) => a.d - b.d);
  return cand.slice(0, k).map((c) => c.p);
}

const poolName = (p: Pool) => p.kind + (p.dir === 1 ? " H" : " L") + (p.zone ? " ◦" : "");

function stageText(S: LitState, d: number, R: Rules, symbol: SymbolInfo): string {
  let out = "-";
  const price = (p: number) => formatPrice(p, symbol);
  for (const s of S.setups) {
    if (s.dir !== d || !s.live) continue;
    if (s.state === 0)
      out = `IDM ${s.kind} ${price(s.lvl)} · ${na(s.run) ? "no swing to break yet" : `${tfName(R.structTf)} close ${d === 1 ? "above " : "below "}${price(s.run)}`}`;
    else out = `RBOS · POI ${tfName(s.poiTf)} 50% ${price((s.poiTop + s.poiBot) / 2)}`;
  }
  return out;
}

const inputs: InputSpec[] = [
  { key: "structTf", label: "Break of structure timeframe (min)", type: "select", group: "Structure", options: ["3", "5", "15"].map((v) => ({ value: v, label: v })), hint: "The break that ends the manipulation is read on candles of this size. 3 is the lowest allowed, 5 is stricter. Your chart has to be this timeframe or lower." },
  { key: "structSw", label: "Structure swing (bars)", type: "number", min: 1, max: 6, step: 1, group: "Structure", hint: "Bars on each side of a swing on the break of structure timeframe." },
  { key: "wait", label: "Wait for the break (min)", type: "number", min: 5, max: 1440, step: 1, group: "Structure", hint: "How long a sweep waits for structure to break back. Measured from the first sweep." },
  { key: "maxSetups", label: "Max active annotations", type: "number", min: 1, max: 20, step: 1, group: "Structure", hint: "Each swept level can start its own annotation. Waiting breaks and open boxes share this cap. The panel counts skipped sweeps." },
  { key: "liqTf", label: "Liquidity timeframe (min)", type: "select", group: "Liquidity", options: ["15", "30", "60"].map((v) => ({ value: v, label: v })), hint: "Swing highs and lows on this timeframe are the levels a sweep has to take." },
  { key: "liqSw", label: "Liquidity swing (bars)", type: "number", min: 1, max: 10, step: 1, group: "Liquidity", hint: "Bars on each side of a swing on the liquidity timeframe. Higher keeps only the prominent highs and lows." },
  { key: "extBars", label: "External lookback (bars)", type: "number", min: 5, max: 140, step: 1, group: "Liquidity", hint: "A swing with nothing beyond it this many liquidity bars to the left is tagged EXT. Every other swing is INT." },
  { key: "age", label: "Level age (min)", type: "number", min: 0, max: 2880, step: 1, group: "Liquidity", hint: "A level has to be at least this old when it is swept, measured from the level origin." },
  { key: "needZone", label: "Require a zone for internal liquidity", type: "boolean", group: "Liquidity", hint: "An internal swing must sit in a tracked order block or gap. Turn off to include unqualified swings." },
  { key: "zoneHrs", label: "Zone life (hours)", type: "number", min: 1, max: 240, step: 1, group: "Liquidity" },
  { key: "pd", label: "Prev day high / low", type: "boolean", group: "Liquidity" },
  { key: "pw", label: "Prev week high / low", type: "boolean", group: "Liquidity", hint: "Added as external levels." },
  {
    key: "poiTf",
    label: "Order block timeframe",
    type: "select",
    group: "Order block",
    options: [
      { value: "smallest", label: "Smallest first" },
      { value: "1", label: "1m" },
      { value: "3", label: "3m" },
      { value: "5", label: "5m" },
      { value: "15", label: "15m" },
    ],
    hint: "Smallest first checks 1m, 3m, 5m then 15m and takes the first block it finds. Timeframes that do not fit your chart are skipped.",
  },
  { key: "minBlock", label: "Min block size (points)", type: "number", min: 0, step: 0.5, group: "Order block", hint: "A block thinner than this is skipped for the next timeframe." },
  { key: "pend", label: "Block life (hours)", type: "number", min: 1, max: 120, step: 1, group: "Order block", hint: "An order block stays open until its 50% is tapped, price runs through it, or this long has passed." },
  { key: "msnr", label: "Close levels (15m and 1H)", type: "boolean", group: "Order block", hint: "Swing highs and lows of the closing price line. One that sits in the far half of a block is drawn inside it." },
  {
    key: "mode",
    label: "Detail level",
    type: "select",
    group: "Chart",
    options: [
      { value: "minimal", label: "Minimal" },
      { value: "full", label: "Full" },
    ],
    hint: "Minimal: nearest levels, live sweeps and the last order blocks. Full: also sweeps that never broke structure, broken protected levels, twice the levels per side and the OTE lines.",
  },
  { key: "tfLimit", label: "Hide above timeframe", type: "select", group: "Chart", options: ["1", "3", "5", "15", "30", "60"].map((v) => ({ value: v, label: tfName(Number(v)) })), hint: "Drawings are hidden on charts above this." },
  {
    key: "look",
    label: "How far back",
    type: "select",
    group: "Chart",
    options: [
      { value: "day", label: "1 Day" },
      { value: "week", label: "1 Week" },
      { value: "month", label: "1 Month" },
      { value: "max", label: "Max" },
    ],
  },
  { key: "keep", label: "Past sweeps shown", type: "number", min: 1, max: 18, step: 1, group: "Chart", hint: "Only limits what is drawn, not what is tracked. Live sweeps always draw." },
  { key: "ctx", label: "Liquidity levels", type: "boolean", group: "Chart" },
  { key: "poolShow", label: "Levels per side", type: "number", min: 1, max: 8, step: 1, group: "Chart", hint: "Untaken highs and lows nearest to price. The rest stay tracked and can still be swept." },
  { key: "prot", label: "Protected levels", type: "boolean", group: "Chart", hint: "The high or low of a sweep once structure has broken back. The last two per side are drawn. WEAK means the opposite side of its range has been taken." },
  { key: "pending", label: "Pending sweeps", type: "boolean", group: "Chart", hint: "Sweeps still waiting for structure to break back, drawn dashed." },
  { key: "zones", label: "Order block box", type: "boolean", group: "Chart" },
  { key: "range", label: "Range extreme", type: "boolean", group: "Chart", hint: "The far side of the range price built between the level and its sweep, drawn while the block is open." },
  { key: "sketch", label: "Accumulation span sketch", type: "boolean", group: "Chart", hint: "Marks the pre-sweep span with A? because accumulation can trend or range." },
  { key: "labels", label: "Chart labels", type: "boolean", group: "Chart" },
  { key: "prices", label: "Prices", type: "boolean", group: "Chart", hint: "Labels off leaves lines and boxes only." },
  { key: "merge", label: "Merge labels within (ticks)", type: "number", min: 0, max: 400, step: 1, group: "Chart", hint: "Joins nearby labels with the same placement. 0 joins only at the same price." },
  { key: "ink", label: "Lines", type: "color", allowAuto: true, group: "Style" },
  { key: "bullFill", label: "Bullish POI", type: "color", group: "Style" },
  { key: "bullTransp", label: "Bullish POI transparency (%)", type: "number", min: 0, max: 100, step: 1, group: "Style" },
  { key: "bearFill", label: "Bearish POI", type: "color", group: "Style" },
  { key: "bearTransp", label: "Bearish POI transparency (%)", type: "number", min: 0, max: 100, step: 1, group: "Style" },
  { key: "border", label: "Border", type: "color", group: "Style" },
  { key: "borderTransp", label: "Border transparency (%)", type: "number", min: 0, max: 100, step: 1, group: "Style" },
  { key: "textSize", label: "Text size", type: "select", group: "Style", options: ["Tiny", "Small", "Normal", "Large", "Huge"].map((s) => ({ value: s.toLowerCase(), label: s })) },
  { key: "ctxStyle", label: "Level line style", type: "select", group: "Style", options: ["Dotted", "Dashed", "Solid"].map((s) => ({ value: s.toLowerCase(), label: s })) },
  { key: "panel", label: "Show panel", type: "boolean", group: "Panel" },
  {
    key: "panelPos",
    label: "Panel position",
    type: "select",
    group: "Panel",
    options: [
      { value: "top-right", label: "Top Right" },
      { value: "bottom-right", label: "Bottom Right" },
      { value: "top-left", label: "Top Left" },
      { value: "bottom-left", label: "Bottom Left" },
    ],
  },
  { key: "compact", label: "Compact panel", type: "boolean", group: "Panel" },
];

const defaults: Params = {
  structTf: "3",
  structSw: 2,
  wait: 120,
  maxSetups: 8,
  liqTf: "30",
  liqSw: 3,
  extBars: 48,
  age: 0,
  needZone: true,
  zoneHrs: 72,
  pd: true,
  pw: true,
  poiTf: "smallest",
  minBlock: 0,
  pend: 24,
  msnr: true,
  mode: "minimal",
  tfLimit: "15",
  look: "week",
  keep: 4,
  ctx: true,
  poolShow: 3,
  prot: true,
  pending: true,
  zones: true,
  range: true,
  sketch: true,
  labels: true,
  prices: false,
  merge: 40,
  ink: AUTO_COLOR,
  bullFill: "#426EA1",
  bullTransp: 79,
  bearFill: "#A74453",
  bearTransp: 79,
  border: GREY,
  borderTransp: 100,
  textSize: "small",
  ctxStyle: "dotted",
  panel: true,
  panelPos: "top-right",
  compact: false,
};

/** The settings the bar loop reads, for the incremental cache's key */
const ENGINE_KEYS = ["structTf", "structSw", "wait", "maxSetups", "liqTf", "liqSw", "extBars", "age", "needZone", "zoneHrs", "pd", "pw", "poiTf", "minBlock", "pend", "msnr"];

const transp = (color: string, t: unknown) => fadeColor(color, (100 - clampInt(t, 0, 0, 100)) / 100);

export const litFrameworkIndicator: IndicatorDefinition = {
  id: LIT_ID,
  name: "LIT Framework",
  description:
    "arleay's LIT Framework: liquidity swept (15m-1H swing highs and lows, external or internal, and the previous day and week), the 3m structure broken back, then the order block at the extreme with its 50%, the close level inside it, the range's far side and the protected high or low it leaves, with a panel. Ported from its MPL-2.0 Pine (free script by @arleaynt). For a 1m or 3m chart.",
  inputs,
  defaults,
  summary: (params) => `${params.structTf ?? 3}m · ${tfName(Number(params.liqTf ?? 30))}`,

  compute(ctx, params) {
    const { bars, palette, symbol } = ctx;
    if (bars.length < 2) return {};
    const R = rulesOf(params);
    const chartSec = timeframeSeconds(ctx.timeframe);
    const chartOk = chartFits(ctx.timeframe, params);
    const showDraw = chartOk && chartSec <= clampInt(params.tfLimit, 15, 1, 1440) * 60;
    const last = bars.length - 1;
    const price = (p: number) => formatPrice(p, symbol);
    const tables: TableOutput[] = [];

    let S: LitState | null = null;
    if (chartOk) {
      const start = recentStart(bars);
      const now = ctx.now ?? Date.now() / 1000;
      const forming = isForming(bars[last].time, ctx.timeframe, now);
      const key = `lit:${symbol.symbol}:${ctx.timeframe}:${bars[start].time}:${ENGINE_KEYS.map((k) => String(params[k])).join(",")}`;
      S = litRun(bars, start, ctx.timeframe, symbol, params, forming, key);
    }

    const drawings: Drawing[] = [];
    let rightPadding = 0;
    if (S && showDraw) {
      const xOf = timeToX(bars, chartSec);
      const ink = resolveColor(params.ink, palette);
      const bullFill = transp(String(params.bullFill ?? "#426EA1"), params.bullTransp ?? 79);
      const bearFill = transp(String(params.bearFill ?? "#A74453"), params.bearTransp ?? 79);
      const borderColor = transp(String(params.border ?? GREY), params.borderTransp ?? 100);
      const txt = TEXT_PX[String(params.textSize)] ?? 10;
      const ctxSt = params.ctxStyle === "solid" ? 0 : params.ctxStyle === "dashed" ? 1 : 2;
      const labelsOn = params.labels !== false;
      const prices = params.prices === true;
      const merge = clampInt(params.merge, 40, 0, 400);
      const full = params.mode === "full";
      const keepN = clampInt(params.keep, 4, 1, 18);
      const poolShow = clampInt(params.poolShow, 3, 1, 8);
      const withPrice = (p: number) => (prices ? ` ${price(p)}` : "");

      const lines: LineDrawing[] = [];
      const boxes: BoxDrawing[] = [];
      const chartTags: ChartTag[] = [];
      const nowT = bars[last].time + chartSec;
      const time = bars[last].time;
      const lookH = LOOK_HOURS[String(params.look)];
      const cut = lookH === undefined ? 0 : time - lookH * HR;

      const seg = (x1: number, x2: number, y: number, c: string, st: number, w: number) => {
        lines.push({ kind: "line", x1: xOf(x1), y1: y, x2: xOf(x2), y2: y, color: c, width: w, dash: DASH[st] });
      };
      const arc = (x: number, y: number, dir: number, lift: number, c: string, right: number) => {
        const half = Math.max(1, chartSec / 2);
        for (let k = -2; k <= 1; k++) {
          const x1 = x + k * half;
          const x2 = x + (k + 1) * half;
          if (x2 > right) continue;
          const y1 = y - dir * lift * (1 - 0.15 * k * k);
          const y2 = y - dir * lift * (1 - 0.15 * (k + 1) * (k + 1));
          lines.push({ kind: "line", x1: xOf(x1), y1, x2: xOf(x2), y2, color: c, width: 1 });
        }
      };
      const tag = (x: number, y: number, t: string, c: string, tip: string, slot: Slot = "left") => {
        if (!labelsOn || t === "") return;
        const existing = chartTags.find((item) => slot === item.slot && Math.abs(x - item.anchor) <= 8 * chartSec && Math.abs(y - item.level) <= merge * symbol.tickSize);
        const detail = `${t} @ ${price(y)}\n${tip}`;
        if (!existing) chartTags.push({ anchor: x, level: y, caption: t, ink: c, details: detail, slot });
        else {
          if (!` · ${existing.caption} · `.includes(` · ${t} · `)) existing.caption += ` · ${t}`;
          if (!existing.details.includes(detail)) existing.details += `\n\n${detail}`;
        }
      };
      const tagMid = (xa: number, xb: number, y: number, t: string, c: string, tip: string, under: boolean) =>
        tag(Math.trunc((xa + xb) / 2), y, t, c, tip, under ? "up" : "down");

      if (params.ctx !== false) {
        const k = full ? poolShow * 2 : poolShow;
        for (const side of [1, -1]) {
          for (const p of nearest(S, side, k, bars[last].close)) {
            seg(Math.max(p.t, cut), nowT, p.p, ink, ctxSt, 1);
            const what = p.kind === "EXT" ? "external " : p.kind === "INT" ? "internal " : p.kind === "PD" ? "previous day " : "previous week ";
            tag(nowT, p.p, poolName(p) + withPrice(p.p), ink, `${what}${p.dir === 1 ? "high" : "low"} at ${price(p.p)} · untaken${p.zone ? " · formed inside an order block or gap" : ""}`);
          }
        }
      }

      if (params.prot !== false) {
        let nL = 0;
        let nH = 0;
        for (let i = S.prots.length - 1; i >= 0; i--) {
          const q = S.prots[i];
          const room = q.dir === 1 ? nL < 2 : nH < 2;
          const vis = q.t >= cut && (q.state !== 2 || full);
          if (!room || !vis) continue;
          if (q.dir === 1) nL += 1;
          else nH += 1;
          const sd = q.dir === 1 ? " L" : " H";
          if (q.state === 0) {
            arc(q.t, q.p, q.dir, q.lift, ink, nowT);
            tag(q.t, q.p - q.dir * q.lift * 1.55, `PROT${sd}${withPrice(q.p)}`, ink, `protected after the break back · weak after ${price(q.opp)} is taken${CR}`);
          } else if (q.state === 1) {
            seg(q.t, nowT, q.p, GREY, 2, 1);
            tag(nowT, q.p, `WEAK${sd}${withPrice(q.p)}`, GREY, `the other side of its range was taken, so this ${q.dir === 1 ? "low" : "high"} can be swept again`);
          } else {
            seg(q.t, q.endT, q.p, GREY, 2, 1);
            tag(q.endT, q.p, `× PROT${sd}`, GREY, `taken out at ${clock(q.endT)}`);
          }
        }
      }

      let shownDone = 0;
      for (let i = S.setups.length - 1; i >= 0; i--) {
        const s = S.setups[i];
        let want = s.armT >= cut && s.live && (s.state === 1 || params.pending !== false);
        if (!s.live) {
          const past = s.state === 4 || full;
          if (past && s.armT >= cut && shownDone < keepN) {
            want = true;
            shownDone += 1;
          }
        }
        if (!want) continue;
        const dead = s.state === 3;
        const c = dead ? GREY : ink;
        const xEnd = s.state === 0 ? nowT : s.state === 3 ? s.endT : s.confT;
        const lv = s.kind + (s.dir === 1 ? " L" : " H");
        if (params.sketch !== false && s.farT < s.armT && (s.far - s.lvl) * s.dir > 0) {
          seg(s.farT, s.armT, s.far, fadeColor(c, 0.55), 2, 1);
          tagMid(s.farT, s.armT, s.far, "A?", c, `pre-sweep swing span · context only${CR}`, s.dir !== 1);
        }
        seg(s.lvlT, s.armT, s.lvl, c, 0, 1);
        const idm = s.state === 0 ? "?" : s.state === 3 ? " ×" : s.kind === "INT" || s.kind === "EXT" ? "/FBOS" : "";
        const sweptNote = s.state === 0 ? " · waiting for the break back" : s.state === 3 ? " · no break in time" : " · break back confirmed";
        tagMid(s.lvlT, s.armT, s.lvl, `M · IDM${idm}${full ? ` ${lv}` : ""}${withPrice(s.lvl)}`, c, `liquidity swept at ${clock(s.armT)}${sweptNote}${CR}`, s.dir === 1);
        if (!na(s.run)) {
          seg(s.runT, xEnd, s.run, c, s.state === 0 ? 1 : 0, 1);
          const cap = s.state === 0 ? "RBOS?" : s.state === 3 ? "RBOS ×" : "D · RBOS";
          const tip = `${s.state === 0 ? "needs a " : ""}${tfName(R.structTf)} close ${s.dir === 1 ? "above " : "below "}${price(s.run)}`;
          tagMid(s.runT, xEnd, s.run, `${cap}${full ? ` ${tfName(R.structTf)}` : ""}${withPrice(s.run)}`, c, tip, s.dir !== 1);
        }
        if (na(s.poiT) && s.state === 4) tag(s.confT, s.ext, `× ${s.why}`, GREY, `structure broke back but no order block was found at the ${sideName(s.dir)}`);
        if (na(s.poiT)) continue;
        const pEnd = s.state === 1 ? nowT : s.endT;
        const mid = (s.poiTop + s.poiBot) / 2;
        const tip = `order block ${tfName(s.poiTf)} · ${price(s.poiBot)} to ${price(s.poiTop)} · 50% at ${price(mid)} · swept ${lv} ${price(s.lvl)} · ${
          s.state === 1 ? `open until ${clock(s.confT + R.pend * HR)}` : `${s.why} ${clock(s.endT)}`
        } · ${CR}`;
        if (params.zones !== false) {
          const fill = s.state === 1 ? (s.dir === 1 ? bullFill : bearFill) : fadeColor(GREY, 0.08);
          boxes.push({ kind: "box", x1: xOf(s.poiT), x2: xOf(pEnd), top: s.poiTop, bottom: s.poiBot, fill, border: borderColor, borderWidth: 1 });
          seg(s.poiT, pEnd, mid, GREY, 1, 1);
          const poiCaption = `POI ${tfName(s.poiTf)} ${s.state === 1 ? "50%" : s.tapped ? "50% tapped" : `× ${s.why}`}`;
          tag(pEnd, mid, poiCaption + withPrice(mid), c, tip, s.state === 1 ? "left" : "right");
        }
        if (params.zones !== false && !na(s.closeLvl)) {
          seg(s.poiT, pEnd, s.closeLvl, c, 2, 1);
          if (s.state === 1)
            tag(nowT, s.closeLvl, `MSNR ${tfName(s.closeTf)}${withPrice(s.closeLvl)}`, c, `close level from the ${tfName(s.closeTf)} line, inside the far half of the block`);
        }
        if (params.range !== false && !na(s.far)) {
          const rangeEnd = na(s.rangeEndT) ? pEnd : Math.min(s.rangeEndT, pEnd);
          if (rangeEnd > s.confT) {
            seg(s.confT, rangeEnd, s.far, ink, 2, 1);
            tag(rangeEnd, s.far, `RANGE${s.dir === 1 ? " H" : " L"}${withPrice(s.far)}`, ink, "far side of the pre-sweep span");
          }
        }
        if (full && !na(s.oteLo) && !na(s.oteHi)) {
          for (const r of [0.62, 0.705, 0.79]) {
            const y = s.oteHi + (s.oteLo - s.oteHi) * r;
            const fibEnd = Math.min(pEnd, s.confT + 20 * chartSec);
            seg(s.confT, fibEnd, y, GREY, 2, 1);
            tag(fibEnd, y, String(r), GREY, `ote level from the last protected ${sideName(s.dir)}`);
          }
        }
      }

      // flushTags, then the Pine's caps on lines, labels and boxes (the oldest made go first)
      const labels: LabelDrawing[] = chartTags.map((item) => {
        const label: LabelDrawing = { kind: "label", x: xOf(item.anchor), y: item.level, text: item.caption, color: item.ink, size: txt, bold: false, hint: item.details.split("\n").filter(Boolean) };
        if (item.slot === "left") Object.assign(label, { align: "left", baseline: "middle", dx: 4 });
        else if (item.slot === "right") Object.assign(label, { align: "right", baseline: "middle", dx: -4 });
        else Object.assign(label, { align: "center", baseline: item.slot === "up" ? "top" : "bottom" });
        return label;
      });
      drawings.push(...boxes.slice(-MAX_BOXES), ...lines.slice(-MAX_LINES), ...labels.slice(-MAX_LABELS));
      if (chartTags.some((t) => t.slot === "left" && t.anchor >= nowT)) rightPadding = 10;
    }

    if (params.panel !== false) {
      const muted = fadeColor(palette.text, 0.55);
      const cellBg = fadeColor(GREY, 0.1);
      const rows: TableCell[][] = [];
      const row = (k: string, v: string) => rows.push([{ text: k, color: muted }, { text: v, color: palette.text, background: cellBg }]);
      row("LIT AMD", showDraw ? "Concepts" : "Use a standard 1m chart");
      if (showDraw && S) {
        const htf = S.X.bias === 1 ? " up" : S.X.bias === -1 ? " down" : " unset";
        row("Structure", `${tfName(R.liqTf)}${htf} · ${tfName(R.structTf)} RBOS`);
        row("Low side", stageText(S, 1, R, symbol));
        row("High side", stageText(S, -1, R, symbol));
        row("Raw → RBOS", `${S.X.raw} → ${S.X.armed} → ${S.X.broken}`);
        if (params.compact !== true) row("Skipped", `${S.X.capped} cap · ${S.X.blocked === "" ? "-" : S.X.blocked}`);
        else row("Cap", String(S.X.capped));
      }
      row("Credit", `free · ${HANDLE}`);
      const pos = String(params.panelPos ?? "top-right");
      const position = (["top-right", "bottom-right", "top-left", "bottom-left"].includes(pos) ? pos : "top-right") as TableOutput["position"];
      tables.push({ position, rows, size: 9, background: "none" });
    }

    const out: ReturnType<IndicatorDefinition["compute"]> = { drawings, tables };
    if (rightPadding) out.rightPadding = rightPadding;
    return out;
  },
};
