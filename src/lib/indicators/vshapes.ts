// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (VShapeS+, "VShapeS+ | @arleay", free)

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { bucketStart, etCalendarDay, etMinuteOfDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { isForming } from "./ifvg";
import { runIncremental } from "./incremental";
import { recentStart } from "./recent";
import { AUTO_COLOR, fadeColor, resolveColor, type Drawing, type IndicatorDefinition, type IndicatorEvent, type InputSpec, type LabelDrawing, type Params, type TableCell, type TableOutput } from "./types";

// VShapeS+ (16 Nov 2026, from arleay's .pine, "vshapes-plus.pine", as a 1:1 copy). V-shapes on the
// 1m to 5m (a gap the third candle closes back through, or the fourth for an extended one), graded as a reversal (a
// rejection from a 15m-4H gap, a liquidity sweep, the right side of the range) or a continuation (a rejection from a
// 2m-15m gap with the trend), each with a market entry, a stop, targets on draws on liquidity and break even, SMT against
// the pair, and a panel. Ported rule for rule from the Pine, block by block in its order, on closed bars as its
// barstate.isconfirmed, with these differences, all this app's:
//   - the 2m-4H candles its request.security calls read are built from the chart's bars on the clock (and from the 18:00
//     open where an hour does not divide them, as TradingView builds CME bars); its previous day and week from 18:00. A
//     timeframe shorter than the chart's reads the chart's own bars (TradingView reads the last of its shorter bars);
//   - on charts over 1m, its 1m ATR and the 1m candles at the 9:30 and data times read the market's 1m bars once loaded
//     (the ATR as of the last 1m bar but one inside the chart bar, as request.security with [1] reads it);
//   - its "Lookback Period" counts back from the newest bar to the hour, so the run starts again once an hour, not with
//     every bar; "Max" is the newest `RECENT_BARS` from a trading day's start, as the IFVG's; swings, the ATR, the
//     candles and the SMT swings are warmed on every bar before it, as in the Pine, which runs those outside its window;
//   - ta.pivothigh's tie rule is not in the Pine: taken as LRLR's and ISB's ports take it (an equal high to the left rules
//     a bar out, an equal one to the right does not), from memory of TradingView's;
//   - its colours that are black by default (levels, text, SL / TP, SMT lines) follow the chart's text colour, so they
//     read on a dark chart; Pine's 500-drawing caps are not kept (with the defaults it never draws that many);
//   - its alert() calls on a setup are called out on the chart as the app's alerts are (the credit line left off the
//     callout and its invisible watermark left out of every text); its alertcondition()s (sweeps, trade results, SMT)
//     fire only once chosen in TradingView's alert dialog, so they are not called out;
//   - the pair is this app's market (NQ and ES, MNQ and MES, YM with ES, MYM with MES, or one picked); its panel folds,
//     as every table here can.

export const VSHAPES_ID = "vshapes-plus";

const HANDLE = "@arleaynt";
const CR = `free script by ${HANDLE} · if you paid for this, you were scammed :(`;
const SW_CAP = 60;
const NYTZ_OPEN = 570;
const KEEP = 70;

// The Pine's fixed settings
const MIN_GAP_ATR = 0.1;
const DISP_ATR = 0.8;
const BODY_PCT = 55;
const WICK_MAX = 1.0;
const ER_MIN = 0.12;
const REJ_MIN = 20;
const REJ_PEN = 50;
const Z_NEAR = 0.5;
const SWEEP_MIN = 30;
const SWP_INT = false;
const PD_MODE: string = "Leg";
const LEG_MIN = 120;
const MAX_BARS = 240;
const T_LEN = 20;
const SM_PW = 1;
const SM_GAP = 60;
const SM_GAPH = 20;
const SM_HLEN = 3;

const SIZE: Record<string, number> = { Tiny: 9, Small: 10, Normal: 12, Large: 14 };

// ── State ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Cd {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/** A request.security series built from the chart's bars */
interface Feed {
  sec: number;
  closed: Cd[];
  cur: Cd | null;
  n: number;
  trSum: number;
  atr: number;
  prevC: number;
  /** ta.valuewhen of the last two pivots (2, 2): [1] the newest */
  ph: [number, number];
  pl: [number, number];
  /** The pivot (2, 2) confirmed at the last closed candle, and the pivot candle's time */
  pivH: number;
  pivL: number;
  pivT: number;
  /** The trend after the last closed candle (the Pine's f_tr1's t) */
  trend: number;
  /**
   * What request.security with lookahead and [1] reads: the values after the candles closed before the one now forming,
   * taken as it opens (on the chart's own timeframe a candle also closes on its own bar, which [1] must not see yet)
   */
  vis: { trend: number; pivH: number; pivL: number; pivT: number; n: number };
  /** The candle closed on the bar just stepped is that bar itself (a feed on the chart's own timeframe) */
  self: boolean;
}

interface Sw {
  px: number;
  b: number;
}

interface Lv {
  uid: number;
  kind: number;
  hi: boolean;
  strong: boolean;
  forming: boolean;
  p2: number;
  b1: number;
  b2: number;
  sl: number;
  nm: string;
}

interface Hz {
  dir: number;
  top: number;
  bot: number;
  bi: number;
  tfs: number;
  nm: string;
  t0: number;
  tapB: number;
  rejB: number;
}

interface Tgt {
  t1: number;
  t2: number;
  n1: string;
  n2: string;
  st: boolean;
  b1: number;
  b2: number;
}

interface Td {
  id: number;
  dir: number;
  sig: string;
  en: number;
  sl0: number;
  /** The stop line as drawn (the Pine never moves it) and the stop as managed */
  slDraw: number;
  sl: number;
  be: number;
  tp1: number;
  tp2: number;
  n: number;
  fillB: number;
  endB: number;
  st: number;
  beOn: boolean;
  t1: boolean;
  r: number;
  inc: boolean;
  slB: number;
  tp1B: number;
  tp2B: number;
  beB: number;
  res: string;
  note: string;
}

interface SmSw {
  price: number;
  pairPrice: number;
  t: number;
  used: boolean;
}

interface SmLy {
  tag: string;
  rank: number;
  maxGap: number;
  lastHigh: SmSw | null;
  lastLow: SmSw | null;
}

interface SmMk {
  a: { price: number; t: number };
  b: { price: number; t: number };
  dir: number;
  rank: number;
  tag: string;
  tip: string;
}

interface Sg {
  dir: number;
  tm: number;
  k0: boolean;
  k1: boolean;
  smt: SmMk[];
  lb: { x: number; y: number; text: string; isL: boolean; note: string } | null;
  bx: { t0: number; top: number; t1: number; bot: number } | null;
  zb: { t0: number; top: number; t1: number; bot: number; nm: string } | null;
  td: number;
}

interface Vev {
  tfs: number;
  dir: number;
  ext: boolean;
  gTop: number;
  gBot: number;
  entry: number;
  xW: number;
  xB: number;
  dispOk: boolean;
  wickOk: boolean;
  eOk: boolean;
  cisd: boolean;
  erv: number;
  trd: number;
  a: number;
  tL: number;
}

interface Gs {
  nid: number;
  sbH: number;
  sbL: number;
  snH: string;
  snL: string;
  ssH: boolean;
  ssL: boolean;
  smtH: boolean;
  smtL: boolean;
  sigBar: number;
  sigDir: number;
  hasFull: boolean;
  lastSw: string;
  pModel: string;
  pStat: string;
  pGrade: string;
  pLast: string;
  pBias: number;
  pNm: string[];
  pVal: number[];
  nTr: number;
  nW: number;
  nB: number;
  nL: number;
  sumR: number;
}

export interface VsState {
  processed: number;
  /** The chart's ATR(14) */
  trN: number;
  trSum: number;
  atr: number;
  atrPrev: number;
  /** V-shapes 1m to 5m, gaps 2m to 4H, the bias, the HTF swings, the day, the week, the HTF SMT's chart and pair */
  vF: Feed[];
  zF: Feed[];
  bF: Feed;
  hF: Feed;
  dF: Feed;
  wF: Feed;
  smF: Feed;
  spF: Feed;
  pairPtr: number;
  /** request.security values read with lookahead and [1], as of the last closed candle */
  bias15: number;
  pdh: number;
  pdl: number;
  pwh: number;
  pwl: number;
  pdhPrev: number;
  pdlPrev: number;
  pwhPrev: number;
  pwlPrev: number;
  dayHi: number;
  dayLo: number;
  gs: Gs;
  swH: Sw[];
  swL: Sw[];
  lvs: Lv[];
  /** Swept lines kept with "Keep swept levels" */
  kept: { b1: number; p1: number; b2: number; p2: number; hi: boolean }[];
  hzs: Hz[];
  sgs: Sg[];
  trades: Record<number, Td>;
  /** The Pine's tds: open trades' ids */
  tds: number[];
  sessLv: number[];
  sessWas: boolean[];
  koPx: number[];
  koLn: { x: number; p: number; m: number }[];
  smCh: SmLy;
  smHt: SmLy;
  smMk: SmMk[];
  prevMinDay: number;
  /** Alerts, newest last */
  alerts: { id: string; dir: 1 | -1; text: string; at: number }[];
}

const emptyFeed = (sec: number): Feed => ({
  sec,
  closed: [],
  cur: null,
  n: 0,
  trSum: 0,
  atr: NaN,
  prevC: NaN,
  ph: [NaN, NaN],
  pl: [NaN, NaN],
  pivH: NaN,
  pivL: NaN,
  pivT: NaN,
  trend: 0,
  vis: { trend: 0, pivH: NaN, pivL: NaN, pivT: NaN, n: 0 },
  self: false,
});

const cloneFeed = (f: Feed): Feed => ({ ...f, closed: f.closed.slice(), cur: f.cur && { ...f.cur }, ph: [f.ph[0], f.ph[1]], pl: [f.pl[0], f.pl[1]], vis: { ...f.vis } });

const smLy = (tag: string, rank: number, maxGap: number): SmLy => ({ tag, rank, maxGap, lastHigh: null, lastLow: null });

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const int = (v: unknown, fallback: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, fallback))));
const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
const on = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const tfSec = (v: unknown, fallback: Timeframe) => timeframeSeconds(str(v, fallback) as Timeframe);

/** The Pine's f_sA / f_sB: "2000-0000" as New York minutes */
function sessionOf(v: string): [number, number] {
  const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(v.trim());
  if (!m) return [0, 0];
  return [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
}

/** The Pine's f_parseT: "08:30, 10:00" as New York minutes */
function timesOf(v: string): number[] {
  const r: number[] = [];
  for (const p of v.split(",")) {
    const hm = p.trim().split(":");
    if (hm.length === 2) {
      const h = Number(hm[0]);
      const m = Number(hm[1]);
      if (hm[0].trim() !== "" && hm[1].trim() !== "" && Number.isFinite(h) && Number.isFinite(m)) r.push(Math.trunc(h * 60 + m));
    }
  }
  return r;
}

interface Rules {
  t: boolean[];
  a: boolean[];
  revOn: boolean;
  conOn: boolean;
  extOn: boolean;
  dir: string;
  minGrade: string;
  rvLo: number;
  rvHi: number;
  cnLo: number;
  cnHi: number;
  bias15On: boolean;
  biasTf: number;
  blk: boolean;
  blkTf: number;
  smtOn: boolean;
  reqSmt: boolean;
  smtLn: boolean;
  smLen: number;
  smtHtf: boolean;
  smtHtfTf: number;
  dSess: boolean;
  d930: boolean;
  dData: boolean;
  dEq: boolean;
  dLrl: boolean;
  dKey: boolean;
  dWk: boolean;
  dHtf: boolean;
  htfSw: number;
  dLtf: boolean;
  drawSw: boolean;
  dGap: boolean;
  dFvg: boolean;
  dataT: number[];
  dataMin: number;
  swN: number;
  eqTick: number;
  eqRel: number;
  maxLv: number;
  keepSw: boolean;
  sess: [number, number][];
  win: [number, number];
  opOn: boolean;
  opTimes: number[];
  opLen: number;
  opReq: boolean;
  showHz: boolean;
  showLtf: boolean;
  hMit: string;
  hMax: number;
  zTgt: number;
  entOn: boolean;
  stopMode: string;
  fvgPts: number;
  fvgOff: number;
  buf: number;
  minStop: number;
  minR: number;
  tighten: boolean;
  maxDist: number;
  beMode: string;
  beR: number;
  oneTd: boolean;
  risk: number;
  sizeOn: boolean;
  winOn: boolean;
  outside: boolean;
  openWait: number;
  minimal: boolean;
  lb: string;
  resTxt: boolean;
  delSl: boolean;
  delBe: boolean;
  showInc: boolean;
  fvgOn: boolean;
  past: boolean;
  max: number;
}

const SM_SENS: Record<string, number> = { Low: 15, Medium: 8, High: 3 };

function rulesOf(params: Params): Rules {
  return {
    t: [1, 2, 3, 4, 5].map((k) => on(params[`t${k}`], true)),
    a: [1, 2, 3, 4, 5].map((k) => on(params[`a${k}`], true)),
    revOn: on(params.revOn, true),
    conOn: on(params.conOn, true),
    extOn: on(params.extOn, true),
    dir: str(params.dir, "Both"),
    minGrade: str(params.minGrade, "B"),
    rvLo: tfSec(params.rvLo, "15m"),
    rvHi: tfSec(params.rvHi, "4h"),
    cnLo: tfSec(params.cnLo, "2m"),
    cnHi: tfSec(params.cnHi, "15m"),
    bias15On: on(params.bias15, true),
    biasTf: tfSec(params.biasTf, "15m"),
    blk: on(params.blk, true),
    blkTf: tfSec(params.blkTf, "15m"),
    smtOn: on(params.smtOn, true),
    reqSmt: on(params.reqSmt, false),
    smtLn: on(params.smtLn, true),
    smLen: SM_SENS[str(params.smtSens, "Medium")] ?? int(params.smtLen, 5, 1, 50),
    smtHtf: on(params.smtHtf, true),
    smtHtfTf: tfSec(params.smtHtfTf, "15m"),
    dSess: on(params.dSess, true),
    d930: on(params.d930, true),
    dData: on(params.dData, true),
    dEq: on(params.dEq, true),
    dLrl: on(params.dLrl, true),
    dKey: on(params.dKey, true),
    dWk: on(params.dWk, false),
    dHtf: on(params.dHtf, true),
    htfSw: tfSec(params.htfSw, "1h"),
    dLtf: on(params.dLtf, true),
    drawSw: on(params.drawSw, false),
    dGap: on(params.dGap, true),
    dFvg: on(params.dFvg, true),
    dataT: timesOf(str(params.dataT, "08:30, 10:00, 14:00")),
    dataMin: Math.max(0.5, num(params.dataMin, 3)),
    swN: int(params.swN, 3, 1, 10),
    eqTick: Math.max(0, Math.round(num(params.eqTick, 2))),
    eqRel: Math.max(0.05, num(params.eqRel, 0.3)),
    maxLv: int(params.maxLv, 4, 1, 10),
    keepSw: on(params.keepSw, false),
    sess: [sessionOf(str(params.asia, "2000-0000")), sessionOf(str(params.lon, "0200-0500")), sessionOf(str(params.am, "0930-1100")), sessionOf(str(params.pm, "1330-1600"))],
    win: sessionOf(str(params.win, "0930-1200")),
    opOn: on(params.opOn, true),
    opTimes: timesOf(str(params.opTimes, "00:00, 06:00, 08:30, 09:30, 09:45, 10:15")),
    opLen: Math.max(10, Math.round(num(params.opLen, 180))),
    opReq: on(params.opReq, false),
    showHz: on(params.showHz, true),
    showLtf: on(params.showLtf, false),
    hMit: str(params.hMit, "Close through"),
    hMax: int(params.hMax, 8, 1, 12),
    zTgt: tfSec(params.zTgt, "15m"),
    entOn: on(params.entOn, true),
    stopMode: str(params.stopMode, "Auto"),
    fvgPts: Math.max(0, num(params.fvgPts, 10)),
    fvgOff: Math.max(0, num(params.fvgOff, 10)),
    buf: Math.max(0, Math.round(num(params.buf, 2))),
    minStop: Math.max(0, num(params.minStop, 3)),
    minR: Math.max(0.25, num(params.minR, 1)),
    tighten: on(params.tighten, true),
    maxDist: Math.max(0.05, num(params.maxDist, 0.9)),
    beMode: str(params.beMode, "Level"),
    beR: Math.max(0.25, num(params.beR, 1)),
    oneTd: on(params.oneTd, true),
    risk: Math.max(0, num(params.risk, 600)),
    sizeOn: on(params.sizeOn, false),
    winOn: on(params.winOn, true),
    outside: on(params.outside, true),
    openWait: Math.max(0, Math.round(num(params.openWait, 5))),
    minimal: on(params.minimal, true),
    lb: str(params.lb, "1 Week"),
    resTxt: on(params.resTxt, true),
    delSl: on(params.delSl, true),
    delBe: on(params.delBe, false),
    showInc: on(params.showInc, false),
    fvgOn: on(params.fvgOn, true),
    past: on(params.past, true),
    max: int(params.max, 3, 1, 30),
  };
}

/** The Pine's pair: auto or one picked */
const AUTO_PAIR: Record<string, string> = { NQ: "ES", ES: "NQ", MNQ: "MES", MES: "MNQ", YM: "ES", MYM: "MES" };

export function pairOf(symbol: string, params: Params): string {
  if (str(params.smtMode, "Auto") === "Manual") {
    const s = str(params.smtSym, "ES");
    return s === symbol ? "" : s;
  }
  return AUTO_PAIR[symbol] ?? "";
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pine's ta.pivothigh / ta.pivotlow over `n` either side, confirmed at `last` (NaN when none) */
function pivot(get: (j: number) => number, last: number, n: number, high: boolean): number {
  const p = last - n;
  if (p - n < 0) return NaN;
  const v = get(p);
  if (Number.isNaN(v)) return NaN;
  for (let j = p - n; j < p; j++) if (high ? get(j) >= v : get(j) <= v) return NaN;
  for (let j = p + 1; j <= last; j++) if (high ? get(j) > v : get(j) < v) return NaN;
  return v;
}

/** The Pine's f_tfn */
function tfn(s: number): string {
  if (s >= 604800) return "W";
  if (s >= 86400) return `${Math.trunc(s / 86400)}D`;
  if (s >= 3600) return `${Math.trunc(s / 3600)}H`;
  return `${Math.trunc(s / 60)}M`;
}

/** The Pine's f_smTag */
const smTag = (sec: number) => (sec < 3600 ? `${Math.trunc(sec / 60)}m` : sec < 86400 ? `${Math.trunc(sec / 3600)}H` : "D");

/** The Pine's f_hm */
const hm = (m: number) => `${Math.trunc(m / 60)}:${m % 60 < 10 ? "0" : ""}${m % 60}`;

/** The Pine's f_inS */
const inS = (m: number, [a, b]: [number, number]) => (b > a ? m >= a && m < b : a !== b && (m >= a || m < b));

const hhmm = (t: number) => {
  const m = etMinuteOfDay(t);
  return `${String(Math.trunc(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Pine's str.tostring(x, "#.##") and "#.#" */
const hash = (x: number, d: number) => String(Math.round(x * 10 ** d) / 10 ** d);

const tfOf = (sec: number): Timeframe => (sec >= 604800 ? "1W" : sec >= 86400 ? "1D" : sec % 3600 === 0 ? (`${sec / 3600}h` as Timeframe) : (`${sec / 60}m` as Timeframe));

/** The index of the first bar at or after `time` (the length when none is) */
function firstFrom(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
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

// ── Candles ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function feedClose(F: Feed, cd: Cd) {
  F.closed.push(cd);
  if (F.closed.length > KEEP) F.closed.shift();
  // ta.atr(14): an RMA of the true range, seeded with its average over the first 14
  const tr = Number.isNaN(F.prevC) ? cd.h - cd.l : Math.max(cd.h - cd.l, Math.abs(cd.h - F.prevC), Math.abs(cd.l - F.prevC));
  F.prevC = cd.c;
  if (F.n < 14) {
    F.trSum += tr;
    F.n += 1;
    if (F.n === 14) F.atr = F.trSum / 14;
  } else F.atr = (F.atr * 13 + tr) / 14;
  const cl = F.closed;
  const last = cl.length - 1;
  F.pivH = pivot((j) => cl[j].h, last, 2, true);
  F.pivL = pivot((j) => cl[j].l, last, 2, false);
  F.pivT = last >= 2 ? cl[last - 2].t : NaN;
  if (!Number.isNaN(F.pivH)) F.ph = [F.ph[1], F.pivH];
  if (!Number.isNaN(F.pivL)) F.pl = [F.pl[1], F.pivL];
  const [h0, h1] = F.ph;
  const [l0, l1] = F.pl;
  F.trend = h1 > h0 && l1 > l0 ? 1 : h1 < h0 && l1 < l0 ? -1 : 0;
}

/** Adds a chart bar; says whether a new candle opened with it and which closed, and whether one closed on its last bar */
function feedStep(F: Feed, b: Bar, cs: number): { opened: boolean; closed: Cd | null; exact: boolean } {
  const sec = Math.max(F.sec, cs);
  const k = sec <= cs ? b.time : bucketStart(b.time, tfOf(sec));
  let opened = false;
  F.self = false;
  if (F.cur && F.cur.t !== k) {
    feedClose(F, F.cur);
    F.cur = null;
  }
  if (!F.cur) {
    F.vis = { trend: F.trend, pivH: F.pivH, pivL: F.pivL, pivT: F.pivT, n: F.closed.length };
    F.cur = { t: k, o: b.open, h: b.high, l: b.low, c: b.close };
    opened = true;
  } else {
    if (b.high > F.cur.h) F.cur.h = b.high;
    if (b.low < F.cur.l) F.cur.l = b.low;
    F.cur.c = b.close;
  }
  if (sec < 86400 && b.time + cs >= k + sec) {
    const cd = F.cur;
    feedClose(F, cd);
    F.cur = null;
    F.self = sec <= cs;
    // time_close of the chart bar is the candle's own: the Pine's `v.tF == time_close`
    return { opened, closed: cd, exact: b.time + cs === k + sec };
  }
  return { opened, closed: null, exact: false };
}

/** The Pine's f_vs on the candle just closed */
function vsOf(F: Feed, tfs: number, R: Rules, tick: number): Vev | null {
  const cl = F.closed;
  const n = cl.length;
  const at = (k: number): Cd | undefined => cl[n - 1 - k];
  const O = (k: number) => at(k)?.o ?? NaN;
  const H = (k: number) => at(k)?.h ?? NaN;
  const L = (k: number) => at(k)?.l ?? NaN;
  const C = (k: number) => at(k)?.c ?? NaN;
  const a = F.atr;
  const minGap = Math.max(MIN_GAP_ATR * a, tick * 4);
  const close = C(0);
  const open = O(0);
  const upC = close > open;
  const dnC = close < open;
  const topL = L(3);
  const botL = H(1);
  const vL = topL > botL && topL - botL >= minGap && close > topL && upC && C(2) < O(2);
  const botS = H(3);
  const topS = L(1);
  const vS = topS > botS && topS - botS >= minGap && close < botS && dnC && C(2) > O(2);
  const topLx = L(4);
  const botLx = H(2);
  const xL = R.extOn && topLx > botLx && topLx - botLx >= minGap && close > topLx && upC && C(1) <= botLx && C(3) < O(3);
  const botSx = H(4);
  const topSx = L(2);
  const xS = R.extOn && topSx > botSx && topSx - botSx >= minGap && close < botSx && dnC && C(1) >= topSx && C(3) > O(3);
  const dir = vL ? 1 : vS ? -1 : xL ? 1 : xS ? -1 : 0;
  if (dir === 0) return null;
  const isExt = !vL && !vS;
  const trs = F.trend;
  const gTop = dir === 1 ? (isExt ? topLx : topL) : isExt ? topSx : topS;
  const gBot = dir === 1 ? (isExt ? botLx : botL) : isExt ? botSx : botS;
  let xW = dir === -1 ? H(0) : L(0);
  let xB = dir === -1 ? Math.max(open, close) : Math.min(open, close);
  const nn = isExt ? 3 : 2;
  for (let k = 1; k <= nn; k++) {
    xW = dir === -1 ? Math.max(xW, H(k)) : Math.min(xW, L(k));
    xB = dir === -1 ? Math.max(xB, Math.max(O(k), C(k))) : Math.min(xB, Math.min(O(k), C(k)));
  }
  const ei = isExt ? 2 : 1;
  const eBody = Math.abs(C(ei) - O(ei));
  const dBody = Math.abs(C(ei + 1) - O(ei + 1));
  const eToward = dir === 1 ? C(ei) > O(ei) : C(ei) < O(ei);
  // a strong second candle is fine when the third one reclaims at least half of the first and is much bigger
  const dMid = (O(ei + 1) + C(ei + 1)) / 2;
  const dominates = (dir === 1 ? close >= dMid : close <= dMid) && Math.abs(close - open) >= 1.5 * eBody;
  const eOk = eToward || eBody <= 0.5 * a || eBody <= 0.5 * dBody || dominates;
  const body = Math.abs(close - open);
  const rng = H(0) - L(0);
  const dispOk = rng > 0 && body >= DISP_ATR * a && body / rng >= BODY_PCT / 100;
  const oppW = dir === -1 ? H(0) - open : open - L(0);
  const wickOk = oppW <= WICK_MAX * body;
  let k0 = -1;
  for (let k = 1; k <= 3; k++) if (k0 === -1 && (dir === 1 ? C(k) < O(k) : C(k) > O(k))) k0 = k;
  let cLvl = NaN;
  if (k0 !== -1) {
    let kk = k0;
    while (kk < k0 + 40 && (dir === 1 ? C(kk) < O(kk) : C(kk) > O(kk))) {
      cLvl = O(kk);
      kk += 1;
    }
  }
  const cisd = !Number.isNaN(cLvl) && (dir === 1 ? close > cLvl : close < cLvl);
  const net = Math.abs(close - C(20));
  let path = 0;
  for (let k = 0; k <= 19; k++) path += Math.abs(C(k) - C(k + 1));
  // na when the candles do not reach back 20: Pine's comparisons with it are false
  const erv = path > 0 ? net / path : Number.isNaN(path) ? NaN : 0;
  let upN = 0;
  let dnN = 0;
  for (let k = 0; k <= 5; k++) {
    const bd = C(k) - O(k);
    if (bd >= 0.8 * a) upN += 1;
    else if (bd <= -0.8 * a) dnN += 1;
  }
  const trr = upN >= 3 && upN > dnN ? 1 : dnN >= 3 && dnN > upN ? -1 : 0;
  const trd = trs !== 0 ? trs : trr;
  const tL = isExt ? (at(4)?.t ?? NaN) : (at(3)?.t ?? NaN);
  return { tfs, dir, ext: isExt, gTop, gBot, entry: close, xW, xB, dispOk, wickOk, eOk, cisd, erv, trd, a, tL };
}

// ── The run ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const V_SEC = [60, 120, 180, 240, 300];
const Z_SEC = [120, 180, 300, 900, 1800, 3600, 14400];

/** What a run reads besides the state */
interface Run {
  bars: readonly Bar[];
  R: Rules;
  start: number;
  startTime: number;
  cs: number;
  tk: number;
  pv: number;
  root: string;
  pairNm: string;
  smHas: boolean;
  smtOk: boolean;
  pair: readonly Bar[];
  /** The pair's high and low on each chart bar (request.security on the chart's timeframe, the last value held) */
  oH: Float64Array;
  oL: Float64Array;
  /** The market's 1m bars and their ATR(14), on charts over 1m */
  lower: readonly Bar[];
  lowerAtr: Float64Array;
  symbol: SymbolInfo;
  /** Bars over the lookback */
  nRejB: number;
  nSwB: number;
  nLegB: number;
  nOpB: number;
  /** The bar being stepped and the values the Pine computes at the top for it */
  i: number;
  minDay: number;
  atr: number;
  inWin: boolean;
  inOpenWait: boolean;
  smWinS: number;
}

function emptyState(C: Run): VsState {
  return {
    processed: -1,
    trN: 0,
    trSum: 0,
    atr: NaN,
    atrPrev: NaN,
    vF: V_SEC.map(emptyFeed),
    zF: Z_SEC.map(emptyFeed),
    bF: emptyFeed(C.R.biasTf),
    hF: emptyFeed(C.R.htfSw),
    dF: emptyFeed(86400),
    wF: emptyFeed(604800),
    smF: emptyFeed(C.R.smtHtfTf),
    spF: emptyFeed(C.R.smtHtfTf),
    pairPtr: 0,
    bias15: 0,
    pdh: NaN,
    pdl: NaN,
    pwh: NaN,
    pwl: NaN,
    pdhPrev: NaN,
    pdlPrev: NaN,
    pwhPrev: NaN,
    pwlPrev: NaN,
    dayHi: NaN,
    dayLo: NaN,
    gs: {
      nid: 0,
      sbH: -1,
      sbL: -1,
      snH: "",
      snL: "",
      ssH: false,
      ssL: false,
      smtH: false,
      smtL: false,
      sigBar: -1,
      sigDir: 0,
      hasFull: false,
      lastSw: "none",
      pModel: "Waiting",
      pStat: "-",
      pGrade: "-",
      pLast: "",
      pBias: 0,
      pNm: [],
      pVal: [],
      nTr: 0,
      nW: 0,
      nB: 0,
      nL: 0,
      sumR: 0,
    },
    swH: [],
    swL: [],
    lvs: [],
    kept: [],
    hzs: [],
    sgs: [],
    trades: {},
    tds: [],
    sessLv: [-1, -1, -1, -1, -1, -1, -1, -1],
    sessWas: [false, false, false, false],
    koPx: C.R.opTimes.map(() => NaN),
    koLn: [],
    smCh: smLy(smTag(C.cs), 0, SM_GAP * C.cs),
    smHt: smLy(smTag(C.R.smtHtfTf), 1, SM_GAPH * C.R.smtHtfTf),
    smMk: [],
    prevMinDay: NaN,
    alerts: [],
  };
}

const cloneSw = (s: SmSw | null) => s && { ...s };
const cloneMk = (m: SmMk): SmMk => ({ ...m, a: { ...m.a }, b: { ...m.b } });

function cloneState(S: VsState): VsState {
  const trades: Record<number, Td> = {};
  for (const k in S.trades) trades[k] = { ...S.trades[k] };
  return {
    ...S,
    vF: S.vF.map(cloneFeed),
    zF: S.zF.map(cloneFeed),
    bF: cloneFeed(S.bF),
    hF: cloneFeed(S.hF),
    dF: cloneFeed(S.dF),
    wF: cloneFeed(S.wF),
    smF: cloneFeed(S.smF),
    spF: cloneFeed(S.spF),
    gs: { ...S.gs, pNm: S.gs.pNm.slice(), pVal: S.gs.pVal.slice() },
    swH: S.swH.map((s) => ({ ...s })),
    swL: S.swL.map((s) => ({ ...s })),
    lvs: S.lvs.map((v) => ({ ...v })),
    kept: S.kept.map((k) => ({ ...k })),
    hzs: S.hzs.map((z) => ({ ...z })),
    sgs: S.sgs.map((g) => ({ ...g, smt: g.smt.map(cloneMk), lb: g.lb && { ...g.lb }, bx: g.bx && { ...g.bx }, zb: g.zb && { ...g.zb } })),
    trades,
    tds: S.tds.slice(),
    sessLv: S.sessLv.slice(),
    sessWas: S.sessWas.slice(),
    koPx: S.koPx.slice(),
    koLn: S.koLn.map((k) => ({ ...k })),
    smCh: { ...S.smCh, lastHigh: cloneSw(S.smCh.lastHigh), lastLow: cloneSw(S.smCh.lastLow) },
    smHt: { ...S.smHt, lastHigh: cloneSw(S.smHt.lastHigh), lastLow: cloneSw(S.smHt.lastLow) },
    smMk: S.smMk.map(cloneMk),
    alerts: S.alerts.map((a) => ({ ...a })),
  };
}

// ── Levels ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const fAt = (v: Lv, x: number) => v.p2 + v.sl * (x - v.b2);

const lvNm = (v: Lv) => (v.kind === 0 ? "swing" : v.kind === 1 ? (v.nm === "LRL" ? "trend line" : "equal") : v.nm);

function cap(S: VsState, kind: number, hi: boolean, mx: number) {
  let c = 0;
  for (const v of S.lvs) if (v.kind === kind && v.hi === hi) c += 1;
  if (c > mx) {
    for (let i = 0; i < S.lvs.length; i++) {
      const v = S.lvs[i];
      if (v.kind === kind && v.hi === hi) {
        S.lvs.splice(i, 1);
        break;
      }
    }
  }
}

function addLv(S: VsState, C: Run, kind: number, hi: boolean, strong: boolean, p2: number, b1: number, b2: number, sl: number, nm: string, forming: boolean): Lv {
  S.gs.nid += 1;
  const v: Lv = { uid: S.gs.nid, kind, hi, strong, forming, p2, b1, b2, sl, nm };
  S.lvs.push(v);
  if (kind === 0 || kind === 1 || kind === 5) cap(S, kind, hi, C.R.maxLv);
  return v;
}

function setKey(S: VsState, C: Run, kind: number, nm: string, hi: boolean, px: number) {
  if (Number.isNaN(px)) return;
  for (let i = S.lvs.length - 1; i >= 0; i--) {
    const v = S.lvs[i];
    if (v.kind === kind && v.nm === nm) S.lvs.splice(i, 1);
  }
  addLv(S, C, kind, hi, true, px, C.i, C.i, 0, nm, false);
}

function clean(C: Run, hi: boolean, bA: number, pA: number, bB: number, pB: number, tol: number): boolean {
  let ok = bB - bA <= 200;
  if (ok && bB - bA > 1) {
    for (let k = bA + 1; k <= bB - 1; k++) {
      const b = C.bars[k];
      const lnv = pA + ((pB - pA) * (k - bA)) / (bB - bA);
      if (hi ? b.high > lnv + tol : b.low < lnv - tol) {
        ok = false;
        break;
      }
    }
  }
  return ok;
}

/** The Pine's f_lr: equal highs / lows and trend lines from the swings */
function lr(S: VsState, C: Run, hi: boolean) {
  const { R } = C;
  const a = hi ? S.swH : S.swL;
  const n = a.length;
  if (n < 2) return;
  const nw = a[n - 1];
  const tolP = Math.max(R.eqTick * C.tk, 0.05 * C.atr);
  const tolR = R.eqRel * C.atr;
  let done = false;
  if (R.dEq) {
    for (let j = n - 2; j >= Math.max(0, n - 7); j--) {
      const p = a[j];
      const df = Math.abs(p.px - nw.px);
      if (!done && df <= tolR && nw.b - p.b <= 150) {
        const lv = hi ? Math.max(p.px, nw.px) : Math.min(p.px, nw.px);
        if (clean(C, hi, p.b, lv, nw.b, lv, tolR)) {
          addLv(S, C, 1, hi, true, lv, p.b, nw.b, 0, `${df <= tolP ? "EQ" : "rEQ"}${hi ? "H" : "L"}`, false);
          done = true;
        }
      }
    }
  }
  if (R.dLrl && !done && n >= 3) {
    for (let j = n - 3; j >= Math.max(0, n - 7); j--) {
      const p = a[j];
      if (!done && nw.b - p.b <= 150) {
        for (let k = j + 1; k <= n - 2; k++) {
          const m = a[k];
          const onl = p.px + ((nw.px - p.px) * (m.b - p.b)) / (nw.b - p.b);
          if (!done && Math.abs(m.px - onl) <= tolR && Math.abs(nw.px - p.px) > tolR && clean(C, hi, p.b, p.px, nw.b, nw.px, tolR)) {
            addLv(S, C, 1, hi, true, nw.px, p.b, nw.b, (nw.px - p.px) / (nw.b - p.b), "LRL", false);
            done = true;
          }
        }
      }
    }
  }
}

/** The Pine's f_oRef: the pair's extreme two bars either side of bar `b` */
function oRef(C: Run, hi: boolean, b: number): number {
  let r = NaN;
  for (let k = -2; k <= 2; k++) {
    const off = C.i - (b + k);
    if (off >= 0 && off < 400) {
      const v = hi ? C.oH[b + k] : C.oL[b + k];
      if (!Number.isNaN(v)) r = Number.isNaN(r) ? v : hi ? Math.max(r, v) : Math.min(r, v);
    }
  }
  return r;
}

/** The Pine's f_capMin: the 1m candle at minute `m` (on a 1m chart the bar itself) */
function capMin(C: Run, m: number): [number, number] {
  const b = C.bars[C.i];
  if (C.cs <= 60) return C.minDay === m ? [b.high, b.low] : [NaN, NaN];
  if (C.cs > 900) return etMinuteOfDay(b.time) === m ? [b.high, b.low] : [NaN, NaN];
  let h = NaN;
  let l = NaN;
  for (let j = indexAt(C.lower, b.time); j < C.lower.length && C.lower[j].time < b.time + C.cs; j++) {
    if (C.lower[j].time < b.time) continue;
    if (etMinuteOfDay(C.lower[j].time) === m) {
      h = C.lower[j].high;
      l = C.lower[j].low;
    }
  }
  return [h, l];
}

/** The Pine's a1m: the 1m ATR(14) [1] */
function a1mOf(S: VsState, C: Run): number {
  if (C.cs <= 60) return S.atrPrev;
  if (C.cs > 900 || !C.lower.length) return NaN;
  const b = C.bars[C.i];
  let last = -1;
  for (let j = indexAt(C.lower, b.time); j < C.lower.length && C.lower[j].time < b.time + C.cs; j++) if (C.lower[j].time >= b.time) last = j;
  return last >= 1 ? C.lowerAtr[last - 1] : NaN;
}

function sessStart(S: VsState, C: Run, s: number) {
  const b = C.bars[C.i];
  const nm = ["ASIA", "LON", "AM", "PM"][s];
  const h = addLv(S, C, 3, true, true, b.high, C.i, C.i, 0, `${nm}.H`, true);
  const l = addLv(S, C, 3, false, true, b.low, C.i, C.i, 0, `${nm}.L`, true);
  S.sessLv[s * 2] = h.uid;
  S.sessLv[s * 2 + 1] = l.uid;
}

const lvById = (S: VsState, uid: number) => (uid < 0 ? undefined : S.lvs.find((v) => v.uid === uid));

function sessUpd(S: VsState, C: Run, s: number) {
  const b = C.bars[C.i];
  const h = lvById(S, S.sessLv[s * 2]);
  const l = lvById(S, S.sessLv[s * 2 + 1]);
  if (h && b.high > h.p2) {
    h.p2 = b.high;
    h.b1 = C.i;
    h.b2 = C.i;
  }
  if (l && b.low < l.p2) {
    l.p2 = b.low;
    l.b1 = C.i;
    l.b2 = C.i;
  }
}

function sessEnd(S: VsState, s: number) {
  for (let side = 0; side <= 1; side++) {
    const v = lvById(S, S.sessLv[s * 2 + side]);
    if (v) {
      for (let i = S.lvs.length - 1; i >= 0; i--) {
        const o = S.lvs[i];
        if (o.kind === 3 && o.nm === v.nm && !o.forming && o.uid !== v.uid) S.lvs.splice(i, 1);
      }
      v.forming = false;
    }
    S.sessLv[s * 2 + side] = -1;
  }
}

// ── Gaps ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

function zMk(S: VsState, C: Run, tfs: number, dir: number, top: number, bot: number, t0: number, nm: string) {
  const z: Hz = { dir, top, bot, bi: C.i, tfs, nm, t0, tapB: -1, rejB: -1 };
  if (dir === 0) {
    for (let i = S.hzs.length - 1; i >= 0; i--) {
      const o = S.hzs[i];
      if (o.dir === 0 && o.nm === nm) S.hzs.splice(i, 1);
    }
  }
  S.hzs.push(z);
  if (dir !== 0) {
    let c = 0;
    for (const q of S.hzs) if (q.tfs === tfs && q.dir === dir) c += 1;
    if (c > C.R.hMax) {
      // over the cap the gap farthest from price goes, not the oldest: an old gap price is about to tap is the one that matters
      let fi = -1;
      let fd = -1;
      const close = C.bars[C.i].close;
      for (let i = 0; i < S.hzs.length; i++) {
        const q = S.hzs[i];
        if (q.tfs === tfs && q.dir === dir) {
          const dd = Math.abs((q.top + q.bot) / 2 - close);
          if (dd > fd) {
            fd = dd;
            fi = i;
          }
        }
      }
      if (fi >= 0) S.hzs.splice(fi, 1);
    }
  }
}

/** The Pine's f_gx: where a gap starts on the chart, the last chart bar inside the middle candle that traded back to the first candle's edge */
function gx(C: Run, tfs: number, dir: number, lvl: number, t0: number): number {
  const tm = t0 + tfs;
  let r = tm;
  const nb = Math.min(Math.ceil((3 * tfs) / C.cs) + 5, 480);
  for (let k = 0; k <= nb; k++) {
    const b = C.bars[C.i - k];
    if (!b) break;
    if (b.time >= tm && (dir === 1 ? b.low <= lvl : b.high >= lvl)) {
      r = b.time;
      break;
    }
  }
  return r;
}

/** The Pine's f_zin on the three candles closed before the one just opened */
function zin(S: VsState, C: Run, F: Feed) {
  const tfs = F.sec;
  const cl = F.closed;
  const n = cl.length - (F.self ? 1 : 0);
  if (tfs < C.cs || n < 3) return;
  const c1 = cl[n - 1];
  const c3 = cl[n - 3];
  const bu = c1.l > c3.h;
  const be = c1.h < c3.l;
  const nm = `${tfn(tfs)} FVG`;
  const minSz = tfs >= 900 ? 0 : MIN_GAP_ATR * C.atr;
  if (bu && c1.l - c3.h >= minSz) zMk(S, C, tfs, 1, c1.l, c3.h, gx(C, tfs, 1, c3.h, c3.t), nm);
  if (be && c3.l - c1.h >= minSz) zMk(S, C, tfs, -1, c3.l, c1.h, gx(C, tfs, -1, c3.l, c3.t), nm);
}

function zUpd(S: VsState, C: Run) {
  const b = C.bars[C.i];
  for (let i = S.hzs.length - 1; i >= 0; i--) {
    const z = S.hzs[i];
    if (C.i > z.bi) {
      let rm = false;
      const mid = (z.top + z.bot) / 2;
      if (z.dir === 0) rm = b.low <= mid && b.high >= mid;
      else {
        if (b.low <= z.top && b.high >= z.bot) {
          const pen = z.dir === 1 ? (z.top - b.close) / (z.top - z.bot) : (b.close - z.bot) / (z.top - z.bot);
          z.tapB = C.i;
          if (pen <= REJ_PEN / 100) z.rejB = C.i;
        }
        if (C.R.hMit === "Wick through") rm = z.dir === 1 ? b.low < z.bot : b.high > z.top;
        else rm = z.dir === 1 ? b.close < z.bot : b.close > z.top;
      }
      if (rm) S.hzs.splice(i, 1);
    }
  }
}

// ── Targets, stops, trades ───────────────────────────────────────────────────────────────────────────────────────────

function opCnt(S: VsState, d: number, px: number): number {
  let c = 0;
  for (const v of S.koPx) if (!Number.isNaN(v) && (d === 1 ? v > px : v < px)) c += 1;
  return c;
}

function tg(S: VsState, C: Run, isL: boolean, en: number, risk: number): Tgt {
  const { R } = C;
  const px: number[] = [];
  const nm: string[] = [];
  const sg: boolean[] = [];
  const bb: number[] = [];
  const thr = isL ? en + R.minR * risk : en - R.minR * risk;
  const far = (en * R.maxDist) / 100;
  for (const v of S.lvs) {
    if (v.hi === isL) {
      const val = fAt(v, C.i);
      if ((isL ? val >= thr : val <= thr) && Math.abs(val - en) <= far) {
        px.push(val);
        nm.push(lvNm(v));
        sg.push(v.strong);
        bb.push(v.b1);
      }
    }
  }
  if (R.dFvg) {
    for (const z of S.hzs) {
      const opp = z.dir === (isL ? -1 : 1) && z.tfs >= R.zTgt;
      if (opp || z.dir === 0) {
        const val = isL ? z.bot : z.top;
        if ((isL ? val >= thr && z.bot > en : val <= thr && z.top < en) && Math.abs(val - en) <= far) {
          px.push(val);
          nm.push(z.nm);
          sg.push(false);
          bb.push(NaN);
        }
      }
    }
  }
  const t: Tgt = { t1: NaN, t2: NaN, n1: "", n2: "", st: false, b1: NaN, b2: NaN };
  if (px.length) {
    // array.sort_indices: a stable sort by price
    const ix = px.map((_, k) => k).sort((p, q) => (isL ? px[p] - px[q] : px[q] - px[p]) || p - q);
    t.t1 = px[ix[0]];
    t.n1 = nm[ix[0]];
    t.st = sg[ix[0]];
    t.b1 = bb[ix[0]];
    for (let k = 1; k < ix.length; k++) {
      const c = px[ix[k]];
      if (Number.isNaN(t.t2) && Math.abs(c - t.t1) >= 0.5 * risk) {
        t.t2 = c;
        t.n2 = nm[ix[k]];
        t.b2 = bb[ix[k]];
      }
    }
  }
  return t;
}

function beOf(S: VsState, C: Run, isL: boolean, en: number, risk: number, tp1: number): { t1: number; b1: number } {
  const { R } = C;
  const r = { t1: NaN, b1: NaN };
  const near = isL ? en + 0.3 * risk : en - 0.3 * risk;
  if (R.beMode === "Level") {
    for (const v of S.lvs) {
      if (v.hi === isL) {
        const val = fAt(v, C.i);
        if ((isL ? val > near && val < tp1 : val < near && val > tp1) && (Number.isNaN(r.t1) || Math.abs(val - en) < Math.abs(r.t1 - en))) {
          r.t1 = val;
          r.b1 = v.b1;
        }
      }
    }
    const sw = isL ? S.swH[S.swH.length - 1] : S.swL[S.swL.length - 1];
    if (sw) {
      if ((isL ? sw.px > near && sw.px < tp1 : sw.px < near && sw.px > tp1) && (Number.isNaN(r.t1) || Math.abs(sw.px - en) < Math.abs(r.t1 - en))) {
        r.t1 = sw.px;
        r.b1 = sw.b;
      }
    }
  }
  if (Number.isNaN(r.t1) && R.beMode !== "Off") {
    const rb = isL ? en + R.beR * risk : en - R.beR * risk;
    if (isL ? rb < tp1 : rb > tp1) r.t1 = rb;
  }
  return r;
}

/** The Pine's f_xBar: the newest of the last 41 chart bars whose wick (or body) is at `px` */
function xBar(C: Run, isL: boolean, px: number, body: boolean): number {
  for (let k = 0; k <= 40; k++) {
    const b = C.bars[C.i - k];
    if (!b) break;
    const v = body ? (isL ? Math.min(b.open, b.close) : Math.max(b.open, b.close)) : isL ? b.low : b.high;
    if (Math.abs(v - px) < C.tk / 2) return C.i - k;
  }
  return NaN;
}

function stopOf(C: Run, e: Vev, isCon: boolean, eq: number): { sl: number; why: string; b: number } {
  const { R } = C;
  const isL = e.dir === 1;
  const buf = R.buf * C.tk;
  const m = R.stopMode === "Auto" ? (isCon ? "iFVG" : "Leg") : R.stopMode;
  if (m === "Leg") {
    const nearX = isL ? e.entry <= eq : e.entry >= eq;
    if (nearX) return { sl: isL ? e.xW - buf : e.xW + buf, b: xBar(C, isL, e.xW, false), why: "leg: the V closed near the extreme, stop beyond the V wick" };
    return { sl: isL ? e.xB - buf : e.xB + buf, b: xBar(C, isL, e.xB, true), why: "leg: the V closed far from the extreme, stop beyond the lowest V body" };
  }
  if (e.gTop - e.gBot <= R.fvgPts) return { sl: isL ? e.xW - buf : e.xW + buf, b: xBar(C, isL, e.xW, false), why: `iFVG within ${R.fvgPts} points: stop beyond the last wick` };
  return { sl: isL ? e.gBot - R.fvgOff : e.gTop + R.fvgOff, b: NaN, why: `iFVG over ${R.fvgPts} points: stop ${R.fvgOff} points beyond the gap` };
}

function tdStep(S: VsState, C: Run, t: Td) {
  const b = C.bars[C.i];
  const isL = t.dir === 1;
  const risk0 = Math.abs(t.en - t.sl0);
  const r1 = Math.abs(t.tp1 - t.en) / risk0;
  const r2 = Number.isNaN(t.tp2) ? r1 : Math.abs(t.tp2 - t.en) / risk0;
  if (isL ? b.low <= t.sl : b.high >= t.sl) {
    t.res = t.t1 ? "TP1" : t.beOn ? "BE" : "SL";
    t.r = t.t1 ? 0.5 * r1 : t.beOn ? 0 : -1;
    t.st = 1;
  } else {
    if (!t.beOn && !Number.isNaN(t.be) && (isL ? b.high >= t.be : b.low <= t.be)) {
      t.beOn = true;
      t.sl = t.en;
    }
    if (!t.t1 && (isL ? b.high >= t.tp1 : b.low <= t.tp1)) {
      t.t1 = true;
      if (Number.isNaN(t.tp2)) {
        t.res = "TP1";
        t.r = r1;
        t.st = 1;
      } else t.sl = t.en;
    }
    if (t.st === 0 && t.t1 && !Number.isNaN(t.tp2) && (isL ? b.high >= t.tp2 : b.low <= t.tp2)) {
      t.res = "TP2";
      t.r = 0.5 * r1 + 0.5 * r2;
      t.st = 1;
    }
    if (t.st === 0 && C.i - t.fillB >= MAX_BARS) {
      t.res = "timeout";
      t.r = ((b.close - t.en) * t.dir) / risk0;
      t.st = 1;
    }
  }
  if (t.st === 1) {
    t.endB = C.i;
    S.gs.nTr += 1;
    S.gs.sumR += t.r;
    if (t.r > 0.05) S.gs.nW += 1;
    else if (t.r < -0.05) S.gs.nL += 1;
    else S.gs.nB += 1;
  }
}

function sgDel(S: VsState, g: Sg) {
  if (g.td >= 0) {
    delete S.trades[g.td];
    for (let i = S.tds.length - 1; i >= 0; i--) if (S.tds[i] === g.td) S.tds.splice(i, 1);
  }
}

function dropSg(S: VsState, id: number) {
  for (let i = S.sgs.length - 1; i >= 0; i--) {
    const g = S.sgs[i];
    if (g.td >= 0 && g.td === id) {
      sgDel(S, g);
      S.sgs.splice(i, 1);
    }
  }
}

// ── SMT ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

function smOn(C: Run, g: Sg, m: SmMk) {
  const has = m.rank === 0 ? g.k0 : g.k1;
  if (g.dir === m.dir && !has && m.b.t <= g.tm && g.tm - m.b.t <= C.smWinS) {
    g.smt.push(m);
    if (m.rank === 0) g.k0 = true;
    else g.k1 = true;
  }
}

function smStore(S: VsState, C: Run, l: SmLy, dir: number, a: SmSw, b: SmSw, tip: string) {
  const m: SmMk = { a: { price: a.price, t: a.t }, b: { price: b.price, t: b.t }, dir, rank: l.rank, tag: l.tag, tip };
  S.smMk.push(m);
  if (S.smMk.length > 40) S.smMk.shift();
  for (const g of S.sgs) smOn(C, g, m);
}

/** A setup just drawn: attach the latest marks that came before it */
function smAttach(S: VsState, C: Run, g: Sg) {
  if (C.R.smtLn) for (let i = S.smMk.length - 1; i >= 0; i--) smOn(C, g, S.smMk[i]);
}

/** A new swing against the previous one on the same side: one symbol breaks it, the other does not */
function smNew(S: VsState, C: Run, l: SmLy, dir: number, price: number, pairPrice: number, t: number): boolean {
  const atHigh = dir === -1;
  let found = false;
  const cur: SmSw = { price, pairPrice, t, used: false };
  const prev = atHigh ? l.lastHigh : l.lastLow;
  if (prev && !Number.isNaN(pairPrice) && !Number.isNaN(prev.pairPrice) && t - prev.t <= l.maxGap && !prev.used) {
    const chartBroke = atHigh ? price > prev.price : price < prev.price;
    const pairBroke = atHigh ? pairPrice > prev.pairPrice : pairPrice < prev.pairPrice;
    if (chartBroke !== pairBroke) {
      found = true;
      cur.used = true;
      const broke = atHigh ? " higher high " : " lower low ";
      const held = atHigh ? " lower high " : " higher low ";
      const p = (x: number) => formatPrice(x, C.symbol);
      const tip = `${atHigh ? "Bearish" : "Bullish"} SMT [${l.tag}]\n${C.root}${chartBroke ? broke : held}${p(prev.price)} > ${p(price)}\n${C.pairNm}${pairBroke ? broke : held}${p(prev.pairPrice)} > ${p(pairPrice)}`;
      if (t >= C.startTime) smStore(S, C, l, dir, prev, cur, tip);
    }
  }
  if (atHigh) l.lastHigh = cur;
  else l.lastLow = cur;
  return found;
}

// ── f_ev: a V-shape read ─────────────────────────────────────────────────────────────────────────────────────────────

function ev(S: VsState, C: Run, e: Vev) {
  const { R, bars } = C;
  const gs = S.gs;
  const b = bars[C.i];
  const d = e.dir;
  const isL = d === 1;
  const bi = C.i;
  const dirOk = R.dir === "Both" || (R.dir === "Long" && isL) || (R.dir === "Short" && !isL);
  const dup = gs.sigBar === bi && gs.sigDir === d;
  const busy = R.entOn && R.oneTd && S.tds.length > 0;
  if (dirOk && !dup && busy) gs.pLast = `${tfn(e.tfs)} ${isL ? "long" : "short"} ${hhmm(b.time)} skipped, a trade is open`;
  if (!(dirOk && !dup && !busy)) return;
  const tol = Z_NEAR * e.a;
  const span = Math.ceil(((e.ext ? 4 : 3) * e.tfs) / C.cs);
  const tfnm = tfn(e.tfs);
  let revRej = false;
  let conRej = false;
  let revNm = "";
  let conNm = "";
  let cz: Hz | null = null;
  let rzR: Hz | null = null;
  for (const z of S.hzs) {
    if (z.dir === d && z.rejB !== -1 && bi - z.rejB <= C.nRejB + span && e.xW <= z.top + tol && e.xW >= z.bot - tol) {
      if (z.tfs >= R.rvLo && z.tfs <= R.rvHi) {
        revRej = true;
        revNm = z.nm;
        rzR = z;
      }
      if (z.tfs >= R.cnLo && z.tfs <= R.cnHi) {
        conRej = true;
        conNm = z.nm;
        cz = z;
      }
    }
  }
  let spons = false;
  if (cz) for (const y of S.hzs) if (y.dir === d && y.tfs >= 900 && y.top >= cz.bot && y.bot <= cz.top) spons = true;
  const sb = isL ? gs.sbL : gs.sbH;
  const swOk = sb !== -1 && bi - sb <= C.nSwB + span;
  const swNm = isL ? gs.snL : gs.snH;
  const smt = swOk && (isL ? gs.smtL : gs.smtH);
  // ta.highest / ta.lowest over the leg (na until the chart holds that many bars)
  let legHi = NaN;
  let legLo = NaN;
  if (bi - C.nLegB + 1 >= 0) {
    legHi = -Infinity;
    legLo = Infinity;
    for (let j = bi - C.nLegB + 1; j <= bi; j++) {
      if (bars[j].high > legHi) legHi = bars[j].high;
      if (bars[j].low < legLo) legLo = bars[j].low;
    }
  }
  let hh = PD_MODE === "Day" ? S.dayHi : legHi;
  let ll = PD_MODE === "Day" ? S.dayLo : legLo;
  if (isL) ll = Math.min(ll, e.xW);
  else hh = Math.max(hh, e.xW);
  const eq = (hh + ll) / 2;
  const pdOk = !Number.isNaN(eq) && (isL ? e.entry <= eq : e.entry >= eq);
  const biasOk = e.trd === d || (R.bias15On && S.bias15 === d);
  const opn = opCnt(S, d, e.entry);
  const rvP = (revRej ? 1 : 0) + (swOk ? 1 : 0) + (pdOk ? 1 : 0);
  const cnP = (conRej ? 1 : 0) + (biasOk ? 1 : 0);
  const revC = R.revOn && rvP === 3;
  const conC = R.conOn && cnP === 2;
  let cand = revC || conC;
  let isCon = conC && !revC;
  if (!cand) isCon = R.conOn && (!R.revOn || cnP / 2 >= rvP / 3);
  if (cand && R.reqSmt && !isCon && !smt) cand = false;
  if (cand && R.opReq && opn === 0) cand = false;
  let tp: { sl: number; why: string; b: number } | null = null;
  let tgt: Tgt | null = null;
  let risk = NaN;
  let beLv = NaN;
  let beB = NaN;
  let tgOk = false;
  let slOk = false;
  if (cand || R.showInc) {
    tp = stopOf(C, e, isCon, eq);
    risk = Math.abs(e.entry - tp.sl);
    slOk = risk >= R.minStop && (isL ? tp.sl < e.entry : tp.sl > e.entry);
    if (slOk) {
      tgt = tg(S, C, isL, e.entry, risk);
      if (Number.isNaN(tgt.t1) && R.tighten) {
        const t0 = tg(S, C, isL, e.entry, R.minStop);
        if (!Number.isNaN(t0.t1)) {
          const r2 = Math.abs(t0.t1 - e.entry) / R.minR;
          if (r2 >= R.minStop && r2 < risk) {
            tp.sl = isL ? e.entry - r2 : e.entry + r2;
            tp.b = NaN;
            tp.why = `${tp.why} (tightened to ${R.minR}R of the nearest draw)`;
            risk = r2;
            tgt = tg(S, C, isL, e.entry, risk);
          }
        }
      }
      tgOk = !Number.isNaN(tgt.t1);
    }
    if (tgOk && tgt) {
      const bt = beOf(S, C, isL, e.entry, risk, tgt.t1);
      beLv = bt.t1;
      beB = bt.b1;
    }
  }
  const q1 = e.dispOk;
  const q2 = e.eOk;
  const q3 = e.wickOk;
  const q4 = e.erv >= ER_MIN || (revRej && swOk);
  let q5 = true;
  if (R.blk && tgOk && tgt) {
    for (const z of S.hzs) if (z.dir === -d && z.tfs >= R.blkTf && (isL ? z.bot > e.entry && z.bot < tgt.t1 : z.top < e.entry && z.top > tgt.t1)) q5 = false;
  }
  const strongT = tgOk && !!tgt && tgt.st;
  const q6 = !C.inOpenWait && (!R.winOn || C.inWin || (R.outside && strongT));
  const q7 = !e.ext || strongT;
  const fails = [q1, q2, q3, q4, q5, q6, q7].filter((q) => !q).length;
  const gOk = (R.minGrade === "A" && fails === 0) || (R.minGrade === "B" && fails <= 1) || (R.minGrade === "C" && fails <= 2);
  const grade = !cand || !tgOk ? "-" : fails === 0 ? "A" : fails === 1 ? "B" : fails === 2 ? "C" : "D";
  const full = cand && tgOk && gOk;
  // the panel's last line: what became of the latest V, so a skipped one is never a mystery
  const missL = `${q1 ? "" : " displacement"}${q2 ? "" : " 2nd candle"}${q3 ? "" : " wick"}${q4 ? "" : " chop"}${q5 ? "" : " gap in path"}${q6 ? "" : " time"}${q7 ? "" : " extended"}`;
  const whyL = full
    ? "taken"
    : !cand
      ? `checklist ${isCon ? `${cnP}/2 no${conRej ? "" : " LTF gap"}${biasOk ? "" : " bias"}` : `${rvP}/3 no${revRej ? "" : " HTF gap"}${swOk ? "" : " sweep"}${pdOk ? "" : " side"}`}`
      : !slOk
        ? "stop too small"
        : !tgOk
          ? "no target"
          : `grade ${grade} (${missL.trim()})`;
  gs.pLast = `${tfnm} ${isL ? "long" : "short"} ${hhmm(b.time)} ${whyL}`;
  const upd = full || !gs.hasFull;
  if (upd) {
    gs.hasFull = gs.hasFull || full;
    gs.pModel = isCon ? "Continuation" : "Reversal";
    gs.pStat = full ? (isL ? "Long" : "Short") : "Incomplete";
    gs.pGrade = grade;
    gs.pBias = e.trd !== 0 ? e.trd : S.bias15;
    gs.pNm = [];
    gs.pVal = [];
    const row = (n: string, v: number) => {
      gs.pNm.push(n);
      gs.pVal.push(v);
    };
    if (isCon) {
      row("LTF rejection", conRej ? 1 : 0);
      row("V shape", 1);
      row("Obvious bias", biasOk ? 1 : 0);
      row("Clear targets", tgOk ? 1 : cand ? 0 : 2);
      row("HTF sponsored", spons ? 1 : 2);
    } else {
      row("HTF rejection", revRej ? 1 : 0);
      row("Liquidity sweep", swOk ? 1 : 0);
      row(isL ? "Discount" : "Premium", pdOk ? 1 : 0);
      row("V shape", 1);
      row("Clear targets", tgOk ? 1 : cand ? 0 : 2);
      row("SMT", C.smtOk ? (smt ? 1 : 0) : 2);
    }
  }
  let note = "";
  if (full || R.showInc) {
    note = `${isL ? "long " : "short "}${isCon ? "continuation" : "reversal"}${e.ext ? " (extended)" : ""} · grade ${grade}`;
    note += `\n${isCon ? `LTF rejection: ${conRej ? conNm : "no"}` : `HTF rejection: ${revRej ? revNm : "no"}`}`;
    if (!isCon) {
      note += `\nsweep: ${swOk ? `${isL ? "sellside " : "buyside "}${swNm}` : "none"}`;
      note += `\n${isL ? "discount" : "premium"}: ${pdOk ? "yes" : "no"}`;
    } else note += `\nbias: ${biasOk ? "with the trade" : "not clear"}`;
    if (tgOk && tgt) note += `\ntargets: ${tgt.n1} ${hash(Math.abs(tgt.t1 - e.entry) / risk, 1)}R${Number.isNaN(tgt.t2) ? "" : `, ${tgt.n2} ${hash(Math.abs(tgt.t2 - e.entry) / risk, 1)}R`}`;
    const miss = `${q1 ? "" : " displacement"}${q2 ? "" : " second-candle"}${q3 ? "" : " wick"}${q4 ? "" : " chop"}${q5 ? "" : " gap-in-path"}${q6 ? "" : " time"}${q7 ? "" : " extended"}`;
    if (miss !== "") note += `\nmisses:${miss}`;
    note += `\n\n${CR}`;
  }
  if (R.showInc && !full) {
    let why = "Incomplete setup:";
    if (isCon) {
      if (!conRej) why += "\nNo delivery off LTF gap";
      if (!biasOk) why += "\nNo clear bias";
    } else {
      if (!revRej) why += "\nNo delivery off HTF gap";
      if (!swOk) why += "\nNo liquidity sweep";
      if (!pdOk) why += `\n${isL ? "Not in discount" : "Not in premium"}`;
      if (R.reqSmt && !smt) why += "\nNo SMT";
    }
    if (R.opReq && opn === 0) why += "\nPrice not beyond a key open";
    if (!slOk) why += "\nStop too small";
    else if (!tgOk) why += "\nNo DOL";
    if (!q1) why += "\nWeak displacement";
    if (!q2) why += "\nSecond candle strong against";
    if (!q3) why += "\nBig rejection wick";
    if (!q4) why += "\nChoppy price";
    if (!q5) why += "\nOpposing gap in the path";
    if (!q6) why += `\n${C.inOpenWait ? "Right after the 9:30 open" : "Outside the trade window"}`;
    if (!q7) why += "\nExtended V without a strong DOL";
    if (why === "Incomplete setup:") why += "\nGrade below the minimum";
    note = `${why}\n\n${note}`;
  }
  if (!(full || (R.showInc && slOk)) || !tp) return;
  const inc = !full;
  const sig = `${tfnm} ${isCon ? "CONT" : "REV"}${e.ext ? " EXT" : ""}`;
  const sg: Sg = { dir: d, tm: b.time, k0: false, k1: false, smt: [], lb: null, bx: null, zb: null, td: -1 };
  smAttach(S, C, sg);
  if (R.fvgOn) sg.bx = { t0: e.tL, top: e.gTop, t1: b.time, bot: e.gBot };
  if (inc || (R.entOn && (!R.oneTd || S.tds.length === 0))) {
    gs.nid += 1;
    const cn = C.pv > 0 ? Math.floor(R.risk / (risk * C.pv)) : 0;
    const t = tgt!;
    const td: Td = {
      id: gs.nid,
      dir: d,
      sig,
      en: e.entry,
      sl0: tp.sl,
      slDraw: tp.sl,
      sl: tp.sl,
      be: beLv,
      tp1: t?.t1 ?? NaN,
      tp2: t?.t2 ?? NaN,
      n: cn,
      fillB: bi,
      endB: NaN,
      st: 0,
      beOn: false,
      t1: false,
      r: 0,
      inc,
      slB: tp.b,
      tp1B: t?.b1 ?? NaN,
      tp2B: t?.b2 ?? NaN,
      beB,
      res: "",
      note,
    };
    S.trades[td.id] = td;
    if (!inc) S.tds.push(td.id);
    sg.td = td.id;
  }
  if (sg.td < 0) sg.lb = { x: bi, y: isL ? b.low : b.high, text: `${tfnm} V${e.ext ? "x" : ""}`, isL, note };
  const rz = isCon ? cz : rzR;
  if (R.minimal && rz) sg.zb = { t0: rz.t0, top: rz.top, t1: b.time, bot: rz.bot, nm: rz.nm };
  S.sgs.push(sg);
  while (S.sgs.length > (R.past ? R.max : 1)) sgDel(S, S.sgs.shift()!);
  if (full) {
    if (R.a[V_SEC.indexOf(e.tfs)]) {
      const kind = isCon ? "continuation" : "reversal";
      S.alerts.push({
        id: `vshapes:${C.root}:${b.time}:${e.tfs}:${d}`,
        dir: isL ? 1 : -1,
        text: `VShapeS+ ${C.root} · ${Math.trunc(e.tfs / 60)}m ${kind} ${isL ? "long" : "short"} · entry ${formatPrice(e.entry, C.symbol)}`,
        at: b.time,
      });
      if (S.alerts.length > 20) S.alerts.shift();
    }
    if (!isCon) {
      if (isL) gs.sbL = -1;
      else gs.sbH = -1;
    }
  }
  gs.sigBar = bi;
  gs.sigDir = d;
}

// ── One bar ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function stepBar(S: VsState, C: Run, i: number) {
  const { bars, R, cs } = C;
  const b = bars[i];
  C.i = i;
  C.minDay = etMinuteOfDay(b.time);
  // ta.atr(14) on the chart
  const prev = bars[i - 1];
  const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : b.high - b.low;
  S.atrPrev = S.atr;
  if (S.trN < 14) {
    S.trSum += tr;
    S.trN += 1;
    if (S.trN === 14) S.atr = S.trSum / 14;
  } else S.atr = (S.atr * 13 + tr) / 14;
  C.atr = S.atr;

  // The candles request.security reads
  const vs: (Vev | null)[] = [null, null, null, null, null];
  for (let k = 0; k < 5; k++) {
    const ok = R.t[k] && V_SEC[k] >= cs;
    if (!ok) continue;
    const r = feedStep(S.vF[k], b, cs);
    if (r.closed && r.exact) vs[k] = vsOf(S.vF[k], V_SEC[k], R, C.tk);
  }
  const zNew: boolean[] = S.zF.map((F) => F.sec >= cs && feedStep(F, b, cs).opened);
  if (feedStep(S.bF, b, cs).opened) S.bias15 = S.bF.vis.trend;
  const hOpen = feedStep(S.hF, b, cs).opened && S.hF.vis.n >= 3;
  const hsH = S.hF.vis.pivH;
  const hsL = S.hF.vis.pivL;
  const hsT = S.hF.vis.pivT;
  if (feedStep(S.dF, b, cs).opened && S.dF.closed.length) {
    const c = S.dF.closed[S.dF.closed.length - 1];
    S.pdh = c.h;
    S.pdl = c.l;
  }
  if (feedStep(S.wF, b, cs).opened && S.wF.closed.length) {
    const c = S.wF.closed[S.wF.closed.length - 1];
    S.pwh = c.h;
    S.pwl = c.l;
  }

  C.inWin = inS(C.minDay, R.win);
  C.inOpenWait = R.openWait > 0 && C.minDay >= NYTZ_OPEN && C.minDay < NYTZ_OPEN + R.openWait;
  const inView = i >= C.start;

  // SMT lines: two swings where this symbol and the pair disagree (every bar, as the Pine runs them)
  const smHtfOn = R.smtHtf && C.smHas && R.smtHtfTf > cs;
  const smOpen = feedStep(S.smF, b, cs).opened;
  while (S.pairPtr < C.pair.length && C.pair[S.pairPtr].time <= b.time) feedStep(S.spF, C.pair[S.pairPtr++], cs);
  if (R.smtLn && C.smHas) {
    const n = R.smLen;
    const smPh = pivot((j) => bars[j].high, i, n, true);
    const smPl = pivot((j) => bars[j].low, i, n, false);
    const smWin = Math.min(SM_PW, n);
    const smPx = (atHigh: boolean) => {
      let e = NaN;
      for (let k = n - smWin; k <= n + smWin; k++) {
        const v = (atHigh ? C.oH : C.oL)[i - k];
        if (v !== undefined && !Number.isNaN(v)) e = Number.isNaN(e) ? v : atHigh ? Math.max(e, v) : Math.min(e, v);
      }
      return e;
    };
    const smT = bars[i - n]?.time ?? NaN;
    if (!Number.isNaN(smPh)) smNew(S, C, S.smCh, -1, smPh, smPx(true), smT);
    if (!Number.isNaN(smPl)) smNew(S, C, S.smCh, 1, smPl, smPx(false), smT);
    if (smHtfOn && smOpen) {
      // the last closed HTF candle: a pivot of 3 either side confirmed at it, and the pair's extreme over the pivot candle and one either side
      const cl = S.smF.closed;
      const m = cl.length;
      const smHH = pivot((j) => cl[j].h, m - 1, SM_HLEN, true);
      const smHL = pivot((j) => cl[j].l, m - 1, SM_HLEN, false);
      const smHT = cl[m - 1 - SM_HLEN]?.t ?? NaN;
      const pc = S.spF.closed.filter((c) => c.t < (S.smF.cur?.t ?? Infinity));
      const pm = pc.length;
      const w = Math.min(SM_PW, SM_HLEN);
      // ta.highest(high, 2w + 1)[len - w + 1] on the pair's candles, [1] its last closed
      let smHPH = -Infinity;
      let smHPL = Infinity;
      for (let k = SM_HLEN - w + 1; k <= SM_HLEN + w + 1; k++) {
        const c = pc[pm - k];
        if (!c) {
          smHPH = NaN;
          smHPL = NaN;
          break;
        }
        smHPH = Math.max(smHPH, c.h);
        smHPL = Math.min(smHPL, c.l);
      }
      // the chart bar that holds the higher timeframe wick
      const wick = (atHigh: boolean, price: number) => {
        const back = Math.min(Math.trunc(((SM_HLEN + 2) * R.smtHtfTf) / cs), 480);
        for (let k = 0; k <= back; k++) {
          const x = bars[i - k];
          if (!x) break;
          if (x.time >= smHT && x.time < smHT + R.smtHtfTf && (atHigh ? x.high === price : x.low === price)) return x.time;
        }
        return smHT;
      };
      if (!Number.isNaN(smHH)) smNew(S, C, S.smHt, -1, smHH, smHPH, wick(true, smHH));
      if (!Number.isNaN(smHL)) smNew(S, C, S.smHt, 1, smHL, smHPL, wick(false, smHL));
    }
  }

  // The day's high and low since the last break
  const brkNow = i > 0 && b.time - prev.time >= 45 * 60 && b.time - prev.time > 3 * cs;
  const dayCh = i > 0 && etCalendarDay(b.time) !== etCalendarDay(prev.time);
  if (brkNow || Number.isNaN(S.dayHi)) {
    S.dayHi = b.high;
    S.dayLo = b.low;
  } else {
    S.dayHi = Math.max(S.dayHi, b.high);
    S.dayLo = Math.min(S.dayLo, b.low);
  }
  const changed = (now: number, before: number) => !Number.isNaN(now) && !Number.isNaN(before) && now !== before;
  const pdhCh = changed(S.pdh, S.pdhPrev);
  const pdlCh = changed(S.pdl, S.pdlPrev);
  const pwhCh = changed(S.pwh, S.pwhPrev);
  const pwlCh = changed(S.pwl, S.pwlPrev);
  S.pdhPrev = S.pdh;
  S.pdlPrev = S.pdl;
  S.pwhPrev = S.pwh;
  S.pwlPrev = S.pwl;
  const prevMinDay = S.prevMinDay;
  S.prevMinDay = C.minDay;

  if (!inView) {
    S.processed = i;
    return;
  }
  const gs = S.gs;
  const ph = pivot((j) => bars[j].high, i, R.swN, true);
  const pl = pivot((j) => bars[j].low, i, R.swN, false);
  if (!Number.isNaN(ph)) {
    S.swH.push({ px: ph, b: i - R.swN });
    if (S.swH.length > SW_CAP) S.swH.shift();
    if (R.dLtf) addLv(S, C, 0, true, false, ph, i - R.swN, i - R.swN, 0, "swing", false);
    lr(S, C, true);
  }
  if (!Number.isNaN(pl)) {
    S.swL.push({ px: pl, b: i - R.swN });
    if (S.swL.length > SW_CAP) S.swL.shift();
    if (R.dLtf) addLv(S, C, 0, false, false, pl, i - R.swN, i - R.swN, 0, "swing", false);
    lr(S, C, false);
  }

  if (R.dKey) {
    if (pdhCh) setKey(S, C, 2, "PDH", true, S.pdh);
    if (pdlCh) setKey(S, C, 2, "PDL", false, S.pdl);
  }
  if (R.dWk) {
    if (pwhCh) setKey(S, C, 2, "PWH", true, S.pwh);
    if (pwlCh) setKey(S, C, 2, "PWL", false, S.pwl);
  }

  if (R.dHtf && hOpen && !Number.isNaN(hsT)) {
    const hb = Math.max(0, i - Math.trunc((b.time - hsT) / cs));
    const hn = tfn(R.htfSw);
    if (!Number.isNaN(hsH)) addLv(S, C, 5, true, false, hsH, hb, hb, 0, `${hn} H`, false);
    if (!Number.isNaN(hsL)) addLv(S, C, 5, false, false, hsL, hb, hb, 0, `${hn} L`, false);
  }

  if (R.dSess) {
    for (let s = 0; s <= 3; s++) {
      const cur = inS(C.minDay, R.sess[s]);
      const was = S.sessWas[s];
      if (cur && !was) sessStart(S, C, s);
      else if (cur) sessUpd(S, C, s);
      else if (was) sessEnd(S, s);
      S.sessWas[s] = cur;
    }
  }

  if (R.d930 && (cs > 60 || C.minDay === 570)) {
    const [h930, l930] = capMin(C, 570);
    if (!Number.isNaN(h930)) {
      setKey(S, C, 4, "9:30 H", true, h930);
      setKey(S, C, 4, "9:30 L", false, l930);
    }
  }
  if (R.dData && R.dataT.length && (cs > 60 || R.dataT.includes(C.minDay))) {
    const a1m = a1mOf(S, C);
    for (const m of R.dataT) {
      const [dh, dl] = capMin(C, m);
      if (!Number.isNaN(dh) && !Number.isNaN(a1m) && dh - dl >= R.dataMin * a1m) {
        setKey(S, C, 4, `${hm(m)} H`, true, dh);
        setKey(S, C, 4, `${hm(m)} L`, false, dl);
      }
    }
  }

  if (R.opOn && R.opTimes.length) {
    if (dayCh) for (let k = 0; k < S.koPx.length; k++) S.koPx[k] = NaN;
    for (let k = 0; k < R.opTimes.length; k++) {
      const m = R.opTimes[k];
      if (C.minDay >= m && (i === 0 || prevMinDay < m || dayCh) && Number.isNaN(S.koPx[k])) {
        S.koPx[k] = b.open;
        S.koLn = S.koLn.filter((o) => o.m !== m);
        if (!R.minimal) S.koLn.push({ x: i, p: b.open, m });
      }
    }
  }

  if (R.dGap && brkNow) {
    const gH = Math.max(b.open, prev.close);
    const gL = Math.min(b.open, prev.close);
    if (gH - gL >= 0.3 * C.atr) zMk(S, C, 0, 0, gH, gL, b.time, b.time - prev.time > 36 * 3600 ? "NWOG" : "NDOG");
  }

  for (let k = 0; k < S.zF.length; k++) if (zNew[k]) zin(S, C, S.zF[k]);

  let swHiNow = false;
  let swLoNow = false;
  let nmHi = "";
  let nmLo = "";
  let stHi = false;
  let stLo = false;
  let smHi = false;
  let smLo = false;
  for (let j = S.lvs.length - 1; j >= 0; j--) {
    const v = S.lvs[j];
    if (!v.forming && v.b2 < i) {
      const lvp = v.sl === 0 ? v.p2 : fAt(v, i);
      const sw = v.hi ? b.high > lvp : b.low < lvp;
      if (sw) {
        if (v.kind !== 0 || SWP_INT) {
          let sm = false;
          if (C.smtOk && v.kind <= 1 && i - v.b2 < 380) {
            const rp = oRef(C, v.hi, v.b2);
            const onow = v.hi ? C.oH[i] : C.oL[i];
            sm = !Number.isNaN(rp) && !Number.isNaN(onow) && (v.hi ? onow <= rp : onow >= rp);
          }
          if (v.hi) {
            if (!swHiNow || (v.strong && !stHi)) {
              nmHi = v.nm;
              stHi = v.strong;
            }
            swHiNow = true;
            smHi = smHi || sm;
          } else {
            if (!swLoNow || (v.strong && !stLo)) {
              nmLo = v.nm;
              stLo = v.strong;
            }
            swLoNow = true;
            smLo = smLo || sm;
          }
        }
        if (R.keepSw && (v.kind !== 0 || R.drawSw) && !R.minimal) {
          S.kept.push({ b1: v.b1, p1: v.p2 - v.sl * (v.b2 - v.b1), b2: i, p2: lvp, hi: v.hi });
          if (S.kept.length > 500) S.kept.shift();
        }
        S.lvs.splice(j, 1);
      }
    }
  }
  if (swHiNow) {
    if (gs.sbH === -1 || i - gs.sbH > C.nSwB || stHi || !gs.ssH) {
      gs.sbH = i;
      gs.snH = nmHi;
      gs.ssH = stHi;
      gs.smtH = smHi;
    }
    gs.lastSw = `buyside · ${nmHi}`;
  }
  if (swLoNow) {
    if (gs.sbL === -1 || i - gs.sbL > C.nSwB || stLo || !gs.ssL) {
      gs.sbL = i;
      gs.snL = nmLo;
      gs.ssL = stLo;
      gs.smtL = smLo;
    }
    gs.lastSw = `sellside · ${nmLo}`;
  }

  zUpd(S, C);

  for (let j = S.tds.length - 1; j >= 0; j--) {
    const t = S.trades[S.tds[j]];
    if (t && i > t.fillB) {
      tdStep(S, C, t);
      if (t.st === 1) {
        S.tds.splice(j, 1);
        if ((R.delSl && t.res === "SL") || (R.delBe && t.res === "BE")) dropSg(S, t.id);
      }
    }
  }

  for (let k = 4; k >= 0; k--) {
    const v = vs[k];
    if (v) ev(S, C, v);
  }
  S.processed = i;
}

/** The lookback's first bar: counted back from the newest bar to the hour, so it moves once an hour */
export function lookbackStart(bars: readonly Bar[], lb: string): number {
  const days = lb === "1 Day" ? 1 : lb === "3 Days" ? 3 : lb === "1 Week" ? 7 : lb === "2 Weeks" ? 14 : 0;
  if (!days) return recentStart(bars);
  const cut = Math.floor((bars[bars.length - 1].time - days * 86400) / 3600) * 3600;
  return bars[0].time >= cut ? 0 : indexAt(bars, cut);
}

/** The pair's high and low on each chart bar, as request.security on the chart's timeframe holds the last value */
function alignPair(bars: readonly Bar[], pair: readonly Bar[]): { oH: Float64Array; oL: Float64Array } {
  const oH = new Float64Array(bars.length).fill(NaN);
  const oL = new Float64Array(bars.length).fill(NaN);
  let p = 0;
  let h = NaN;
  let l = NaN;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].time;
    while (p < pair.length && pair[p].time <= t) {
      if (pair[p].time === t) {
        h = pair[p].high;
        l = pair[p].low;
      }
      p++;
    }
    oH[i] = h;
    oL[i] = l;
  }
  return { oH, oL };
}

function atrSeries(bars: readonly Bar[]): Float64Array {
  const a = new Float64Array(bars.length).fill(NaN);
  let n = 0;
  let sum = 0;
  let v = NaN;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    const tr = p ? Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close)) : b.high - b.low;
    if (n < 14) {
      sum += tr;
      n += 1;
      if (n === 14) v = sum / 14;
    } else v = (v * 13 + tr) / 14;
    a[i] = v;
  }
  return a;
}

export interface VsRunInput {
  bars: Bar[];
  timeframe: Timeframe;
  symbol: SymbolInfo;
  params: Params;
  pair?: readonly Bar[];
  lower?: readonly Bar[];
  forming?: boolean;
  key?: string;
  start?: number;
}

/** Runs the Pine's bar loop: every bar for the warm-up, its main block from the lookback's start (closed bars only) */
export function vshapesRun(input: VsRunInput): VsState {
  const { bars, timeframe, symbol, params } = input;
  const R = rulesOf(params);
  const cs = timeframeSeconds(timeframe);
  const start = input.start ?? lookbackStart(bars, R.lb);
  const pairNm = pairOf(symbol.symbol, params);
  const pair = pairNm ? (input.pair ?? []) : [];
  const smHas = pairNm !== "";
  const { oH, oL } = alignPair(bars, pair);
  const lower = cs > 60 && cs <= 900 ? (input.lower ?? []) : [];
  const fb = (mins: number) => Math.max(1, Math.ceil((mins * 60) / cs));
  const C: Run = {
    bars,
    R,
    start,
    startTime: bars[start]?.time ?? 0,
    cs,
    tk: symbol.tickSize,
    pv: symbol.tickValue / symbol.tickSize,
    root: symbol.symbol,
    pairNm,
    smHas,
    smtOk: R.smtOn && smHas,
    pair,
    oH,
    oL,
    lower,
    lowerAtr: atrSeries(lower),
    symbol,
    nRejB: fb(REJ_MIN),
    nSwB: fb(SWEEP_MIN),
    nLegB: fb(LEG_MIN),
    nOpB: fb(R.opLen),
    i: 0,
    minDay: 0,
    atr: NaN,
    inWin: false,
    inOpenWait: false,
    smWinS: SWEEP_MIN * 60 + 900,
  };
  const engine = {
    create: () => emptyState(C),
    clone: cloneState,
    step: (S: VsState, i: number, live: boolean) => {
      if (live && input.forming) return;
      stepBar(S, C, i);
    },
    // The pair's bar for the same minute may come a moment later than the chart's
    isFinal: (index: number) => !pair.length || index <= bars.length - 3,
  };
  if (input.key) return runIncremental(input.key, bars, 0, engine);
  const S = engine.create();
  for (let i = 0; i < bars.length; i++) engine.step(S, i, i === bars.length - 1);
  return S;
}

// ── Inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const G_SIG = "Signal Settings";
const G_ALERT = "Setup Alerts";
const G_CTX = "Context";
const G_DOL = "Draws on Liquidity";
const G_SES = "Sessions";
const G_OPN = "Key Opens";
const G_FVG = "FVG";
const G_TRD = "Trade";
const G_TIM = "Time";
const G_SMT = "SMT";
const G_DSP = "Display";
const G_CLR = "Colors";
const opts = (...v: string[]) => v.map((value) => ({ value, label: value }));
const TFS = [
  { value: "1m", label: "1m" },
  { value: "2m", label: "2m" },
  { value: "3m", label: "3m" },
  { value: "4m", label: "4m" },
  { value: "5m", label: "5m" },
  { value: "15m", label: "15m" },
  { value: "30m", label: "30m" },
  { value: "1h", label: "1H" },
  { value: "4h", label: "4H" },
  { value: "1D", label: "1D" },
];
const PAIRS = ["NQ", "ES", "YM", "RTY", "MNQ", "MES", "MYM", "M2K", "CL", "MCL", "RB", "HO", "GC", "MGC", "SI"];

const inputs: InputSpec[] = [
  { key: "t1", label: "1m", type: "boolean", group: G_SIG },
  { key: "t2", label: "2m", type: "boolean", group: G_SIG },
  { key: "t3", label: "3m", type: "boolean", group: G_SIG },
  { key: "t4", label: "4m", type: "boolean", group: G_SIG },
  { key: "t5", label: "5m", type: "boolean", group: G_SIG, hint: "use a 1m chart for all five setup timeframes" },
  { key: "revOn", label: "Reversals", type: "boolean", group: G_SIG },
  {
    key: "conOn",
    label: "Continuations",
    type: "boolean",
    group: G_SIG,
    hint: "reversal: a rejection from a higher timeframe gap, a liquidity sweep and the right side of the range. continuation: a rejection from a lower timeframe gap with the trend already running the same way. both end in a V-shape towards a clear draw on liquidity",
  },
  { key: "extOn", label: "Extended V-shapes", type: "boolean", group: G_SIG, hint: "the fourth candle closes through the gap. the third candle must not close inside it, and the first target has to be a strong draw on liquidity" },
  { key: "dir", label: "Bias", type: "select", group: G_SIG, options: opts("Both", "Long", "Short") },
  { key: "minGrade", label: "Min grade", type: "select", group: G_SIG, options: opts("A", "B", "C"), hint: "A: every quality condition passes. B: one may miss. C: two may miss" },

  { key: "a1", label: "1m", type: "boolean", group: G_ALERT },
  { key: "a2", label: "2m", type: "boolean", group: G_ALERT },
  { key: "a3", label: "3m", type: "boolean", group: G_ALERT },
  { key: "a4", label: "4m", type: "boolean", group: G_ALERT },
  { key: "a5", label: "5m", type: "boolean", group: G_ALERT, hint: "choose which confirmed setup timeframes can alert. enable those timeframes in Signal Settings too" },

  { key: "rvLo", label: "Reversal gaps from", type: "select", group: G_CTX, options: TFS },
  { key: "rvHi", label: "to", type: "select", group: G_CTX, options: TFS },
  { key: "cnLo", label: "Continuation gaps from", type: "select", group: G_CTX, options: TFS },
  { key: "cnHi", label: "to", type: "select", group: G_CTX, options: TFS },
  { key: "bias15", label: "Bias from", type: "boolean", group: G_CTX },
  { key: "biasTf", label: "Bias timeframe", type: "select", group: G_CTX, options: TFS, hint: "continuations also accept this timeframe's swing structure as the trend" },
  { key: "blk", label: "Opposing gap in the path", type: "boolean", group: G_CTX },
  { key: "blkTf", label: "Opposing gap timeframe", type: "select", group: G_CTX, options: TFS, hint: "an unmitigated opposing gap of this timeframe or higher between the entry and the first target lowers the grade" },

  { key: "smtOn", label: "SMT", type: "boolean", group: G_SMT },
  { key: "smtMode", label: "Pair", type: "select", group: G_SMT, options: opts("Auto", "Manual") },
  {
    key: "smtSym",
    label: "Manual pair",
    type: "select",
    group: G_SMT,
    options: opts(...PAIRS),
    hint: "auto: NQ and ES, MNQ and MES, YM uses ES, MYM uses MES. a sweep of a swing or equal level is SMT when the pair did not take its own matching high or low",
  },
  { key: "reqSmt", label: "Require SMT on reversals", type: "boolean", group: G_SMT },
  {
    key: "smtLn",
    label: "SMT on setups",
    type: "boolean",
    group: G_SMT,
    hint: "a setup shows the SMT behind it: a line between two swings where this symbol and the pair disagree, one making a higher high (lower low) and the other not. bearish for a short, bullish for a long, from the last 45 minutes before the setup. the label shows the timeframe",
  },
  { key: "smtSens", label: "Sensitivity", type: "select", group: G_SMT, options: opts("Low", "Medium", "High", "Custom"), hint: "how big a swing has to be to count. low: 15 bars each side. medium: 8. high: 3. custom uses the length below" },
  { key: "smtLen", label: "Custom swing length", type: "number", min: 1, max: 50, step: 1, group: G_SMT },
  { key: "smtHtf", label: "HTF SMT", type: "boolean", group: G_SMT },
  { key: "smtHtfTf", label: "HTF SMT timeframe", type: "select", group: G_SMT, options: TFS, hint: "swings on this higher timeframe, drawn on the chart you are on. it has to be higher than the chart timeframe" },
  { key: "smtCol", label: "Line", type: "color", allowAuto: true, group: G_SMT },
  { key: "smtSt", label: "Line style", type: "select", group: G_SMT, options: opts("Solid", "Dashed", "Dotted") },

  { key: "dSess", label: "Session wicks", type: "boolean", group: G_DOL },
  { key: "d930", label: "9:30 wick", type: "boolean", group: G_DOL },
  { key: "dData", label: "Data wicks", type: "boolean", group: G_DOL, hint: "the high and low of the one minute candles at the data times below, kept when their range is large" },
  { key: "dEq", label: "Equal highs / lows", type: "boolean", group: G_DOL },
  { key: "dLrl", label: "Trend line", type: "boolean", group: G_DOL, hint: "equal: two swings at the same price (EQ) or close to it (rEQ). trend line: three swings on one clean line (LRL)" },
  { key: "dKey", label: "Previous day", type: "boolean", group: G_DOL },
  { key: "dWk", label: "Previous week", type: "boolean", group: G_DOL },
  { key: "dHtf", label: "HTF swing wicks", type: "boolean", group: G_DOL },
  { key: "htfSw", label: "HTF swing timeframe", type: "select", group: G_DOL, options: TFS },
  { key: "dLtf", label: "LTF swing wicks", type: "boolean", group: G_DOL },
  { key: "drawSw", label: "Draw them", type: "boolean", group: G_DOL, hint: "chart timeframe swings are always used as targets. this draws their lines" },
  { key: "dGap", label: "Opening gaps", type: "boolean", group: G_DOL },
  { key: "dFvg", label: "HTF gaps as targets", type: "boolean", group: G_DOL, hint: "new week and new day opening gaps, and unmitigated opposing gaps from the timeframe under FVG" },
  { key: "dataT", label: "Data candle times", type: "text", group: G_DOL, placeholder: "08:30, 10:00, 14:00" },
  { key: "dataMin", label: "Data candle min range (1m ATR)", type: "number", min: 0.5, step: 0.5, group: G_DOL },
  { key: "swN", label: "Swing strength", type: "number", min: 1, max: 10, step: 1, group: G_DOL },
  { key: "eqTick", label: "Equal tolerance (ticks)", type: "number", min: 0, step: 1, group: G_DOL },
  { key: "eqRel", label: "Relative equal tolerance (ATR)", type: "number", min: 0.05, step: 0.05, group: G_DOL },
  { key: "maxLv", label: "Swing and wick levels per side", type: "number", min: 1, max: 10, step: 1, group: G_DOL },
  { key: "keepSw", label: "Keep swept levels", type: "boolean", group: G_DOL, hint: "off: a level is removed when price sweeps it. on: it stays, cut at the sweep" },

  { key: "asia", label: "Asia", type: "text", group: G_SES, placeholder: "2000-0000" },
  { key: "lon", label: "London", type: "text", group: G_SES, placeholder: "0200-0500" },
  { key: "am", label: "NY AM", type: "text", group: G_SES, placeholder: "0930-1100" },
  { key: "pm", label: "NY PM", type: "text", group: G_SES, placeholder: "1330-1600", hint: "New York time" },

  { key: "opOn", label: "Key opens", type: "boolean", group: G_OPN },
  {
    key: "opTimes",
    label: "Times (New York)",
    type: "text",
    group: G_OPN,
    placeholder: "00:00, 06:00, 08:30, 09:30, 09:45, 10:15",
    hint: "the open of the candle at each time, drawn for the day. 00:00 is the true day open. price on the far side of an open, away from the trade, counts as manipulation",
  },
  { key: "opLen", label: "Line length (min)", type: "number", min: 10, step: 10, group: G_OPN },
  { key: "opReq", label: "Require price beyond an open", type: "boolean", group: G_OPN, hint: "a long needs price below at least one of today's opens, a short above one" },

  { key: "showHz", label: "Show gaps from 15m up", type: "boolean", group: G_FVG },
  { key: "showLtf", label: "Show lower timeframe gaps", type: "boolean", group: G_FVG },
  { key: "hMit", label: "Mitigation", type: "select", group: G_FVG, options: opts("Close through", "Wick through") },
  { key: "hMax", label: "Max gaps", type: "number", min: 1, max: 12, step: 1, group: G_FVG, hint: "per timeframe and direction. gaps are tracked for rejections even when not drawn. over the cap the gap farthest from price is dropped" },
  { key: "hTxt", label: "Show text", type: "boolean", group: G_FVG },
  { key: "zTgt", label: "Gaps as targets from", type: "select", group: G_FVG, options: TFS },

  { key: "entOn", label: "Entries", type: "boolean", group: G_TRD, hint: "a market entry at the close of the V-shape, one trade at a time" },
  {
    key: "stopMode",
    label: "Stop",
    type: "select",
    group: G_TRD,
    options: opts("Auto", "Leg", "iFVG"),
    hint: "leg: the V closes near the extreme of the range, stop beyond the V wick. it closes far from it, stop beyond the lowest V body. iFVG: a gap of the points below or less, stop beyond the last wick, a bigger gap, a set distance beyond the gap. auto: leg for reversals, iFVG for continuations",
  },
  { key: "fvgPts", label: "iFVG points", type: "number", min: 0, step: 1, group: G_TRD },
  { key: "fvgOff", label: "Beyond the iFVG", type: "number", min: 0, step: 1, group: G_TRD },
  { key: "buf", label: "Buffer (ticks)", type: "number", min: 0, step: 1, group: G_TRD },
  { key: "minStop", label: "Min stop", type: "number", min: 0, step: 0.5, group: G_TRD, hint: "smallest stop distance in price units" },
  { key: "minR", label: "Min R to first target", type: "number", min: 0.25, step: 0.25, group: G_TRD },
  { key: "tighten", label: "Tighten the stop for the min R", type: "boolean", group: G_TRD, hint: "when no draw gives the min R with the normal stop, the stop moves in so the nearest draw does. off: the setup has no clear target" },
  { key: "maxDist", label: "Max target distance (%)", type: "number", min: 0.05, step: 0.1, group: G_TRD, hint: "draws further than this from the entry are too far to deliver" },
  { key: "beMode", label: "Break even", type: "select", group: G_TRD, options: opts("Level", "R multiple", "Off"), hint: "level: the nearest internal level or swing between the entry and the first target. R multiple: the R below" },
  { key: "beR", label: "BE at (R)", type: "number", min: 0.25, step: 0.25, group: G_TRD },
  { key: "oneTd", label: "One trade at a time", type: "boolean", group: G_TRD },
  { key: "risk", label: "Risk per trade ($)", type: "number", min: 0, step: 50, group: G_TRD },
  { key: "sizeOn", label: "Sizing on entry label", type: "boolean", group: G_TRD, hint: "adds contracts and dollar risk to the label" },

  { key: "winOn", label: "Trade window", type: "boolean", group: G_TIM },
  { key: "win", label: "Window", type: "text", group: G_TIM, placeholder: "0930-1200", hint: "New York time" },
  { key: "outside", label: "Outside it with a strong draw", type: "boolean", group: G_TIM, hint: "a setup outside the window is kept when its first target is a session wick, equal level, data wick, 9:30 wick or previous day level" },
  { key: "openWait", label: "Skip after the 9:30 open (min)", type: "number", min: 0, step: 1, group: G_TIM },

  { key: "minimal", label: "Minimal", type: "boolean", group: G_DSP, hint: "setups only: no levels, sessions, opens or opening gaps are drawn. the gap a setup rejected is drawn only from its start to the setup. entries, stops and targets stay" },
  { key: "lb", label: "Lookback Period", type: "select", group: G_DSP, options: opts("1 Day", "3 Days", "1 Week", "2 Weeks", "Max"), hint: "how far back levels, gaps and setups are built. a longer period loads slower" },
  { key: "rTxt", label: "R text on TP / SL", type: "boolean", group: G_DSP, hint: "the TP and SL labels read the R, like 2R and -1R, instead of TP1 and SL" },
  { key: "resTxt", label: "Result on entry label", type: "boolean", group: G_DSP, hint: "adds the result (TP1, TP2, BE, SL) to the entry label when the trade ends. off: the label stays as it was at entry" },
  { key: "delSl", label: "Delete stopped setups", type: "boolean", group: G_DSP, hint: "a setup whose trade is stopped out is removed from the chart: its entry, stop, targets and boxes. break even and winners stay" },
  { key: "delBe", label: "Delete break even setups", type: "boolean", group: G_DSP, hint: "a setup that reached break even and then closed back at the entry is removed from the chart, the same way as a stopped setup. winners stay" },
  { key: "showInc", label: "Show incomplete setups", type: "boolean", group: G_DSP, hint: "a V-shape that misses a check or the grade is drawn like a setup in the incomplete colors, with the reason in its tooltip. it is not traded or counted" },
  { key: "fvgOn", label: "iFVG boxes", type: "boolean", group: G_DSP },
  { key: "pxOn", label: "Price text", type: "boolean", group: G_DSP },
  { key: "panel", label: "Panel", type: "boolean", group: G_DSP },
  { key: "panelPos", label: "Panel position", type: "select", group: G_DSP, options: opts("Top Right", "Top Left", "Bottom Right", "Bottom Left") },
  { key: "lblSz", label: "Label size", type: "select", group: G_DSP, options: opts("Tiny", "Small", "Normal", "Large") },
  { key: "past", label: "Show past setups", type: "boolean", group: G_DSP, hint: "off: only the latest setup stays on the chart" },
  { key: "max", label: "How many", type: "number", min: 1, max: 30, step: 1, group: G_DSP, hint: "how many setups stay on the chart, the oldest is removed whole. a display budget, not a detection cap" },

  { key: "cLong", label: "Long", type: "color", group: G_CLR },
  { key: "cShort", label: "Short", type: "color", group: G_CLR },
  { key: "cRisk", label: "SL / TP", type: "color", allowAuto: true, group: G_CLR },
  { key: "cBe", label: "BE", type: "color", group: G_CLR },
  { key: "cFvg", label: "iFVG", type: "color", group: G_CLR },
  { key: "cHz", label: "Gaps", type: "color", group: G_CLR },
  { key: "cLn", label: "Levels", type: "color", allowAuto: true, group: G_CLR },
  { key: "cTxt", label: "Text", type: "color", allowAuto: true, group: G_CLR },
  { key: "cIncLong", label: "Incomplete long", type: "color", group: G_CLR },
  { key: "cIncShort", label: "Incomplete short", type: "color", group: G_CLR },
  { key: "cIncRisk", label: "Incomplete SL / TP", type: "color", group: G_CLR },
  { key: "cIncBe", label: "Incomplete BE", type: "color", group: G_CLR },
];

const defaults: Params = {
  t1: true,
  t2: true,
  t3: true,
  t4: true,
  t5: true,
  a1: true,
  a2: true,
  a3: true,
  a4: true,
  a5: true,
  revOn: true,
  conOn: true,
  extOn: true,
  dir: "Both",
  minGrade: "B",
  rvLo: "15m",
  rvHi: "4h",
  cnLo: "2m",
  cnHi: "15m",
  bias15: true,
  biasTf: "15m",
  blk: true,
  blkTf: "15m",
  smtOn: true,
  smtMode: "Auto",
  smtSym: "ES",
  reqSmt: false,
  smtLn: true,
  smtSens: "Medium",
  smtLen: 5,
  smtHtf: true,
  smtHtfTf: "15m",
  smtCol: AUTO_COLOR,
  smtSt: "Dotted",
  dSess: true,
  d930: true,
  dData: true,
  dEq: true,
  dLrl: true,
  dKey: true,
  dWk: false,
  dHtf: true,
  htfSw: "1h",
  dLtf: true,
  drawSw: false,
  dGap: true,
  dFvg: true,
  dataT: "08:30, 10:00, 14:00",
  dataMin: 3,
  swN: 3,
  eqTick: 2,
  eqRel: 0.3,
  maxLv: 4,
  keepSw: false,
  asia: "2000-0000",
  lon: "0200-0500",
  am: "0930-1100",
  pm: "1330-1600",
  opOn: true,
  opTimes: "00:00, 06:00, 08:30, 09:30, 09:45, 10:15",
  opLen: 180,
  opReq: false,
  showHz: true,
  showLtf: false,
  hMit: "Close through",
  hMax: 8,
  hTxt: true,
  zTgt: "15m",
  entOn: true,
  stopMode: "Auto",
  fvgPts: 10,
  fvgOff: 10,
  buf: 2,
  minStop: 3,
  minR: 1,
  tighten: true,
  maxDist: 0.9,
  beMode: "Level",
  beR: 1,
  oneTd: true,
  risk: 600,
  sizeOn: false,
  winOn: true,
  win: "0930-1200",
  outside: true,
  openWait: 5,
  minimal: true,
  lb: "1 Week",
  rTxt: true,
  resTxt: true,
  delSl: true,
  delBe: false,
  showInc: false,
  fvgOn: true,
  pxOn: false,
  panel: true,
  panelPos: "Bottom Right",
  lblSz: "Small",
  past: true,
  max: 3,
  cLong: "#2962FF",
  cShort: "#F23645",
  cRisk: AUTO_COLOR,
  cBe: "#FF9800",
  cFvg: "#787B8673",
  cHz: "#9598A126",
  cLn: AUTO_COLOR,
  cTxt: AUTO_COLOR,
  cIncLong: "#787B86",
  cIncShort: "#787B86",
  cIncRisk: "#9598A1",
  cIncBe: "#B2B5BE",
};

/** The settings the bar loop reads, for the incremental cache's key (colours, text and the panel are drawing only) */
const ENGINE_KEYS = Object.keys(defaults).filter((k) => !/^c[A-Z]|^smtCol$|^smtSt$|^pxOn$|^panel|^lblSz$|^rTxt$|^hTxt$/.test(k));

const DASH: Record<string, number[] | undefined> = { Solid: undefined, Dashed: [6, 4], Dotted: [2, 3] };
const DOTTED = [2, 3];
const POS: Record<string, TableOutput["position"]> = { "Top Right": "top-right", "Top Left": "top-left", "Bottom Right": "bottom-right", "Bottom Left": "bottom-left" };
/** Pine's color.new(c, transp) */
const tr = (c: string, transp: number) => fadeColor(c, 1 - transp / 100);
const hintOf = (note: string) => note.split("\n").filter((l) => l !== "");

export const vshapesIndicator: IndicatorDefinition = {
  id: VSHAPES_ID,
  name: "VShapeS+",
  description:
    "arleay's VShapeS+: V-shapes on the 1m to 5m graded as reversals (an HTF gap rejected, a liquidity sweep, the right side of the range) or continuations (an LTF gap rejected with the trend), each with a market entry, stop, targets on draws on liquidity and break even, SMT against the pair, and a panel. Ported from its MPL-2.0 Pine (free script by @arleaynt). Built for a 1m chart.",
  inputs,
  defaults,
  summary: (params) => [str(params.minGrade, "B"), str(params.dir, "Both") === "Both" ? null : str(params.dir, "Both")].filter(Boolean).join(" · "),

  relatedSymbols(symbol, params) {
    const p = pairOf(symbol.symbol, params);
    return on(params.smtOn, true) && p ? [p] : [];
  },

  lowerTimeframe: (chart) => {
    const s = timeframeSeconds(chart);
    return s > 60 && s <= 900 ? "1m" : null;
  },

  compute(ctx, params) {
    const { bars, symbol, palette } = ctx;
    if (bars.length < 5) return {};
    const R = rulesOf(params);
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const forming = isForming(bars[last].time, ctx.timeframe, now);
    const start = lookbackStart(bars, R.lb);
    const pairNm = pairOf(symbol.symbol, params);
    const pair = pairNm && R.smtOn ? (ctx.related?.[pairNm] ?? []) : [];
    const lower = ctx.lower?.timeframe === "1m" ? ctx.lower.bars : [];
    // A replay's 1m bars run past its moment: cut them at the chart's last bar
    const lowerEnd = bars[last].time + timeframeSeconds(ctx.timeframe);
    const lowerCut = lower.length && lower[lower.length - 1].time >= lowerEnd ? lower.slice(0, firstFrom(lower, lowerEnd)) : lower;
    const key = [
      "vshapes",
      symbol.symbol,
      ctx.timeframe,
      bars[start].time,
      pair.length ? pair[0].time : 0,
      lowerCut.length ? lowerCut[0].time : 0,
      ENGINE_KEYS.map((k) => String(params[k] ?? "")).join(","),
    ].join(":");
    const S = vshapesRun({ bars, timeframe: ctx.timeframe, symbol, params, pair, lower: lowerCut, forming, key, start });

    const cLong = str(params.cLong, "#2962FF");
    const cShort = str(params.cShort, "#F23645");
    const cRisk = resolveColor(params.cRisk, palette);
    const cBe = str(params.cBe, "#FF9800");
    const cFvg = str(params.cFvg, "#787B8673");
    const cHz = str(params.cHz, "#9598A126");
    const cLn = resolveColor(params.cLn, palette);
    const cTxt = resolveColor(params.cTxt, palette);
    const cIncLong = str(params.cIncLong, "#787B86");
    const cIncShort = str(params.cIncShort, "#787B86");
    const cIncRisk = str(params.cIncRisk, "#9598A1");
    const cIncBe = str(params.cIncBe, "#B2B5BE");
    const smCol = resolveColor(params.smtCol, palette);
    const smDash = DASH[str(params.smtSt, "Dotted")];
    const pxOn = on(params.pxOn, false);
    const rTxt = on(params.rTxt, true);
    const hTxt = on(params.hTxt, true);
    const size = SIZE[str(params.lblSz, "Small")] ?? 10;
    const pxs = (p: number) => formatPrice(p, symbol);
    const drawings: Drawing[] = [];
    const label = (x: number, y: number, text: string, color: string, more: Partial<LabelDrawing> = {}): LabelDrawing => ({ kind: "label", x, y, text, color, size, bold: false, align: "left", baseline: "middle", ...more });
    const xOf = (t: number) => indexAt(bars, t);
    let reach = 0;
    const cs = timeframeSeconds(ctx.timeframe);
    const nOpB = Math.max(1, Math.ceil((R.opLen * 60) / cs));

    if (!R.minimal) {
      // Levels: equal highs and lows, trend lines, the day, sessions, wicks (chart swings only with "Draw them")
      for (const v of S.lvs) {
        if (v.kind === 0 && !R.drawSw) continue;
        const p1 = v.p2 - v.sl * (v.b2 - v.b1);
        if (v.sl === 0) drawings.push({ kind: "line", x1: v.b1, y1: p1, x2: Math.max(v.b2 + 1, last), y2: p1, color: cLn, width: 1, dash: DOTTED, extendRight: true });
        else drawings.push({ kind: "line", x1: v.b1, y1: p1, x2: last + 10, y2: fAt(v, last + 10), color: cLn, width: 1, dash: DOTTED });
        const lx = v.kind === 1 ? v.b2 : v.b1;
        const ly = v.kind === 1 ? v.p2 : p1;
        const tip = `${lvNm(v)}${v.hi ? " high " : " low "}${pxs(v.p2)}${v.strong ? " (strong)" : ""}`;
        drawings.push(label(lx, ly, `${v.nm}${pxOn ? `  ${pxs(v.p2)}` : ""}`, cTxt, { size: 9, align: "center", baseline: v.hi ? "bottom" : "top", dy: v.hi ? -2 : 2, hint: [tip], name: true }));
      }
      for (const k of S.kept) drawings.push({ kind: "line", x1: k.b1, y1: k.p1, x2: k.b2, y2: k.p2, color: cLn, width: 1, dash: DOTTED });
      // Gaps, from 15m up (and lower ones if asked), and the opening gaps
      for (const z of S.hzs) {
        const vis = z.dir === 0 ? R.dGap : z.tfs >= 900 ? R.showHz : R.showLtf;
        if (!vis) continue;
        drawings.push({ kind: "box", x1: xOf(z.t0), x2: last, top: z.top, bottom: z.bot, fill: cHz, role: "gap" });
        if (hTxt) drawings.push(label(last, (z.top + z.bot) / 2, z.nm, tr(cTxt, 40), { size: 9, align: "right", dx: -2 }));
      }
      // Key opens
      for (const o of S.koLn) {
        drawings.push({ kind: "line", x1: o.x, y1: o.p, x2: o.x + nOpB, y2: o.p, color: tr(cLn, 40), width: 1, dash: [6, 4] });
        drawings.push(label(o.x + nOpB, o.p, o.m === 0 ? "TDO" : `${hm(o.m)} O`, tr(cTxt, 30), { size: 9, dx: 4, hint: [`key open ${hm(o.m)} ${pxs(o.p)}`], name: true }));
        reach = Math.max(reach, o.x + nOpB - last);
      }
    }

    // Setups
    for (const g of S.sgs) {
      for (const m of g.smt) {
        const xa = xOf(m.a.t);
        const xb = xOf(m.b.t);
        drawings.push({ kind: "line", x1: xa, y1: m.a.price, x2: xb, y2: m.b.price, color: smCol, width: 1, dash: smDash });
        drawings.push(label(xb, m.b.price, `SMT [${m.tag}]`, smCol, { align: "center", baseline: m.dir === -1 ? "bottom" : "top", dy: m.dir === -1 ? -3 : 3, hint: m.tip.split("\n") }));
      }
      if (g.zb) {
        const x1 = xOf(g.zb.t0);
        const x2 = xOf(g.zb.t1);
        drawings.push({ kind: "box", x1, x2, top: g.zb.top, bottom: g.zb.bot, fill: cHz });
        if (hTxt) drawings.push(label(x2, (g.zb.top + g.zb.bot) / 2, g.zb.nm, tr(cTxt, 40), { size: 9, align: "right", dx: -2 }));
      }
      if (g.bx) drawings.push({ kind: "box", x1: xOf(g.bx.t0), x2: xOf(g.bx.t1), top: g.bx.top, bottom: g.bx.bot, fill: cFvg, role: "gap" });
      if (g.lb) drawings.push(label(g.lb.x, g.lb.y, g.lb.text, g.lb.isL ? cLong : cShort, { size: 9, align: "center", baseline: g.lb.isL ? "top" : "bottom", dy: g.lb.isL ? 3 : -3, hint: hintOf(g.lb.note) }));
      const t = g.td >= 0 ? S.trades[g.td] : undefined;
      if (!t) continue;
      const xa = t.fillB;
      const xz = Number.isNaN(t.endB) ? xa + T_LEN : Math.min(t.endB, t.fillB + T_LEN);
      reach = Math.max(reach, xz - last);
      const from = (b: number) => (Number.isNaN(b) ? xa : Math.min(b, xa));
      const ec = t.inc ? (t.dir === 1 ? cIncLong : cIncShort) : t.dir === 1 ? cLong : cShort;
      const rc = t.inc ? cIncRisk : cRisk;
      const bc = t.inc ? cIncBe : cBe;
      const risk0 = Math.abs(t.en - t.sl0);
      const px = (p: number) => (pxOn ? `  ${pxs(p)}` : "");
      let txt = `${t.sig}${t.dir === 1 ? " +" : " -"}`;
      if (R.sizeOn) txt += ` ${t.n} contracts = $${Math.round(t.n * risk0 * (symbol.tickValue / symbol.tickSize))}`;
      if (t.st === 1 && R.resTxt) txt += `  ${t.res}`;
      drawings.push({ kind: "line", x1: xa, y1: t.en, x2: xz, y2: t.en, color: ec, width: 2 });
      drawings.push(label(xz, t.en, txt, ec, { dx: 4, hint: hintOf(t.note) }));
      drawings.push({ kind: "line", x1: from(t.slB), y1: t.slDraw, x2: xz, y2: t.slDraw, color: rc, width: 1, dash: DOTTED });
      drawings.push(label(xz, t.slDraw, `${rTxt ? "-1R" : "SL"}${px(t.slDraw)}`, rc, { dx: 4 }));
      if (!Number.isNaN(t.tp1)) {
        drawings.push({ kind: "line", x1: from(t.tp1B), y1: t.tp1, x2: xz, y2: t.tp1, color: rc, width: 1, dash: DOTTED });
        drawings.push(label(xz, t.tp1, `${rTxt ? `${hash(Math.abs(t.tp1 - t.en) / risk0, 2)}R` : "TP1"}${px(t.tp1)}`, rc, { dx: 4 }));
      }
      if (!Number.isNaN(t.tp2)) {
        drawings.push({ kind: "line", x1: from(t.tp2B), y1: t.tp2, x2: xz, y2: t.tp2, color: rc, width: 1, dash: DOTTED });
        drawings.push(label(xz, t.tp2, `${rTxt ? `${hash(Math.abs(t.tp2 - t.en) / risk0, 2)}R` : "TP2"}${px(t.tp2)}`, rc, { dx: 4 }));
      }
      if (!Number.isNaN(t.be)) {
        drawings.push({ kind: "line", x1: from(t.beB), y1: t.be, x2: xz, y2: t.be, color: bc, width: 1, dash: DOTTED });
        drawings.push(label(xz, t.be, `BE${px(t.be)}`, bc, { dx: 4 }));
      }
    }

    // The panel, read at the last bar
    const tables: TableOutput[] = [];
    if (on(params.panel, true)) {
      const gs = S.gs;
      const dim = tr(cTxt, 40);
      const rows: TableCell[][] = [];
      rows.push([{ text: gs.pModel, color: cTxt }, { text: gs.pStat, color: dim }]);
      rows.push([{ text: "Setup Grade", color: cTxt }, { text: gs.pGrade, color: gs.pGrade === "A" ? "#089981" : gs.pGrade === "B" ? "#FF9800" : gs.pGrade === "C" ? "#F23645" : cTxt }]);
      for (let r = 0; r < 6; r++) {
        const has = r < gs.pNm.length;
        const rv = has ? gs.pVal[r] : 2;
        rows.push([{ text: has ? gs.pNm[r] : "", color: cTxt }, { text: !has ? "" : rv === 1 ? "✔" : rv === 0 ? "✖" : "–", color: rv === 1 ? "#089981" : rv === 0 ? "#F23645" : dim }]);
      }
      rows.push([{ text: gs.pLast === "" ? "no V yet" : `last V  ${gs.pLast}`, color: dim }, { text: "" }]);
      rows.push([{ text: `free · ${HANDLE} on X`, color: dim }, { text: "" }]);
      tables.push({
        position: POS[str(params.panelPos, "Bottom Right")] ?? "bottom-right",
        background: "none",
        size: 9,
        rows,
        fold: { key: VSHAPES_ID, rows: [[{ text: `VShapeS+ · ${gs.pModel} · ${gs.pStat} · ${gs.pGrade}`, color: cTxt }]] },
      });
    }

    const events: IndicatorEvent[] = S.alerts.map((a) => ({ id: a.id, kind: "alert", badge: "VShapeS+", dir: a.dir, text: a.text, at: a.at }));
    return { drawings, tables, events, ...(reach > 0 ? { rightPadding: reach + 1 } : {}) };
  },
};
