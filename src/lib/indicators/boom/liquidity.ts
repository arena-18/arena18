// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Boom°'s Liquidity Suite (athenav135's "Boom°", github.com/athenav135/minions, MPL-2.0), a visual layer: the day's open
// (TDO at midnight New York, or D OPEN at 18:00) from its bar to the last, and the previous day's, week's and month's
// high and low from the bar that made each to the last bar, kept after they are swept; each one's EQ (the middle of that
// high and low) from the latest bar of that period whose body crossed it, none when no body did.

import { periodOf } from "../../market/periods";
import { etMinuteOfDay } from "../../market/time";
import type { Bar } from "../../market/types";
import type { Drawing } from "../types";

export interface LevelStyle {
  on: boolean;
  color: string;
  dash?: number[];
  width: number;
  eq: { on: boolean; color: string; dash?: number[] };
}

export interface LiquidityOptions {
  /** The day's open: off, or at midnight (TDO) or 18:00 (D OPEN); hidden on charts of `dayOpenBelow` seconds or more */
  dayOpen: { on: boolean; mode: "Midnight" | "6 PM"; color: string; dash?: number[]; width: number; label: boolean; below: number };
  pd: LevelStyle;
  pw: LevelStyle;
  pm: LevelStyle;
  chartSec: number;
}

/** Day, week and month opens by the hour they hold (their boundaries fall on whole hours; New York's clock is slow to read) */
const STARTS = new Map<string, Map<number, number | null>>();
function periodStart(time: number, tf: string): number | null {
  const hour = Math.floor(time / 3600);
  let starts = STARTS.get(tf);
  if (!starts) STARTS.set(tf, (starts = new Map()));
  let start = starts.get(hour);
  if (start === undefined) {
    if (starts.size > 100_000) starts.clear();
    start = periodOf(hour * 3600, tf)?.start ?? null;
    starts.set(hour, start);
  }
  return start;
}

interface Prev {
  h1: number;
  l1: number;
  h1Idx: number;
  l1Idx: number;
  eqIdx: number | null;
}

/** f_prev_hl: the previous period's high and low with their bars, and where its EQ starts */
function prevHl(bars: readonly Bar[], tf: string, eq: boolean): Prev | null {
  let h0 = -Infinity;
  let l0 = Infinity;
  let h0Idx = 0;
  let l0Idx = 0;
  let s0 = 0;
  let key: number | null = null;
  let prev: Prev | null = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const start = periodStart(b.time, tf);
    if (start === null) continue;
    if (key !== null && start !== key && i > 0) {
      const p: Prev = { h1: h0, l1: l0, h1Idx: h0Idx, l1Idx: l0Idx, eqIdx: null };
      if (eq) {
        const mid = (p.h1 + p.l1) / 2;
        for (let k = i - 1; k >= Math.max(s0, i - 4999); k--) {
          if (Math.min(bars[k].open, bars[k].close) <= mid && Math.max(bars[k].open, bars[k].close) >= mid) {
            p.eqIdx = k;
            break;
          }
        }
      }
      prev = p;
      s0 = i;
      h0 = b.high;
      l0 = b.low;
      h0Idx = l0Idx = i;
    }
    key = start;
    if (b.high >= h0) {
      h0 = b.high;
      h0Idx = i;
    }
    if (b.low <= l0) {
      l0 = b.low;
      l0Idx = i;
    }
  }
  return prev;
}

export function liquidityDrawings(bars: readonly Bar[], o: LiquidityOptions): Drawing[] {
  const out: Drawing[] = [];
  const last = bars.length - 1;
  if (last < 1) return out;
  const level = (x1: number, y: number, text: string, color: string, dash: number[] | undefined, width: number) => {
    out.push({ kind: "line", x1, y1: y, x2: last, y2: y, color, dash, width });
    out.push({ kind: "label", x: last, y, text, color, align: "left", baseline: "middle", size: 10, bold: false, name: true });
  };

  const d = o.dayOpen;
  if (d.on && o.chartSec < d.below) {
    const minute = d.mode === "6 PM" ? 18 * 60 : 0;
    for (let i = last; i >= 1; i--) {
      if (etMinuteOfDay(bars[i].time) === minute && etMinuteOfDay(bars[i - 1].time) !== minute) {
        out.push({ kind: "line", x1: i, y1: bars[i].open, x2: last, y2: bars[i].open, color: d.color, dash: d.dash, width: d.width });
        if (d.label) out.push({ kind: "label", x: last, y: bars[i].open, text: d.mode === "6 PM" ? "D OPEN" : "TDO", color: d.color, align: "center", baseline: "bottom", size: 10, bold: false, name: true });
        break;
      }
    }
  }

  const periods: [string, LevelStyle, string][] = [
    ["D", o.pd, "PD"],
    ["W", o.pw, "PW"],
    ["M", o.pm, "PM"],
  ];
  for (const [tf, style, name] of periods) {
    if (!style.on) continue;
    const p = prevHl(bars, tf, style.eq.on);
    if (!p) continue;
    level(p.h1Idx, p.h1, `${name}H`, style.color, style.dash, style.width);
    level(p.l1Idx, p.l1, `${name}L`, style.color, style.dash, style.width);
    if (style.eq.on && p.eqIdx !== null) level(p.eqIdx, (p.h1 + p.l1) / 2, `${name}-EQ`, style.eq.color, style.eq.dash, style.width);
  }
  return out;
}
