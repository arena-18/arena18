// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (ICT Setup Builder, "ISB | @arleay", free)

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { barOpenUtc, bucketStart, etMinuteOfDay, tradeDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { isForming } from "./ifvg";
import { runIncremental } from "./incremental";
import { recentStart } from "./recent";
import { fadeColor, type CandleColor, type Drawing, type IndicatorDefinition, type IndicatorEvent, type InputSpec, type LabelDrawing, type Params, type TableCell, type TableOutput } from "./types";

// ICT Setup Builder (14 Nov 2026, from arleay's .pine, "ict-setup-builder.pine", as a 1:1 copy). Six
// entry models (IFVG, breaker block and unicorn, CISD, suspension block, MSS + FVG, FVG rejection), filters (HTF bias from
// the 15m to the daily, session or ICT macros, a liquidity sweep, an HTF gap, premium / discount), liquidity pools (the
// previous day and week, Asia and London, HTF swings, equal highs and lows, LRLR trendlines) and a trade plan for each
// setup, its target the first untaken pool past the entry. Ported rule for rule from the Pine, block by block in its
// order, on closed bars as its barstate.isconfirmed, with these differences, all this app's:
//   - the 15m, 1H, 4H, daily and weekly candles its request.security calls read (with lookahead and [1], so the last
//     closed one) are built from the chart's bars, every bar the chart holds, on New York sessions (days from 18:00, 4H
//     from 18:00); TradingView reads its own, so they differ only where the chart's bars do not reach back far enough;
//   - the setups, zones and pools are worked out on the newest `RECENT_BARS` (about 11 days of 1m), as the IFVG and LRLR
//     are, as TradingView's Pine runs on the bars it has loaded; the ATR, the swings' pivots and the HTF state are warmed
//     on every bar before that, and bar_index is the chart's own;
//   - ta.pivothigh's tie rule is not in the Pine: taken as LRLR's port takes it (an equal high to the left rules a bar
//     out, an equal one to the right does not), from memory of TradingView's;
//   - Pine also deletes the oldest drawings past 500 of a kind (max_lines_count); this app keeps them all, which with the
//     defaults never comes to that many;
//   - its alerts and alertconditions are called out on the chart as the app's alerts are (Boom°'s), the credit line left
//     off the callout and its invisible watermark left out of the text; the "🔓 Unlock" switch only greys the advanced
//     settings out in TradingView, where their values apply either way, so it is left out and they are listed plainly;
//   - its dashboard folds, as every table here can, and a time the macros use is the bar's open in New York time.

export const ISB_ID = "ict-setup-builder";

const HANDLE = "@arleaynt";
const CR = `free script by ${HANDLE} · if you paid for this, you were scammed :(`;
const ZCAP = 40;
const XCAP = 60;
const ATR_LEN = 14;
const NEVER = -1e9;

/** Model names, the Pine's f_mn */
const MODEL = ["IFVG", "BRKR", "CISD", "SB", "MSS", "FVG"];
const TEXT_SIZE: Record<string, number> = { Tiny: 9, Small: 10, Normal: 12 };

// ── State ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Sw {
  p: number;
  b: number;
  used: boolean;
}

interface Gp {
  d: number;
  top: number;
  bot: number;
  /** A chart gap: bar indexes. An HTF gap: times */
  b0: number;
  bm: number;
  inv: boolean;
}

export interface Zn {
  mdl: number;
  d: number;
  top: number;
  bot: number;
  b0: number;
  b1: number;
  swing: number;
  setup: boolean;
  mit: boolean;
  /** Drawn: the box's right edge and the label's bar */
  right: number;
  lbX: number;
}

export interface Lq {
  p: number;
  d: number;
  /** 0 day / week, 1 session, 2 HTF swing, 3 equal highs / lows, 4 trendline */
  kind: number;
  nm: string;
  x0: number;
  born: number;
  cnt: number;
  taken: boolean;
  takenB: number;
  held: boolean;
  brk: boolean;
  lastTouch: number;
  /** The line's right end, its transparency (Pine's 0-100), style and width; the label's bar and its text transparency */
  x2: number;
  lnT: number;
  lnStyle: "solid" | "dashed" | "dotted";
  lnW: number;
  lbX: number;
  lbT: number;
  tl: { x1: number; y1: number; x2: number; y2: number } | null;
  dots: { x: number; y: number }[];
}

/** 0 limit resting, 1 in, 2 target, 3 stopped, 4 missed, 5 replaced, 6 expired */
export interface Pl {
  d: number;
  mdl: number;
  en: number;
  sl: number;
  tp: number;
  tpNm: string;
  n: number;
  micro: number;
  rUsd: number;
  st: number;
  b0: number;
  fillB: number;
  endB: number;
  res: number;
  hid: boolean;
}

interface Hs {
  gaps: Gp[];
  lastT: number;
  shP: number;
  shT: number;
  slP: number;
  slT: number;
  bias: number;
}

interface Ss {
  hi: number;
  lo: number;
  hiB: number;
  loB: number;
  inS: boolean;
}

interface Candle {
  /** The bucket it was built in, and its real open (unix seconds) */
  k: number;
  t: number;
  h: number;
  l: number;
  c: number;
}

interface Feed {
  closed: Candle[];
  cur: Candle | null;
}

export interface IsbState {
  /** The last bar stepped as closed */
  processed: number;
  n: number;
  trSum: number;
  atr: number;
  atrPrev: number;
  prevClose: number;
  feeds: Feed[];
  hs: Hs[];
  pdh: number;
  pwh: number;
  lastSwT: number;
  lastHtfB: number;
  lastHtfS: number;
  s1H: Sw[];
  s1L: Sw[];
  s2H: Sw[];
  s2L: Sw[];
  swpB: number[];
  swpS: number[];
  ss: Ss[];
  lqs: Lq[];
  zns: Zn[];
  xs: { x: number; y: number; d: number; why: string }[];
  pls: Pl[];
  warnB: number;
  warnBs: number;
  nSetup: number;
  nSkip: number;
  usedH: number;
  usedL: number;
  gps: Gp[];
  cd: { bOrg: number; bExt: number; bOrgB: number; sOrg: number; sExt: number; sOrgB: number; lastCd: number; lastCdLv: number; lastCdLive: boolean };
  sbs: Zn[];
  ms: { sh5: number; sh5b: number; sl5: number; sl5b: number; mState: number; mDir: number; mBar: number; mStart: number; mOk: boolean; mWhy: string; mOut: boolean };
  /** The macros shaded, and their names (16 kept, as the Pine) */
  macSpans: { x1: number; x2: number }[];
  macL: { x: number; y: number; nm: string }[];
  /** FVG rejection candles, by time */
  paint: number[];
  /** Alerts, newest last */
  alerts: { id: string; dir: 1 | -1; text: string; at: number }[];
}

const emptyFeed = (): Feed => ({ closed: [], cur: null });
const emptyHs = (): Hs => ({ gaps: [], lastT: 0, shP: NaN, shT: NaN, slP: NaN, slT: NaN, bias: 0 });
const emptySs = (): Ss => ({ hi: NaN, lo: NaN, hiB: NaN, loB: NaN, inS: false });

function emptyState(): IsbState {
  return {
    processed: -1,
    n: 0,
    trSum: 0,
    atr: NaN,
    atrPrev: NaN,
    prevClose: NaN,
    feeds: [emptyFeed(), emptyFeed(), emptyFeed(), emptyFeed(), emptyFeed()],
    hs: [emptyHs(), emptyHs(), emptyHs(), emptyHs()],
    pdh: NaN,
    pwh: NaN,
    lastSwT: 0,
    lastHtfB: NEVER,
    lastHtfS: NEVER,
    s1H: [],
    s1L: [],
    s2H: [],
    s2L: [],
    swpB: [],
    swpS: [],
    ss: [emptySs(), emptySs()],
    lqs: [],
    zns: [],
    xs: [],
    pls: [],
    warnB: NEVER,
    warnBs: NEVER,
    nSetup: 0,
    nSkip: 0,
    usedH: -1,
    usedL: -1,
    gps: [],
    cd: { bOrg: NaN, bExt: NaN, bOrgB: NaN, sOrg: NaN, sExt: NaN, sOrgB: NaN, lastCd: 0, lastCdLv: NaN, lastCdLive: false },
    sbs: [],
    ms: { sh5: NaN, sh5b: NaN, sl5: NaN, sl5b: NaN, mState: 0, mDir: 0, mBar: NaN, mStart: NaN, mOk: false, mWhy: "", mOut: false },
    macSpans: [],
    macL: [],
    paint: [],
    alerts: [],
  };
}

function cloneState(S: IsbState): IsbState {
  return {
    ...S,
    feeds: S.feeds.map((f) => ({ closed: f.closed.map((c) => ({ ...c })), cur: f.cur && { ...f.cur } })),
    hs: S.hs.map((h) => ({ ...h, gaps: h.gaps.map((g) => ({ ...g })) })),
    s1H: S.s1H.map((s) => ({ ...s })),
    s1L: S.s1L.map((s) => ({ ...s })),
    s2H: S.s2H.map((s) => ({ ...s })),
    s2L: S.s2L.map((s) => ({ ...s })),
    swpB: S.swpB.slice(),
    swpS: S.swpS.slice(),
    ss: S.ss.map((s) => ({ ...s })),
    lqs: S.lqs.map((q) => ({ ...q, tl: q.tl && { ...q.tl }, dots: q.dots.map((d) => ({ ...d })) })),
    zns: S.zns.map((z) => ({ ...z })),
    xs: S.xs.map((x) => ({ ...x })),
    pls: S.pls.map((p) => ({ ...p })),
    gps: S.gps.map((g) => ({ ...g })),
    cd: { ...S.cd },
    sbs: S.sbs.map((z) => ({ ...z })),
    ms: { ...S.ms },
    macSpans: S.macSpans.map((m) => ({ ...m })),
    macL: S.macL.map((m) => ({ ...m })),
    paint: S.paint.slice(),
    alerts: S.alerts.map((a) => ({ ...a })),
  };
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const int = (v: unknown, fallback: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, fallback))));
const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

interface Rules {
  mIfvg: string;
  mBrk: string;
  mCisd: string;
  mSb: string;
  mMss: string;
  mRej: string;
  /** Zones kept a model and side: [model][0 bull, 1 bear] */
  keep: number[][];
  allZones: boolean;
  fBias: string;
  fSess: string;
  fCust: [number, number] | null;
  mShade: boolean;
  fSweep: boolean;
  fHtfFvg: boolean;
  fHtfTf: string;
  fPd: boolean;
  lDay: boolean;
  lWeek: boolean;
  lSess: boolean;
  lSw: boolean;
  lSwTf: string;
  lEq: boolean;
  lTl: boolean;
  aPlans: boolean;
  aEntry: string;
  aStop: string;
  aTicks: number;
  aTp: string;
  aRR: number;
  aMaxR: number;
  aRisk: number;
  aShown: number;
  aSkip: boolean;
  aHideMit: boolean;
  aUpd: boolean;
}

/** "0930-1100" as New York minutes */
function parseRange(v: string): [number, number] | null {
  const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
}

function rulesOf(params: Params): Rules {
  const k = (key: string) => Math.min(int(params[key], 1, 0, 40), ZCAP);
  return {
    mIfvg: str(params.mIfvg, "Singular"),
    mBrk: str(params.mBrk, "On"),
    mCisd: str(params.mCisd, "Off"),
    mSb: str(params.mSb, "A+ only"),
    mMss: str(params.mMss, "Displaced"),
    mRej: str(params.mRej, "On"),
    keep: [
      [k("kIfB"), k("kIfS")],
      [k("kBrB"), k("kBrS")],
      [k("kCdB"), k("kCdS")],
      [k("kSbB"), k("kSbS")],
      [k("kMsB"), k("kMsS")],
      [k("kRjB"), k("kRjS")],
    ],
    allZones: params.allZones === true,
    fBias: str(params.fBias, "Off"),
    fSess: str(params.fSess, "Off"),
    fCust: parseRange(str(params.fCust, "0930-1100")),
    mShade: params.mShade !== false,
    fSweep: params.fSweep === true,
    fHtfFvg: params.fHtfFvg === true,
    fHtfTf: str(params.fHtfTf, "1H"),
    fPd: params.fPd === true,
    lDay: params.lDay !== false,
    lWeek: params.lWeek !== false,
    lSess: params.lSess !== false,
    lSw: params.lSw !== false,
    lSwTf: str(params.lSwTf, "15m"),
    lEq: params.lEq !== false,
    lTl: params.lTl !== false,
    aPlans: params.aPlans === true,
    aEntry: str(params.aEntry, "Market"),
    aStop: str(params.aStop, "Swing"),
    aTicks: int(params.aTicks, 2, 0, 50),
    aTp: str(params.aTp, "Liquidity"),
    aRR: Math.max(0.5, num(params.aRR, 2)),
    aMaxR: Math.max(1, num(params.aMaxR, 5)),
    aRisk: Math.max(1, num(params.aRisk, 500)),
    aShown: int(params.aShown, 5, 0, 30),
    aSkip: params.aSkip !== false,
    aHideMit: params.aHideMit === true,
    aUpd: params.aUpd === true,
  };
}

/** The Pine's f_tf: an option's timeframe, as the feeds are held (15m, 1H, 4H, Daily) */
const FEED_TF: Timeframe[] = ["15m", "1h", "4h", "1D", "1W"];
const feedOf = (opt: string) => (opt === "15m" ? 0 : opt === "1H" ? 1 : opt === "4H" ? 2 : 3);
const FEED_SEC = [900, 3600, 14400, 86400];

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pine's ta.pivothigh / ta.pivotlow over `n` either side, confirmed at `last`, on any series (NaN when none) */
function pivot(get: (j: number) => number, last: number, n: number, high: boolean): number {
  const p = last - n;
  if (p - n < 0) return NaN;
  const v = get(p);
  for (let j = p - n; j < p; j++) if (high ? get(j) >= v : get(j) <= v) return NaN;
  for (let j = p + 1; j <= last; j++) if (high ? get(j) > v : get(j) < v) return NaN;
  return v;
}

function inRange(m: number, r: [number, number]): boolean {
  return r[0] < r[1] ? m >= r[0] && m < r[1] : m >= r[0] || m < r[1];
}

const MACROS: [string, [number, number]][] = [
  ["London Open", [2 * 60 + 33, 3 * 60]],
  ["London Close", [4 * 60 + 3, 4 * 60 + 30]],
  ["NY AM 1", [8 * 60 + 50, 9 * 60 + 10]],
  ["NY AM 2", [9 * 60 + 50, 10 * 60 + 10]],
  ["NY AM 3", [10 * 60 + 50, 11 * 60 + 10]],
  ["NY Lunch", [11 * 60 + 50, 12 * 60 + 10]],
  ["NY PM", [13 * 60 + 10, 13 * 60 + 40]],
  ["Macro Close", [15 * 60 + 15, 15 * 60 + 45]],
];
const SESSIONS: Record<string, [number, number]> = {
  Asia: [20 * 60, 2 * 60],
  London: [3 * 60, 9 * 60],
  "NY AM": [9 * 60 + 30, 12 * 60],
  "NY PM": [13 * 60, 16 * 60],
};

/** The macro a minute is in (-1 none) */
function macroAt(m: number): number {
  for (let k = 0; k < MACROS.length; k++) if (inRange(m, MACROS[k][1])) return k;
  return -1;
}

/** Pine's str.tostring(x, "#.#") */
const hash1 = (x: number) => String(Math.round(x * 10) / 10);

/** What a run reads besides the state */
interface Run {
  bars: readonly Bar[];
  R: Rules;
  start: number;
  cs: number;
  tk: number;
  pv: number;
  root: string;
  symbol: SymbolInfo;
  /** Per bar: the bar, in the session, the HTF bias filter's read, the macro */
  i: number;
  inSes: boolean;
  inMac: boolean;
  biasF: number;
  pdMid: number;
}

function hiBetween(bars: readonly Bar[], a: number, b: number): number {
  if (a > b) return NaN;
  let r = -Infinity;
  for (let j = Math.max(a, 0); j <= b; j++) if (bars[j].high > r) r = bars[j].high;
  return r === -Infinity ? NaN : r;
}

function loBetween(bars: readonly Bar[], a: number, b: number): number {
  if (a > b) return NaN;
  let r = Infinity;
  for (let j = Math.max(a, 0); j <= b; j++) if (bars[j].low < r) r = bars[j].low;
  return r === Infinity ? NaN : r;
}

/** The first bar at or after `time` */
function indexAt(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, bars.length - 1);
}

const px = (C: Run, p: number) => formatPrice(p, C.symbol);

// ── HTF ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

function feedStep(F: Feed, b: Bar, tf: Timeframe) {
  const k = bucketStart(b.time, tf);
  if (F.cur && F.cur.k !== k) {
    F.closed.push(F.cur);
    if (F.closed.length > 8) F.closed.shift();
    F.cur = null;
  }
  if (!F.cur) F.cur = { k, t: tf === "1D" || tf === "1W" ? barOpenUtc(k, "1D") : k, h: b.high, l: b.low, c: b.close };
  else {
    if (b.high > F.cur.h) F.cur.h = b.high;
    if (b.low < F.cur.l) F.cur.l = b.low;
    F.cur.c = b.close;
  }
}

/** The Pine's f_hsUpd, on the last closed candle of a feed (once a candle) */
function hsUpd(s: Hs, cl: Candle[]) {
  const n = cl.length;
  if (!n) return;
  const tick = cl[n - 1].t;
  if (tick === s.lastT) return;
  s.lastT = tick;
  const c1 = cl[n - 1];
  const h3 = n >= 3 ? cl[n - 3].h : NaN;
  const l3 = n >= 3 ? cl[n - 3].l : NaN;
  const tg = n >= 2 ? cl[n - 2].t : NaN;
  const ph = pivot((j) => cl[j].h, n - 1, 3, true);
  const pl = pivot((j) => cl[j].l, n - 1, 3, false);
  const tp = n >= 4 ? cl[n - 4].t : NaN;
  for (let i = s.gaps.length - 1; i >= 0; i--) {
    const g = s.gaps[i];
    if ((g.d === 1 && c1.c < g.bot) || (g.d === -1 && c1.c > g.top)) s.gaps.splice(i, 1);
  }
  if (!Number.isNaN(ph)) {
    s.shP = ph;
    s.shT = tp;
  }
  if (!Number.isNaN(pl)) {
    s.slP = pl;
    s.slT = tp;
  }
  if (c1.l > h3) s.gaps.push({ d: 1, top: c1.l, bot: h3, b0: tg, bm: tg, inv: false });
  if (c1.h < l3) s.gaps.push({ d: -1, top: l3, bot: c1.h, b0: tg, bm: tg, inv: false });
  while (s.gaps.length > 30) s.gaps.shift();
  let dir = 0;
  let aT = NaN;
  if (!Number.isNaN(s.shT) && (Number.isNaN(s.slT) || s.shT > s.slT)) {
    dir = -1;
    aT = s.shT;
  } else if (!Number.isNaN(s.slT)) {
    dir = 1;
    aT = s.slT;
  }
  let b = 0;
  if (dir !== 0) for (const g of s.gaps) if (g.d === dir && g.b0 > aT) b = dir;
  s.bias = b;
}

function biasOf(S: IsbState, fBias: string): number {
  const b = (k: number) => S.hs[k].bias;
  switch (fBias) {
    case "15m":
      return b(0);
    case "1H":
      return b(1);
    case "4H":
      return b(2);
    case "Daily":
      return b(3);
    case "15m + 4H":
      return b(0) === b(2) ? b(0) : 0;
    case "1H + Daily":
      return b(1) === b(3) ? b(1) : 0;
    default:
      return 0;
  }
}

// ── Filters and liquidity ────────────────────────────────────────────────────────────────────────────────────────────

function sweepIdx(S: IsbState, C: Run, d: number): number {
  const a = d === 1 ? S.swpB : S.swpS;
  for (let i = a.length - 1; i >= 0; i--) if (C.i - a[i] <= 10 && a[i] >= 0) return i;
  return -1;
}

function filt(S: IsbState, C: Run, d: number, mid: number, chkSweep: boolean, chkHtf: boolean, chkPd: boolean): string {
  const { R } = C;
  const fHtfSec = FEED_SEC[feedOf(R.fHtfTf)];
  if (R.fBias !== "Off" && C.biasF !== d) return C.biasF === 0 ? "htf bias neutral" : "htf bias against";
  if (chkSweep && R.fSweep && sweepIdx(S, C, d) < 0) return "no liquidity sweep";
  if (chkHtf && R.fHtfFvg && fHtfSec > C.cs && C.i - (d === 1 ? S.lastHtfB : S.lastHtfS) > 5) return "not from an htf gap";
  if (chkPd && R.fPd && (d === 1 ? mid >= C.pdMid : mid <= C.pdMid)) return d === 1 ? "zone in premium" : "zone in discount";
  return "";
}

function lqAdd(S: IsbState, C: Run, p: number, d: number, kind: number, nm: string, x0: number, born: number): Lq | null {
  if (Number.isNaN(p)) return null;
  for (const q of S.lqs) if (!q.taken && q.d === d && q.kind === kind && Math.abs(q.p - p) <= C.tk) return null;
  const pool = kind >= 3;
  const q: Lq = {
    p,
    d,
    kind,
    nm,
    x0,
    born,
    cnt: 1,
    taken: false,
    takenB: NaN,
    held: false,
    brk: false,
    lastTouch: NaN,
    x2: pool ? C.i : C.i + 20,
    lnT: pool ? 10 : 25,
    lnStyle: kind === 1 ? "dashed" : kind === 2 ? "dotted" : "solid",
    lnW: pool ? 2 : 1,
    lbX: pool ? x0 : C.i + 20,
    lbT: 0,
    tl: null,
    dots: [],
  };
  S.lqs.push(q);
  let nT = 0;
  for (const x of S.lqs) if (x.taken) nT += 1;
  if (S.lqs.length > 90 || nT > 30) {
    for (let j = 0; j < S.lqs.length; j++) {
      const o = S.lqs[j];
      if ((o.taken || S.lqs.length > 90) && !o.held) {
        S.lqs.splice(j, 1);
        break;
      }
    }
  }
  return q;
}

function replace(S: IsbState, kind: number, d: number, nm: string) {
  for (let j = S.lqs.length - 1; j >= 0; j--) {
    const o = S.lqs[j];
    if (o.kind === kind && o.d === d && o.nm === nm && !o.taken && !o.held) S.lqs.splice(j, 1);
  }
}

function eqPools(S: IsbState, C: Run, d: number) {
  const { bars } = C;
  const a = d === 1 ? S.s2H : S.s2L;
  const n = a.length;
  if (n < 2) return;
  const r = a[n - 1];
  for (let k = n - 2; k >= 0; k--) {
    const l = a[k];
    if (r.b - l.b > 200) break;
    const near = Math.abs(r.p - l.p) <= 0.15 * S.atr;
    const apart = r.b - l.b >= 5;
    const ext = d === 1 ? l.p >= r.p : l.p <= r.p;
    if (!(near && apart && ext)) continue;
    const between = d === 1 ? hiBetween(bars, l.b + 1, r.b - 1) : loBetween(bars, l.b + 1, r.b - 1);
    const untaken = d === 1 ? between <= l.p : between >= l.p;
    const pull = d === 1 ? loBetween(bars, l.b + 1, r.b - 1) : hiBetween(bars, l.b + 1, r.b - 1);
    const pulled = d === 1 ? l.p - pull >= S.atr : pull - l.p >= S.atr;
    const origin = d === 1 ? loBetween(bars, l.b - 30, l.b) : hiBetween(bars, l.b - 30, l.b);
    const moved = Math.abs(l.p - origin) >= 2.5 * S.atr || Math.abs(l.p - pull) >= 2.5 * S.atr;
    if (untaken && pulled && moved) {
      let ex: Lq | null = null;
      for (const q of S.lqs) if (q.kind === 3 && q.d === d && !q.taken && Math.abs(q.p - l.p) <= C.tk) ex = q;
      if (ex) {
        ex.cnt += 1;
        ex.dots.push({ x: r.b, y: r.p });
      } else {
        const q = lqAdd(S, C, l.p, d, 3, d === 1 ? "EQH" : "EQL", l.b, l.b);
        if (q) {
          q.cnt = 2;
          q.dots.push({ x: l.b, y: l.p }, { x: r.b, y: r.p });
        }
      }
      break;
    }
  }
}

function trendline(S: IsbState, C: Run, d: number) {
  const { bars, i } = C;
  const a = d === 1 ? S.s2H : S.s2L;
  const n = a.length;
  if (n < 3) return;
  const ch: Sw[] = [a[n - 1]];
  for (let k = n - 2; k >= 0; k--) {
    const prv = a[k];
    const nxt = ch[ch.length - 1];
    const step = d === 1 ? prv.p > nxt.p : prv.p < nxt.p;
    if (nxt.b - prv.b <= 20 && step) ch.push(prv);
    else break;
  }
  const k = ch.length;
  if (k < 3) return;
  const st = ch[k - 1];
  const en = ch[0];
  const slope = (en.p - st.p) / Math.max(en.b - st.b, 1);
  const shallow = Math.abs(slope) <= 0.25 * S.atr;
  let lineOk = true;
  for (const s of ch) if (Math.abs(s.p - (st.p + slope * (s.b - st.b))) > 0.15 * S.atr) lineOk = false;
  const clean = d === 1 ? hiBetween(bars, st.b + 1, i) <= st.p : loBetween(bars, st.b + 1, i) >= st.p;
  if (!(shallow && lineOk && clean)) return;
  let ex: Lq | null = null;
  for (const q of S.lqs) if (q.kind === 4 && q.d === d && !q.taken && Math.abs(q.p - st.p) <= C.tk) ex = q;
  if (ex) {
    ex.cnt = k;
    ex.lastTouch = en.p;
    ex.dots.push({ x: en.b, y: en.p });
  } else {
    const q = lqAdd(S, C, st.p, d, 4, "LRLR", st.b, st.b);
    if (q) {
      q.cnt = k;
      for (const s of ch) q.dots.push({ x: s.b, y: s.p });
      q.lastTouch = en.p;
      q.tl = { x1: st.b, y1: st.p, x2: en.b, y2: en.p };
    }
  }
}

function sessionPool(S: IsbState, C: Run, s: Ss, rng: [number, number], nm: string) {
  const b = C.bars[C.i];
  const inNow = inRange(etMinuteOfDay(b.time), rng);
  if (inNow && !s.inS) {
    s.hi = b.high;
    s.lo = b.low;
    s.hiB = C.i;
    s.loB = C.i;
  } else if (inNow) {
    if (b.high > s.hi) {
      s.hi = b.high;
      s.hiB = C.i;
    }
    if (b.low < s.lo) {
      s.lo = b.low;
      s.loB = C.i;
    }
  }
  if (s.inS && !inNow) {
    replace(S, 1, 1, `${nm} H`);
    replace(S, 1, -1, `${nm} L`);
    lqAdd(S, C, s.hi, 1, 1, `${nm} H`, s.hiB, C.i);
    lqAdd(S, C, s.lo, -1, 1, `${nm} L`, s.loB, C.i);
  }
  s.inS = inNow;
}

/** The Pine's f_chartT: the newest chart bar inside the HTF candle opening at `t0` that made `p` */
function chartBar(C: Run, p: number, t0: number, ms: number, hi: boolean): number {
  const { bars, i } = C;
  for (let k = 0; k <= 400; k++) {
    const j = i - k;
    if (j < 0) break;
    const tt = bars[j].time;
    if (tt < t0) break;
    if (tt < t0 + ms && (hi ? bars[j].high === p : bars[j].low === p)) return j;
  }
  return indexAt(bars, t0);
}

function target(S: IsbState, C: Run, d: number, en: number): Lq | null {
  const { R } = C;
  let r: Lq | null = null;
  for (const q of S.lqs) {
    const typeOn = q.kind === 0 ? (q.nm === "PDH" || q.nm === "PDL" ? R.lDay : R.lWeek) : q.kind === 1 ? R.lSess : q.kind === 2 ? R.lSw : q.kind === 3 ? R.lEq : R.lTl;
    const fresh = q.kind < 3 || C.i - q.born <= 200;
    if (!q.taken && typeOn && fresh && q.d === d && (d === 1 ? q.p > en : q.p < en)) {
      if (!r || Math.abs(q.p - en) < Math.abs(r.p - en)) r = q;
    }
  }
  return r;
}

// ── Zones, skips and plans ───────────────────────────────────────────────────────────────────────────────────────────

const keepOf = (C: Run, m: number, d: number) => C.R.keep[m][d === 1 ? 0 : 1];

function zPush(S: IsbState, C: Run, z: Zn) {
  const keep = keepOf(C, z.mdl, z.d);
  if (keep <= 0) return;
  // The Pine's f_zDraw: the box to 5 bars past it, the label there
  z.right = z.b1 + 5;
  z.lbX = z.b1 + 5;
  S.zns.push(z);
  let n = 0;
  for (const q of S.zns) if (q.mdl === z.mdl && q.d === z.d) n += 1;
  while (n > keep) {
    const j = S.zns.findIndex((o) => o.mdl === z.mdl && o.d === z.d);
    if (j >= 0) S.zns.splice(j, 1);
    n -= 1;
  }
}

function skip(S: IsbState, C: Run, d: number, why: string) {
  if (!C.R.aSkip) return;
  const b = C.bars[C.i];
  S.xs.push({ x: C.i, y: d === 1 ? b.low : b.high, d, why });
  while (S.xs.length > XCAP) S.xs.shift();
}

function hold(S: IsbState, C: Run, p: Pl, on: boolean) {
  for (const q of S.lqs) {
    if (Math.abs(q.p - p.tp) <= C.tk && q.d === p.d) {
      q.held = on;
      if (on) q.lnT = 60;
    }
  }
}

function plTrim(S: IsbState, C: Run) {
  while (S.pls.length > C.R.aShown + 20) S.pls.shift();
  const n = S.pls.length;
  for (let k = 0; k < n; k++) {
    const p = S.pls[k];
    if (k < n - C.R.aShown && !p.hid) p.hid = true;
  }
}

function alertOf(S: IsbState, C: Run, id: string, dir: number, text: string) {
  S.alerts.push({ id: `${id}:${C.i}`, dir: dir === 1 ? 1 : -1, text, at: C.bars[C.i].time });
  if (S.alerts.length > 50) S.alerts.shift();
}

function msg(C: Run, p: Pl): string {
  return `${p.d === 1 ? "Long" : "Short"} ${MODEL[p.mdl]} ${C.symbol.symbol} entry ${px(C, p.en)}${p.st === 0 ? " limit" : " market"} stop ${px(C, p.sl)} tp ${px(C, p.tp)} ${p.tpNm} size ${p.n}`;
}

/** The Pine's f_setup: the trade plan for a setup's zone, or why it was skipped */
function setup(S: IsbState, C: Run, z: Zn): boolean {
  const { R, tk } = C;
  const close = C.bars[C.i].close;
  let why = "";
  let en = z.d === 1 ? z.top : z.bot;
  const lim = R.aEntry === "Zone edge" && (z.d === 1 ? close > z.top : close < z.bot);
  en = lim ? en : close;
  const sw = z.d === 1 ? z.swing - R.aTicks * tk : z.swing + R.aTicks * tk;
  const ze = z.d === 1 ? z.bot - R.aTicks * tk : z.top + R.aTicks * tk;
  let sl = R.aStop === "Swing" && !Number.isNaN(z.swing) && (z.d === 1 ? sw < en : sw > en) ? sw : ze;
  if (z.d === 1 ? sl >= en : sl <= en) sl = z.d === 1 ? en - R.aTicks * tk - tk : en + R.aTicks * tk + tk;
  const risk = Math.abs(en - sl);
  let tp = NaN;
  let tpNm = "";
  if (R.aTp === "Fixed R:R") {
    tp = z.d === 1 ? en + R.aRR * risk : en - R.aRR * risk;
    tpNm = `${R.aRR}R`;
  } else {
    const q = target(S, C, z.d, en);
    if (!q) why = "no liquidity to target";
    else if (Math.abs(q.p - en) / risk > R.aMaxR) why = `liquidity beyond ${R.aMaxR}R`;
    else {
      tp = q.p;
      tpNm = q.nm;
    }
  }
  if (why) {
    skip(S, C, z.d, why);
    if (why === "no liquidity to target") {
      if (z.d === 1) S.warnB = C.i;
      else S.warnBs = C.i;
    }
    return false;
  }
  for (const o of S.pls) {
    if (o.st === 0 && o.d === z.d) {
      o.st = 5;
      o.endB = C.i;
      hold(S, C, o, false);
    }
  }
  const rUsd = risk * C.pv;
  const n = rUsd > 0 ? Math.floor(R.aRisk / rUsd) : 0;
  const hasMicro = ["NQ", "ES", "YM", "RTY", "GC", "CL"].includes(C.root);
  const mi = n === 0 && hasMicro ? Math.floor(R.aRisk / (rUsd / 10)) : 0;
  const p: Pl = { d: z.d, mdl: z.mdl, en, sl, tp, tpNm, n, micro: mi, rUsd: n > 0 ? n * rUsd : rUsd, st: lim ? 0 : 1, b0: C.i, fillB: lim ? NaN : C.i, endB: NaN, res: NaN, hid: false };
  S.pls.push(p);
  hold(S, C, p, true);
  plTrim(S, C);
  alertOf(S, C, `isb:${C.symbol.symbol}:plan:${p.mdl}:${p.d}`, p.d, msg(C, p));
  return true;
}

/** The Pine's f_cand: a model's zone, a setup when it passes the session and filters */
function cand(S: IsbState, C: Run, mdl: number, d: number, top: number, bot: number, b0: number, swing: number, chkSess: boolean, chkSweep: boolean, chkHtf: boolean, chkPd: boolean, isSetup: boolean): boolean {
  const z: Zn = { mdl, d, top, bot, b0, b1: C.i, swing, setup: false, mit: false, right: C.i + 5, lbX: C.i + 5 };
  let made = false;
  if (isSetup && (!chkSess || C.inSes)) {
    const why = filt(S, C, d, (top + bot) / 2, chkSweep, chkHtf, chkPd);
    if (why) {
      skip(S, C, d, why);
      S.nSkip += 1;
    } else {
      z.setup = true;
      if (C.R.fSweep && chkSweep) {
        const si = sweepIdx(S, C, d);
        if (si >= 0) (d === 1 ? S.swpB : S.swpS)[si] = -1000;
      }
      made = setup(S, C, z);
      S.nSetup += 1;
    }
  }
  if (z.setup || C.R.allZones) zPush(S, C, z);
  return made;
}

/** The Pine's f_lastSw: the newest swing's bar before `beforeB` (-1 none) */
function lastSw(a: Sw[], beforeB: number): number {
  for (let i = a.length - 1; i >= 0; i--) if (a[i].b < beforeB) return a[i].b;
  return -1;
}

function singular(S: IsbState, C: Run, g: Gp): boolean {
  const leg = lastSw(g.d === 1 ? S.s2L : S.s2H, g.b0 + 1);
  let n = 0;
  for (const x of S.gps) if (x.d === g.d && x.b0 >= leg && x.b0 <= C.i) n += 1;
  return n <= 1;
}

function breaker(S: IsbState, C: Run, d: number) {
  const { bars, i, R } = C;
  const hs2 = d === 1 ? S.s2H : S.s2L;
  const ls2 = d === 1 ? S.s2L : S.s2H;
  if (!hs2.length || !ls2.length) return;
  const h = hs2[hs2.length - 1];
  const close = bars[i].close;
  const close1 = bars[i - 1].close;
  const brk = d === 1 ? close > h.p && close1 <= h.p : close < h.p && close1 >= h.p;
  const fresh = d === 1 ? h.b !== S.usedH : h.b !== S.usedL;
  if (!(brk && fresh)) return;
  const l1b = lastSw(ls2, h.b);
  if (l1b < 0) return;
  const l1 = d === 1 ? bars[l1b].low : bars[l1b].high;
  const l2 = d === 1 ? loBetween(bars, h.b + 1, i) : hiBetween(bars, h.b + 1, i);
  let l2b = h.b + 1;
  for (let j = h.b + 1; j <= i; j++) {
    if ((d === 1 ? bars[j].low : bars[j].high) === l2) {
      l2b = j;
      break;
    }
  }
  if (!(d === 1 ? l2 < l1 : l2 > l1)) return;
  const up = (k: number) => k >= 0 && (d === 1 ? bars[k].close > bars[k].open : bars[k].close < bars[k].open);
  let e = h.b;
  for (let j = 0; j <= 3; j++) {
    if (up(h.b - j)) {
      e = h.b - j;
      break;
    }
  }
  let s = e;
  for (let j = 1; j <= 15; j++) {
    if (up(e - j)) s = e - j;
    else break;
  }
  const top = hiBetween(bars, s, e);
  const bot = loBetween(bars, s, e);
  if (!(top - bot >= 5)) return;
  let uni = R.mBrk !== "Unicorn";
  if (!uni) {
    for (const g of S.gps) {
      if (g.d === d && g.b0 > l2b && g.top - g.bot >= 2 && g.bot <= top && g.top >= bot) {
        const closed = d === 1 ? loBetween(bars, g.bm + 2, i) < g.bot : hiBetween(bars, g.bm + 2, i) > g.top;
        if (!closed || g.bm + 2 > i) uni = true;
      }
    }
  }
  if (d === 1) S.usedH = h.b;
  else S.usedL = h.b;
  if (uni) cand(S, C, 1, d, top, bot, s, l2, true, true, true, true, true);
}

// ── One closed bar ───────────────────────────────────────────────────────────────────────────────────────────────────

function stepBar(S: IsbState, C: Run, i: number) {
  const { bars, R } = C;
  const b = bars[i];
  C.i = i;

  // ta.atr(14), warmed on every bar the chart holds
  S.atrPrev = S.atr;
  const range = S.n === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - S.prevClose), Math.abs(b.low - S.prevClose));
  S.n += 1;
  if (S.n <= ATR_LEN) {
    S.trSum += range;
    if (S.n === ATR_LEN) S.atr = S.trSum / ATR_LEN;
  } else S.atr = (S.atr * (ATR_LEN - 1) + range) / ATR_LEN;
  S.prevClose = b.close;

  // The higher timeframes' candles, as request.security with [1] and lookahead reads them: the last closed one
  for (let f = 0; f < FEED_TF.length; f++) feedStep(S.feeds[f], b, FEED_TF[f]);
  const cs = C.cs;
  if (cs < 900) hsUpd(S.hs[0], S.feeds[0].closed);
  if (cs < 3600) hsUpd(S.hs[1], S.feeds[1].closed);
  if (cs < 14400) hsUpd(S.hs[2], S.feeds[2].closed);
  if (cs < 86400) hsUpd(S.hs[3], S.feeds[3].closed);
  const dCl = S.feeds[3].closed;
  const wCl = S.feeds[4].closed;
  const pdh = dCl.length ? dCl[dCl.length - 1].h : NaN;
  const pdl = dCl.length ? dCl[dCl.length - 1].l : NaN;
  const pwh = wCl.length ? wCl[wCl.length - 1].h : NaN;
  const pwl = wCl.length ? wCl[wCl.length - 1].l : NaN;
  const pdhPrev = S.pdh;
  const pwhPrev = S.pwh;
  S.pdh = pdh;
  S.pwh = pwh;
  if (i < C.start) return;

  // Macros and the session
  const minute = etMinuteOfDay(b.time);
  const mac = macroAt(minute);
  const inMac = mac >= 0;
  const inMacPrev = i > 0 && macroAt(etMinuteOfDay(bars[i - 1].time)) >= 0;
  const fs = R.fSess;
  C.inMac = inMac;
  C.inSes =
    fs === "Custom" ? (R.fCust ? inRange(minute, R.fCust) : false) : fs === "ICT macros" ? inMac && cs <= 900 : SESSIONS[fs] ? inRange(minute, SESSIONS[fs]) : true;
  const showMac = fs === "ICT macros" && cs <= 900;
  if (showMac && R.mShade && inMac) {
    const last = S.macSpans[S.macSpans.length - 1];
    if (last && last.x2 === i - 1 && inMacPrev) last.x2 = i;
    else S.macSpans.push({ x1: i, x2: i });
    while (S.macSpans.length > 400) S.macSpans.shift();
    if (!inMacPrev) {
      S.macL.push({ x: i, y: b.high, nm: MACROS[mac][0] });
      while (S.macL.length > 16) S.macL.shift();
    }
  }

  const hk = feedOf(R.fHtfTf);
  for (const g of S.hs[hk].gaps) {
    const live = g.d === 1 ? b.close >= g.bot : b.close <= g.top;
    if (live && b.low <= g.top && b.high >= g.bot) {
      if (g.d === 1) S.lastHtfB = i;
      else S.lastHtfS = i;
    }
  }
  C.biasF = biasOf(S, R.fBias);

  // Swings: 1 and 1 for sweeps, 2 and 2 for structure, 5 and 5 for the MSS
  const hiAt = (j: number) => bars[j].high;
  const loAt = (j: number) => bars[j].low;
  const p1h = pivot(hiAt, i, 1, true);
  const p1l = pivot(loAt, i, 1, false);
  const p2h = pivot(hiAt, i, 2, true);
  const p2l = pivot(loAt, i, 2, false);
  const p5h = pivot(hiAt, i, 5, true);
  const p5l = pivot(loAt, i, 5, false);
  let newP2H = false;
  let newP2L = false;
  if (!Number.isNaN(p1h)) {
    S.s1H.push({ p: p1h, b: i - 1, used: false });
    while (S.s1H.length > 5) S.s1H.shift();
  }
  if (!Number.isNaN(p1l)) {
    S.s1L.push({ p: p1l, b: i - 1, used: false });
    while (S.s1L.length > 5) S.s1L.shift();
  }
  if (!Number.isNaN(p2h)) {
    S.s2H.push({ p: p2h, b: i - 2, used: false });
    newP2H = true;
    while (S.s2H.length > 60) S.s2H.shift();
  }
  if (!Number.isNaN(p2l)) {
    S.s2L.push({ p: p2l, b: i - 2, used: false });
    newP2L = true;
    while (S.s2L.length > 60) S.s2L.shift();
  }
  for (let k = S.s1L.length - 1; k >= 0; k--) {
    const s = S.s1L[k];
    if (s.b >= i) continue;
    if ((b.low < s.p && b.close > s.p) || (s.used && b.close > s.p)) {
      S.swpB.push(i);
      S.s1L.splice(k, 1);
    } else if (s.used) S.s1L.splice(k, 1);
    else if (b.low < s.p) s.used = true;
  }
  for (let k = S.s1H.length - 1; k >= 0; k--) {
    const s = S.s1H[k];
    if (s.b >= i) continue;
    if ((b.high > s.p && b.close < s.p) || (s.used && b.close < s.p)) {
      S.swpS.push(i);
      S.s1H.splice(k, 1);
    } else if (s.used) S.s1H.splice(k, 1);
    else if (b.high > s.p) s.used = true;
  }
  while (S.swpB.length > 10) S.swpB.shift();
  while (S.swpS.length > 10) S.swpS.shift();

  // The middle of the last 60 bars, for premium / discount (ta.highest and ta.lowest are na before 60 bars)
  C.pdMid = R.fPd && i >= 59 ? (hiBetween(bars, i - 59, i) + loBetween(bars, i - 59, i)) / 2 : NaN;

  // Liquidity
  if (cs < 86400) {
    if (R.lSess) {
      sessionPool(S, C, S.ss[0], SESSIONS.Asia, "Asia");
      sessionPool(S, C, S.ss[1], [3 * 60, 9 * 60], "London");
    }
    if (R.lDay && cs < 86400 && !Number.isNaN(pdh) && pdh !== pdhPrev) {
      replace(S, 0, 1, "PDH");
      replace(S, 0, -1, "PDL");
      lqAdd(S, C, pdh, 1, 0, "PDH", i, i);
      lqAdd(S, C, pdl, -1, 0, "PDL", i, i);
    }
    if (R.lWeek && !Number.isNaN(pwh) && pwh !== pwhPrev) {
      replace(S, 0, 1, "PWH");
      replace(S, 0, -1, "PWL");
      lqAdd(S, C, pwh, 1, 0, "PWH", i, i);
      lqAdd(S, C, pwl, -1, 0, "PWL", i, i);
    }
    const sf = feedOf(R.lSwTf);
    const sCl = S.feeds[sf].closed;
    const sn = sCl.length;
    if (R.lSw && FEED_SEC[sf] > cs && sn && sCl[sn - 1].t !== S.lastSwT) {
      S.lastSwT = sCl[sn - 1].t;
      const ms = FEED_SEC[sf];
      const swH = pivot((j) => sCl[j].h, sn - 1, 2, true);
      const swL = pivot((j) => sCl[j].l, sn - 1, 2, false);
      const swP = sn >= 3 ? sCl[sn - 3].t : NaN;
      if (!Number.isNaN(swH)) lqAdd(S, C, swH, 1, 2, `${R.lSwTf} SH`, chartBar(C, swH, swP, ms, true), i);
      if (!Number.isNaN(swL)) lqAdd(S, C, swL, -1, 2, `${R.lSwTf} SL`, chartBar(C, swL, swP, ms, false), i);
      let nh = 0;
      let nl = 0;
      for (let j = S.lqs.length - 1; j >= 0; j--) {
        const o = S.lqs[j];
        if (o.kind === 2 && !o.taken && !o.held) {
          if (o.d === 1) {
            nh += 1;
            if (nh > 3) S.lqs.splice(j, 1);
          } else {
            nl += 1;
            if (nl > 3) S.lqs.splice(j, 1);
          }
        }
      }
    }
    if (R.lEq && newP2H) eqPools(S, C, 1);
    if (R.lEq && newP2L) eqPools(S, C, -1);
    if (R.lTl && newP2H) trendline(S, C, 1);
    if (R.lTl && newP2L) trendline(S, C, -1);
    for (let j = S.lqs.length - 1; j >= 0; j--) {
      const q = S.lqs[j];
      if (q.taken) continue;
      const hit = q.d === 1 ? b.high >= q.p : b.low <= q.p;
      const stale = q.kind >= 3 && i - q.born > 200;
      if (hit) {
        q.taken = true;
        q.takenB = i;
        q.x2 = i;
        if (q.kind >= 3) {
          q.lnStyle = "dashed";
          q.lnW = 1;
          q.lnT = 35;
        } else q.lbX = i;
      } else if (q.kind === 4 && !q.brk && !Number.isNaN(q.lastTouch)) {
        if (q.d === 1 ? b.high > q.lastTouch : b.low < q.lastTouch) q.brk = true;
      } else if (q.kind === 4 && q.brk && (q.d === 1 ? newP2L : newP2H) && !q.held) {
        S.lqs.splice(j, 1);
        continue;
      }
      if (!q.taken && stale && i - q.born === 201) {
        q.lnT = 70;
        q.lbT = 60;
      }
      if (!q.taken && !stale) {
        if (q.kind >= 3) q.x2 = i;
        else {
          q.x2 = i + 20;
          q.lbX = i + 20;
        }
      }
    }
  }

  // The chart's gaps
  const b1 = bars[i - 1];
  const b2 = bars[i - 2];
  const bGap = i >= 2 && b.low > b2.high && b1.close > b2.high;
  const sGap = i >= 2 && b.high < b2.low && b1.close < b2.low;
  if (bGap) S.gps.push({ d: 1, top: b.low, bot: b2.high, b0: i - 2, bm: i - 1, inv: false });
  if (sGap) S.gps.push({ d: -1, top: b2.low, bot: b.high, b0: i - 2, bm: i - 1, inv: false });
  while (S.gps.length > 150) S.gps.shift();
  const fHtfSec = FEED_SEC[hk];

  // IFVG
  if (R.mIfvg !== "Off") {
    for (const g of S.gps) {
      if (!g.inv && i - g.bm <= 5 && i > g.bm + 1) {
        const thru = g.d === 1 ? b.close < g.bot : b.close > g.top;
        if (thru) {
          g.inv = true;
          const nd = -g.d;
          const ok = R.mIfvg === "On" || singular(S, C, g);
          const htfOk = !R.fHtfFvg || fHtfSec <= cs || i - (nd === 1 ? S.lastHtfB : S.lastHtfS) <= 5;
          if (ok && htfOk) {
            const sw = nd === -1 ? hiBetween(bars, g.b0, i) : loBetween(bars, g.b0, i);
            cand(S, C, 0, nd, g.top, g.bot, g.b0, sw, true, true, false, true, true);
          }
        }
      }
    }
  }

  // Breaker block
  if (R.mBrk !== "Off" && i >= 1) {
    breaker(S, C, 1);
    breaker(S, C, -1);
  }

  // CISD
  if (R.mCisd !== "Off" && i >= 1) {
    const cd = S.cd;
    if (!Number.isNaN(cd.bOrg)) cd.bExt = Math.min(cd.bExt, b.low);
    if (!Number.isNaN(cd.sOrg)) cd.sExt = Math.max(cd.sExt, b.high);
    if (cd.lastCdLive && (cd.lastCd === 1 ? b.close < cd.lastCdLv : b.close > cd.lastCdLv)) cd.lastCdLive = false;
    const firedB = !Number.isNaN(cd.bOrg) && b.close > cd.bOrg;
    const firedS = !Number.isNaN(cd.sOrg) && b.close < cd.sOrg;
    if (firedB) {
      const two = cd.lastCd === 1 && cd.lastCdLive && cd.bOrg > cd.lastCdLv;
      cand(S, C, 2, 1, cd.bOrg, cd.bExt, cd.bOrgB, cd.bExt, true, true, true, true, R.mCisd === "On" || two);
      cd.lastCd = 1;
      cd.lastCdLv = cd.bOrg;
      cd.lastCdLive = true;
      cd.bOrg = NaN;
    }
    if (firedS) {
      const two = cd.lastCd === -1 && cd.lastCdLive && cd.sOrg < cd.lastCdLv;
      cand(S, C, 2, -1, cd.sExt, cd.sOrg, cd.sOrgB, cd.sExt, true, true, true, true, R.mCisd === "On" || two);
      cd.lastCd = -1;
      cd.lastCdLv = cd.sOrg;
      cd.lastCdLive = true;
      cd.sOrg = NaN;
    }
    if (b.close < b.open && b1.close > b1.open) {
      cd.bOrg = b.open;
      cd.bExt = b.low;
      cd.bOrgB = i;
    }
    if (b.close > b.open && b1.close < b1.open) {
      cd.sOrg = b.open;
      cd.sExt = b.high;
      cd.sOrgB = i;
    }
  }

  // Suspension block
  if (R.mSb !== "Off" && i >= 2) {
    const t0 = Math.max(b.open, b.close);
    const bo0 = Math.min(b.open, b.close);
    const t1 = Math.max(b1.open, b1.close);
    const bo1 = Math.min(b1.open, b1.close);
    const t2 = Math.max(b2.open, b2.close);
    const bo2 = Math.min(b2.open, b2.close);
    const bu = bo1 > t2 && bo0 > t1;
    const be = t1 < bo2 && t0 < bo1;
    const half = t1 - bo1 >= 0.5 * (b1.high - b1.low);
    const aBu = bu && b.close > b.open && b1.close > b1.open && b2.close > b2.open && half;
    const aBe = be && b.close < b.open && b1.close < b1.open && b2.close < b2.open && half;
    const okBu = R.mSb === "A+ only" ? aBu : bu;
    const okBe = R.mSb === "A+ only" ? aBe : be;
    if (R.mSb === "Inverse") {
      for (let j = S.sbs.length - 1; j >= 0; j--) {
        const z = S.sbs[j];
        if (i - z.b1 > 10) S.sbs.splice(j, 1);
        else if (z.d === 1 ? b.close < z.bot : b.close > z.top) {
          const sw = z.d === 1 ? hiBetween(bars, z.b0, i) : loBetween(bars, z.b0, i);
          cand(S, C, 3, -z.d, z.top, z.bot, z.b0, sw, true, true, true, true, true);
          S.sbs.splice(j, 1);
        }
      }
      const sb = (d: number): Zn => ({ mdl: 3, d, top: t1, bot: bo1, b0: i - 1, b1: i, swing: NaN, setup: false, mit: false, right: i, lbX: i });
      if (bu) S.sbs.push(sb(1));
      if (be) S.sbs.push(sb(-1));
    } else {
      if (okBu) cand(S, C, 3, 1, t1, bo1, i - 1, b2.low, true, true, true, true, true);
      if (okBe) cand(S, C, 3, -1, t1, bo1, i - 1, b2.high, true, true, true, true, true);
    }
  }

  // MSS + FVG
  if (R.mMss !== "Off" && i >= 2) {
    const m = S.ms;
    if (!Number.isNaN(p5h)) {
      m.sh5 = p5h;
      m.sh5b = i - 5;
    }
    if (!Number.isNaN(p5l)) {
      m.sl5 = p5l;
      m.sl5b = i - 5;
    }
    if (m.mDir !== 0) {
      if (i - m.mBar > 10 || (m.mDir === 1 ? b.close < m.mStart : b.close > m.mStart)) m.mDir = 0;
      else {
        const g = m.mDir === 1 ? bGap : sGap;
        const gT = m.mDir === 1 ? b.low : b2.low;
        const gB = m.mDir === 1 ? b2.high : b.high;
        if (g && gT - gB >= 0.15 * S.atr && i > m.mBar) {
          const sw = m.mDir === 1 ? b2.low : b2.high;
          if (m.mOut) cand(S, C, 4, m.mDir, gT, gB, i - 2, sw, false, false, false, true, false);
          else if (m.mWhy !== "") {
            skip(S, C, m.mDir, m.mWhy);
            if (R.allZones) zPush(S, C, { mdl: 4, d: m.mDir, top: gT, bot: gB, b0: i - 2, b1: i, swing: NaN, setup: false, mit: false, right: i + 5, lbX: i + 5 });
          } else cand(S, C, 4, m.mDir, gT, gB, i - 2, sw, false, false, false, true, m.mOk);
          m.mDir = 0;
        }
      }
    }
    const upB = !Number.isNaN(m.sh5) && b.close > m.sh5 && b1.close <= m.sh5;
    const dnB = !Number.isNaN(m.sl5) && b.close < m.sl5 && b1.close >= m.sl5;
    if (upB) {
      if (m.mState === -1) {
        m.mDir = 1;
        m.mBar = i;
        m.mStart = m.sl5;
        m.mOk = R.mMss === "On" || b.close - b.open >= S.atr;
        m.mOut = !C.inSes;
        m.mWhy = m.mOut ? "" : filt(S, C, 1, b.close, true, true, false);
        if (m.mWhy === "" && R.fSweep) {
          const si = sweepIdx(S, C, 1);
          if (si >= 0) S.swpB[si] = -1000;
        }
      }
      m.mState = 1;
      m.sh5 = NaN;
    }
    if (dnB) {
      if (m.mState === 1) {
        m.mDir = -1;
        m.mBar = i;
        m.mStart = m.sh5;
        m.mOk = R.mMss === "On" || b.open - b.close >= S.atr;
        m.mOut = !C.inSes;
        m.mWhy = m.mOut ? "" : filt(S, C, -1, b.close, true, true, false);
        if (m.mWhy === "" && R.fSweep) {
          const si = sweepIdx(S, C, -1);
          if (si >= 0) S.swpS[si] = -1000;
        }
      }
      m.mState = -1;
      m.sl5 = NaN;
    }
  }

  // FVG rejection
  if (R.mRej !== "Off" && i >= 3) {
    const b3 = bars[i - 3];
    const dk = tradeDay(b.time);
    const oneDay = dk === tradeDay(b1.time) && dk === tradeDay(b2.time) && dk === tradeDay(b3.time);
    const gb = b1.low > b3.high && b2.close > b3.high;
    const gs = b1.high < b3.low && b2.close < b3.low;
    // mv15[1]: the 15 bars to the one before (na before 15 bars)
    const mv = i - 1 >= 14 ? hiBetween(bars, i - 15, i - 1) - loBetween(bars, i - 15, i - 1) : NaN;
    const atr1 = S.atrPrev;
    const strong = mv >= 3 * atr1 || Math.abs(b2.close - b2.open) >= 1.5 * atr1;
    let painted = false;
    if (gb && oneDay && b1.low - b3.high >= 0.1 * atr1 && strong) {
      const gT = b1.low;
      const gB = b3.high;
      if (b.low <= gT && b.low >= gB && Math.min(b.open, b.close) > gT) {
        painted = true;
        cand(S, C, 5, 1, gT, gB, i - 3, b.low, true, true, true, true, true);
      }
    }
    if (gs && oneDay && b3.low - b1.high >= 0.1 * atr1 && strong) {
      const gT = b3.low;
      const gB = b1.high;
      if (b.high >= gB && b.high <= gT && Math.max(b.open, b.close) < gB) {
        painted = true;
        cand(S, C, 5, -1, gT, gB, i - 3, b.high, true, true, true, true, true);
      }
    }
    if (painted) {
      S.paint.push(b.time);
      while (S.paint.length > 2000) S.paint.shift();
    }
  }

  // Zones mitigated by a close through; unmitigated ones run on for 50 bars
  for (let j = S.zns.length - 1; j >= 0; j--) {
    const z = S.zns[j];
    if (z.mit) continue;
    if (z.d === 1 ? b.close < z.bot : b.close > z.top) {
      z.mit = true;
      if (R.aHideMit && !z.setup) {
        S.zns.splice(j, 1);
        continue;
      }
      z.right = i;
      z.lbX = i;
    } else if (i - z.b1 <= 50) {
      z.right = i + 1;
      z.lbX = i + 1;
    }
  }

  // Plans: a limit fills, misses or expires; a trade reaches its stop (first) or target
  if (S.pls.length) {
    for (const p of S.pls) {
      if (!((p.st === 0 || p.st === 1) && i > p.b0)) continue;
      if (p.st === 0) {
        const tpFirst = p.d === 1 ? b.high >= p.tp : b.low <= p.tp;
        const fill = p.d === 1 ? b.low <= p.en : b.high >= p.en;
        if (fill) {
          p.st = 1;
          p.fillB = i;
          if (R.aUpd) alertOf(S, C, `isb:${C.symbol.symbol}:fill`, p.d, `${MODEL[p.mdl]} limit filled ${px(C, p.en)}`);
        } else if (tpFirst && i > p.b0) p.st = 4;
        else if (i - p.b0 >= 20) p.st = 6;
      }
      if (p.st === 1) {
        const slHit = p.d === 1 ? b.low <= p.sl : b.high >= p.sl;
        const tpHit = i > p.fillB && (p.d === 1 ? b.high >= p.tp : b.low <= p.tp);
        if (slHit) {
          p.st = 3;
          p.res = -1;
        } else if (tpHit) {
          p.st = 2;
          p.res = Math.abs(p.tp - p.en) / Math.abs(p.en - p.sl);
        }
      }
      if (p.st >= 2) {
        p.endB = i;
        hold(S, C, p, false);
        if (R.aUpd) {
          const o = p.st === 2 ? "target hit" : p.st === 3 ? "stopped" : p.st === 4 ? "missed" : "expired";
          alertOf(S, C, `isb:${C.symbol.symbol}:upd`, p.d, `${MODEL[p.mdl]} ${o}`);
        }
      }
    }
    plTrim(S, C);
  }
  S.processed = i;
}

/** Runs the Pine's bar loop: every bar the chart holds for the HTF state, the setups from `start` (closed bars only) */
export function isbRun(bars: Bar[], start: number, timeframe: Timeframe, symbol: SymbolInfo, params: Params, forming = false, key?: string): IsbState {
  const C: Run = {
    bars,
    R: rulesOf(params),
    start,
    cs: timeframeSeconds(timeframe),
    tk: symbol.tickSize,
    pv: symbol.tickValue / symbol.tickSize,
    root: symbol.symbol,
    symbol,
    i: 0,
    inSes: true,
    inMac: false,
    biasF: 0,
    pdMid: NaN,
  };
  const engine = {
    create: emptyState,
    clone: cloneState,
    step: (S: IsbState, i: number, live: boolean) => {
      if (live && forming) return;
      stepBar(S, C, i);
    },
  };
  if (key) return runIncremental(key, bars, 0, engine);
  const S = emptyState();
  for (let i = 0; i < bars.length; i++) engine.step(S, i, i === bars.length - 1);
  return S;
}

// ── Inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const G1 = "① Entry models";
const G2 = "② Filters";
const G3 = "③ Liquidity";
const G4 = "④ Advanced";
const G5 = "Style";
const opts = (...v: string[]) => v.map((value) => ({ value, label: value }));
const keepInputs = (key: string, name: string): InputSpec[] => [
  { key: `${key}B`, label: `${name} zones kept ▲`, type: "number", min: 0, max: 40, step: 1, group: G1 },
  { key: `${key}S`, label: `${name} zones kept ▼`, type: "number", min: 0, max: 40, step: 1, group: G1, hint: "Bullish and bearish zones of this model kept on the chart. 0 hides them." },
];

const inputs: InputSpec[] = [
  { key: "mIfvg", label: "IFVG", type: "select", group: G1, options: opts("Off", "On", "Singular"), hint: "A gap closed through within 5 bars of its middle candle becomes a zone the other way. Singular keeps only a gap that is alone in its swing leg." },
  ...keepInputs("kIf", "IFVG"),
  { key: "mBrk", label: "Breaker Block", type: "select", group: G1, options: opts("Off", "On", "Unicorn"), hint: "Swing low, swing high, lower low, close above the high. The zone is the up-close run that built the high, at least 5 points. Unicorn also needs a 2 point gap overlapping it." },
  ...keepInputs("kBr", "Breaker"),
  { key: "mCisd", label: "CISD", type: "select", group: G1, options: opts("Off", "On", "2X"), hint: "A close back through the open of the last colour flip. 2X keeps the second of a same-direction streak only." },
  ...keepInputs("kCd", "CISD"),
  { key: "mSb", label: "Suspension Block", type: "select", group: G1, options: opts("Off", "On", "A+ only", "Inverse"), hint: "Three bodies stepping the same way with a gap between each. The zone is the middle body. A+ needs three same-colour candles and a middle body of half its range. Inverse trades a block that is closed through within 10 bars." },
  ...keepInputs("kSb", "SB"),
  { key: "mMss", label: "MSS + FVG", type: "select", group: G1, options: opts("Off", "On", "Displaced"), hint: "A close through the last 5/5 swing against the structure, then the first gap of 0.15 ATR within 10 bars. Displaced needs a breaking body of one ATR." },
  ...keepInputs("kMs", "MSS"),
  { key: "mRej", label: "FVG rejection", type: "select", group: G1, options: opts("Off", "On"), hint: "A gap of 0.1 ATR left by a 3 ATR move in 15 bars or a 1.5 ATR body, rejected by the very next candle." },
  ...keepInputs("kRj", "FVG rejection"),
  { key: "allZones", label: "Show every zone", type: "boolean", group: G1, hint: "Draws every zone a model finds, not only the ones that became setups. Non-setup zones are faded." },
  { key: "cRej", label: "Rejection candle", type: "color", group: G1 },

  { key: "fBias", label: "HTF bias", type: "select", group: G2, options: opts("Off", "15m", "1H", "4H", "Daily", "15m + 4H", "1H + Daily"), hint: "Longs only in bullish HTF orderflow, shorts only in bearish. Neutral blocks both." },
  { key: "fSess", label: "Session", type: "select", group: G2, options: opts("Off", "Asia", "London", "NY AM", "NY PM", "Custom", "ICT macros") },
  { key: "fCust", label: "Custom session", type: "text", group: G2, placeholder: "0930-1100", hint: "Asia 20:00-02:00, London 03:00-09:00, NY AM 09:30-12:00, NY PM 13:00-16:00. New York time." },
  { key: "mShade", label: "Shade and name macros", type: "boolean", group: G2 },
  { key: "mCol", label: "Macro colour", type: "color", group: G2 },
  { key: "fSweep", label: "Liquidity sweep", type: "boolean", group: G2, hint: "A long needs one of the last five swing lows taken and closed back above, on that candle or the next, in the last 10 bars. Each sweep serves one setup." },
  { key: "fHtfFvg", label: "HTF FVG", type: "boolean", group: G2 },
  { key: "fHtfTf", label: "HTF FVG timeframe", type: "select", group: G2, options: opts("15m", "1H", "4H", "Daily"), hint: "Price reached into an open same-direction gap of this timeframe in the last 5 bars." },
  { key: "fPd", label: "Premium / Discount", type: "boolean", group: G2, hint: "A long needs its zone middle below the middle of the last 60 bars, a short above." },

  { key: "lDay", label: "Day", type: "boolean", group: G3 },
  { key: "lWeek", label: "Week", type: "boolean", group: G3 },
  { key: "lSess", label: "Asia / London", type: "boolean", group: G3 },
  { key: "lSw", label: "HTF swings", type: "boolean", group: G3 },
  { key: "lSwTf", label: "HTF swings timeframe", type: "select", group: G3, options: opts("15m", "1H", "4H") },
  { key: "lEq", label: "Equal highs / lows", type: "boolean", group: G3 },
  { key: "lTl", label: "Trendlines (LRLR)", type: "boolean", group: G3, hint: "Equal highs and lows and trendlines not reached within 200 bars stop extending and are no longer targets." },

  { key: "aPlans", label: "Show trade plans", type: "boolean", group: G4, hint: "Off: zones, skips and alerts only. The plans are still worked out for the alerts and the dashboard." },
  { key: "aEntry", label: "Entry", type: "select", group: G4, options: opts("Market", "Zone edge"), hint: "Zone edge: a limit at the near edge, cancelled after 20 bars, or the close if price is already there." },
  { key: "aStop", label: "Stop", type: "select", group: G4, options: opts("Swing", "Zone edge") },
  { key: "aTicks", label: "Stop + ticks", type: "number", min: 0, max: 50, step: 1, group: G4 },
  { key: "aTp", label: "Take profit", type: "select", group: G4, options: opts("Liquidity", "Fixed R:R") },
  { key: "aRR", label: "R", type: "number", min: 0.5, step: 0.5, group: G4, hint: "Liquidity: the first untaken level beyond the entry. Skipped past the max R or with nothing to aim at." },
  { key: "aMaxR", label: "Max R to liquidity", type: "number", min: 1, step: 0.5, group: G4 },
  { key: "aRisk", label: "Risk ($)", type: "number", min: 1, step: 50, group: G4 },
  { key: "aShown", label: "Setups shown", type: "number", min: 0, max: 30, step: 1, group: G4, hint: "The latest plans drawn. 0 hides the plans and keeps the zones." },
  { key: "aSkip", label: "Show skipped setups", type: "boolean", group: G4 },
  { key: "aHideMit", label: "Hide mitigated", type: "boolean", group: G4 },
  { key: "aUpd", label: "🔔 Also alert trade updates", type: "boolean", group: G4 },
  { key: "aDash", label: "Dashboard", type: "boolean", group: G4 },
  { key: "aDashPos", label: "Dashboard position", type: "select", group: G4, options: opts("Top right", "Top left", "Bottom right", "Bottom left") },
  { key: "aDashSz", label: "Dashboard size", type: "select", group: G4, options: opts("Tiny", "Small", "Normal") },

  { key: "cBull", label: "Bull", type: "color", group: G5 },
  { key: "cBear", label: "Bear", type: "color", group: G5 },
  { key: "cBuy", label: "Buyside", type: "color", group: G5 },
  { key: "cSel", label: "Sellside", type: "color", group: G5 },
  { key: "cHtfL", label: "HTF swings", type: "color", group: G5 },
  { key: "cTp", label: "Target", type: "color", group: G5 },
  { key: "cSl", label: "Stop", type: "color", group: G5 },
  { key: "sTxt", label: "Text", type: "select", group: G5, options: opts("Tiny", "Small", "Normal") },
];

const defaults: Params = {
  mIfvg: "Singular",
  kIfB: 1,
  kIfS: 1,
  mBrk: "On",
  kBrB: 1,
  kBrS: 1,
  mCisd: "Off",
  kCdB: 1,
  kCdS: 1,
  mSb: "A+ only",
  kSbB: 1,
  kSbS: 1,
  mMss: "Displaced",
  kMsB: 1,
  kMsS: 1,
  mRej: "On",
  kRjB: 1,
  kRjS: 1,
  allZones: false,
  cRej: "#4FC3F7",
  fBias: "Off",
  fSess: "Off",
  fCust: "0930-1100",
  mShade: true,
  mCol: "#787B86",
  fSweep: false,
  fHtfFvg: false,
  fHtfTf: "1H",
  fPd: false,
  lDay: true,
  lWeek: true,
  lSess: true,
  lSw: true,
  lSwTf: "15m",
  lEq: true,
  lTl: true,
  aPlans: false,
  aEntry: "Market",
  aStop: "Swing",
  aTicks: 2,
  aTp: "Liquidity",
  aRR: 2,
  aMaxR: 5,
  aRisk: 500,
  aShown: 5,
  aSkip: true,
  aHideMit: false,
  aUpd: false,
  aDash: true,
  aDashPos: "Top right",
  aDashSz: "Small",
  cBull: "#26A69A",
  cBear: "#E0457B",
  cBuy: "#E0457B",
  cSel: "#26A69A",
  cHtfL: "#9598A1",
  cTp: "#089981",
  cSl: "#F23645",
  sTxt: "Tiny",
};

/** The settings the bar loop reads, for the incremental cache's key (the colours, text and dashboard are drawing only) */
const ENGINE_KEYS = Object.keys(defaults).filter((k) => !/^c[A-Z]|^mCol$|^sTxt$|^aDash/.test(k));

/** The models in use, as the dashboard lists them */
function modelList(R: Rules): string[] {
  const ml: string[] = [];
  if (R.mIfvg !== "Off") ml.push(R.mIfvg === "Singular" ? "IFVG S" : "IFVG");
  if (R.mBrk !== "Off") ml.push(R.mBrk === "Unicorn" ? "UNI" : "BRKR");
  if (R.mCisd !== "Off") ml.push(R.mCisd === "2X" ? "CISD 2X" : "CISD");
  if (R.mSb !== "Off") ml.push(R.mSb === "A+ only" ? "SB A+" : R.mSb === "Inverse" ? "SB inv" : "SB");
  if (R.mMss !== "Off") ml.push(R.mMss === "Displaced" ? "MSS disp" : "MSS");
  if (R.mRej !== "Off") ml.push("FVG");
  return ml;
}

const DASH = { solid: undefined, dashed: [6, 4], dotted: [2, 3] } as const;
const POS: Record<string, TableOutput["position"]> = { "Top right": "top-right", "Top left": "top-left", "Bottom right": "bottom-right", "Bottom left": "bottom-left" };
const col = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
/** Pine's color.new(c, transp) */
const tr = (c: string, transp: number) => fadeColor(c, 1 - transp / 100);
const arrow = (b: number) => (b === 1 ? "▲" : b === -1 ? "▼" : "–");

export const ictSetupBuilderIndicator: IndicatorDefinition = {
  id: ISB_ID,
  name: "ICT Setup Builder",
  description:
    "arleay's ICT Setup Builder: six entry models (IFVG, breaker and unicorn, CISD, suspension block, MSS + FVG, FVG rejection), with HTF bias, session, sweep, HTF gap and premium / discount filters, liquidity pools as targets and a trade plan for each setup. Ported from its MPL-2.0 Pine (free script by @arleaynt).",
  inputs,
  defaults,
  summary: (params) => modelList(rulesOf(params)).join(" · "),

  compute(ctx, params) {
    const { bars, symbol, palette } = ctx;
    if (bars.length < 4) return {};
    const start = recentStart(bars);
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const forming = isForming(bars[last].time, ctx.timeframe, now);
    const key = `isb:${symbol.symbol}:${ctx.timeframe}:${bars[start].time}:${ENGINE_KEYS.map((k) => String(params[k] ?? "")).join(",")}`;
    const S = isbRun(bars, start, ctx.timeframe, symbol, params, forming, key);
    const R = rulesOf(params);
    const cs = timeframeSeconds(ctx.timeframe);
    const tk = symbol.tickSize;
    const P = S.processed;

    const cBull = col(params.cBull, "#26A69A");
    const cBear = col(params.cBear, "#E0457B");
    const cBuy = col(params.cBuy, "#E0457B");
    const cSel = col(params.cSel, "#26A69A");
    const cHtfL = col(params.cHtfL, "#9598A1");
    const cTp = col(params.cTp, "#089981");
    const cSl = col(params.cSl, "#F23645");
    const cRej = col(params.cRej, "#4FC3F7");
    const mCol = col(params.mCol, "#787B86");
    const cTxt = palette.text;
    const cDim = tr("#8D949F", 30);
    const size = TEXT_SIZE[String(params.sTxt)] ?? 9;
    const pxs = (p: number) => formatPrice(p, symbol);
    const drawings: Drawing[] = [];
    const label = (x: number, y: number, text: string, color: string, more: Partial<LabelDrawing> = {}): LabelDrawing => ({ kind: "label", x, y, text, color, size, bold: false, align: "left", baseline: "middle", ...more });
    let reach = 0;

    // ICT macros shaded, as bgcolor, and named
    if (R.fSess === "ICT macros" && cs <= 900 && R.mShade) {
      const lo = loBetween(bars, Math.max(0, last - 2000), last);
      const hi = hiBetween(bars, Math.max(0, last - 2000), last);
      const pad = (hi - lo) * 10 || 1;
      for (const m of S.macSpans) drawings.push({ kind: "box", x1: m.x1 - 0.5, x2: m.x2 + 0.5, top: hi + pad, bottom: Math.max(0, lo - pad), fill: tr(mCol, 90), behind: true });
      for (const m of S.macL) drawings.push(label(m.x, m.y, m.nm, mCol, { size: 9, align: "center", baseline: "bottom", dy: -2 }));
    }

    // Liquidity pools
    const lqCol = (q: Lq) => (q.kind === 2 ? cHtfL : q.d === 1 ? cBuy : cSel);
    for (const q of S.lqs) {
      const c = lqCol(q);
      const pool = q.kind >= 3;
      drawings.push({ kind: "line", x1: q.x0, y1: q.p, x2: q.x2, y2: q.p, color: tr(c, q.lnT), width: q.lnW, dash: DASH[q.lnStyle] ? [...DASH[q.lnStyle]!] : undefined });
      reach = Math.max(reach, q.x2 - last, q.lbX - last);
      const text = `${q.nm}${pool ? ` ×${q.cnt}` : ""}${q.taken ? " ✓" : ""}`;
      if (pool) drawings.push(label(q.x0, q.p, text, tr(c, q.lbT), { align: "center", baseline: q.d === 1 ? "bottom" : "top", dy: q.d === 1 ? -3 : 3, name: true }));
      else drawings.push(label(q.lbX, q.p, text, tr(c, q.lbT), { dx: 4, name: true }));
      if (q.tl) drawings.push({ kind: "line", x1: q.tl.x1, y1: q.tl.y1, x2: q.tl.x2, y2: q.tl.y2, color: tr(q.d === 1 ? cBear : cBull, 50), width: 1, dash: [2, 3] });
      for (const d of q.dots) drawings.push(label(d.x, d.y, "◯", c, { size: 10, align: "center" }));
    }

    // Zones
    for (const z of S.zns) {
      const c = z.d === 1 ? cBull : cBear;
      drawings.push({ kind: "box", x1: z.b0, x2: z.right, top: z.top, bottom: z.bot, border: tr(c, z.setup ? 35 : 65), borderWidth: 1, fill: tr(c, z.setup ? 82 : 93) });
      drawings.push(label(z.lbX, (z.top + z.bot) / 2, `${z.d === 1 ? "+" : "-"}${MODEL[z.mdl]}`, tr(c, z.setup ? 0 : 50), { dx: 4 }));
      reach = Math.max(reach, z.right - last);
    }

    // Skipped setups
    for (const x of S.xs) drawings.push(label(x.x, x.y, "✗", cDim, { size: 9, align: "center", baseline: x.d === 1 ? "top" : "bottom", dy: x.d === 1 ? 3 : -3, hint: [x.why] }));

    // Trade plans
    if (R.aPlans && R.aShown > 0) {
      for (const p of S.pls) {
        if (p.hid) continue;
        const x1 = p.b0;
        const x2 = Number.isNaN(p.endB) ? P + 10 : Math.max(p.endB, p.b0 + 1);
        reach = Math.max(reach, x2 - last);
        drawings.push({ kind: "box", x1, x2, top: Math.max(p.en, p.tp), bottom: Math.min(p.en, p.tp), fill: tr(cTp, p.st >= 4 ? 92 : 84) });
        drawings.push({ kind: "box", x1, x2, top: Math.max(p.en, p.sl), bottom: Math.min(p.en, p.sl), fill: tr(cSl, p.st >= 4 ? 92 : 84) });
        drawings.push({ kind: "line", x1, y1: p.en, x2, y2: p.en, color: p.d === 1 ? cBull : cBear, width: 1, dash: p.st === 0 ? [6, 4] : undefined });
        const sz = p.n > 0 ? `${p.n} ct` : `$${Math.round(p.rUsd)}${p.micro > 0 ? ` · ${p.micro} micro` : ""}`;
        const res =
          p.st === 2 ? `✓ +${hash1(p.res)}R · ${p.tpNm}` : p.st === 3 ? "✗ -1R" : p.st === 4 ? "missed" : p.st === 5 ? "replaced" : p.st === 6 ? "expired" : `${p.d === 1 ? "▲ " : "▼ "}${MODEL[p.mdl]} · ${sz}`;
        const tip = [
          `${p.d === 1 ? "long" : "short"} ${MODEL[p.mdl]}`,
          `entry ${pxs(p.en)}${p.st === 0 ? " (limit)" : ""}`,
          `stop ${pxs(p.sl)}`,
          `target ${pxs(p.tp)} · ${p.tpNm}`,
          `risk ${Math.round(Math.abs(p.en - p.sl) / tk)} ticks`,
          p.n > 0 ? `size ${p.n} contracts, $${Math.round(p.rUsd)}` : `one contract risks $${Math.round(p.rUsd)}${p.micro > 0 ? `, ${p.micro} micros fit` : ""}`,
          CR,
        ];
        drawings.push(label(x2, p.en, res, p.st === 3 ? cSl : p.st === 2 ? cTp : p.st >= 4 ? cDim : cTxt, { dx: 4, hint: tip }));
      }
    }

    // The HTF gaps the filter reads: the newest each way
    const hk = feedOf(R.fHtfTf);
    if (R.fHtfFvg && FEED_SEC[hk] > cs) {
      let gb: Gp | null = null;
      let gs: Gp | null = null;
      for (const g of S.hs[hk].gaps) {
        if (g.d === 1) gb = g;
        else gs = g;
      }
      for (const g of [gb, gs]) {
        if (!g) continue;
        const c = g.d === 1 ? cBull : cBear;
        const x1 = indexAt(bars, g.b0);
        drawings.push({ kind: "box", x1, x2: last, top: g.top, bottom: g.bot, border: tr(c, 70), borderWidth: 1, fill: tr(c, 92) });
        drawings.push(label(last, g.d === 1 ? g.bot : g.top, `${R.fHtfTf} FVG`, tr(c, 40), { size: 9, align: "right", baseline: g.d === 1 ? "bottom" : "top", dx: -3, dy: g.d === 1 ? -2 : 2 }));
      }
    }

    const candleColors: CandleColor[] = S.paint.map((time) => ({ time, body: cRej, border: cRej, wick: cRej }));

    // The dashboard, read at the last bar
    const tables: TableOutput[] = [];
    if (params.aDash !== false) {
      const b = bars[last];
      const close = b.close;
      const biasF = biasOf(S, R.fBias);
      const near = (d: number): Lq | null => {
        let r: Lq | null = null;
        for (const q of S.lqs) {
          if (!q.taken && q.d === d && (d === 1 ? q.p > close : q.p < close) && (q.kind < 3 || last - q.born <= 200)) {
            if (!r || Math.abs(q.p - close) < Math.abs(r.p - close)) r = q;
          }
        }
        return r;
      };
      const up = near(1);
      const dn = near(-1);
      const key = tr(cTxt, 35);
      const valBg = tr("#9598A1", 88);
      const rows: TableCell[][] = [];
      const row = (k: string, v: string, vc: string) => rows.push([{ text: k, color: key }, { text: v, color: vc, background: valBg }]);
      rows.push([{ text: "ISB", color: cTxt }, { text: R.aTp === "Liquidity" ? `liquidity tp · ${R.aMaxR}R max` : `${R.aRR}R fixed`, color: key }]);
      const bTx =
        R.fBias !== "Off"
          ? `${arrow(biasF)} ${biasF === 1 ? "bullish" : biasF === -1 ? "bearish" : "neutral"} · ${R.fBias}`
          : `1H ${arrow(S.hs[1].bias)}  4H ${arrow(S.hs[2].bias)}  D ${arrow(S.hs[3].bias)}`;
      row("Bias", bTx, R.fBias === "Off" ? cTxt : biasF === 1 ? cBull : biasF === -1 ? cBear : cDim);
      const ml = modelList(R);
      row("Models", ml.length ? ml.join(" · ") : "none", cTxt);
      row("Above", up ? `${up.nm}  ${pxs(up.p)}` : "none", up ? cBuy : cDim);
      row("Below", dn ? `${dn.nm}  ${pxs(dn.p)}` : "none", dn ? cSel : cDim);
      const minute = etMinuteOfDay(b.time);
      const mac = macroAt(minute);
      const inMac = mac >= 0;
      const inSes =
        R.fSess === "Custom" ? (R.fCust ? inRange(minute, R.fCust) : false) : R.fSess === "ICT macros" ? inMac && cs <= 900 : SESSIONS[R.fSess] ? inRange(minute, SESSIONS[R.fSess]) : true;
      if (R.fSess !== "Off") {
        const sn = R.fSess === "ICT macros" ? (inMac ? MACROS[mac][0] : "outside") : R.fSess;
        row("Session", `${inSes ? "in · " : "out · "}${sn}`, inSes ? cTxt : cDim);
      }
      const ready = (d: number) => {
        const a = d === 1 ? S.swpB : S.swpS;
        return a.some((v) => last - v <= 10 && v >= 0);
      };
      if (R.fSweep) {
        const lr = ready(1);
        const sr = ready(-1);
        row("Sweep", lr && sr ? "long + short ready" : lr ? "long ready" : sr ? "short ready" : "none", lr || sr ? cTxt : cDim);
      }
      if (R.fHtfFvg) {
        const hb = last - S.lastHtfB <= 5;
        const hsS = last - S.lastHtfS <= 5;
        row("HTF FVG", `${R.fHtfTf}${hb ? " · in bull gap" : hsS ? " · in bear gap" : " · outside"}`, hb || hsS ? cTxt : cDim);
      }
      if (R.fPd) {
        const mid = last >= 59 ? (hiBetween(bars, last - 59, last) + loBetween(bars, last - 59, last)) / 2 : NaN;
        row("P / D", close < mid ? "discount" : "premium", cTxt);
      }
      const nOpen = S.pls.filter((p) => p.st <= 1).length;
      row("Plans", `${nOpen} live · ${S.nSetup} setups · ${S.nSkip} skipped`, cTxt);
      if (R.aTp === "Liquidity") {
        const wB = !up || last - S.warnB <= 20;
        const wS = !dn || last - S.warnBs <= 20;
        if (wB || wS) row("⚠", wB && wS ? "no target either side" : wB ? "no long target" : "no short target", "#FFA726");
      }
      rows.push([{ text: `free · ${HANDLE} on X`, color: tr(cTxt, 50) }]);
      tables.push({
        position: POS[String(params.aDashPos)] ?? "top-right",
        background: "none",
        size: TEXT_SIZE[String(params.aDashSz)] ?? 10,
        rows,
        fold: { key: ISB_ID, rows: [[{ text: `ISB · ${bTx}`, color: cTxt }]] },
      });
    }

    const events: IndicatorEvent[] = S.alerts.map((a) => ({ id: a.id, kind: "alert", dir: a.dir, text: a.text, at: a.at }));
    return { drawings, tables, events, candleColors, ...(reach > 0 ? { rightPadding: reach + 1 } : {}) };
  },
};
