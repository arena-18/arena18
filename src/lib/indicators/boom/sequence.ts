// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Boom°'s sequence table, ported from athenav135's "Boom°" (github.com/athenav135/minions, MPL-2.0; its 3 Nov 2026
// version, "POI detection v2"):
//   Bias   : a sequence candle (the model's 1H or 4H) is a valid C2 when, at its close, it took the candle before's low
//            and closed back above it (bearish the mirror; both, its colour) AND its own lower-timeframe CISD came
//            inside it (the C2 tracker: C1 the sequence candle before, CISD on 5m for 1H, 15m for 4H, the Fractal LTF in
//            Classic). The bias is the latest valid C2; the candles after it are C3, C4, C5. A C3 to C5 taking the C2's
//            protected extreme (bull: its low) invalidates it (WAITING C2) and stops the count.
//   Lanes  : in C3, a sweep of the sweep-timeframe candle just before the current one (its C1), then a CISD on the
//            execution timeframe. 1H model: lane A 15m then 3m, lane B 15m then 1m; 4H model: A 1H then 5m, B 30m then
//            3m. Each lane reads its entry timeframe's own candles: the chart's when the chart divides it, else the
//            entry-timeframe candles inside each chart bar, else 1-minute ones; a chart bar with none of those leaves
//            the entry unshown for that sequence candle ('--').
//   Score  : the C2 graded CISD in C2 +75, C2 inside 75% of C1's range +5, a POI +10 (the nearest FVG on the POI
//            timeframes inside the C1-C2 range, standing before the sweep's extreme), an SMT on C2 +5 (any of the chart's
//            SMT families detected from C2's open on), POI and SMT +5: LOW 75-80, HIGH 85-90, BOOM 95-100, no CISD
//            INVALID. Above a 1H chart only the CISD and SMT rows count.
// Where Boom° asks TradingView for lower-timeframe candles (request.security_lower_tf) this reads the market's 1-minute
// bars the chart holds, building the 3m, 5m and 15m candles from them on the clock, as TradingView's are; they reach back
// about as far as the 1-minute history the chart holds.

import { barOpenUtc, bucketStart, etMinuteOfDay, etOffsetSeconds, monthName } from "../../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../../market/types";

export interface Track {
  /** C1 taken, CISD done */
  s: boolean;
  e: boolean;
  ext: number | null;
  lvl: number | null;
  c1: number | null;
  c1T: number | null;
  sT: number | null;
  eT: number | null;
  /** Open of the execution candle that made the sweep extreme */
  xT: number | null;
  /** C2 tracker: the window into the next candle has ended */
  lk: boolean;
}

const newTrack = (): Track => ({ s: false, e: false, ext: null, lvl: null, c1: null, c1T: null, sT: null, eT: null, xT: null, lk: false });

export interface Lane {
  sweepTf: Timeframe;
  execTf: Timeframe;
  /** Sweep and execution windows, seconds */
  sSec: number;
  eSec: number;
  /** The sweep window is the sequence candle itself (the C2 tracker) */
  seq: boolean;
  /** Seconds into the next candle its CISD may still come (the C2 tracker's "C2 CISD in C3") */
  grace: number;
  lastT: number | null;
  dId: number | null;
  sId: number | null;
  sH: number | null;
  sL: number | null;
  pH: number | null;
  pL: number | null;
  pStart: number | null;
  sStart: number | null;
  eId: number | null;
  eO: number | null;
  eH: number;
  eL: number;
  eC: number;
  eProc: boolean;
  /** Execution windows given by the feed */
  fx: boolean;
  bu: Track;
  be: Track;
  pbu: Track | null;
  pbe: Track | null;
  pdId: number | null;
  upRO: number | null;
  dnRO: number | null;
  lUpRO: number | null;
  lDnRO: number | null;
  /** The sequence candle of the data check, and whether a bar of it had no entry data */
  bD: number | null;
  bad: boolean;
}

function newLane(sweepTf: Timeframe, execTf: Timeframe, seq = false, grace = 0): Lane {
  return {
    sweepTf,
    execTf,
    sSec: timeframeSeconds(sweepTf),
    eSec: timeframeSeconds(execTf),
    seq,
    grace,
    lastT: null,
    dId: null,
    sId: null,
    sH: null,
    sL: null,
    pH: null,
    pL: null,
    pStart: null,
    sStart: null,
    eId: null,
    eO: null,
    eH: 0,
    eL: 0,
    eC: 0,
    eProc: false,
    fx: false,
    bu: newTrack(),
    be: newTrack(),
    pbu: null,
    pbe: null,
    pdId: null,
    upRO: null,
    dnRO: null,
    lUpRO: null,
    lDnRO: null,
    bD: null,
    bad: false,
  };
}

/** A completed execution candle: after the sweep the extreme candle anchors the level; a close strictly beyond it is the CISD */
function step(tr: Track, bull: boolean, h: number, l: number, c: number, lvlNow: number | null, begT: number, endT: number) {
  if (!tr.s || tr.lk) return;
  if (tr.ext === null || (bull ? l < tr.ext : h > tr.ext)) {
    // The CISD's own low (high) taken: back to watching from the new extreme; the sweep row shows the swing taken
    if (tr.e && tr.xT !== null) tr.c1T = tr.xT;
    tr.ext = bull ? l : h;
    tr.xT = begT;
    tr.lvl = lvlNow;
    tr.e = false;
    tr.eT = null;
  } else if (!tr.e && tr.lvl !== null && (bull ? c > tr.lvl : c < tr.lvl)) {
    tr.e = true;
    tr.eT = endT;
  }
}

/** C2 CISD in the next candle: the C2's track keeps its level; a new extreme beyond the C2's ends the window */
function grace(tr: Track | null, bull: boolean, h: number, l: number, c: number, endT: number) {
  if (!tr || !tr.s || tr.e || tr.lk) return;
  if (tr.ext !== null && (bull ? l < tr.ext : h > tr.ext)) tr.lk = true;
  else if (tr.lvl !== null && (bull ? c > tr.lvl : c < tr.lvl)) {
    tr.e = true;
    tr.eT = endT;
  }
}

function proc(st: Lane) {
  if (st.eO === null || st.eProc || st.eId === null) return;
  const o = st.eO;
  const c = st.eC;
  if (c < o) {
    if (st.dnRO === null) st.dnRO = o;
    if (st.upRO !== null) {
      st.lUpRO = st.upRO;
      st.upRO = null;
    }
  } else if (c > o) {
    if (st.upRO === null) st.upRO = o;
    if (st.dnRO !== null) {
      st.lDnRO = st.dnRO;
      st.dnRO = null;
    }
  }
  const endT = st.fx ? st.eId + st.eSec : (st.eId + 1) * st.eSec;
  step(st.bu, true, st.eH, st.eL, c, st.dnRO ?? st.lDnRO, endT - st.eSec, endT);
  step(st.be, false, st.eH, st.eL, c, st.upRO ?? st.lUpRO, endT - st.eSec, endT);
  // C2 tracker: the previous candle's (C2's) CISD may still come early in the next candle
  if (st.grace > 0 && st.dId !== null && endT > st.dId && endT <= st.dId + st.grace) {
    grace(st.pbu, true, st.eH, st.eL, c, endT);
    grace(st.pbe, false, st.eH, st.eL, c, endT);
  }
  st.eProc = true;
}

/** A fed bar: open time and prices */
interface Fed {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * Feeds one bar. `ew` the open of the execution candle it belongs to (null: 1-minute bars on clock windows), `ewEnd` the
 * bar ends it; `so` sweep only (no execution-timeframe data: its candles are skipped)
 */
function upd(st: Lane, dT: number, b: Fed, closed: boolean, ew: number | null, ewEnd: boolean, so: boolean) {
  const t = b.time;
  if (st.lastT !== null && t < st.lastT) return;
  st.lastT = t;
  st.fx = ew !== null;
  const sid = st.seq ? dT : Math.floor(t / st.sSec);
  const eid = ew !== null ? ew : Math.floor(t / st.eSec);
  for (const k of [0, 1]) {
    // k 0: a new execution window started while the previous candle was not processed yet; k 1: this closed bar ends it
    if (!so && (k === 0 ? st.eId !== null && eid !== st.eId : closed && (st.fx ? ewEnd : Math.floor((t + 60) / st.eSec) !== eid))) proc(st);
    if (k !== 0) continue;
    // Every new sequence candle starts clean
    if (st.dId === null || dT !== st.dId) {
      st.pbu = st.bu;
      st.pbe = st.be;
      st.pdId = st.dId;
      st.dId = dT;
      st.bu = newTrack();
      st.be = newTrack();
    }
    if (!so) {
      if (st.eId === null || eid !== st.eId) {
        st.eId = eid;
        st.eO = b.open;
        st.eH = b.high;
        st.eL = b.low;
        st.eProc = false;
      }
      st.eH = Math.max(st.eH, b.high);
      st.eL = Math.min(st.eL, b.low);
      st.eC = b.close;
    }
    if (st.sId === null || sid !== st.sId) {
      st.pH = st.sH;
      st.pL = st.sL;
      st.pStart = st.sStart;
      st.sStart = st.seq ? dT : sid * st.sSec;
      st.sId = sid;
      st.sH = b.high;
      st.sL = b.low;
    }
    st.sH = Math.max(st.sH!, b.high);
    st.sL = Math.min(st.sL!, b.low);
    // A sweep of C1, the sweep candle just before this one: every later one moves the swing to watch, back to WATCHING
    if (st.pL !== null && b.low < st.pL && (!st.bu.s || st.bu.c1T !== st.pStart)) Object.assign(st.bu, { s: true, sT: t, c1: st.pL, c1T: st.pStart, ext: null, e: false, eT: null });
    if (st.pH !== null && b.high > st.pH && (!st.be.s || st.be.c1T !== st.pStart)) Object.assign(st.be, { s: true, sT: t, c1: st.pH, c1T: st.pStart, ext: null, e: false, eT: null });
  }
}

/** Feeds bars to a lane; the last is closed only when the chart bar is (`fx`: execution windows from the feed, `ewT` null: each bar its own) */
function feed(st: Lane, dT: number, list: Fed[], chartClosed: boolean, fx: boolean, ewT: number | null, ewEnd: boolean, so: boolean) {
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    upd(st, dT, b, i < list.length - 1 || chartClosed, fx ? (ewT ?? b.time) : null, fx && ewEnd, so);
  }
}

// ── POI zones: each POI timeframe's FVGs on its own closed candles, filled ones dropped, up to 15 ──

interface PoiZone {
  top: number;
  bot: number;
  dir: 1 | -1;
  /** When it was confirmed: the open of the candle after its third */
  t: number;
}

interface Poi {
  tf: Timeframe;
  /** Has data at all ("platform err" otherwise) */
  seen: boolean;
  zones: PoiZone[];
  closed: Bar[];
  cur: Bar | null;
}

function poiBar(p: Poi, bar: Fed) {
  p.seen = true;
  const id = openOf(bar.time, p.tf);
  if (p.cur && id !== p.cur.time) {
    p.closed.push(p.cur);
    if (p.closed.length > 3) p.closed.shift();
    const n = p.closed.length;
    const c1 = p.closed[n - 1];
    p.zones = p.zones.filter((z) => !(z.dir === 1 ? c1.low < z.bot : c1.high > z.top));
    if (n >= 3) {
      const c3 = p.closed[n - 3];
      const bu = c1.low > c3.high;
      const be = c1.high < c3.low;
      if (bu || be) {
        p.zones.push({ top: bu ? c1.low : c3.low, bot: bu ? c3.high : c1.high, dir: bu ? 1 : -1, t: id });
        if (p.zones.length > 15) {
          let far = 0;
          let dist = -1;
          p.zones.forEach((z, k) => {
            const d = Math.max(c1.close - z.top, z.bot - c1.close, 0);
            if (d > dist) {
              dist = d;
              far = k;
            }
          });
          p.zones.splice(far, 1);
        }
      }
    }
  }
  if (!p.cur || id !== p.cur.time) p.cur = { time: id, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: 0 };
  else {
    p.cur.high = Math.max(p.cur.high, bar.high);
    p.cur.low = Math.min(p.cur.low, bar.low);
    p.cur.close = bar.close;
  }
}

/** Candle opens of whole-hour timeframes by the hour they hold (their boundaries fall on whole hours) */
const OPENS = new Map<Timeframe, Map<number, number>>();

/** The real open (unix seconds) of the `tf` candle holding `time` */
export function openOf(time: number, tf: Timeframe): number {
  const s = timeframeSeconds(tf);
  // On the clock, as bucketStart puts them
  if (3600 % s === 0) return Math.floor(time / s) * s;
  if (s % 3600 !== 0) return barOpenUtc(bucketStart(time, tf), tf);
  // A 4H or daily candle is the same through each hour: worked out once an hour (New York's clock is slow to read)
  const hour = Math.floor(time / 3600);
  let opens = OPENS.get(tf);
  if (!opens) OPENS.set(tf, (opens = new Map()));
  let open = opens.get(hour);
  if (open === undefined) {
    if (opens.size > 100_000) opens.clear();
    open = barOpenUtc(bucketStart(hour * 3600, tf), tf);
    opens.set(hour, open);
  }
  return open;
}

export interface Score {
  /** CISD in C2, inside 75% of C1, a POI, an SMT on C2, POI and SMT */
  flags: [boolean, boolean, boolean, boolean, boolean];
  poi: { tf: Timeframe; dir: 1 | -1; top: number; bot: number } | null;
}

export const SCORE_WEIGHTS = [75, 5, 10, 5, 5];
export const SCORE_LABELS = ["CISD in C2", "C2 inside 75% of C1", "POI", "SMT on C2", "POI + SMT"];
export const SCORE_HIGH = 85;
export const SCORE_BOOM = 95;

/** Above a 1H chart only the CISD and SMT rows count */
export const scoreRowOn = (hi: boolean, k: number) => !hi || k === 0 || k === 3;

export function scorePoints(s: Score, hi = false): number {
  return s.flags.reduce((sum, f, k) => sum + (f && scoreRowOn(hi, k) ? SCORE_WEIGHTS[k] : 0), 0);
}

export function scoreGrade(s: Score, hi = false): "INVALID" | "LOW" | "HIGH" | "BOOM" {
  if (!s.flags[0]) return "INVALID";
  const p = scorePoints(s, hi);
  return p >= SCORE_BOOM ? "BOOM" : p >= SCORE_HIGH ? "HIGH" : "LOW";
}

const emptyScore = (): Score => ({ flags: [false, false, false, false, false], poi: null });

/** One of Boom°'s alerts: a valid C2 close, or a lane's C1 sweep or entry CISD while the table counts it */
export interface BoomAlert {
  id: string;
  text: string;
  dir: 1 | -1;
  /** The bar it came on */
  at: number;
}

export interface SequenceOptions {
  /** Boom (lanes) or Classic (the Fractal pairing, no lanes) */
  classic: boolean;
  /** The sequence candles (the model's timeframe) and the C2 CISD's */
  dirTf: Timeframe;
  c2ExecTf: Timeframe;
  /** Accept the C2 CISD in the first 75% of C3 */
  graceInC3: boolean;
  /** Lanes count only in C3 */
  c3Only: boolean;
  /** The market's 1-minute bars, oldest first (null on a 1-minute chart), read up to `fineTo` (the chart's moment) */
  fine: readonly Bar[] | null;
  fineTo?: number;
  /** When an SMT of each way was first detected (unix seconds, oldest first), of the families on and allowed here */
  smtTimes: { bull: number[]; bear: number[] };
  /** Boom°'s Bias input: alerts only for the way allowed */
  biasOk: (dir: 1 | -1) => boolean;
  /** "MNQ", for the alerts' text */
  ticker: string;
  alerts: { c2: boolean; c1: boolean; entry: boolean };
}

export interface LaneView {
  name: "A" | "B";
  sweepTf: Timeframe;
  execTf: Timeframe;
  /** The sweep and the entry are tracked for this sequence candle (else '--') */
  sweepOk: boolean;
  entryOk: boolean;
  sweep: boolean;
  entry: boolean;
  /** The C1 taken, the C1 being watched (the sweep candle before the current one), the CISD's time */
  c1T: number | null;
  watchT: number | null;
  eT: number | null;
}

export interface SequenceView {
  dirTf: Timeframe;
  c2ExecTf: Timeframe;
  /** The model above the chart, the chart 1m or longer (else the table says what to change) */
  tfOk: boolean;
  /** The chart above 1H: no lanes, only CISD and SMT count */
  hi: boolean;
  bias: 0 | 1 | -1;
  /** The candle on the chart: its bias and number, whether it closed as a valid C2, whether a C3-C5 broke the C2 */
  dBias: 0 | 1 | -1;
  dNum: number;
  lastC2: boolean;
  broke: boolean;
  /** The latest valid C2 was invalidated */
  c2Dead: boolean;
  /** The quality shown: the C2 behind the C3, the one just closed, or the live candle's */
  quality: Score;
  qualityDir: 0 | 1 | -1;
  qualityIsC2: boolean;
  /** The latest valid C2's open, and the candle on the chart's */
  c2Time: number | null;
  candleTime: number | null;
  /** The C2 behind the C3, for EXECUTION */
  behind: Score;
  behindHas: boolean;
  pending: 0 | 1 | -1;
  lanes: LaneView[];
  /** The POI timeframes and their name together, and whether one gave no data */
  poiTfs: Timeframe[];
  poiAll: string;
  poiErr: boolean;
  /** The last 10 valid C2s: open time, + bull, - bear */
  c2History: number[];
  alerts: BoomAlert[];
}

/** "1H", "15m", "4H", "1D", as Boom°'s panel labels (GXVUtils htfLabel) */
export function tfLabel(tf: Timeframe): string {
  if (tf === "1W" || tf === "1D") return tf;
  const s = timeframeSeconds(tf);
  if (s % 3600 === 0) return `${s / 3600}H`;
  return `${s / 60}m`;
}

export function clock(time: number): string {
  const m = etMinuteOfDay(time);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "Nov 04", New York's date */
export function etDate(time: number): string {
  const d = new Date((time + etOffsetSeconds(time)) * 1000);
  return `${monthName(d.getUTCMonth())} ${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** The first of `bars` at or after `time` */
function lowerBound(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `tf` candles built from 1-minute bars, each by its open on the clock */
function candlesFrom(minutes: Fed[], tf: Timeframe): Fed[] {
  const out: Fed[] = [];
  for (const m of minutes) {
    const t = openOf(m.time, tf);
    const last = out[out.length - 1];
    if (!last || last.time !== t) out.push({ time: t, open: m.open, high: m.high, low: m.low, close: m.close });
    else {
      last.high = Math.max(last.high, m.high);
      last.low = Math.min(last.low, m.low);
      last.close = m.close;
    }
  }
  return out;
}

const fedOf = (b: Bar): Fed => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });

/** Everything the engine carries from one bar to the next */
interface SeqState {
  laneA: Lane;
  laneB: Lane;
  c2Lane: Lane;
  pois: Poi[];
  dH: number | null;
  dL: number;
  dC: number;
  dOp: number;
  dO: number | null;
  dEval: boolean;
  pcH: number | null;
  pcL: number;
  pcT: number | null;
  bias: 0 | 1 | -1;
  cnum: number;
  dBias: 0 | 1 | -1;
  dNum: number;
  broke: boolean;
  c2X: number | null;
  c2Dead: boolean;
  c2History: number[];
  lastC2: boolean;
  scF: Score;
  scD: Score;
  scHas: boolean;
  pDir: 0 | 1 | -1;
  pF: Score;
  pT: number | null;
  c2T: number | null;
  wD: 0 | 1 | -1;
  wF: Score;
  lnOk: boolean[];
  alertIds: number[];
  alerts: BoomAlert[];
}

const cloneTrack = (t: Track | null): Track | null => (t ? { ...t } : null);
const cloneLane = (l: Lane): Lane => ({ ...l, bu: { ...l.bu }, be: { ...l.be }, pbu: cloneTrack(l.pbu), pbe: cloneTrack(l.pbe) });
const clonePoi = (p: Poi): Poi => ({ ...p, zones: p.zones.map((z) => ({ ...z })), closed: p.closed.map((b) => ({ ...b })), cur: p.cur ? { ...p.cur } : null });
/** Copied by hand, as the app's other Pine ports' states are (quicker than structuredClone on every price) */
function cloneState(st: SeqState): SeqState {
  return {
    ...st,
    laneA: cloneLane(st.laneA),
    laneB: cloneLane(st.laneB),
    c2Lane: cloneLane(st.c2Lane),
    pois: st.pois.map(clonePoi),
    c2History: [...st.c2History],
    lnOk: [...st.lnOk],
    alertIds: [...st.alertIds],
    alerts: [...st.alerts],
  };
}

/** Boom°'s sequence engine over `bars` of timeframe `chart`, a bar at a time (for runIncremental) */
export function createSequenceEngine(bars: readonly Bar[], chart: Timeframe, o: SequenceOptions) {
  const barSec = timeframeSeconds(chart);
  const is1h = barSec === 60;
  const dirSec = timeframeSeconds(o.dirTf);
  const tfOk = barSec >= 60 && dirSec > barSec;
  const hi = barSec > 3600;
  const lanesOn = !o.classic && !hi;
  const graceSec = o.graceInC3 && !o.classic ? Math.round(dirSec * 0.75) : 0;

  // POI timeframes, the model's own first (it wins a tie)
  const clLow = o.classic && (dirSec === 900 || dirSec === 1800 || dirSec === 3600);
  const cl4h = o.classic && dirSec === 14400;
  const clOne = o.classic && !clLow && !cl4h;
  let poiTfs: Timeframe[] = clOne
    ? [o.dirTf]
    : clLow
      ? [dirSec === 3600 ? "1h" : "15m", dirSec === 3600 ? "15m" : "1h", "4h"]
      : cl4h
        ? ["4h", "1h", "1D"]
        : is1h
          ? ["1h", "15m", "4h", "1D"]
          : ["4h", "1h", "15m", "1D"];
  const poiAll = clOne ? tfLabel(o.dirTf) : clLow ? "15m/1H/4H" : cl4h ? "1H/4H/D" : "15m/1H/4H/D";
  if (hi || !tfOk) poiTfs = poiTfs.map(() => chart);
  /** POI timeframes the chart's bars divide (the others read the 1-minute bars) */
  const poiOwn = poiTfs.map((tf) => timeframeSeconds(tf) >= barSec && timeframeSeconds(tf) % barSec === 0);
  const c2Fch = barSec <= timeframeSeconds(o.c2ExecTf);
  const fine = o.fine?.length ? o.fine : null;
  const needFine = lanesOn || poiOwn.includes(false) || !c2Fch;
  /** The 1-minute bars inside chart bar `i` */
  const fineIn = (i: number): Fed[] | null => {
    if (!fine || !needFine) return null;
    const from = bars[i].time;
    const to = Math.min(i + 1 < bars.length ? Math.min(bars[i + 1].time, from + barSec) : from + barSec, o.fineTo ?? Infinity);
    const out: Fed[] = [];
    for (let j = lowerBound(fine, from); j < fine.length && fine[j].time < to; j++) out.push(fine[j]);
    return out;
  };

  const near = (p: Poi, dir: 1 | -1, top: number, bot: number, t1: number, price: number) => {
    let best: { d: number; z: PoiZone } | null = null;
    for (const z of p.zones) {
      if (z.dir !== dir || z.t > t1 || z.bot > top || z.top < bot) continue;
      const d = Math.max(price - z.top, z.bot - price, 0);
      if (!best || d < best.d) best = { d, z };
    }
    return best;
  };
  /** Any SMT of the way detected from the C2's open up to now */
  const smtSince = (dir: 1 | -1, c2T: number, now: number) => {
    const list = dir === 1 ? o.smtTimes.bull : o.smtTimes.bear;
    for (let k = list.length - 1; k >= 0; k--) {
      if (list[k] > now) continue;
      return list[k] >= c2T;
    }
    return false;
  };
  const score = (st: SeqState, dir: 1 | -1, c1H: number, c1L: number, c2H: number, c2L: number, c2T: number, now: number): Score => {
    const bull = dir === 1;
    const c2Lane = st.c2Lane;
    const tr = c2Lane.dId === c2T ? (bull ? c2Lane.bu : c2Lane.be) : c2Lane.pdId === c2T ? (bull ? c2Lane.pbu : c2Lane.pbe) : null;
    const fC = Boolean(tr && tr.s && tr.e);
    const rng = c1H - c1L;
    const f75 = rng > 0 && (bull ? c2H - c1L : c1H - c2L) <= 0.75 * rng;
    // POI: the bias-side zone nearest the C2 sweep extreme, active before that extreme was made
    const price = bull ? c2L : c2H;
    const t1 = tr?.xT ?? c2T;
    let best: { d: number; z: PoiZone; tf: Timeframe } | null = null;
    if (!hi)
      for (const p of st.pois) {
        const n = near(p, dir, Math.max(c1H, c2H), Math.min(c1L, c2L), t1, price);
        if (n && (!best || n.d < best.d)) best = { ...n, tf: p.tf };
      }
    const fSmt = smtSince(dir, c2T, now);
    const fP = best !== null;
    return { flags: [fC, f75, fP, fSmt, fP && fSmt], poi: best ? { tf: best.tf, dir, top: best.z.top, bot: best.z.bot } : null };
  };
  const c2Dir = (pcH: number, pcL: number, op: number, h: number, l: number, c: number): 0 | 1 | -1 => {
    const bu = l < pcL && c > pcL;
    const be = h > pcH && c < pcH;
    return bu && be ? (c > op ? 1 : -1) : bu ? 1 : be ? -1 : 0;
  };

  /** A lane on its entry timeframe; returns whether its sweep and entry are tracked */
  const laneFeed = (ln: Lane, i: number, dT: number, closed: boolean, minutes: Fed[] | null): [boolean, boolean] => {
    const bar = bars[i];
    const own = ln.eSec % barSec === 0;
    const sub = !own && barSec % ln.eSec === 0;
    const inside = minutes ?? [];
    const list = own ? [fedOf(bar)] : sub ? candlesFrom(inside, ln.execTf) : inside;
    const full = list.length > 0;
    if (dT !== ln.bD) {
      ln.bD = dT;
      ln.bad = false;
    }
    ln.bad ||= !full;
    const swok = full || ln.sSec % barSec === 0;
    if (full) {
      const ewT = own ? (barSec <= ln.eSec ? openOf(bar.time, ln.execTf) : bar.time) : null;
      const ewEnd = !own || (barSec <= ln.eSec ? openOf(bar.time, ln.execTf) + ln.eSec : bar.time + barSec) === bar.time + barSec;
      feed(ln, dT, list, closed, own || sub, ewT, ewEnd, false);
    } else if (swok) feed(ln, dT, [fedOf(bar)], closed, true, null, false, true);
    return [swok, !ln.bad];
  };

  const name = tfLabel(o.dirTf);
  const head = (d: 1 | -1) => `${o.ticker} ${o.classic ? "Classic" : "Boom"} ${name} · ${d === 1 ? "▲ Bullish" : "▼ Bearish"}`;
  const alertT = (t: number | null) => (t === null ? "--" : dirSec >= 86_400 ? etDate(t) : clock(t));
  const alert = (st: SeqState, a: BoomAlert) => {
    st.alerts.push(a);
    if (st.alerts.length > 20) st.alerts.shift();
  };

  const create = (): SeqState => ({
    laneA: newLane(is1h ? "15m" : "1h", is1h ? "3m" : "5m"),
    laneB: newLane(is1h ? "15m" : "30m", is1h ? "1m" : "3m"),
    c2Lane: newLane(o.dirTf, o.c2ExecTf, true, graceSec),
    pois: poiTfs.map((tf) => ({ tf, seen: false, zones: [], closed: [], cur: null })),
    dH: null,
    dL: 0,
    dC: 0,
    dOp: 0,
    dO: null,
    dEval: false,
    pcH: null,
    pcL: 0,
    pcT: null,
    bias: 0,
    cnum: 0,
    dBias: 0,
    dNum: 0,
    broke: false,
    c2X: null,
    c2Dead: false,
    c2History: [],
    lastC2: false,
    scF: emptyScore(),
    scD: emptyScore(),
    scHas: false,
    pDir: 0,
    pF: emptyScore(),
    pT: null,
    c2T: null,
    wD: 0,
    wF: emptyScore(),
    lnOk: [true, true, true, true],
    alertIds: [0, 0, 0, 0],
    alerts: [],
  });

  const step = (st: SeqState, i: number, live: boolean) => {
    const bar = bars[i];
    const confirmed = !live;
    const dT = openOf(bar.time, o.dirTf);
    const inside = fineIn(i);
    const { laneA, laneB, c2Lane } = st;

    if (tfOk) {
      // C2 tracker: the chart's bar, or its CISD timeframe's candles inside it
      if (c2Fch) {
        const ewT = openOf(bar.time, o.c2ExecTf);
        feed(c2Lane, dT, [fedOf(bar)], confirmed, true, ewT, ewT + c2Lane.eSec === bar.time + barSec, false);
      } else if (inside?.length) feed(c2Lane, dT, candlesFrom(inside, o.c2ExecTf), confirmed, true, null, true, false);
      if (lanesOn) st.lnOk = [...laneFeed(laneA, i, dT, confirmed, inside), ...laneFeed(laneB, i, dT, confirmed, inside)];
    }
    // POI zones from each POI timeframe's own candles: the chart's where it divides them, else the 1-minute bars
    st.pois.forEach((p, k) => {
      if (poiOwn[k]) poiBar(p, bar);
      else if (inside) for (const m of inside) poiBar(p, m);
    });

    const newD = i > 0 && dT !== openOf(bars[i - 1].time, o.dirTf);
    const finalBar = confirmed && i + 1 < bars.length && openOf(bars[i + 1].time, o.dirTf) !== dT;
    for (const k of [0, 1]) {
      // k 0: the previous candle checked on the new candle's first bar (its last bar unseen); k 1: its final bar
      const evalNow = tfOk && (k === 0 ? newD && st.dH !== null && !st.dEval : !st.dEval && finalBar);
      if (evalNow && st.dH !== null && st.dO !== null) {
        const d = st.pcH === null ? 0 : c2Dir(st.pcH, st.pcL, st.dOp, st.dH, st.dL, st.dC);
        const f = d !== 0 && st.pcH !== null ? score(st, d, st.pcH, st.pcL, st.dH, st.dL, st.dO, bar.time) : st.pF;
        st.pDir = 0;
        if (d !== 0 && f.flags[0]) {
          st.bias = d;
          st.cnum = 3;
          st.scF = f;
          st.scHas = true;
          st.lastC2 = true;
          st.c2T = st.dO;
          st.c2X = d === 1 ? st.dL : st.dH;
          st.c2Dead = false;
          st.c2History.unshift(d === 1 ? st.dO : -st.dO);
          if (o.alerts.c2 && o.biasOk(d))
            alert(st, { id: `c2:${st.dO}`, dir: d, at: bar.time, text: `${head(d)} C2 closed + ${tfLabel(o.c2ExecTf)} CISD (C2 ${alertT(st.dO)})` });
        } else {
          // An invalidated C2 stops the count
          st.cnum = st.cnum > 0 && !st.broke ? st.cnum + 1 : 0;
          if (d !== 0 && graceSec > 0) {
            st.pDir = d;
            st.pF = f;
            st.pT = st.dO;
          }
        }
        st.pcH = st.dH;
        st.pcL = st.dL;
        st.pcT = st.dO;
        if (k === 1) st.dEval = true;
      }
      if (k === 0) {
        if (newD || st.dO === null) {
          st.dH = bar.high;
          st.dL = bar.low;
          st.dC = bar.close;
          st.dOp = bar.open;
          st.dO = dT;
          st.dEval = false;
          st.dBias = st.bias;
          st.dNum = st.cnum;
          st.broke = false;
          st.scD = st.scF;
          st.lastC2 = false;
          if (st.pT !== st.pcT) st.pDir = 0;
        } else {
          st.dH = Math.max(st.dH!, bar.high);
          st.dL = Math.min(st.dL, bar.low);
          st.dC = bar.close;
        }
        // A C3 to C5 taking the C2's protected extreme (bull: its low) invalidates that C2
        if (st.dNum >= 3 && st.dNum <= 5 && st.dBias !== 0 && st.c2X !== null && (st.dBias === 1 ? st.dL < st.c2X : st.dH! > st.c2X)) {
          st.broke = true;
          st.c2Dead = true;
        }
        // The live candle's quality: it took the candle before's low (high); both, its colour
        if (tfOk && i === bars.length - 1 && !st.dEval && st.pcH !== null) {
          const tL = st.dL < st.pcL;
          const tH = st.dH! > st.pcH;
          st.wD = tL && tH ? (st.dC > st.dOp ? 1 : st.dC < st.dOp ? -1 : 0) : tL ? 1 : tH ? -1 : 0;
          if (st.wD !== 0) st.wF = score(st, st.wD, st.pcH, st.pcL, st.dH!, st.dL, st.dO!, bar.time);
        }
      }
    }
    if (tfOk && !st.dEval && st.pDir !== 0 && c2Lane.dId === st.dO && c2Lane.pdId === st.pT) {
      // A pending C2 (closed without its CISD): its CISD early in this candle confirms it, which becomes C3
      const g = st.pDir === 1 ? c2Lane.pbu : c2Lane.pbe;
      if (g && g.e) {
        st.pF = { ...st.pF, flags: [true, st.pF.flags[1], st.pF.flags[2], st.pF.flags[3], st.pF.flags[4]] };
        st.bias = st.pDir;
        st.cnum = 3;
        st.dBias = st.pDir;
        st.dNum = 3;
        st.scF = st.pF;
        st.scD = st.pF;
        st.scHas = true;
        st.c2T = st.pT;
        st.c2X = st.pDir === 1 ? st.pcL : st.pcH;
        st.c2Dead = false;
        st.c2History.unshift(st.pDir === 1 ? st.pT! : -st.pT!);
        if (o.alerts.c2 && o.biasOk(st.pDir))
          alert(st, { id: `c2:${st.pT}`, dir: st.pDir, at: bar.time, text: `${head(st.pDir)} C2 + ${tfLabel(o.c2ExecTf)} CISD in C3 (C2 ${alertT(st.pT)})` });
        st.pDir = 0;
      } else if (!g || g.lk || bar.time + barSec > (st.dO ?? 0) + graceSec) st.pDir = 0;
    }
    while (st.c2History.length > 10) st.c2History.pop();

    // Alerts: each new C1 sweep or entry CISD of a lane while the table counts it ("Conditions: C3 only" on, in C3 only)
    if (tfOk && lanesOn && st.dBias !== 0) {
      const dir = st.dBias;
      const seqOk = !st.broke && (!o.c3Only || st.dNum === 3) && o.biasOk(dir);
      const cn = st.dNum === 3 && !st.broke ? "C3" : `C${st.dNum}`;
      for (let n = 0; n < 2; n++) {
        const ln = n === 0 ? laneA : laneB;
        const tr = dir === 1 ? ln.bu : ln.be;
        if (ln.dId !== dT) continue;
        for (const isS of [true, false]) {
          const k = n * 2 + (isS ? 0 : 1);
          const on = isS ? tr.s && st.lnOk[k] : tr.e && st.lnOk[k];
          const id = on ? (isS ? tr.sT : tr.eT) : null;
          if (id === null || id === st.alertIds[k]) continue;
          st.alertIds[k] = id;
          if (!seqOk || !(isS ? o.alerts.c1 : o.alerts.entry)) continue;
          const tf = tfLabel(isS ? ln.sweepTf : ln.execTf);
          alert(st, {
            id: `lane:${n}:${isS ? "s" : "e"}:${id}`,
            dir,
            at: bar.time,
            text: `${head(dir)} ${cn} · Lane ${n === 0 ? "A" : "B"}: ${tf}${isS ? ` C1 sweep (C1 ${alertT(tr.c1T)})` : ` entry CISD (${alertT(tr.eT)})`}`,
          });
        }
      }
    }
  };

  /** What the table and the panels read, after the last bar */
  const view = (st: SeqState): SequenceView => {
    const c3 = st.dNum === 3 && st.dBias !== 0 && !st.broke;
    const lastDT = bars.length ? openOf(bars[bars.length - 1].time, o.dirTf) : null;
    const q = st.lastC2 ? st.scF : c3 ? st.scD : st.wF;
    return {
      dirTf: o.dirTf,
      c2ExecTf: o.c2ExecTf,
      tfOk,
      hi,
      bias: st.bias,
      dBias: st.dBias,
      dNum: st.dNum,
      lastC2: st.lastC2,
      broke: st.broke,
      c2Dead: st.c2Dead,
      quality: q,
      qualityDir: st.lastC2 ? st.bias : c3 ? st.dBias : st.wD,
      qualityIsC2: st.lastC2 || c3,
      c2Time: st.c2T,
      candleTime: st.dO,
      behind: st.scD,
      behindHas: st.scHas,
      pending: st.pDir,
      poiTfs,
      poiAll,
      poiErr: st.pois.some((p) => !p.seen),
      c2History: st.c2History,
      alerts: st.alerts,
      lanes: [st.laneA, st.laneB].map((lane, n) => {
        const tr = st.dBias === 1 ? lane.bu : lane.be;
        const cur = lanesOn && st.dBias !== 0 && lane.dId === lastDT;
        const sweepOk = st.lnOk[n * 2];
        const entryOk = st.lnOk[n * 2 + 1];
        return {
          name: n === 0 ? "A" : "B",
          sweepTf: lane.sweepTf,
          execTf: lane.execTf,
          sweepOk,
          entryOk,
          sweep: cur && tr.s && sweepOk,
          entry: cur && tr.e && entryOk,
          c1T: tr.c1T,
          watchT: lane.pStart,
          eT: tr.eT,
        };
      }),
    };
  };

  return { create, step, clone: cloneState, view };
}

/** Boom°'s sequence engine over `bars` of timeframe `chart`, from its first bar */
export function runSequence(bars: readonly Bar[], chart: Timeframe, o: SequenceOptions): SequenceView {
  const engine = createSequenceEngine(bars, chart, o);
  const st = engine.create();
  for (let i = 0; i < bars.length; i++) engine.step(st, i, i === bars.length - 1);
  return engine.view(st);
}
