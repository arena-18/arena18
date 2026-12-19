// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Ported from "Boom°" (No SMT) by athenav135 (github.com/athenav135/minions, Pine v6, MPL-2.0), itself built on
// ICT2023Trader's Fractal Model (github.com/ict2023trader/Indicators). The T-Spot zones are the Fractal Model's
// ("FM° MTF HTF", LatestUpdate/FM_MTF_HTF-Latest.pine), which states no licence; they are re-implemented here from
// how that script behaves, not copied.
//
// The model, as Boom° runs it on every chart bar (its Monitor and Update):
//   - each HTF candle (the model's timeframe) can be swept by the next: a bar trading past the previous candle's high
//     starts a bearish setup (low: bullish), one live setup a side. The candle doing it is C2, the one swept C1. It is
//     "confirmed" while price is back inside, and only goes on if C2 closes back inside (else it is dropped).
//   - its CISD level: from C2's extreme back to the run of candles of the other colour leading into it (dojis skipped),
//     the open of the first of them (FindCISDLevel). A close through it, once C2 is back inside, triggers it; a new
//     extreme re-anchors it. After C2 closes, the CISD can still trigger in C3.
//   - in C3 a trade past C2's extreme starts a new setup (C3 becomes a C2); a setup whose CISD had triggered is then
//     invalid ("xC2").
//   - the C3 entry zone, once the CISD has triggered: from C2's middle to C3's open, or to the middle of the CISD's
//     bodies when C2's middle sits inside them. At C4's open a setup whose CISD triggered is kept, with a C4 zone from
//     C3's middle to C4's open, invalid if C4 trades past C3's extreme; one whose CISD never triggered is dropped.
//   - IC-CISD: after the main CISD, through C4, each candle of the other colour arms a level at its open (re-anchored on
//     the run into each new extreme); a close back through it with a 3-bar swing in between marks that swing ("●"),
//     greyed once traded through and cleared 10 bars later.
//   - projections: deviations of the CISD leg (its extreme to the CISD candle's far side), labels only.
// This app's changes, each said where it is made: everything runs on the chart's bars as they close, the forming bar
// as if it closed now (Boom°'s realtime run, which Pine repeats every tick); bar positions stand in for times; the
// model runs over the last MODEL_BARS bars or enough for its candles, as Boom°'s "Calculated Bars" (1000) does.

import { bucketStart } from "../../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../../market/types";

/** Bars the model runs over at least (Boom°'s Calculated Bars) */
export const MODEL_BARS = 1000;
/** Bars a taken IC dot stays grey before it goes, and IC-CISDs kept (IC_GREY_BARS, IC_REGISTRY_CAP) */
const IC_GREY_BARS = 10;
const IC_CAP = 100;
/** FindCISDLevel looks back at most this far */
const CISD_REACH = 500;

export interface HtfCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  /** Its first bar, the bars of its high and low, its last bar so far */
  oIdx: number;
  hIdx: number;
  lIdx: number;
  cIdx: number;
  /** The next candle's open, once it has opened (Boom°'s c_time) */
  cTime: number | null;
  /** Its open (unix seconds) */
  time: number;
}

export interface IcCisd {
  bull: boolean;
  level: number;
  startIdx: number;
  endIdx: number;
  extreme: number;
  extremeIdx: number;
  taken: boolean;
  takenIdx: number | null;
  visible: boolean;
  removed: boolean;
}

export interface BoomSetup {
  bull: boolean;
  confirmed: boolean;
  postC2: boolean;
  sweepPrice: number;
  /** The bar of C1's extreme (the sweep line starts there), the bar it was swept on */
  sweepFromIdx: number;
  sweepIdx: number;
  /** C1's first bar, C2's first bar */
  sweptCandleIdx: number;
  htfCandleIdx: number;
  /** Where the sweep line stops */
  sweepEndIdx: number;
  htfCount: number;
  c2X: number;
  c2Y: number;
  c2Extreme: number | null;
  cisdLevel: number | null;
  cisdStartIdx: number | null;
  cisdEndIdx: number | null;
  trackedExtreme: number;
  extremeIdx: number;
  cisdTriggered: boolean;
  invalid: boolean;
  icList: IcCisd[];
  icActive: boolean;
  icPending: boolean;
  icLevel: number | null;
  icStartIdx: number | null;
  icExtreme: number | null;
  icExtremeIdx: number | null;
  icLastExtreme: number | null;
  proj: { a1: number; a0: number; startIdx: number } | null;
  /** C4's end (unix seconds): C4's invalidation is checked before it */
  liqEnd: number | null;
  c2Mid: number | null;
  c3Open: number | null;
  /** The C3 zone: its bars (right null while C3 runs) and prices */
  ez3: { top: number; bot: number } | null;
  ez3Left: number | null;
  ez3Right: number | null;
  c3Mid: number | null;
  c3Extreme: number | null;
  ez4: { top: number; bot: number } | null;
  ez4Left: number | null;
  /** C4's close (unix seconds) */
  ez4RightTime: number | null;
  ez4Invalid: boolean;
  ez4InvalidIdx: number | null;
  /** This app's: the C2 candle (for the PSP and SMT tags) */
  c2Time: number | null;
}

/** The Fractal Model's T-Spot: a box from the candle before's middle to this candle's open, over C3 to C6 */
export interface TSpot {
  bull: boolean;
  /** C2's extreme (past it the setup is dead, "XC2") and where its label goes */
  extreme: number;
  extremeIdx: number;
  c2Time: number;
  /** 1 while in C3, 2 from C4; 0 finished */
  phase: 0 | 1 | 2;
  dead: boolean;
  /** "XC2" in C3 (red) or later (orange in the original) */
  deadInPhase: 1 | 2 | null;
  stages: { stage: number; left: number; right: number; top: number; bot: number; invalid: boolean }[];
}

export interface ModelOptions {
  /** The model's candles (Boom: 1H on a 1m chart, else 4H) */
  htf: Timeframe;
  /** HTF candles kept (Boom°: at least 4, the model panel's count, 6) */
  maxDisplay: number;
  /** Setups kept beyond those on the kept candles */
  history: number;
  projWick: boolean;
  /** Last T-Spot candle, 4-6 */
  maxCandle: number;
  /** T-Spot setups kept (the Fractal Model's History, 1) */
  tspotHistory: number;
  /** Bars the model runs over (Boom°'s runtime window: Calculated Bars, extended to fill its candles); MODEL_BARS when absent */
  runtime?: number;
  /** "Calculate on Close?": the forming bar runs the model only when it opens a new HTF candle */
  onClose?: boolean;
}

export interface ModelResult {
  /** Newest first, as Boom° keeps them */
  candles: HtfCandle[];
  setups: BoomSetup[];
  liveBull: BoomSetup | null;
  liveBear: BoomSetup | null;
  ics: IcCisd[];
  tspots: TSpot[];
  /** The bar the model started on */
  start: number;
}

const htfEnd = (time: number, htf: Timeframe) => bucketStart(time, htf) + timeframeSeconds(htf);

/** FindCISDLevel: from `extremeIdx` back, the first non-doji candle of colour `bias`, then on while they keep it; its open */
export function findCisdLevel(bars: Bar[], extremeIdx: number, bias: 1 | -1): { price: number; idx: number } | null {
  let found: { price: number; idx: number } | null = null;
  for (let j = extremeIdx; j >= Math.max(0, extremeIdx - CISD_REACH); j--) {
    const b = bars[j];
    const att = b.close > b.open ? 1 : b.close < b.open ? -1 : 0;
    if (att === 0) continue;
    if (!found) {
      if (att === bias) found = { price: b.open, idx: j };
    } else {
      if (att !== bias) break;
      found = { price: b.open, idx: j };
    }
  }
  return found;
}

function newSetup(bull: boolean, sweepPrice: number, sweepFromIdx: number, i: number, sweptCandleIdx: number, htfCandleIdx: number, bar: Bar): BoomSetup {
  return {
    bull,
    confirmed: false,
    postC2: false,
    sweepPrice,
    sweepFromIdx,
    sweepIdx: i,
    sweptCandleIdx,
    htfCandleIdx,
    sweepEndIdx: i + 50,
    htfCount: 1,
    c2X: i,
    c2Y: bull ? bar.low : bar.high,
    c2Extreme: null,
    cisdLevel: null,
    cisdStartIdx: null,
    cisdEndIdx: null,
    trackedExtreme: bull ? bar.low : bar.high,
    extremeIdx: i,
    cisdTriggered: false,
    invalid: false,
    icList: [],
    icActive: false,
    icPending: false,
    icLevel: null,
    icStartIdx: null,
    icExtreme: null,
    icExtremeIdx: null,
    icLastExtreme: null,
    proj: null,
    liqEnd: null,
    c2Mid: null,
    c3Open: null,
    ez3: null,
    ez3Left: null,
    ez3Right: null,
    c3Mid: null,
    c3Extreme: null,
    ez4: null,
    ez4Left: null,
    ez4RightTime: null,
    ez4Invalid: false,
    ez4InvalidIdx: null,
    c2Time: null,
  };
}

/** Boom°'s model, and the Fractal Model's T-Spots on the same candles, over `bars` of timeframe `chart` */
export function runModel(bars: Bar[], chart: Timeframe, o: ModelOptions): ModelResult {
  const last = bars.length - 1;
  const chartSec = timeframeSeconds(chart);
  const htfSec = timeframeSeconds(o.htf);
  const need = Math.ceil(((o.maxDisplay + o.history + 2) * htfSec) / chartSec);
  const start = Math.max(0, last - (o.runtime ?? Math.max(MODEL_BARS, need)));

  const candles: HtfCandle[] = [];
  const setups: BoomSetup[] = [];
  let liveBear: BoomSetup | null = null;
  let liveBull: BoomSetup | null = null;
  let ics: IcCisd[] = [];

  const cisdAt = (s: BoomSetup, extremeIdx: number) => {
    const found = findCisdLevel(bars, extremeIdx, s.bull ? -1 : 1);
    if (found) {
      s.cisdLevel = found.price;
      s.cisdStartIdx = found.idx;
    }
    return found;
  };
  const project = (s: BoomSetup) => {
    if (s.cisdStartIdx === null) return;
    const cb = bars[s.cisdStartIdx];
    const eb = bars[s.extremeIdx];
    if (o.projWick) s.proj = { a1: s.trackedExtreme, a0: s.bull ? cb.high : cb.low, startIdx: s.cisdStartIdx };
    else
      s.proj = s.bull
        ? { a1: Math.min(eb.open, eb.close), a0: Math.max(cb.open, cb.close), startIdx: s.cisdStartIdx }
        : { a1: Math.max(eb.open, eb.close), a0: Math.min(cb.open, cb.close), startIdx: s.cisdStartIdx };
  };

  // ── Entry zones ──
  const bodyRange = (a: number, b: number) => {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = Math.max(Math.min(a, b), Math.max(a, b) - 500); j <= Math.max(a, b); j++) {
      hi = Math.max(hi, bars[j].open, bars[j].close);
      lo = Math.min(lo, bars[j].open, bars[j].close);
    }
    return { lo, hi, mid: (hi + lo) / 2 };
  };
  const trySetZone3 = (s: BoomSetup) => {
    if (s.ez3 || s.invalid || !s.postC2 || !s.cisdTriggered || s.c2Mid === null || s.c3Open === null || s.cisdStartIdx === null) return;
    const body = bodyRange(s.cisdStartIdx, s.extremeIdx);
    const inside = s.c2Mid >= body.lo && s.c2Mid <= body.hi;
    const y2 = inside ? body.mid : s.c3Open;
    s.ez3 = { top: Math.max(s.c2Mid, y2), bot: Math.min(s.c2Mid, y2) };
  };
  const trySetZone4 = (s: BoomSetup, c3: HtfCandle, c4Open: number, left: number, rightTime: number) => {
    if (s.invalid) return;
    const mid = (c3.h + c3.l) / 2;
    s.c3Mid = mid;
    s.c3Extreme = s.bull ? c3.l : c3.h;
    s.ez4Left = left;
    s.ez4RightTime = rightTime;
    if (!s.ez4) {
      s.ez4 = { top: Math.max(mid, c4Open), bot: Math.min(mid, c4Open) };
      s.ez4Invalid = false;
    }
  };

  // ── IC-CISD ──
  const clearIcPending = (s: BoomSetup) => {
    s.icPending = false;
    s.icLevel = s.icStartIdx = s.icExtreme = s.icExtremeIdx = null;
  };
  const stopIc = (s: BoomSetup) => {
    s.icActive = false;
    clearIcPending(s);
  };
  const resetIc = (s: BoomSetup) => {
    stopIc(s);
    s.icLastExtreme = null;
    for (const ic of s.icList) ic.removed = true;
    s.icList = [];
  };
  const icHardStop = (s: BoomSetup, i: number) => s.invalid || s.ez4Invalid || (s.ez4RightTime !== null && bars[i].time >= s.ez4RightTime);
  const icFindSwing = (s: BoomSetup, endIdx: number) => {
    let best: { px: number; idx: number } | null = null;
    if (s.icStartIdx === null || endIdx <= s.icStartIdx) return best;
    for (let m = s.icStartIdx; m <= endIdx - 1; m++) {
      if (m < 1 || m + 1 > endIdx) continue;
      const [l, c, r] = [bars[m - 1], bars[m], bars[m + 1]];
      if (s.bull ? c.low <= l.low && c.low <= r.low : c.high >= l.high && c.high >= r.high) {
        const px = s.bull ? c.low : c.high;
        if (!best || (s.bull ? px < best.px : px > best.px)) best = { px, idx: m };
      }
    }
    return best;
  };
  const icUpdate = (s: BoomSetup, i: number, confirmed: boolean) => {
    if (s.cisdTriggered) for (const ic of s.icList) ic.visible = true;
    if (!confirmed) return;
    if (icHardStop(s, i)) return stopIc(s);
    if (s.cisdEndIdx === null) {
      if (!s.invalid && (s.icActive || s.icPending)) resetIc(s);
      else stopIc(s);
      return;
    }
    if (i <= s.cisdEndIdx) {
      if (s.icActive || s.icPending) {
        clearIcPending(s);
        s.icActive = false;
      }
      return;
    }
    if (!s.icActive) {
      s.icActive = true;
      clearIcPending(s);
    }
    const bar = bars[i];
    const opp = s.bull ? bar.close < bar.open : bar.close > bar.open;
    if (s.icPending && s.icExtreme !== null && s.icExtremeIdx !== null) {
      const newExt = s.bull ? bar.low < s.icExtreme : bar.high > s.icExtreme;
      if (newExt) {
        s.icExtreme = s.bull ? bar.low : bar.high;
        s.icExtremeIdx = i;
        const lvl = findCisdLevel(bars, i, s.bull ? -1 : 1);
        if (lvl) {
          s.icLevel = lvl.price;
          s.icStartIdx = lvl.idx;
        }
      }
      if (i > s.icExtremeIdx && s.icLevel !== null && (s.bull ? bar.close > s.icLevel : bar.close < s.icLevel)) {
        const sw = icFindSwing(s, i);
        if (sw) {
          const ic: IcCisd = { bull: s.bull, level: s.icLevel, startIdx: s.icStartIdx!, endIdx: i, extreme: sw.px, extremeIdx: sw.idx, taken: false, takenIdx: null, visible: s.cisdTriggered, removed: false };
          s.icList.push(ic);
          ics.push(ic);
          while (ics.length > IC_CAP) ics.shift();
          s.icLastExtreme = sw.px;
          clearIcPending(s);
        } else if (!newExt) clearIcPending(s);
      }
    } else if (opp) {
      s.icPending = true;
      s.icLevel = bar.open;
      s.icStartIdx = i;
      s.icExtreme = s.bull ? bar.low : bar.high;
      s.icExtremeIdx = i;
    }
  };
  const icMarkTakenAll = (i: number) => {
    const bar = bars[i];
    ics = ics.filter((ic) => {
      let drop = ic.removed || (!ic.visible && i - ic.endIdx > 500);
      if (!drop) {
        if (!ic.taken && (ic.bull ? bar.low < ic.extreme : bar.high > ic.extreme)) {
          ic.taken = true;
          ic.takenIdx = i;
        }
        drop = ic.taken && ic.takenIdx !== null && i - ic.takenIdx >= IC_GREY_BARS;
      }
      return !drop;
    });
  };

  // ── The Fractal Model's T-Spots ──
  const tspots: TSpot[] = [];
  let tBull: TSpot | null = null;
  let tBear: TSpot | null = null;
  const tspotStage = (bull: boolean, prev: HtfCandle, i: number, stage: number) => {
    const mid = (prev.h + prev.l) / 2;
    return { stage, left: i, right: i, top: Math.max(bars[i].open, mid), bot: Math.min(bars[i].open, mid), invalid: false };
  };
  const tspotRegister = (t: TSpot) => {
    tspots.push(t);
    while (o.tspotHistory > 0 && tspots.length > o.tspotHistory) {
      const gone = tspots.shift()!;
      gone.dead = true;
      gone.phase = 0;
      gone.stages = [];
    }
  };
  /** At a new HTF candle: a C2 just closed starts a setup, else each running one moves to its next candle */
  const tspotPeriod = (i: number) => {
    // candles[0] is the candle just closed (C2), candles[1] the one before (C1)
    if (candles.length < 2) return;
    const [c2, c1] = [candles[0], candles[1]];
    for (const bull of [true, false]) {
      const trigger = bull ? c2.l < c1.l && c2.c > c1.l : c2.h > c1.h && c2.c < c1.h;
      let cur = bull ? tBull : tBear;
      if (trigger) {
        cur = { bull, extreme: bull ? c2.l : c2.h, extremeIdx: bull ? c2.lIdx : c2.hIdx, c2Time: c2.time, phase: 1, dead: false, deadInPhase: null, stages: [tspotStage(bull, c2, i, 3)] };
        tspotRegister(cur);
      } else if (cur && !cur.dead && cur.phase !== 0) {
        const now = cur.stages[cur.stages.length - 1];
        now.right = i;
        if (cur.phase === 1) {
          cur.stages.push(tspotStage(bull, c2, i, 4));
          cur.phase = 2;
        } else if (!now.invalid && now.stage < o.maxCandle) cur.stages.push(tspotStage(bull, c2, i, now.stage + 1));
        else cur.phase = 0;
      }
      if (bull) tBull = cur;
      else tBear = cur;
    }
  };
  const tspotBar = (i: number) => {
    const bar = bars[i];
    for (const t of [tBull, tBear]) {
      if (!t || t.dead || t.phase === 0) continue;
      const now = t.stages[t.stages.length - 1];
      now.right = i;
      if (t.bull ? bar.low < t.extreme : bar.high > t.extreme) {
        t.dead = true;
        t.deadInPhase = t.phase as 1 | 2;
        t.phase = 0;
        continue;
      }
      // From C4: a close past the box (the bar before's, as the original reads close[1]) marks the stage XC
      if (t.phase === 2 && !now.invalid && i > 0 && (t.bull ? bars[i - 1].close < now.bot : bars[i - 1].close > now.top)) now.invalid = true;
    }
  };

  // ── The model, bar by bar ──
  const monitor = (i: number, isNew: boolean, confirmed: boolean) => {
    const bar = bars[i];
    const prevClose = bars[i - 1]?.close ?? bar.close;
    if (isNew) {
      if (liveBear && liveBear.sweepIdx !== i && !liveBear.postC2 && !(prevClose < liveBear.sweepPrice)) liveBear = null;
      if (liveBull && liveBull.sweepIdx !== i && !liveBull.postC2 && !(prevClose > liveBull.sweepPrice)) liveBull = null;
    }
    const prevIdx = isNew ? 0 : 1;
    if (candles.length > prevIdx) {
      const prev = candles[prevIdx];
      const first = candles[0];
      const highBreached = bar.high > prev.h;
      const lowBreached = bar.low < prev.l;
      // C4 invalidation
      for (const s of setups) {
        if (!(s.cisdTriggered && s.liqEnd !== null && bar.time < s.liqEnd)) continue;
        if (!s.ez4Invalid && s.c3Extreme !== null && s.ez4Left !== null && s.ez4RightTime !== null && bar.time < s.ez4RightTime && (s.bull ? bar.low < s.c3Extreme : bar.high > s.c3Extreme)) {
          s.ez4Invalid = true;
          s.ez4InvalidIdx = i + 1;
        }
        icUpdate(s, i, confirmed);
      }
      for (const bull of [false, true]) {
        const live = bull ? liveBull : liveBear;
        const past = (p: number, ref: number) => (bull ? p < ref : p > ref);
        const ext = bull ? bar.low : bar.high;
        const sweepTo = (s: BoomSetup) => (bull ? bar.close > s.sweepPrice : bar.close < s.sweepPrice);
        if (!live) {
          if (bull ? lowBreached : highBreached) {
            const s = newSetup(bull, bull ? prev.l : prev.h, bull ? prev.lIdx : prev.hIdx, i, prev.oIdx, isNew ? i : first.oIdx, bar);
            if (!isNew && !past(ext, bull ? first.l : first.h)) {
              s.trackedExtreme = bull ? first.l : first.h;
              s.extremeIdx = bull ? first.lIdx : first.hIdx;
            }
            cisdAt(s, s.extremeIdx);
            if (sweepTo(s)) s.confirmed = true;
            if (bull) liveBull = s;
            else liveBear = s;
          }
          continue;
        }
        const s = live;
        if (!s.postC2) {
          s.confirmed = sweepTo(s);
          if (past(ext, s.trackedExtreme)) {
            s.trackedExtreme = ext;
            s.extremeIdx = i;
            s.c2X = i;
            s.c2Y = ext;
            if (cisdAt(s, i)) {
              s.cisdTriggered = false;
              s.cisdEndIdx = null;
              resetIc(s);
            }
          }
          if (s.cisdLevel !== null && s.cisdEndIdx === null && (bull ? bar.close > s.cisdLevel : bar.close < s.cisdLevel)) s.cisdEndIdx = i;
          if (s.confirmed && s.cisdLevel !== null && !s.cisdTriggered && s.cisdEndIdx !== null) {
            s.cisdTriggered = true;
            project(s);
          }
          icUpdate(s, i, confirmed);
          continue;
        }
        // In C3: past C2's extreme, C3 becomes a new C2
        if (s.c2Extreme !== null && past(ext, s.c2Extreme) && candles.length > 1) {
          if (s.cisdTriggered) {
            s.invalid = true;
            stopIc(s);
            setups.unshift(s);
          }
          const oldC2 = candles[1];
          const n = newSetup(bull, s.c2Extreme, bull ? oldC2.lIdx : oldC2.hIdx, i, s.htfCandleIdx, first.oIdx, bar);
          cisdAt(n, i);
          if (sweepTo(n)) n.confirmed = true;
          if (bull) liveBull = n;
          else liveBear = n;
          continue;
        }
        if (s.cisdLevel !== null && !s.cisdTriggered && (bull ? bar.close > s.cisdLevel : bar.close < s.cisdLevel)) {
          s.cisdTriggered = true;
          s.cisdEndIdx = i;
          project(s);
          s.liqEnd = htfEnd(bar.time, o.htf) + htfSec;
          trySetZone3(s);
        }
        icUpdate(s, i, confirmed);
      }
    }
    if (!isNew) return;
    for (const bull of [false, true]) {
      const s = bull ? liveBull : liveBear;
      if (!s || s.sweepIdx === i) continue;
      s.htfCount += 1;
      const done = () => {
        if (bull) liveBull = null;
        else liveBear = null;
      };
      if (!s.postC2) {
        if (bull ? prevClose > s.sweepPrice : prevClose < s.sweepPrice) {
          // C2 closed back inside: this candle is C3
          const c2 = candles[0];
          s.postC2 = true;
          s.confirmed = true;
          s.sweepEndIdx = i;
          s.c2Extreme = bull ? c2.l : c2.h;
          s.c2Mid = (c2.h + c2.l) / 2;
          s.c2Time = c2.time;
          s.c3Open = bar.open;
          s.ez3Left = i;
          trySetZone3(s);
        } else done();
      } else if (s.htfCount >= 2) {
        // C3 closed: kept with its C4 zone if its CISD triggered, else dropped
        if (s.cisdTriggered) {
          if (!s.proj && s.cisdLevel !== null) project(s);
          s.liqEnd = htfEnd(bar.time, o.htf) + htfSec;
          s.ez3Right = i;
          trySetZone4(s, candles[0], bar.open, i, htfEnd(bar.time, o.htf));
          setups.unshift(s);
        }
        done();
      }
    }
    const time = bucketStart(bar.time, o.htf);
    if (candles.length) candles[0].cTime = time;
    candles.unshift({ o: bar.open, h: bar.high, l: bar.low, c: bar.close, oIdx: i, hIdx: i, lIdx: i, cIdx: i, cTime: null, time });
    while (setups.length > (o.maxDisplay + o.history) * 2) setups.pop();
    if (candles.length > o.maxDisplay) candles.pop();
  };

  for (let i = start; i <= last; i++) {
    const bar = bars[i];
    const confirmed = i < last;
    const isNew = i > start && bucketStart(bar.time, o.htf) !== bucketStart(bars[i - 1].time, o.htf);
    icMarkTakenAll(i);
    // The T-Spots read the candle just closed before Boom°'s model adds the new one
    if (isNew) tspotPeriod(i);
    if (isNew || !o.onClose || confirmed) monitor(i, isNew, confirmed);
    if (candles.length) {
      const c = candles[0];
      if (bar.high > c.h) {
        c.h = bar.high;
        c.hIdx = i;
      }
      if (bar.low < c.l) {
        c.l = bar.low;
        c.lIdx = i;
      }
      c.c = bar.close;
      c.cIdx = i;
    }
    tspotBar(i);
  }

  return { candles, setups, liveBull, liveBear, ics, tspots, start };
}

/** Boom°'s LatestFormation: the newest confirmed, still valid setup (archived, or live past C2 with its CISD) */
export function latestFormation(r: ModelResult, bullOk: boolean, bearOk: boolean): BoomSetup | null {
  let best: BoomSetup | null = null;
  const ok = (s: BoomSetup) => (s.bull ? bullOk : bearOk);
  for (const s of r.setups) if (s.confirmed && !s.invalid && ok(s) && (!best || s.htfCandleIdx > best.htfCandleIdx)) best = s;
  for (const lv of [r.liveBear, r.liveBull]) if (lv && ok(lv) && lv.postC2 && lv.cisdTriggered && !lv.invalid && (!best || lv.htfCandleIdx > best.htfCandleIdx)) best = lv;
  return best;
}
