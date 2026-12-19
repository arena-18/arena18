// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (AutoOTE+, free)

import { formatPrice } from "../market/symbols";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { atr } from "./ta";
import { isForming } from "./ifvg";
import { recentStart } from "./recent";
import type { Drawing, IndicatorDefinition, InputSpec, Params, TableOutput } from "./types";

// AutoOTE+ (10 Dec 2026, from its .pine): the fibonacci levels of the latest swing leg each way, its golden pocket (0.62
// to 0.79) boxed, until a close through the far edge. A swing high (low) of `piv` bars either side confirmed after a low
// (high) at least `atr` times ATR(14) away makes a leg: a bull leg from the low to the high, its 0 at the high and 1 at
// the low, so its pocket sits near the low; a bear leg the mirror. One live leg a side, a newer one replacing it.
// Ported rule for rule from the Pine, on closed bars as its barstate.isconfirmed, with these differences, all this app's:
//   - it runs on the newest `RECENT_BARS` (as the IFVG and LRLR run), so its counts are of those, as the Pine's are of
//     the bars TradingView has loaded;
//   - ta.pivothigh's tie rule is not in the Pine: taken as LRLR's port takes it (an equal high to the left rules a bar
//     out, an equal one to the right does not), from memory of TradingView's own;
//   - a higher timeframe leg reads that timeframe's bars as request.security with [1] and lookahead does: on each chart
//     bar, what the higher timeframe's last closed candle gave;
//   - the panel's text follows the chart's text colour, where the Pine writes black;
//   - no invisible watermark (the credit row and the credit line in each label's hover are kept).

export const AUTO_OTE_ID = "autoOte";

const CREDIT = "free script by @arleaynt · if you paid for this, you were scammed :(";
const ATR_LEN = 14;
const LEVELS = 10;
const SIZE_PX: Record<string, number> = { Tiny: 9, Small: 11, Normal: 13, Large: 17 };
const DASH: Record<string, number[] | undefined> = { Solid: undefined, Dashed: [6, 4], Dotted: [2, 3] };
const TF_OF: Record<string, Timeframe> = { "1": "1m", "5": "5m", "15": "15m", "60": "1h", "240": "4h" };
const SENS: Record<string, { piv: number; atr: number }> = { Sensitive: { piv: 3, atr: 1 }, Normal: { piv: 5, atr: 2 }, Strict: { piv: 8, atr: 3 } };

/** The Pine's ten levels: on, ratio, colour, style, label */
const LEVEL_DEFAULTS: [boolean, number, string, string][] = [
  [true, 0, "#787B86", "Solid"],
  [true, 0.25, "#787B86", "Dotted"],
  [true, 0.5, "#FF9800", "Dashed"],
  [true, 0.62, "#FDD835", "Solid"],
  [true, 0.705, "#00E676", "Solid"],
  [true, 0.79, "#FDD835", "Solid"],
  [true, 1, "#787B86", "Solid"],
  [false, 0.382, "#787B86", "Dotted"],
  [false, 0.886, "#787B86", "Dotted"],
  [false, 1.27, "#787B86", "Dotted"],
];
const EXTRA = "extra level, off by default";
const STYLES = ["Solid", "Dashed", "Dotted"].map((s) => ({ value: s, label: s }));

const inputs: InputSpec[] = [
  {
    key: "bias",
    label: "Bias",
    type: "select",
    group: "General",
    options: ["Both", "Bullish", "Bearish"].map((s) => ({ value: s, label: s })),
    hint: "show one side only. on Both each zone uses the bull or bear color, on one side every level uses its own color and style",
  },
  {
    key: "tf",
    label: "Timeframe",
    type: "select",
    group: "General",
    options: [
      { value: "Current", label: "Current" },
      { value: "1", label: "1m" },
      { value: "5", label: "5m" },
      { value: "15", label: "15m" },
      { value: "60", label: "1H" },
      { value: "240", label: "4H" },
    ],
    hint: "timeframe the swing leg is built on. Current uses the chart, the others hold that leg on any lower chart",
  },
  {
    key: "sens",
    label: "Sensitivity",
    type: "select",
    group: "General",
    options: ["Sensitive", "Normal", "Strict"].map((s) => ({ value: s, label: s })),
    hint: "pivot length and minimum leg size. Sensitive 3 bars and 1x ATR, Normal 5 bars and 2x, Strict 8 bars and 3x",
  },
  { key: "bull", label: "Bull", type: "color", group: "Style" },
  { key: "bear", label: "Bear", type: "color", group: "Style" },
  { key: "opac", label: "Opacity", type: "number", min: 0, max: 100, step: 1, group: "Style", hint: "golden pocket box fill transparency" },
  { key: "width", label: "Width", type: "number", min: 1, max: 4, step: 1, group: "Style", hint: "fib line thickness" },
  {
    key: "lblSize",
    label: "Label Size",
    type: "select",
    group: "Style",
    options: ["Tiny", "Small", "Normal", "Large"].map((s) => ({ value: s, label: s })),
    hint: "text size of the ratio labels",
  },
  { key: "showPrice", label: "Show Price", type: "boolean", group: "Style", hint: "add the level price after its ratio" },
  ...LEVEL_DEFAULTS.flatMap((_, i): InputSpec[] => {
    const hint = i === 3 ? "also sets the golden pocket box near edge (default 0.620)" : i === 5 ? "also sets the golden pocket box far edge and the invalidation close (default 0.790)" : i >= 7 ? EXTRA : undefined;
    const g = "Fibonacci Levels";
    return [
      { key: `l${i}On`, label: `Level ${i + 1}`, type: "boolean", group: g, ...(hint ? { hint } : {}) },
      { key: `l${i}R`, label: `Level ${i + 1} ratio`, type: "number", step: 0.001, group: g },
      { key: `l${i}C`, label: `Level ${i + 1} colour`, type: "color", group: g },
      { key: `l${i}S`, label: `Level ${i + 1} style`, type: "select", group: g, options: STYLES },
      { key: `l${i}L`, label: `Level ${i + 1} label`, type: "boolean", group: g },
    ];
  }),
  { key: "panel", label: "Show panel", type: "boolean", group: "Panel", hint: "live zones, leg settings and counts" },
  {
    key: "panelPos",
    label: "Position",
    type: "select",
    group: "Panel",
    options: ["Top Right", "Bottom Right", "Bottom Left", "Top Left"].map((s) => ({ value: s, label: s })),
  },
];

const defaults: Params = {
  bias: "Both",
  tf: "Current",
  sens: "Strict",
  bull: "#089981",
  bear: "#F23645",
  opac: 90,
  width: 1,
  lblSize: "Tiny",
  showPrice: false,
  ...Object.fromEntries(
    LEVEL_DEFAULTS.flatMap(([on, r, c, s], i) => [
      [`l${i}On`, on],
      [`l${i}R`, r],
      [`l${i}C`, c],
      [`l${i}S`, s],
      [`l${i}L`, true],
    ]),
  ),
  panel: true,
  panelPos: "Bottom Right",
};

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** A colour with the Pine's transparency (0 opaque, 100 clear) */
const pc = (hex: string, transparency: number) =>
  /^#[0-9a-f]{6}$/i.test(hex) ? hex + Math.round(((100 - transparency) / 100) * 255).toString(16).padStart(2, "0") : hex;

/** The timeframe the leg is built on: the chart's unless a longer one is picked */
export function legTimeframe(chart: Timeframe, pick: unknown): Timeframe {
  const tf = TF_OF[String(pick)];
  return tf && timeframeSeconds(tf) > timeframeSeconds(chart) ? tf : chart;
}

/** The Pine's f_tfTxt */
export function tfText(tf: Timeframe): string {
  const s = timeframeSeconds(tf);
  return s >= 86400 ? "D" : s >= 3600 ? `${Math.round(s / 3600)}H` : `${Math.round(s / 60)}m`;
}

/**
 * ta.pivothigh / ta.pivotlow confirmed on bar `i`: the bar `n` back when no bar of the `n` before it is at or past it
 * and none of the `n` after is past it (the tie rule is from memory of TradingView's own; see the file's header)
 */
export function pivotAt(bars: readonly Bar[], i: number, n: number, start: number, high: boolean): number | null {
  const p = i - n;
  if (p - n < start) return null;
  const v = high ? bars[p].high : bars[p].low;
  for (let j = p - n; j < p; j++) if (high ? bars[j].high >= v : bars[j].low <= v) return null;
  for (let j = p + 1; j <= i; j++) if (high ? bars[j].high > v : bars[j].low < v) return null;
  return v;
}

export interface OteZone {
  dir: 1 | -1;
  /** Level 0 and level 1: the leg's far end and its start */
  p0: number;
  p1: number;
  /** When the leg started (its first swing's open time) */
  t1: number;
}

export interface OteRun {
  bull: OteZone | null;
  bear: OteZone | null;
  bullDrawn: number;
  bearDrawn: number;
  bullBroken: number;
  bearBroken: number;
}

/** A pivot as the leg's timeframe gives it on a chart bar: its price and bar's open time, and the ATR then */
interface PivRead {
  ph: number | null;
  phT: number;
  pl: number | null;
  plT: number;
  atr: number | null;
}

const lvl = (z: OteZone, r: number) => z.p0 + r * (z.p1 - z.p0);

/**
 * The Pine's bar loop over the chart's closed bars from `start` to `end` (inclusive). `legBars` are the leg
 * timeframe's bars when it is longer than the chart's, read as request.security(..., f_pivDone, lookahead_on)
 */
export function oteRun(
  bars: readonly Bar[],
  start: number,
  end: number,
  params: Params,
  legBars: readonly Bar[] | null,
): OteRun {
  const sens = SENS[String(params.sens)] ?? SENS.Strict;
  const { piv } = sens;
  const bias = String(params.bias ?? "Both");
  const invR = num(params.l5R, 0.79);
  const out: OteRun = { bull: null, bear: null, bullDrawn: 0, bearDrawn: 0, bullBroken: 0, bearBroken: 0 };

  // The pivots each chart bar sees
  let read: (i: number) => PivRead;
  if (legBars && legBars.length) {
    const hAtr = atr(legBars as Bar[], ATR_LEN);
    const at = (j: number): PivRead => {
      if (j < 0) return { ph: null, phT: 0, pl: null, plT: 0, atr: null };
      const ph = pivotAt(legBars, j, piv, 0, true);
      const pl = pivotAt(legBars, j, piv, 0, false);
      const t = j - piv >= 0 ? legBars[j - piv].time : 0;
      return { ph, phT: t, pl, plT: t, atr: hAtr[j] };
    };
    // The leg timeframe's candle holding each chart bar, found walking forward; its candle before is the one read
    let k = 0;
    let cachedJ = -2;
    let cached: PivRead = at(-1);
    read = (i: number) => {
      const t = bars[i].time;
      while (k + 1 < legBars.length && legBars[k + 1].time <= t) k += 1;
      const j = legBars[k].time <= t ? k - 1 : -1;
      if (j !== cachedJ) {
        cachedJ = j;
        cached = at(j);
      }
      return cached;
    };
  } else {
    const nAtr = atr(bars as Bar[], ATR_LEN);
    read = (i: number) => {
      const ph = pivotAt(bars, i, piv, start, true);
      const pl = pivotAt(bars, i, piv, start, false);
      const t = i - piv >= 0 ? bars[i - piv].time : 0;
      return { ph, phT: t, pl, plT: t, atr: nAtr[i] };
    };
  }

  let lastH: { price: number; t: number } | null = null;
  let lastL: { price: number; t: number } | null = null;
  for (let i = start; i <= end; i++) {
    const close = bars[i].close;
    if (out.bull && close < lvl(out.bull, invR)) {
      out.bull = null;
      out.bullBroken += 1;
    }
    if (out.bear && close > lvl(out.bear, invR)) {
      out.bear = null;
      out.bearBroken += 1;
    }
    const r = read(i);
    const legAtr = r.atr ?? NaN;
    const newL = r.pl !== null && r.plT > 0 && (!lastL || r.plT > lastL.t);
    const newH = r.ph !== null && r.phT > 0 && (!lastH || r.phT > lastH.t);
    if (newL) {
      const pl = r.pl!;
      if (bias !== "Bullish" && lastH && lastH.t < r.plT && lastH.price - pl >= sens.atr * legAtr) {
        out.bear = { dir: -1, p0: pl, p1: lastH.price, t1: lastH.t };
        out.bearDrawn += 1;
      }
      lastL = { price: pl, t: r.plT };
    }
    if (newH) {
      const ph = r.ph!;
      if (bias !== "Bearish" && lastL && lastL.t < r.phT && ph - lastL.price >= sens.atr * legAtr) {
        out.bull = { dir: 1, p0: ph, p1: lastL.price, t1: lastL.t };
        out.bullDrawn += 1;
      }
      lastH = { price: ph, t: r.phT };
    }
  }
  return out;
}

/** The chart bar at or after `t` (bar open times) */
function barAt(bars: readonly Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const POS: Record<string, TableOutput["position"]> = {
  "Top Right": "top-right",
  "Bottom Right": "bottom-right",
  "Bottom Left": "bottom-left",
  "Top Left": "top-left",
};

export const autoOteIndicator: IndicatorDefinition = {
  id: AUTO_OTE_ID,
  name: "AutoOTE+",
  description:
    "arleay's AutoOTE+: the fibonacci levels of the latest swing leg each way, its golden pocket (0.62 to 0.79) boxed, until a close through the far edge. Ported from its MPL-2.0 Pine (free script by @arleaynt).",
  kind: "community",
  inputs,
  defaults,
  summary: (params) => `${params.sens ?? "Strict"}${params.tf && params.tf !== "Current" ? ` · ${TF_OF[String(params.tf)] ?? ""}` : ""}`,
  alsoReads: (chart, params) => {
    const leg = legTimeframe(chart, params.tf);
    return leg === chart ? [] : [leg];
  },

  compute(ctx, params) {
    // Any setting missing (a layout saved before it existed) reads as the Pine's default
    const p: Params = { ...defaults, ...params };
    const { bars, symbol, palette, timeframe } = ctx;
    if (bars.length < 2) return {};
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    // barstate.isconfirmed: the forming bar is not read
    const end = isForming(bars[last].time, timeframe, now) ? last - 1 : last;
    const start = recentStart(bars);
    const leg = legTimeframe(timeframe, p.tf);
    const legBars = leg === timeframe ? null : (ctx.also?.[leg] ?? []);
    const run = end >= start ? oteRun(bars, start, end, p, legBars) : { bull: null, bear: null, bullDrawn: 0, bearDrawn: 0, bullBroken: 0, bearBroken: 0 };

    const both = String(p.bias ?? "Both") === "Both";
    const width = Math.max(1, Math.min(4, Math.round(num(p.width, 1))));
    const size = SIZE_PX[String(p.lblSize)] ?? 9;
    // format.mintick: rounded to the tick
    const price = (v: number) => formatPrice(symbol.tickSize > 0 ? Math.round(v / symbol.tickSize) * symbol.tickSize : v, symbol);
    const drawings: Drawing[] = [];
    let labelled = false;
    for (const z of [run.bull, run.bear]) {
      if (!z) continue;
      const zc = String(z.dir === 1 ? (p.bull ?? "#089981") : (p.bear ?? "#F23645"));
      const side = z.dir === 1 ? "bull leg" : "bear leg";
      const x1 = barAt(bars, z.t1);
      for (let i = 0; i < LEVELS; i++) {
        if (p[`l${i}On`] === false) continue;
        const r = num(p[`l${i}R`], LEVEL_DEFAULTS[i][1]);
        const y = lvl(z, r);
        const c = both ? zc : String(p[`l${i}C`] ?? LEVEL_DEFAULTS[i][2]);
        drawings.push({ kind: "line", x1, y1: y, x2: last, y2: y, color: c, width, dash: DASH[String(p[`l${i}S`] ?? LEVEL_DEFAULTS[i][3])] });
        if (p[`l${i}L`] !== false) {
          labelled = true;
          drawings.push({
            kind: "label",
            x: last,
            y,
            text: r.toFixed(3) + (p.showPrice === true ? `  ${price(y)}` : ""),
            color: c,
            align: "left",
            baseline: "middle",
            dx: 6,
            size,
            bold: false,
            hint: [`${side} ${r.toFixed(3)} · ${price(y)}`, CREDIT],
          });
        }
      }
      // The golden pocket: levels 4 and 6 (0.620 and 0.790 by default), on or off
      const a = lvl(z, num(p.l3R, 0.62));
      const b = lvl(z, num(p.l5R, 0.79));
      drawings.push({ kind: "box", x1, x2: last, top: Math.max(a, b), bottom: Math.min(a, b), fill: pc(zc, num(p.opac, 90)), border: zc, borderWidth: width });
    }

    const tables: TableOutput[] = [];
    if (p.panel !== false) {
      const sens = SENS[String(p.sens)] ?? SENS.Strict;
      const bias = String(p.bias ?? "Both");
      const zoneTxt = (z: OteZone | null) => (z ? `${price(lvl(z, num(p.l3R, 0.62)))} – ${price(lvl(z, num(p.l5R, 0.79)))}` : "none");
      const key = (text: string) => ({ text, color: pc(palette.text, 45) });
      const val = (text: string) => ({ text, color: palette.text, background: "#787b861a" });
      tables.push({
        position: POS[String(p.panelPos)] ?? "bottom-right",
        background: "none",
        size: 9,
        rows: [
          [{ text: "AutoOTE+", color: palette.text }, { text: "" }],
          [key("Leg"), val(`${tfText(leg)} · ${String(p.sens ?? "Strict")} ${sens.piv}/${sens.atr}x ATR`)],
          [key("Bull"), val(bias === "Bearish" ? "off" : zoneTxt(run.bull))],
          [key("Bear"), val(bias === "Bullish" ? "off" : zoneTxt(run.bear))],
          [key("Zones"), val(`${run.bullDrawn + run.bearDrawn} drawn · ${run.bullBroken + run.bearBroken} closed through`)],
          [key("Credit"), val("free · @arleaynt on X")],
        ],
      });
    }
    return { drawings, tables, ...(labelled ? { rightPadding: 8 } : {}) };
  },
};
