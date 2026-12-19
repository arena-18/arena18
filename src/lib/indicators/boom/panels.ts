// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Boom°'s HTF panels, ported from athenav135's "Boom°" (github.com/athenav135/minions, MPL-2.0): up to three clusters of
// higher-timeframe candles right of price (HTF1 to HTF3, the HTF Profiler's Classic ladder by default), built from the
// chart's own bars, each with its fair value gaps, SMT lines against the SMT pairs (one market past the candle before's
// high or low while the other is not), the C1 to C2 sweep lines, C1 to C4 labels on the latest standing sweep, the
// candles' times and the timeframe with the time left on its candle. The panel whose timeframe is the model's shows the
// model's own candles, its sweep lines and the ● on a C2 the sequence table confirmed. Also the model candles' vertical
// lines and dotted high and low lines, and the HTF open trace.
// The ladder above a 4H chart and the bars each panel reads (GXVUtils' htfAutoTf and htfRuntimeBars, a closed library)
// are read from Boom°'s own tooltips; a timeframe this app has no candles for (3M, 1Y) is left out.

import { candleCloseAt, periodOf, tfLabel, tfSeconds, type PeriodTf } from "../../market/periods";
import { etMinuteOfDay, etOffsetSeconds, monthName, tradeDay } from "../../market/time";
import type { Bar } from "../../market/types";
import { withAlpha, type Drawing } from "../types";
import type { HtfCandle } from "./model";

export interface PanelCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  oIdx: number;
  cIdx: number;
  /** Open, unix seconds */
  time: number;
  /** The time or day written under it */
  dow: string;
  smtBull: boolean;
  smtBear: boolean;
  psp: boolean;
  /** GXV's PSP: an SMT where the two candles also closed opposite ways (the glow, this app's addition to Boom°) */
  pspBull: boolean;
  pspBear: boolean;
  left: number;
  right: number;
  wick: number;
}

/** A pair's candle aligned to a panel candle (same open) */
interface PairCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  time: number;
}

/** The SMT pairs' chart-timeframe bars, inverse ones already upside down */
export interface PanelPair {
  bars: readonly Bar[];
}

/** Boom°'s Classic ladder by chart length (<3m, <15m, <1H, <4H, <1D, then longer), a 3m chart on 30m / 1H / 4H */
export function autoLadder(chartSec: number): PeriodTf[] {
  if (chartSec === 180) return ["30m", "60m", "240m"];
  if (chartSec < 180) return ["5m", "15m", "60m"];
  if (chartSec < 900) return ["15m", "60m", "240m"];
  if (chartSec < 3600) return ["60m", "240m", "D"];
  if (chartSec < 14_400) return ["240m", "D", "W"];
  if (chartSec < 86_400) return ["D", "W", "M"];
  return ["W", "M", "3M"];
}

/** Panel timeframes this app has candles for */
const DRAWABLE = (tf: PeriodTf) => tf !== "3M" && tf !== "12M";

/** "M", "T", "W", "T", "F", "S", "S" for the trade date of `time` */
function dayLetter(time: number): string {
  const weekday = (((tradeDay(time) + 4) % 7) + 7) % 7; // 0 Sunday
  return ["S", "M", "T", "W", "T", "F", "S"][weekday];
}

function etParts(time: number) {
  const d = new Date((time + etOffsetSeconds(time)) * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
}

function hhmm(time: number): string {
  const m = etMinuteOfDay(time);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The candle's time text: HH:mm under a day, the weekday on 1D, "Nov 2" under a month, "Nov", a quarter, a year */
export function panelDow(time: number, tf: PeriodTf): string {
  const sec = tfSeconds(tf) ?? 0;
  if (sec < 86_400) return hhmm(time);
  if (sec === 86_400) return dayLetter(time);
  const p = etParts(time);
  if (sec < 30 * 86_400) return `${monthName(p.m)} ${p.d}`;
  if (sec < 90 * 86_400) return monthName(p.m);
  if (sec < 360 * 86_400) return `Q${Math.floor(p.m / 3) + 1}`;
  return String(p.y);
}

/** Time left on the candle of `tf` holding `now`, as Boom°'s RemainingTime: "45", "12:05", "01:12:05", "2D 01:12:05" */
export function remainingText(now: number, tf: PeriodTf): string {
  const close = candleCloseAt(now, tf);
  if (close === null) return "n/a";
  const left = Math.max(0, close - now);
  const days = Math.floor(left / 86_400);
  const hours = Math.floor((left - days * 86_400) / 3600);
  const minutes = Math.floor((left - days * 86_400 - hours * 3600) / 60);
  const seconds = Math.floor(left - days * 86_400 - hours * 3600 - minutes * 60);
  const p2 = (n: number) => String(n).padStart(2, "0");
  let r = p2(seconds);
  if (minutes > 0 || hours > 0 || days > 0) r = `${p2(minutes)}:${r}`;
  if (hours > 0 || days > 0) r = `${p2(hours)}:${r}`;
  if (days > 0) r = `${days}D ${r}`;
  return r;
}

/** Bars a panel reads: at least Calculated Bars, enough for its candles, at most 5,000 */
export function runtimeBars(tf: PeriodTf, count: number, chartSec: number, calcBars: number): number {
  const need = Math.ceil(((count + 1) * (tfSeconds(tf) ?? 0)) / chartSec);
  return Math.min(5000, Math.max(calcBars, need));
}

/** Collects a panel's candles from the chart's bars over its window, newest first, at most `count` */
export function collectCandles(bars: readonly Bar[], tf: PeriodTf, count: number, from: number): PanelCandle[] {
  const out: PanelCandle[] = [];
  let key: number | null = null;
  for (let i = Math.max(0, from); i < bars.length; i++) {
    const b = bars[i];
    const start = periodOf(b.time, tf)?.start ?? null;
    if (start === null) continue;
    if (key === null || start !== key) {
      key = start;
      out.unshift({ o: b.open, h: b.high, l: b.low, c: b.close, oIdx: i, cIdx: i, time: b.time, dow: panelDow(b.time, tf), smtBull: false, smtBear: false, psp: false, pspBull: false, pspBear: false, left: 0, right: 0, wick: 0 });
      if (out.length > count) out.pop();
    } else {
      const c = out[0];
      c.h = Math.max(c.h, b.high);
      c.l = Math.min(c.l, b.low);
      c.c = b.close;
      c.cIdx = i;
    }
  }
  return out;
}

/** The model's candles as a panel, with their time text (Boom°: the weekday on 1D, "Nov 2" on 1W, else HH:mm) */
export function modelPanelCandles(candles: readonly HtfCandle[], bars: readonly Bar[], tf: PeriodTf): PanelCandle[] {
  return candles.map((c) => {
    const time = bars[c.oIdx].time;
    const sec = tfSeconds(tf) ?? 0;
    const dow = sec === 86_400 ? dayLetter(time) : sec === 7 * 86_400 ? panelDow(time, "W") : hhmm(time);
    return { o: c.o, h: c.h, l: c.l, c: c.c, oIdx: c.oIdx, cIdx: c.cIdx, time, dow, smtBull: false, smtBear: false, psp: false, pspBull: false, pspBear: false, left: 0, right: 0, wick: 0 };
  });
}

/** Each pair's candles over the panel's: the pair's bars at the chart's bar times inside each panel candle */
function pairCandles(bars: readonly Bar[], arr: readonly PanelCandle[], pair: PanelPair): Map<number, PairCandle> {
  const out = new Map<number, PairCandle>();
  if (!arr.length || !pair.bars.length) return out;
  const own = new Set<number>();
  const oldest = arr[arr.length - 1].oIdx;
  for (let i = oldest; i < bars.length; i++) own.add(bars[i].time);
  // Each pair bar to the panel candle its time falls in (arr newest first, so walk oldest to newest)
  const chrono = [...arr].reverse();
  let k = 0;
  for (const b of pair.bars) {
    if (b.time < chrono[0].time || !own.has(b.time)) continue;
    while (k + 1 < chrono.length && b.time >= chrono[k + 1].time) k++;
    const c = chrono[k];
    const p = out.get(c.time);
    if (!p) out.set(c.time, { o: b.open, h: b.high, l: b.low, c: b.close, time: c.time });
    else {
      p.h = Math.max(p.h, b.high);
      p.l = Math.min(p.l, b.low);
      p.c = b.close;
    }
  }
  return out;
}

/** Boom°'s PanelFeatures: each candle's SMT against the candle before on either pair, and its PSP against pair 1 */
export function panelFeatures(bars: readonly Bar[], arr: PanelCandle[], pairs: readonly PanelPair[], o: { smt: boolean; psp: boolean }) {
  for (const c of arr) c.smtBull = c.smtBear = c.psp = c.pspBull = c.pspBear = false;
  if (!(o.smt || o.psp) || !arr.length) return;
  pairs.forEach((pair, slot) => {
    const pc = pairCandles(bars, arr, pair);
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      const p = pc.get(cur.time);
      if (!p) continue;
      if (slot === 0 && o.psp) {
        const curDir = Math.sign(cur.c - cur.o);
        const pairDir = Math.sign(p.c - p.o);
        cur.psp = curDir !== 0 && pairDir !== 0 && curDir !== pairDir;
      }
      const prv = arr[i + 1];
      const pp = prv ? pc.get(prv.time) : undefined;
      if (!prv || !pp) continue;
      const bull = (cur.l < prv.l && p.l > pp.l) || (cur.l > prv.l && p.l < pp.l);
      const bear = (cur.h > prv.h && p.h < pp.h) || (cur.h < prv.h && p.h > pp.h);
      cur.smtBull ||= bull;
      cur.smtBear ||= bear;
      const own = Math.sign(cur.c - cur.o);
      const theirs = Math.sign(p.c - p.o);
      cur.pspBull ||= bull && own === 1 && theirs === -1;
      cur.pspBear ||= bear && own === -1 && theirs === 1;
    }
  });
}

export interface PanelLook {
  width: number;
  bullBody: string;
  bearBody: string;
  bullBorder: string;
  bearBorder: string;
  bullWick: string;
  bearWick: string;
  dow: { on: boolean; color: string; size: number; position: "Both" | "Top" | "Bottom" };
  label: { on: boolean; color: string; size: number; position: "Both" | "Top" | "Bottom"; timer: boolean };
  fvg: { on: boolean; bull: string; bear: string };
  /** The SMT lines, at `alpha` (GXV's look draws them at half strength) */
  smt: { on: boolean; bull: string; bear: string; alpha: number };
  psp: boolean;
  sweep: { on: boolean; live: boolean; color: string; dash?: number[]; width: number };
  clabel: { size: number; color: string; c2: boolean; c3: boolean; c4: boolean; dotColor: string; dot: "Small" | "Medium" | "Large" };
  /** Boom°'s Bias input */
  bullOk: boolean;
  bearOk: boolean;
  hideSetups: boolean;
  tick: number;
  /** The moment the timers count from */
  now: number;
}

/** Sets each candle's place: oldest left, `x` the first's left bar */
export function placeCandles(arr: PanelCandle[], x: number, width: number) {
  const n = arr.length;
  const step = width + 1;
  for (let i = n - 1; i >= 0; i--) {
    const c = arr[i];
    c.left = x + step * (n - 1 - i);
    c.right = c.left + width;
    c.wick = c.left + Math.floor(width / 2);
  }
}

const label = (x: number, y: number, text: string, color: string, above: boolean, size: number): Drawing => ({
  kind: "label",
  x,
  y,
  text,
  color,
  align: "center",
  baseline: above ? "bottom" : "top",
  size,
  bold: false,
  part: "pane",
});

/** The candles, their gaps, SMT lines and time texts (DrawPanelFvgs, DrawCandles / DrawExtraCluster, DrawPanelSmtPsp) */
export function drawPanelCandles(arr: PanelCandle[], tf: PeriodTf, look: PanelLook): Drawing[] {
  const out: Drawing[] = [];
  const n = arr.length;
  if (look.fvg.on && n > 2) {
    const tfS = tfSeconds(tf);
    for (let i = 0; i <= n - 3; i++) {
      const [c3, c2, c1] = [arr[i], arr[i + 1], arr[i + 2]];
      const chrono = c1.oIdx < c2.oIdx && c2.oIdx < c3.oIdx;
      const adjacent = c2.oIdx - c1.cIdx <= 1 && c3.oIdx - c2.cIdx <= 1;
      const noVoid = tfS === null || (c2.time - c1.time <= tfS * 2 && c3.time - c2.time <= tfS * 2);
      if (!(chrono && adjacent && noVoid)) continue;
      const right = i === 0 ? c3.left : c3.right;
      if (c3.l > c1.h) out.push({ kind: "box", x1: c2.right, x2: right, top: c3.l, bottom: c1.h, fill: withAlpha(look.fvg.bull, 0.1), part: "pane", role: "gap" });
      if (c3.h < c1.l) out.push({ kind: "box", x1: c2.right, x2: right, top: c1.l, bottom: c3.h, fill: withAlpha(look.fvg.bear, 0.1), part: "pane", role: "gap" });
    }
  }
  /** A newer candle trading through the SMT candle's extreme invalidates it (and its PSP) */
  const invalid = (i: number, bull: boolean) => {
    const lvl = bull ? arr[i].l : arr[i].h;
    for (let k = 0; k < i; k++) if (bull ? arr[k].l < lvl : arr[k].h > lvl) return true;
    return false;
  };
  // The wicks, then the bodies
  for (let i = n - 1; i >= 0; i--) {
    const c = arr[i];
    const wick = c.c > c.o ? look.bullWick : look.bearWick;
    const up = c.c > c.o;
    out.push({ kind: "line", x1: c.wick, y1: c.h, x2: c.wick, y2: Math.max(c.o, c.c), color: wick, part: "pane", role: "wick", up });
    out.push({ kind: "line", x1: c.wick, y1: Math.min(c.o, c.c), x2: c.wick, y2: c.l, color: wick, part: "pane", role: "wick", up });
  }
  for (let i = n - 1; i >= 0; i--) {
    const c = arr[i];
    const bull = c.c > c.o;
    out.push({ kind: "box", x1: c.left, x2: c.right, top: Math.max(c.o, c.c), bottom: Math.min(c.o, c.c), fill: bull ? look.bullBody : look.bearBody, border: bull ? look.bullBorder : look.bearBorder, part: "pane", role: "candle", up: bull });
    if (look.dow.on && c.dow) {
      if (look.dow.position !== "Bottom") out.push(label(c.wick, c.h, c.dow, look.dow.color, true, look.dow.size));
      if (look.dow.position !== "Top") out.push(label(c.wick, c.l, c.dow, look.dow.color, false, look.dow.size));
    }
  }
  if (look.smt.on && n >= 2) {
    const color = (c: string) => (look.smt.alpha < 1 ? withAlpha(c, look.smt.alpha) : c);
    for (let i = 0; i <= n - 2; i++) {
      const [c, pv] = [arr[i], arr[i + 1]];
      if (look.bearOk && c.smtBear && !invalid(i, false)) out.push({ kind: "line", x1: pv.wick, y1: pv.h, x2: c.wick, y2: c.h, color: color(look.smt.bear), part: "pane" });
      if (look.bullOk && c.smtBull && !invalid(i, true)) out.push({ kind: "line", x1: pv.wick, y1: pv.l, x2: c.wick, y2: c.l, color: color(look.smt.bull), part: "pane" });
    }
  }
  return out;
}

/** The panel's timeframe and time left over (and under) it */
export function drawPanelLabel(arr: PanelCandle[], x: number, text: string, tf: PeriodTf, look: PanelLook): Drawing[] {
  if (!look.label.on || !arr.length) return [];
  const top = Math.max(...arr.map((c) => c.h));
  const bot = Math.min(...arr.map((c) => c.l));
  const t = look.label.timer ? `${text}\n\n(${remainingText(look.now, tf)})` : text;
  const out: Drawing[] = [];
  if (look.label.position !== "Bottom") out.push(label(x, top, t, look.label.color, true, look.label.size));
  if (look.label.position !== "Top") out.push(label(x, bot, t, look.label.color, false, look.label.size));
  return out;
}

/** C1 to C2 sweeps on a panel: C2 takes C1's high (low) and closes back below (above) it, while no newer candle passed C2 */
export function drawPanelSweeps(arr: PanelCandle[], look: PanelLook): Drawing[] {
  const out: Drawing[] = [];
  if (!look.sweep.on || look.hideSetups || arr.length < 2) return out;
  for (let i = 0; i <= arr.length - 2; i++) {
    const [c2, c1] = [arr[i], arr[i + 1]];
    const bear = c2.h > c1.h && c2.c < c1.h;
    const bull = c2.l < c1.l && c2.c > c1.l;
    if (!(i > 0 || look.sweep.live) || !(bear || bull)) continue;
    let bearAlive = bear;
    let bullAlive = bull;
    for (let k = 0; k < i; k++) {
      bearAlive &&= !(arr[k].h > c2.h);
      bullAlive &&= !(arr[k].l < c2.l);
    }
    const line = (y: number): Drawing => ({ kind: "line", x1: c1.wick, y1: y, x2: c2.right, y2: y, color: look.sweep.color, width: look.sweep.width, dash: look.sweep.dash, part: "pane" });
    if (bearAlive && look.bearOk) out.push(line(c1.h));
    if (bullAlive && look.bullOk) out.push(line(c1.l));
  }
  return out;
}

/**
 * C1 to C4 on the latest standing sweep (or the C2 at `force`); `hist` the table's confirmed C2s (open time, + bull,
 * - bear) of length `histSec`, which give a labelled C2 its ●
 */
export function drawPanelCLabels(arr: PanelCandle[], look: PanelLook, hist: readonly number[], histSec: number, forceBull: boolean, force: number): Drawing[] {
  const out: Drawing[] = [];
  const n = arr.length;
  if (look.hideSetups || n < 2) return out;
  let best = force;
  let bestBull = forceBull;
  if (force < 0) {
    for (let i = 0; i <= n - 2; i++) {
      const [c2, c1] = [arr[i], arr[i + 1]];
      let bear = c2.h > c1.h && c2.c < c1.h && look.bearOk;
      let bull = c2.l < c1.l && c2.c > c1.l && look.bullOk;
      for (let k = 0; k < i; k++) {
        bear &&= !(arr[k].h > c2.h);
        bull &&= !(arr[k].l < c2.l);
      }
      if ((i > 0 || look.sweep.live) && (bear || bull)) {
        best = i;
        bestBull = bull && bear ? c2.c > c2.o : bull;
        break;
      }
    }
  }
  if (best < 0) return out;
  const ot = arr[best].time;
  const dot = hist.some((t) => Math.abs(t) <= ot && ot < Math.abs(t) + histSec && t > 0 === bestBull);
  const { size, color } = look.clabel;
  for (let j = 1; j >= -2; j--) {
    const idx = best + j;
    if (idx < 0 || idx >= n) continue;
    if (!(j >= 0 ? look.clabel.c2 : j === -1 ? look.clabel.c3 : look.clabel.c4)) continue;
    const c = arr[idx];
    const t = j === 1 ? "C1" : j === 0 ? `C2${look.psp && arr[best].psp ? "+PSP" : ""}` : `C${2 - j}`;
    // The candle's time on the same side: the label one line further out
    const sameSide = look.dow.on && c.dow !== "" && (look.dow.position === "Both" || (bestBull ? look.dow.position === "Bottom" : look.dow.position === "Top"));
    const pad = Math.max(Math.abs(c.h - c.l) * 0.012, look.tick * 3);
    const y = bestBull ? c.l - pad : c.h + pad;
    const place = (text: string, col: string) => out.push(label(c.wick, y, sameSide ? (bestBull ? `\n${text}` : `${text}\n`) : text, col, !bestBull, size));
    place(t, color);
    if (j === 0 && dot) place(`${" ".repeat(t.length + (look.clabel.dot === "Large" ? 4 : 3))}${look.clabel.dot === "Small" ? "•" : look.clabel.dot === "Large" ? "⬤" : "●"}`, look.clabel.dotColor);
  }
  return out;
}

export { DRAWABLE, tfLabel };
