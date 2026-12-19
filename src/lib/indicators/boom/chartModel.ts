// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Boom°'s model on the chart, for another indicator to draw (15 Dec 2026, the trader showed Boom° on a chart and asked
// for its CISD lines, its dots and its C2, C3 and C4 zones on the Day map): the model itself is model.ts, ported from
// athenav135's Boom° (github.com/athenav135/minions, MPL-2.0). What is drawn, and when, follows Boom°'s own defaults
// (index.ts drawOne): the newest formation's C2, its C3 zone once the CISD has triggered and its C4 zone at C4's open,
// each kept setup's CISD line, a forming CISD dashed, and the IC-CISD lines with a dot on the swing each protects.
// None of Boom°'s panels, sweep lines, projections or tables.

import { formatPrice, type SymbolInfo } from "../../market/symbols";
import { timeframeSeconds, type Bar, type Timeframe } from "../../market/types";
import { RECENT_BARS, recentStart, shiftDrawings } from "../recent";
import { withAlpha, type Drawing } from "../types";
import { latestFormation, runModel, type BoomSetup } from "./model";

/** Boom°'s defaults: its model panel's candles, and the older setups kept past them */
const MAX_DISPLAY = 6;
const HISTORY = 4;
/** Pine's color.red and gray, as Boom° uses them for an invalid zone and a taken dot */
const RED = "#f23645";
const GRAY = "#787b86";

export interface ModelMarkOptions {
  /** Each setup's CISD line, a forming one dashed, and the IC-CISD lines */
  cisd: boolean;
  /** The dot on the swing an IC-CISD protects */
  dots: boolean;
  /** The C3 and C4 zones */
  zones: boolean;
  /** "C2", "C3", "C4" (and "+CISD" on a forming one) */
  names: boolean;
  bull: string;
  bear: string;
  /** The zones' own colour, either way (the Day map's light grey); absent, each takes its side's colour as Boom° does */
  zone?: string;
  /** The names' colour */
  ink: string;
}

/** Boom°'s model timeframe: 1H on a 1m chart, else 4H; null on a chart of 4H or more, where it has no model */
export function modelTimeframe(chart: Timeframe): Timeframe | null {
  const sec = timeframeSeconds(chart);
  const htf: Timeframe = sec === 60 ? "1h" : "4h";
  return sec < timeframeSeconds(htf) ? htf : null;
}

const label = (x: number, y: number, text: string, color: string, below: boolean, size: number, hint?: string[]): Drawing =>
  ({ kind: "label", x, y, text, color, align: "center", baseline: below ? "top" : "bottom", size, bold: false, ...(hint ? { hint } : {}) }) as Drawing;

/** First bar at or after a time; past the last bar when none is */
function indexAt(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The model's marks on a chart's bars: nothing where Boom° has no model (4H charts and above, or too few bars) */
export function modelMarks(full: Bar[], chart: Timeframe, symbol: SymbolInfo, o: ModelMarkOptions): Drawing[] {
  const htf = modelTimeframe(chart);
  if (!htf || full.length < 10 || !(o.cisd || o.dots || o.zones)) return [];
  // On the newest bars, as Boom° runs (recent.ts): enough for its candles and the setups kept past them
  const need = Math.ceil(((MAX_DISPLAY + HISTORY + 2) * timeframeSeconds(htf)) / timeframeSeconds(chart));
  const start = recentStart(full, Math.max(RECENT_BARS, 2 * need, 5000));
  const bars = start ? full.slice(start) : full;
  const last = bars.length - 1;
  const r = runModel(bars, chart, { htf, maxDisplay: MAX_DISPLAY, history: HISTORY, projWick: true, maxCandle: 6, tspotHistory: 0, runtime: Math.min(5000, Math.max(1000, need)), onClose: true });

  const out: Drawing[] = [];
  const price = (p: number) => formatPrice(p, symbol);
  const tone = (bull: boolean) => (bull ? o.bull : o.bear);
  const fill = (bull: boolean) => (o.zone ? withAlpha(o.zone, 0.16) : withAlpha(tone(bull), 0.07));
  const best = latestFormation(r, true, true);
  const isLatest = (s: BoomSetup) => best !== null && s.htfCandleIdx === best.htfCandleIdx && s.bull === best.bull;

  const drawOne = (s: BoomSetup, live: boolean) => {
    if (o.names && o.zones && isLatest(s) && (!live || (s.postC2 && s.cisdTriggered))) {
      out.push(
        label(s.c2X, s.c2Y, s.invalid ? "xC2" : "C2", s.invalid ? RED : o.ink, s.bull, 10, [
          `${s.invalid ? "xC2" : "C2"} · ${s.bull ? "bullish" : "bearish"} · the ${htf === "1h" ? "1H" : "4H"} candle that swept the one before and closed back inside`,
          ...(s.cisdLevel !== null ? [`CISD ${price(s.cisdLevel)}${s.cisdTriggered ? "" : " (not yet)"}`] : []),
          ...(s.ez3 ? [`C3 zone ${price(s.ez3.bot)} to ${price(s.ez3.top)}`] : []),
        ]),
      );
    }
    // A CISD still forming: dashed, named at its end
    if (o.cisd && live && !s.invalid && s.cisdLevel !== null && s.cisdStartIdx !== null && !s.cisdTriggered) {
      const end = s.cisdEndIdx ?? last;
      out.push({ kind: "line", x1: s.cisdStartIdx, y1: s.cisdLevel, x2: end, y2: s.cisdLevel, color: tone(s.bull), width: 2, dash: [6, 4] });
      if (o.names) out.push(label(end, s.cisdLevel, s.bull ? "+CISD" : "-CISD", tone(s.bull), s.bull, 10));
    }
    if (o.cisd && s.cisdTriggered && s.cisdLevel !== null && s.cisdStartIdx !== null && s.cisdEndIdx !== null)
      out.push({ kind: "line", x1: s.cisdStartIdx, y1: s.cisdLevel, x2: s.cisdEndIdx + 1, y2: s.cisdLevel, color: tone(s.bull), width: 2 });
    if (!o.zones || s.invalid || !isLatest(s)) return;
    if (s.ez3 && s.ez3Left !== null) {
      out.push({ kind: "box", x1: s.ez3Left, x2: s.ez3Right ?? last + 1, top: s.ez3.top, bottom: s.ez3.bot, fill: fill(s.bull), behind: true });
      if (o.names) out.push(label(s.ez3Left + 1, s.bull ? s.ez3.bot : s.ez3.top, "C3", o.ink, s.bull, 10, [`C3 zone · C2's middle to C3's open · ${price(s.ez3.bot)} to ${price(s.ez3.top)}`]));
    }
    if (!live && s.ez4 && s.ez4Left !== null) {
      const right = Math.min(indexAt(bars, s.ez4RightTime ?? Infinity), last + 1);
      if (!s.ez4Invalid) out.push({ kind: "box", x1: s.ez4Left, x2: right, top: s.ez4.top, bottom: s.ez4.bot, fill: fill(s.bull), behind: true });
      if (o.names)
        out.push(
          label(s.ez4Left + 1, s.bull ? s.ez4.bot : s.ez4.top, s.ez4Invalid ? "xC4" : "C4", s.ez4Invalid ? RED : o.ink, s.bull, 10, [
            s.ez4Invalid ? "xC4 · C4 traded past C3's extreme" : `C4 zone · C3's middle to C4's open · ${price(s.ez4.bot)} to ${price(s.ez4.top)}`,
          ]),
        );
    }
  };

  // Kept setups: every one on the model's candles, and up to HISTORY older ones
  const onCandles = new Set(r.candles.map((c) => c.oIdx));
  let older = 0;
  for (const s of r.setups) {
    if (!s.confirmed) continue;
    if (!onCandles.has(s.htfCandleIdx)) {
      if (older >= HISTORY) continue;
      older += 1;
    }
    drawOne(s, false);
  }
  for (const s of [r.liveBear, r.liveBull]) if (s && (s.confirmed || s.postC2)) drawOne(s, true);

  // IC-CISD, from the registry, so the dots outlast the setups kept
  for (const ic of r.ics) {
    if (!ic.visible || ic.removed) continue;
    const c = ic.taken ? GRAY : tone(ic.bull);
    if (o.cisd) out.push({ kind: "line", x1: ic.startIdx, y1: ic.level, x2: ic.endIdx, y2: ic.level, color: c, width: 2 });
    if (o.dots) out.push(label(ic.extremeIdx, ic.extreme, "●", c, ic.bull, 10, [`IC-CISD · protected ${ic.bull ? "low" : "high"} ${price(ic.extreme)}`, ic.taken ? "Taken" : `Level ${price(ic.level)}`]));
  }
  return shiftDrawings(out, start);
}
