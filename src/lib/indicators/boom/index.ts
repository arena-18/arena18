// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// "Boom°" on the chart (athenav135, github.com/athenav135/minions, MPL-2.0; its 3 Nov 2026 version, ported as a whole on
// 4 Nov 2026): the model (model.ts) drawn on the price chart, the HTF panels right of price (panels.ts), the Liquidity
// Suite (liquidity.ts), its SMT lines on the chart (GXV's SMT engine, which Boom° carries; gxv/smt.ts), the dashboard,
// the alerts, and the sequence table (sequence.ts). Where TradingView gives what this app cannot, said where it is:
// the pairs are this app's markets (no NAS100 CFD), the panels' ladder and windows come from Boom°'s tooltips (GXVUtils
// is closed), tables sit in the chart's four corners. One addition of this app's, off unless chosen: the Fractal Model's
// T-Spots in place of Boom°'s entry zones (ICT2023Trader's Fractal Model; re-implemented from how it behaves, as its
// script states no licence, see model.ts).
//
// In this edition (5 Dec 2026, brought over from the private app this edition came from): Boom°'s own defaults and look (its SMT and PSP
// colours, no glow), its SMT engine beside it (smt.ts), and none of that app's additions (GXV's crack radar). Alerts are
// worked out but this edition does not call them out yet.

import { tfLabel as periodLabel, tfSeconds, type PeriodTf } from "../../market/periods";
import { formatPrice } from "../../market/symbols";
import { etOffsetSeconds, monthName } from "../../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../../market/types";
import { runIncremental } from "../incremental";
import { barsFromTime, RECENT_BARS, recentStart, shiftDrawings } from "../recent";
import { createSmtEngine, projectSmtEvents, rankRuns, SMT_RANKS, type SmtPair, type SmtProjectionConfig } from "./smt";
import {
  AUTO_COLOR,
  resolveColor,
  withAlpha,
  type ChartPalette,
  type Drawing,
  type IndicatorDefinition,
  type IndicatorEvent,
  type IndicatorOutput,
  type InputSpec,
  type Params,
  type TableCell,
  type TableOutput,
} from "../types";
import { liquidityDrawings } from "./liquidity";
import { latestFormation, runModel, type BoomSetup, type ModelResult } from "./model";
import {
  autoLadder,
  collectCandles,
  DRAWABLE,
  drawPanelCandles,
  drawPanelCLabels,
  drawPanelLabel,
  drawPanelSweeps,
  modelPanelCandles,
  panelFeatures,
  placeCandles,
  runtimeBars,
  type PanelCandle,
  type PanelLook,
} from "./panels";
import { clock, createSequenceEngine, etDate, SCORE_LABELS, SCORE_WEIGHTS, scoreGrade, scorePoints, scoreRowOn, tfLabel, type SequenceOptions, type SequenceView } from "./sequence";

export const BOOM_ID = "boom";

/** Boom°'s Fractal pairings (Classic): LTF and HTF */
const FRACTALS: Record<string, [Timeframe, Timeframe]> = {
  "1m-15m": ["1m", "15m"],
  "3m-30m": ["3m", "30m"],
  "5m-1H": ["5m", "1h"],
  "15m-4H": ["15m", "4h"],
  "1H-1D": ["1h", "1D"],
  "4H-1W": ["4h", "1W"],
};
/** getHigherTF: the chart's next timeframe up (1D to 1M and longer have no candles here) */
const HIGHER: Partial<Record<Timeframe, Timeframe>> = { "1m": "15m", "3m": "30m", "5m": "1h", "15m": "4h", "30m": "4h", "1h": "1D", "2h": "1D", "4h": "1W" };

/** The model's timeframe and its C2 CISD's; htf null when there is none (Boom°'s "Pick a Fractal above") */
export function boomTimeframes(params: Params, chart: Timeframe): { htf: Timeframe | null; ltf: Timeframe; classic: boolean } {
  const classic = params.sequence === "classic";
  if (!classic) {
    const htf: Timeframe = timeframeSeconds(chart) === 60 ? "1h" : "4h";
    return { htf, ltf: htf === "1h" ? "5m" : "15m", classic };
  }
  const mode = String(params.fractal ?? "auto");
  if (mode === "custom") {
    const ltf = String(params.customLtf) as Timeframe;
    return { htf: String(params.customHtf) as Timeframe, ltf: timeframeSeconds(ltf) < 60 ? "1m" : ltf, classic };
  }
  if (FRACTALS[mode]) return { htf: FRACTALS[mode][1], ltf: FRACTALS[mode][0], classic };
  return { htf: HIGHER[chart] ?? null, ltf: chart, classic };
}

/** ValidTimeframe: a model of a day or longer above the chart, or one the chart's bars divide */
function validHtf(htf: Timeframe | null, chart: Timeframe): boolean {
  if (!htf) return false;
  const h = timeframeSeconds(htf);
  const c = timeframeSeconds(chart);
  return (h >= 86_400 && h > c) || (c < h && h % c === 0);
}

/** A Timeframe as the panels' period ("4h" is "240m") */
const periodTf = (tf: Timeframe): PeriodTf => (tf === "1D" ? "D" : tf === "1W" ? "W" : tf.endsWith("h") ? `${Number(tf.slice(0, -1)) * 60}m` : tf);

// ── The SMT pairs: Boom°'s Asset Pair Resolver ──
/** GXV's AssetCorrelationUtils (closed) as this app reads it, for the markets it has */
const LIBRARY: Record<string, string[]> = {
  NQ: ["ES", "YM"],
  MNQ: ["ES", "YM"],
  ES: ["NQ", "YM"],
  MES: ["NQ", "YM"],
  YM: ["ES", "NQ"],
  MYM: ["ES", "NQ"],
  M2K: ["ES", "NQ"],
  RTY: ["ES", "NQ"],
  GC: ["SI"],
  MGC: ["SI"],
  SI: ["GC"],
  CL: ["RB", "HO"],
  MCL: ["RB", "HO"],
  RB: ["CL", "HO"],
  HO: ["CL", "RB"],
};

export function boomPairs(symbol: string, params: Params): { symbol: string; inverse: boolean }[] {
  if (params.correlationMode === "Manual") {
    const out: { symbol: string; inverse: boolean }[] = [];
    for (const n of [1, 2]) {
      const s = String(params[`pair${n}`] ?? "").trim().toUpperCase();
      if (params[`pair${n}On`] && s && s !== symbol && !out.some((p) => p.symbol === s)) out.push({ symbol: s, inverse: Boolean(params[`pair${n}Inverse`]) });
    }
    return out;
  }
  const triad = params.correlationType === "Triad";
  // Boom°'s override: MNQ pairs with MES and NQ with ES (MYM / YM as pair 2 in a triad)
  if (symbol === "MNQ" || symbol === "NQ") {
    const mini = symbol === "NQ";
    return [{ symbol: mini ? "ES" : "MES", inverse: false }, ...(triad ? [{ symbol: mini ? "YM" : "MYM", inverse: false }] : [])];
  }
  // An MES chart pairs with MNQ1! (Boom°'s other choice there, the NAS100 CFD, is not a market this app has)
  if (symbol === "MES" && params.mesMnq !== false) return [{ symbol: "MNQ", inverse: false }];
  const lib = LIBRARY[symbol] ?? [];
  return lib.slice(0, triad ? 2 : 1).map((s) => ({ symbol: s, inverse: false }));
}

// ── Settings ──
const STYLE = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
];
const WIDTHS = [1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) }));
const SIZES = [
  { value: "tiny", label: "Tiny" },
  { value: "small", label: "Small" },
  { value: "normal", label: "Normal" },
  { value: "large", label: "Large" },
  { value: "huge", label: "Huge" },
];
const POSITIONS = [
  { value: "Top", label: "Top" },
  { value: "Bottom", label: "Bottom" },
  { value: "Both", label: "Both" },
];
const TABLE_PLACES = [
  { value: "top-right", label: "Top right" },
  { value: "bottom-right", label: "Bottom right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "top-center", label: "Top center" },
];
/** The panels always shown unless Boom°'s own are picked (`htfSet`) */
const FIXED_PANELS: PeriodTf[] = ["15m", "30m", "240m", "D"];
const FIXED_COUNT = 6;
const PANEL_TFS = ["5m", "15m", "30m", "60m", "90m", "120m", "240m", "360m", "420m", "720m", "D", "W", "M"].map((tf) => ({ value: tf, label: periodLabel(tf) }));
const TF_CHOICES = ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1D", "1W"].map((tf) => ({ value: tf, label: tfLabel(tf as Timeframe) }));

const G = {
  general: "General",
  alerts: "Alerts",
  htf: "HTF Candles",
  label: "Label Settings",
  feat: "HTF Features",
  model: "Model Settings",
  proj: "Standard Deviation Projections",
  tdo: "Liq Suite: Day Open",
  pdw: "Liq Suite: PDH/PDL - PWH/PWL - PMH/PML",
  smt: "SMT",
  smtGates: "SMT: Gates",
  smtRanks: "SMT: Families",
  smtStyle: "SMT: Styling",
  smtPairs: "SMT: Asset Pair Resolver",
  dash: "Dashboard",
  seq: "Sequence Table",
  perf: "Performance",
  extra: "Fractal Model T-Spots",
};

const SMT_DEFAULT_ON = [true, true, true, true, true, true, true, true, false, false, false, false, false];
const SMT_DEFAULT_COLOR = ["#b22833", "#b22833", "#b22833", "#b22833", AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR, AUTO_COLOR];

const inputs: InputSpec[] = [
  { key: "sequence", label: "Sequence", type: "select", group: G.general, options: [{ value: "boom", label: "Boom" }, { value: "classic", label: "Classic" }], hint: "Boom: fixed model. 1m chart → 1H, other charts below 4H → 4H. C2 valid = C2 + LTF CISD (1H → 5m, 4H → 15m); C3 SETUP lanes (1H: 15m → 3m / 1m, 4H: 1H → 5m, 30m → 3m); POI 15m/1H/4H/D. Classic: model = Fractal pairing, C2 CISD on the Fractal LTF, no lanes." },
  { key: "fractal", label: "Fractal", type: "select", group: G.general, options: [{ value: "auto", label: "Automatic" }, { value: "custom", label: "Custom" }, ...Object.keys(FRACTALS).map((k) => ({ value: k, label: k }))], hint: "Classic only. Automatic: chart TF → next HTF. Custom: the two timeframes below. (1D-1M: this app has no monthly candles.)" },
  { key: "customLtf", label: "Custom Fractal LTF", type: "select", group: G.general, options: TF_CHOICES },
  { key: "customHtf", label: "Custom Fractal HTF", type: "select", group: G.general, options: TF_CHOICES },
  { key: "bias", label: "Bias", type: "select", group: G.general, options: [{ value: "neutral", label: "Neutral" }, { value: "bullish", label: "Bullish" }, { value: "bearish", label: "Bearish" }], hint: "Neutral: both. Bullish: only low sweeps. Bearish: only high sweeps." },
  { key: "history", label: "History", type: "number", min: 0, max: 50, step: 1, group: G.general },
  { key: "visibleOnly", label: "History: setups on visible HTF candles always shown", type: "boolean", group: G.general, hint: "On: setups on the model's candles always shown, History adds older ones. Off: only History setups in all." },

  { key: "alerts", label: "Alerts?", type: "boolean", group: G.alerts, hint: "Called out on the chart as they happen (TradingView sends them as alerts)." },
  { key: "alertC2", label: "C2 Closed + LTF CISD", type: "boolean", group: G.alerts },
  { key: "alertC1", label: "C3: C1 Sweep", type: "boolean", group: G.alerts, hint: "Boom only." },
  { key: "alertEntry", label: "C3: Entry CISD", type: "boolean", group: G.alerts, hint: "Boom only." },

  { key: "hidePanels", label: "Hide Projection?", type: "boolean", group: G.htf, hint: "Hides all three HTF panels." },
  { key: "hideSetups", label: "Hide Setups?", type: "boolean", group: G.htf, hint: "Only the HTF candles, vertical lines and H/L lines." },
  { key: "candleSize", label: "Size", type: "select", group: G.htf, options: [{ value: "Small", label: "Small" }, { value: "Normal", label: "Normal" }, { value: "Big", label: "Big" }] },
  {
    key: "htfSet",
    label: "Panels",
    type: "select",
    group: G.htf,
    options: [
      { value: "boom", label: "Boom°'s: Auto HTF or HTF1-3" },
      { value: "four", label: "15m · 30m · 4H · 1D (this app's)" },
    ],
    hint: "Boom°'s Auto HTF ladder, which follows the chart's timeframe, and HTF1-3 as set below; or 15m, 30m, 4H and 1D whatever the chart's timeframe (a panel no longer than the chart's timeframe is left out).",
  },
  { key: "autoHtf", label: "Auto HTF", type: "boolean", group: G.htf, hint: "1m → 5m/15m/1H · 3m → 30m/1H/4H · 5m → 15m/1H/4H · 15m/30m → 1H/4H/D · 1H → 4H/D/W · 4H → D/W/M. Off: the timeframes below." },
  ...[1, 2, 3].flatMap((n): InputSpec[] => [
    { key: `htf${n}Show`, label: `HTF${n}`, type: "boolean", group: G.htf },
    { key: `htf${n}Tf`, label: `HTF${n} timeframe`, type: "select", group: G.htf, options: PANEL_TFS },
    { key: `htf${n}Count`, label: `HTF${n} candles`, type: "number", min: 1, max: 60, step: 1, group: G.htf },
  ]),
  { key: "offset", label: "Offset", type: "number", min: 1, max: 100, step: 1, group: G.htf },
  { key: "gap", label: "Gap", type: "number", min: 1, max: 50, step: 1, group: G.htf, hint: "Bars between the HTF panels." },
  { key: "bullBody", label: "Body bullish", type: "color", group: G.htf },
  { key: "bearBody", label: "Body bearish", type: "color", group: G.htf },
  { key: "bullBorder", label: "Border bullish", type: "color", allowAuto: true, group: G.htf },
  { key: "bearBorder", label: "Border bearish", type: "color", allowAuto: true, group: G.htf },
  { key: "bullWick", label: "Wick bullish", type: "color", allowAuto: true, group: G.htf },
  { key: "bearWick", label: "Wick bearish", type: "color", allowAuto: true, group: G.htf },
  { key: "trace", label: "HTF Open", type: "boolean", group: G.htf },
  { key: "traceColor", label: "HTF Open color", type: "color", allowAuto: true, group: G.htf },
  { key: "traceStyle", label: "HTF Open style", type: "select", options: STYLE, group: G.htf },
  { key: "traceWidth", label: "HTF Open width", type: "select", options: WIDTHS, group: G.htf },
  { key: "vtShow", label: "Vertical Lines", type: "boolean", group: G.htf },
  { key: "vtColor", label: "Vertical Lines color", type: "color", allowAuto: true, group: G.htf },
  { key: "vtStyle", label: "Vertical Lines style", type: "select", options: STYLE, group: G.htf },
  { key: "vtWidth", label: "Vertical Lines width", type: "select", options: WIDTHS, group: G.htf },
  { key: "hlShow", label: "L/H Lines", type: "boolean", group: G.htf },
  { key: "hlColor", label: "L/H Lines color", type: "color", allowAuto: true, group: G.htf },
  { key: "hlStyle", label: "L/H Lines style", type: "select", options: STYLE, group: G.htf },
  { key: "hlWidth", label: "L/H Lines width", type: "select", options: WIDTHS, group: G.htf },
  { key: "prevEq", label: "Previous EQ", type: "boolean", group: G.htf, hint: "C2's middle across C3, C3's across C4." },
  { key: "prevEqColor", label: "Previous EQ color", type: "color", allowAuto: true, group: G.htf },
  { key: "prevEqStyle", label: "Previous EQ style", type: "select", options: STYLE, group: G.htf },
  { key: "prevEqWidth", label: "Previous EQ width", type: "select", options: WIDTHS, group: G.htf },
  { key: "drawingsType", label: "Drawings Type", type: "select", group: G.htf, options: [{ value: "Both", label: "Both" }, { value: "On Chart", label: "On Chart" }, { value: "HTF candle", label: "HTF candle" }] },

  { key: "htfLabel", label: "HTF Label", type: "boolean", group: G.label },
  { key: "htfLabelColor", label: "HTF Label color", type: "color", allowAuto: true, group: G.label },
  { key: "htfLabelSize", label: "HTF Label size", type: "select", options: SIZES, group: G.label },
  { key: "htfLabelPos", label: "HTF Label position", type: "select", options: POSITIONS, group: G.label },
  { key: "timer", label: "Remaining Time", type: "boolean", group: G.label },
  { key: "intervalValue", label: "Interval Value", type: "boolean", group: G.label },
  { key: "dowColor", label: "Interval Value color", type: "color", allowAuto: true, group: G.label },
  { key: "dowSize", label: "Interval Value size", type: "select", options: SIZES, group: G.label },
  { key: "dowPos", label: "Interval Value position", type: "select", options: POSITIONS, group: G.label },

  { key: "htfFvg", label: "Enable FVG?", type: "boolean", group: G.feat },
  { key: "fvgBull", label: "FVG bullish", type: "color", group: G.feat },
  { key: "fvgBear", label: "FVG bearish", type: "color", group: G.feat },
  { key: "htfSmt", label: "Enable SMT?", type: "boolean", group: G.feat, hint: "SMT between consecutive panel candles vs the SMT pairs; hidden once a newer panel candle trades through its extreme." },
  { key: "htfSmtBull", label: "SMT bullish", type: "color", allowAuto: true, group: G.feat },
  { key: "htfSmtBear", label: "SMT bearish", type: "color", allowAuto: true, group: G.feat },
  { key: "pspTag", label: "Enable PSP?", type: "boolean", group: G.feat, hint: "The C2 body closes opposite in colour to pair 1's (MNQ → MES): C2+PSP. A doji on either side is no PSP." },

  { key: "showSweeps", label: "Show Sweeps", type: "boolean", group: G.model },
  { key: "sweepLive", label: "Show live setup", type: "boolean", group: G.model },
  { key: "sweepColor", label: "Sweep color", type: "color", allowAuto: true, group: G.model },
  { key: "sweepStyle", label: "Sweep style", type: "select", options: STYLE, group: G.model },
  { key: "sweepWidth", label: "Sweep width", type: "select", options: WIDTHS, group: G.model },
  { key: "labelColor", label: "Label", type: "color", allowAuto: true, group: G.model },
  { key: "labelSize", label: "Label size", type: "select", options: SIZES.slice(0, 4), group: G.model },
  { key: "showC2", label: "C2", type: "boolean", group: G.model },
  { key: "showC3", label: "C3", type: "boolean", group: G.model },
  { key: "showC4", label: "C4", type: "boolean", group: G.model },
  { key: "cLabelsOn", label: "C-Labels On", type: "select", group: G.model, options: [{ value: "Chart", label: "Chart" }, { value: "Panel", label: "Panel" }, { value: "Both", label: "Both" }] },
  { key: "latestOnly", label: "Chart: Latest Formation Only", type: "boolean", group: G.model },
  { key: "otherPanelLabels", label: "C1–C4 on Other Panels", type: "boolean", group: G.model },
  { key: "panelLabels", label: "Panel C-Labels", type: "select", group: G.model, options: [{ value: "Live", label: "Live" }, { value: "Confirmed", label: "Confirmed" }], hint: "Live: C2 on the sweep. Confirmed: the model panel's C2 the table confirmed (●); if C3–C5 takes its extreme, the live sweep." },
  { key: "dotColor", label: "C2 Confirmed ●", type: "color", group: G.model },
  { key: "dotSize", label: "C2 Confirmed ● size", type: "select", group: G.model, options: [{ value: "Small", label: "Small" }, { value: "Medium", label: "Medium" }, { value: "Large", label: "Large" }] },
  { key: "showCisd", label: "Show CISD", type: "boolean", group: G.model },
  { key: "icCisd", label: "IC-CISD", type: "boolean", group: G.model, hint: "Same-side IC-CISD after the main CISD through C4; its extreme marked ●." },
  { key: "icDotSize", label: "IC-CISD dot", type: "select", options: SIZES.slice(0, 4), group: G.model },
  { key: "icLine", label: "IC-CISD line", type: "boolean", group: G.model },
  { key: "bullColor", label: "CISD bull", type: "color", group: G.model },
  { key: "bearColor", label: "CISD bear", type: "color", group: G.model },
  { key: "cisdWidth", label: "CISD width", type: "select", options: WIDTHS, group: G.model },
  { key: "cisdStyle", label: "CISD style", type: "select", options: STYLE, group: G.model },
  { key: "zones", label: "Entry Zone", type: "select", group: G.model, options: [{ value: "boom", label: "On" }, { value: "off", label: "Off" }, { value: "tspot", label: "Fractal Model T-Spots (this app's)" }] },
  { key: "zoneBull", label: "Entry Zone bullish", type: "color", group: G.model },
  { key: "zoneBear", label: "Entry Zone bearish", type: "color", group: G.model },
  { key: "earlyCisd", label: "Early CISD", type: "boolean", group: G.model, hint: "The CISD level of the live setup before it triggers." },
  { key: "earlyColor", label: "Early CISD color", type: "color", group: G.model },
  { key: "earlyStyle", label: "Early CISD style", type: "select", options: STYLE, group: G.model },

  { key: "proj", label: "Enable Projections?", type: "boolean", group: G.proj },
  { key: "projSize", label: "Label Size", type: "select", options: SIZES, group: G.proj },
  { key: "projType", label: "Type", type: "select", group: G.proj, options: [{ value: "body", label: "Body" }, { value: "wick", label: "Wick" }] },
  { key: "deviations", label: "Deviations", type: "text", group: G.proj, placeholder: "0,1,-1,-2,-2.5" },
  { key: "projColor", label: "Label Color", type: "color", allowAuto: true, group: G.proj },

  { key: "tdo", label: "Day Open", type: "boolean", group: G.tdo },
  { key: "tdoMode", label: "Day Open at", type: "select", group: G.tdo, options: [{ value: "Midnight", label: "Midnight (TDO)" }, { value: "6 PM", label: "6 PM (D OPEN)" }] },
  { key: "tdoColor", label: "Day Open color", type: "color", allowAuto: true, group: G.tdo },
  { key: "tdoStyle", label: "Day Open style", type: "select", options: STYLE, group: G.tdo },
  { key: "tdoWidth", label: "Day Open width", type: "select", options: WIDTHS, group: G.tdo },
  { key: "tdoLabel", label: "Show Label", type: "boolean", group: G.tdo },
  { key: "tdoHideAbove", label: "Hide Above TF", type: "select", options: TF_CHOICES, group: G.tdo, hint: "Hidden on charts of this timeframe and above." },
  ...(["pd", "pw", "pm"] as const).flatMap((k): InputSpec[] => {
    const n = k === "pd" ? "PDH/PDL" : k === "pw" ? "PWH/PWL" : "PMH/PML";
    const e = k.toUpperCase();
    return [
      { key: k, label: `Show ${n}`, type: "boolean", group: G.pdw },
      { key: `${k}Color`, label: `${n} color`, type: "color", allowAuto: true, group: G.pdw },
      { key: `${k}Style`, label: `${n} style`, type: "select", options: STYLE, group: G.pdw },
      { key: `${k}Width`, label: `${n} width`, type: "select", options: WIDTHS, group: G.pdw },
      { key: `${k}Eq`, label: `${e} EQ`, type: "boolean", group: G.pdw },
      { key: `${k}EqColor`, label: `${e} EQ color`, type: "color", allowAuto: true, group: G.pdw },
      { key: `${k}EqStyle`, label: `${e} EQ style`, type: "select", options: STYLE, group: G.pdw },
    ];
  }),

  { key: "smtText", label: "SMT Text", type: "color", allowAuto: true, group: G.smt },
  { key: "smtLabelSize", label: "SMT Labels Size", type: "select", options: SIZES, group: G.smt },
  { key: "smtLabels", label: "SMT Labels?", type: "boolean", group: G.smt },
  { key: "smtDynamic", label: "Dynamic SMT Labels?", type: "boolean", group: G.smt, hint: "Hides an SMT family's labels on its own maximum chart timeframe (not 3M, 12M)." },
  { key: "smtGate", label: "Render Gate?", type: "boolean", group: G.smtGates, hint: "Only SMTs ending within the latest bars." },
  { key: "smtGateBars", label: "Render Gate bars", type: "number", min: 1, max: 5000, step: 1, group: G.smtGates },
  { key: "smtCap", label: "Display Cap", type: "number", min: 1, max: 100, step: 1, group: G.smtGates, hint: "Most SMTs kept per timeframe, pair and direction." },
  { key: "smtMonthly", label: "Monthly SMTs TF ≥", type: "select", group: G.smtGates, options: ["None", "1 Hour", "4 Hour", "1 Day"].map((v) => ({ value: v, label: v })) },
  { key: "smtToday", label: "Render Only Current Day Range", type: "boolean", group: G.smtGates },
  { key: "smtAuto", label: "Auto SMT?", type: "boolean", group: G.smtRanks, hint: "With Auto HTF: the intraday families follow the Classic ladder (15m / 1H / 4H). Chart gates: 15m/30m ≤ 5m chart · 1H/90m ≤ 15m · 4H/6H/7H ≤ 1H · 12H/1D ≤ 4H · 1W/1M ≤ 6H · 3M ≤ 1D · 12M ≤ 1M." },
  ...SMT_RANKS.flatMap((rank, i): InputSpec[] => [
    { key: `smt${i + 1}`, label: rank.name, type: "boolean", group: G.smtRanks },
    { key: `smt${i + 1}Color`, label: `${rank.name} color`, type: "color", allowAuto: true, group: G.smtRanks },
  ]),
  { key: "smtLineStyle", label: "SMT Line Style", type: "select", options: STYLE, group: G.smtStyle },
  { key: "smtCleanup", label: "SMT Cleanup", type: "select", group: G.smtStyle, options: ["All", "Bypass Pivot A", "Bypass Pivot B", "Bypass Inside Range", "None"].map((v) => ({ value: v, label: v })), hint: "All removes lower-priority conflicts; Bypass modes keep them but fade the bypassed SMT; None disables cleanup." },
  { key: "smtAesthetic", label: "Aesthetic Bypass?", type: "boolean", group: G.smtStyle },
  { key: "smtBypassLabels", label: "Bypass Labels?", type: "boolean", group: G.smtStyle },
  { key: "correlationMode", label: "Correlation Mode", type: "select", group: G.smtPairs, options: [{ value: "Classic", label: "Classic" }, { value: "Manual", label: "Manual" }], hint: "Classic: MNQ pairs with MES, NQ with ES (+ MYM / YM in Triad), MES with MNQ, others as GXV's resolver. Manual: Pair 1 / Pair 2." },
  { key: "correlationType", label: "Correlation Type", type: "select", group: G.smtPairs, options: [{ value: "Dyad", label: "Dyad" }, { value: "Triad", label: "Triad" }] },
  { key: "mesMnq", label: "MES ↔ MNQ1! (CME)", type: "boolean", group: G.smtPairs, hint: "Off: the library default (NQ). Boom°'s NAS100 CFD choice is not a market this app has." },
  { key: "pair1On", label: "Pair 1", type: "boolean", group: G.smtPairs },
  { key: "pair1", label: "Pair 1 symbol", type: "text", group: G.smtPairs, placeholder: "MES" },
  { key: "pair1Inverse", label: "Pair 1 inverse", type: "boolean", group: G.smtPairs },
  { key: "pair2On", label: "Pair 2", type: "boolean", group: G.smtPairs },
  { key: "pair2", label: "Pair 2 symbol", type: "text", group: G.smtPairs, placeholder: "MYM" },
  { key: "pair2Inverse", label: "Pair 2 inverse", type: "boolean", group: G.smtPairs },

  { key: "dash", label: "Show Dashboard", type: "boolean", group: G.dash },
  { key: "dashPosition", label: "Dashboard position", type: "select", options: TABLE_PLACES, group: G.dash },
  { key: "dashText", label: "Text", type: "color", allowAuto: true, group: G.dash },
  { key: "dashBg", label: "Background", type: "color", group: G.dash },

  { key: "table", label: "Show Sequence", type: "boolean", group: G.seq },
  { key: "c3Only", label: "Conditions: C3 Only", type: "boolean", group: G.seq, hint: "On: lanes count only in C3. Off: in every candle after the C2." },
  { key: "tablePosition", label: "Position", type: "select", group: G.seq, options: TABLE_PLACES },
  { key: "tableSize", label: "Text", type: "select", group: G.seq, options: SIZES.slice(0, 3) },
  { key: "seqHead", label: "Header", type: "color", group: G.seq },
  { key: "seqHeadText", label: "Header text", type: "color", group: G.seq },
  { key: "seqRow", label: "Rows", type: "color", group: G.seq },
  { key: "seqLane", label: "Lane", type: "color", group: G.seq },
  { key: "seqText", label: "Text color", type: "color", group: G.seq },
  { key: "seqDone", label: "Done", type: "color", group: G.seq },
  { key: "seqWatch", label: "Watching", type: "color", group: G.seq },
  { key: "seqWait", label: "Not yet", type: "color", group: G.seq },
  { key: "seqBull", label: "Bull", type: "color", group: G.seq },
  { key: "seqBear", label: "Bear", type: "color", group: G.seq },
  { key: "seqC3", label: "Candle: C3", type: "color", group: G.seq },
  { key: "seqOther", label: "Candle: Other", type: "color", group: G.seq },
  { key: "checklist", label: "Score Checklist", type: "boolean", group: G.seq, hint: "CISD in C2 +75 · inside 75% of C1 +5 · POI +10 · SMT +5 · POI + SMT +5. LOW 75–80 · HIGH 85–90 · BOOM 95–100 · no CISD INVALID." },
  { key: "graceInC3", label: "C2 CISD in C3", type: "boolean", group: G.seq, hint: "Accept the C2 CISD in the first 75% of C3 (1H: 45m, 4H: 3h)." },
  { key: "gradeBoom", label: "Grade: Boom", type: "color", group: G.seq },
  { key: "gradeHigh", label: "Grade: High", type: "color", group: G.seq },
  { key: "gradeLow", label: "Grade: Low", type: "color", group: G.seq },
  { key: "gradeInvalid", label: "Grade: Invalid", type: "color", group: G.seq },

  { key: "calcOnClose", label: "Calculate on Close?", type: "boolean", group: G.perf, hint: "Live setup detection only when chart candles close." },
  { key: "calcBars", label: "Calculated Bars", type: "number", min: 100, max: 5000, step: 100, group: G.perf, hint: "The model, IC-CISD and HTF panels run on the most recent bars, each extended to fill its HTF candles (at most 5,000)." },

  { key: "tspotLast", label: "T-Spot last candle", type: "number", min: 4, max: 6, step: 1, group: G.extra },
  { key: "tspotHistory", label: "T-Spot setups kept", type: "number", min: 0, max: 20, step: 1, group: G.extra, hint: "0 keeps all." },
  { key: "tspotEq", label: "T-Spot equilibrium line", type: "boolean", group: G.extra },
  { key: "tspotBull", label: "T-Spot bullish", type: "color", group: G.extra },
  { key: "tspotBear", label: "T-Spot bearish", type: "color", group: G.extra },
];

/** Boom°'s defaults; its near-black #0f0f0f is the theme's text colour here, so it reads on a dark chart too */
const defaults: Params = {
  sequence: "boom",
  fractal: "auto",
  customLtf: "5m",
  customHtf: "1h",
  bias: "neutral",
  history: 4,
  visibleOnly: true,
  alerts: true,
  alertC2: true,
  alertC1: true,
  alertEntry: true,
  hidePanels: false,
  hideSetups: false,
  candleSize: "Small",
  htfSet: "boom",
  autoHtf: true,
  htf1Show: true,
  htf1Tf: "60m",
  htf1Count: 6,
  htf2Show: true,
  htf2Tf: "240m",
  htf2Count: 6,
  htf3Show: true,
  htf3Tf: "D",
  htf3Count: 6,
  offset: 10,
  gap: 6,
  bullBody: "#b2bfbe",
  bearBody: "#434651",
  bullBorder: AUTO_COLOR,
  bearBorder: AUTO_COLOR,
  bullWick: AUTO_COLOR,
  bearWick: AUTO_COLOR,
  trace: false,
  traceColor: AUTO_COLOR,
  traceStyle: "solid",
  traceWidth: "1",
  vtShow: true,
  vtColor: AUTO_COLOR,
  vtStyle: "solid",
  vtWidth: "1",
  hlShow: true,
  hlColor: AUTO_COLOR,
  hlStyle: "dotted",
  hlWidth: "1",
  prevEq: false,
  prevEqColor: AUTO_COLOR,
  prevEqStyle: "dotted",
  prevEqWidth: "1",
  drawingsType: "Both",
  htfLabel: true,
  htfLabelColor: AUTO_COLOR,
  htfLabelSize: "large",
  htfLabelPos: "Top",
  timer: true,
  intervalValue: true,
  dowColor: AUTO_COLOR,
  dowSize: "small",
  dowPos: "Bottom",
  htfFvg: true,
  fvgBull: "#0c3299",
  fvgBear: "#b22833",
  htfSmt: true,
  htfSmtBull: "#0096ff",
  htfSmtBear: "#de5c5c",
  pspTag: true,
  showSweeps: true,
  sweepLive: true,
  sweepColor: AUTO_COLOR,
  sweepStyle: "solid",
  sweepWidth: "1",
  labelColor: AUTO_COLOR,
  labelSize: "small",
  showC2: true,
  showC3: true,
  showC4: true,
  cLabelsOn: "Both",
  latestOnly: true,
  otherPanelLabels: true,
  panelLabels: "Live",
  dotColor: "#388e3c",
  dotSize: "Medium",
  showCisd: true,
  icCisd: true,
  icDotSize: "small",
  icLine: true,
  bullColor: "#0c3299",
  bearColor: "#b22833",
  cisdWidth: "2",
  cisdStyle: "solid",
  zones: "boom",
  zoneBull: "#0c3299",
  zoneBear: "#b22833",
  earlyCisd: true,
  earlyColor: "#b22833",
  earlyStyle: "dashed",
  proj: false,
  projSize: "small",
  projType: "wick",
  deviations: "0,1,-1,-2,-2.5",
  projColor: AUTO_COLOR,
  tdo: true,
  tdoMode: "Midnight",
  tdoColor: AUTO_COLOR,
  tdoStyle: "solid",
  tdoWidth: "1",
  tdoLabel: true,
  tdoHideAbove: "1h",
  pd: true,
  pdColor: AUTO_COLOR,
  pdStyle: "solid",
  pdWidth: "1",
  pdEq: true,
  pdEqColor: AUTO_COLOR,
  pdEqStyle: "dotted",
  pw: true,
  pwColor: "#7b1fa2",
  pwStyle: "solid",
  pwWidth: "1",
  pwEq: false,
  pwEqColor: "#7b1fa2",
  pwEqStyle: "dotted",
  pm: true,
  pmColor: "#7b1fa2",
  pmStyle: "solid",
  pmWidth: "1",
  pmEq: false,
  pmEqColor: "#7b1fa2",
  pmEqStyle: "dotted",
  smtText: AUTO_COLOR,
  smtLabelSize: "small",
  smtLabels: true,
  smtDynamic: false,
  smtGate: false,
  smtGateBars: 400,
  smtCap: 20,
  smtMonthly: "1 Hour",
  smtToday: false,
  smtAuto: false,
  ...Object.fromEntries(SMT_RANKS.flatMap((_, i) => [[`smt${i + 1}`, SMT_DEFAULT_ON[i]], [`smt${i + 1}Color`, SMT_DEFAULT_COLOR[i]]])),
  smtLineStyle: "solid",
  smtCleanup: "All",
  smtAesthetic: true,
  smtBypassLabels: false,
  correlationMode: "Classic",
  correlationType: "Dyad",
  mesMnq: true,
  pair1On: true,
  pair1: "MES",
  pair1Inverse: false,
  pair2On: true,
  pair2: "MYM",
  pair2Inverse: false,
  dash: true,
  dashPosition: "top-right",
  dashText: "#0f0f0f",
  dashBg: "#c2baae",
  table: true,
  c3Only: true,
  tablePosition: "bottom-right",
  tableSize: "normal",
  seqHead: "#0f0f0f",
  seqHeadText: "#ffffff",
  seqRow: "#f2f2f2",
  seqLane: "#dedede",
  seqText: "#0f0f0f",
  seqDone: "#388e3c",
  seqWatch: "#f57f17",
  seqWait: "#636363",
  seqBull: "#0c3299",
  seqBear: "#b22833",
  seqC3: "#388e3c",
  seqOther: "#636363",
  checklist: true,
  graceInC3: false,
  gradeBoom: "#1b5e20",
  gradeHigh: "#388e3c",
  gradeLow: "#f57f17",
  gradeInvalid: "#b22833",
  calcOnClose: true,
  calcBars: 1000,
  tspotLast: 6,
  tspotHistory: 1,
  tspotEq: true,
  tspotBull: "#a5d6a7",
  tspotBear: "#9e9e9e",
};

/** Label sizes in px, as TradingView's tiny to huge */
const SIZE_PX: Record<string, number> = { tiny: 8, small: 10, normal: 12, large: 14, huge: 18 };
const px = (v: unknown, fallback = 10) => SIZE_PX[String(v)] ?? fallback;
const dashOf = (style: unknown) => (style === "dashed" ? [6, 4] : style === "dotted" ? [1, 3] : undefined);
const widthOf = (v: unknown) => Math.min(4, Math.max(1, Math.round(Number(v) || 1)));
/** Pine's color.red */
const RED = "#f23645";
const GRAY = "#787b86";

function label(x: number, y: number, text: string, color: string, below: boolean, size: number, extra: Partial<Drawing> = {}): Drawing {
  return { kind: "label", x, y, text, color, align: "center", baseline: below ? "top" : "bottom", size, bold: false, ...extra } as Drawing;
}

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

interface DrawCtx {
  symbol: Parameters<typeof formatPrice>[1];
  palette: ChartPalette;
  htf: Timeframe;
  /** The model's candles as placed on its panel, when it has one */
  modelPanel: PanelCandle[] | null;
  /** The model's candles with their PSP flags (pair 1), by first bar */
  psp: Map<number, boolean>;
}

/** DrawVTHLLines: a vertical line at each model candle's open, dotted high and low lines across each closed one */
function drawVtHl(r: ModelResult, bars: readonly Bar[], params: Params, palette: ChartPalette): Drawing[] {
  const out: Drawing[] = [];
  const vt = withAlpha(resolveColor(params.vtColor, palette), 0.1);
  const hl = withAlpha(resolveColor(params.hlColor, palette), 0.3);
  r.candles.forEach((c, i) => {
    if (params.vtShow !== false) out.push({ kind: "line", vertical: true, x1: c.oIdx, y1: c.h, x2: c.oIdx, y2: c.l, color: vt, width: widthOf(params.vtWidth), dash: dashOf(params.vtStyle) });
    if (params.hlShow !== false && i !== 0 && c.cTime !== null) {
      const end = Math.min(indexAt(bars, c.cTime), bars.length);
      for (const y of [c.h, c.l]) out.push({ kind: "line", x1: c.oIdx, y1: y, x2: end, y2: y, color: hl, width: widthOf(params.hlWidth), dash: dashOf(params.hlStyle) });
    }
  });
  return out;
}

/** DrawSetups: the confirmed setups kept, then the live ones */
function drawModel(r: ModelResult, bars: readonly Bar[], params: Params, ctx: DrawCtx): Drawing[] {
  const out: Drawing[] = [];
  const last = bars.length - 1;
  const bullOk = params.bias !== "bearish";
  const bearOk = params.bias !== "bullish";
  const ok = (bull: boolean) => (bull ? bullOk : bearOk);
  const latestOnly = params.latestOnly !== false;
  const best = latestOnly ? latestFormation(r, bullOk, bearOk) : null;
  const isLatest = (s: BoomSetup) => !latestOnly || (best !== null && s.htfCandleIdx === best.htfCandleIdx && s.bull === best.bull);
  const { palette } = ctx;
  const lc = resolveColor(params.labelColor, palette);
  const size = px(params.labelSize);
  const sweepColor = resolveColor(params.sweepColor, palette);
  const sweepLine = { color: sweepColor, width: widthOf(params.sweepWidth), dash: dashOf(params.sweepStyle) };
  const dirColor = (bull: boolean) => String(bull ? params.bullColor : params.bearColor);
  const cisdLine = { width: widthOf(params.cisdWidth), dash: dashOf(params.cisdStyle) };
  const chartLabels = params.cLabelsOn !== "Panel";
  const zonesOn = params.zones === "boom";
  const chartEq = params.prevEq === true && (params.drawingsType === "On Chart" || params.drawingsType === "Both");
  const htfEq = params.prevEq === true && (params.drawingsType === "HTF candle" || params.drawingsType === "Both");
  const eqColor = resolveColor(params.prevEqColor, palette);
  const eqLine = { width: widthOf(params.prevEqWidth), dash: dashOf(params.prevEqStyle) };
  const devs = String(params.deviations ?? "")
    .split(",")
    .filter((p) => p.trim() !== "")
    .map((p) => Number(p.trim()))
    .filter((n) => Number.isFinite(n));
  const price = (p: number) => formatPrice(p, ctx.symbol);
  const projColor = withAlpha(resolveColor(params.projColor, palette), 0.2);
  const zoneFill = (bull: boolean) => withAlpha(String(bull ? params.zoneBull : params.zoneBear), 0.06);
  const panelAt = (oIdx: number) => ctx.modelPanel?.find((c) => c.oIdx === oIdx);
  const panelIndex = (oIdx: number) => ctx.modelPanel?.findIndex((c) => c.oIdx === oIdx) ?? -1;

  const drawOne = (s: BoomSetup, live: boolean) => {
    if (!s.invalid && params.proj === true && s.cisdTriggered && s.proj) {
      const range = s.proj.a1 - s.proj.a0;
      for (const dev of devs) {
        const y = s.bull ? s.proj.a0 - Math.abs(range) * dev : s.proj.a0 + range * dev;
        out.push({ kind: "label", x: s.proj.startIdx - 0.6, y, text: String(dev), color: projColor, align: "right", baseline: "middle", size: px(params.projSize), bold: false });
      }
    }
    if (params.showC2 !== false && chartLabels && isLatest(s) && (!live || (s.postC2 && s.cisdTriggered)) && params.zones !== "tspot") {
      const psp = params.pspTag !== false && ctx.psp.get(s.htfCandleIdx) ? "+PSP" : "";
      const text = s.invalid ? "xC2" : `C2${psp}`;
      const hint = [
        `${text} · ${s.bull ? "bullish" : "bearish"} · ${tfLabel(ctx.htf)} ${s.c2Time !== null ? clock(s.c2Time) : ""}`.trim(),
        ...(s.cisdLevel !== null ? [`CISD ${price(s.cisdLevel)}${s.cisdTriggered ? "" : " (not yet)"}`] : []),
        ...(s.ez3 ? [`C3 zone ${price(s.ez3.bot)}-${price(s.ez3.top)}`] : []),
      ];
      out.push(label(s.c2X, s.c2Y, text, s.invalid ? RED : lc, s.bull, size, { hint } as Partial<Drawing>));
    }
    if (!s.invalid && params.showSweeps !== false) {
      const end = live && !s.postC2 ? last : s.sweepEndIdx;
      out.push({ kind: "line", x1: s.sweepFromIdx, y1: s.sweepPrice, x2: Math.min(end, last + 1), y2: s.sweepPrice, ...sweepLine });
    }
    // On the model's panel: from the swept candle's wick to the sweeping candle's right edge
    if (!s.invalid && ctx.modelPanel && params.showSweeps !== false) {
      const from = panelAt(s.sweptCandleIdx);
      const to = panelAt(s.htfCandleIdx);
      if (from && to) out.push({ kind: "line", x1: from.wick, y1: s.sweepPrice, x2: to.right, y2: s.sweepPrice, ...sweepLine, part: "pane" });
    }
    if (live && !s.invalid && params.earlyCisd !== false && s.cisdLevel !== null && s.cisdStartIdx !== null && !s.cisdTriggered) {
      const end = s.cisdEndIdx ?? last;
      const c = String(params.earlyColor);
      out.push({ kind: "line", x1: s.cisdStartIdx, y1: s.cisdLevel, x2: end, y2: s.cisdLevel, color: c, width: cisdLine.width, dash: dashOf(params.earlyStyle) });
      if (params.showC2 !== false) out.push(label(end, s.cisdLevel, s.bull ? "+CISD" : "-CISD", c, s.bull, size));
    }
    if (params.showCisd !== false && s.cisdTriggered && s.cisdLevel !== null && s.cisdStartIdx !== null && s.cisdEndIdx !== null)
      out.push({ kind: "line", x1: s.cisdStartIdx, y1: s.cisdLevel, x2: s.cisdEndIdx + 1, y2: s.cisdLevel, color: dirColor(s.bull), ...cisdLine });
    if (!s.invalid && s.confirmed && chartEq) {
      if (s.c2Mid !== null && s.ez3Left !== null) out.push({ kind: "line", x1: s.ez3Left, y1: s.c2Mid, x2: s.ez3Right ?? last + 1, y2: s.c2Mid, color: eqColor, ...eqLine });
      if (s.c3Mid !== null && s.ez4Left !== null) {
        const right = s.ez4Invalid && s.ez4InvalidIdx !== null ? s.ez4InvalidIdx : Math.min(indexAt(bars, s.ez4RightTime ?? Infinity), last + 1);
        out.push({ kind: "line", x1: s.ez4Left, y1: s.c3Mid, x2: right, y2: s.c3Mid, color: s.ez4Invalid ? RED : eqColor, ...eqLine });
      }
    }
    if (!s.invalid && s.confirmed && htfEq && ctx.modelPanel) {
      const c2i = panelIndex(s.htfCandleIdx);
      const p = ctx.modelPanel;
      if (s.c2Mid !== null && c2i > 0) out.push({ kind: "line", x1: p[c2i].wick, y1: s.c2Mid, x2: p[c2i - 1].right + 2, y2: s.c2Mid, color: eqColor, ...eqLine, part: "pane" });
      if (s.c3Mid !== null && c2i > 1) out.push({ kind: "line", x1: p[c2i - 1].wick, y1: s.c3Mid, x2: p[c2i - 2].right + 2, y2: s.c3Mid, color: s.ez4Invalid ? RED : eqColor, ...eqLine, part: "pane" });
    }
    if (!s.invalid && zonesOn && isLatest(s) && s.ez3 && s.ez3Left !== null) {
      out.push({ kind: "box", x1: s.ez3Left, x2: s.ez3Right ?? last + 1, top: s.ez3.top, bottom: s.ez3.bot, fill: zoneFill(s.bull) });
      if (params.showC3 !== false && chartLabels) out.push(label(s.ez3Left + 1, s.bull ? s.ez3.bot : s.ez3.top, "C3", lc, s.bull, size));
    }
    if (!live && !s.invalid && zonesOn && isLatest(s) && s.ez4 && s.ez4Left !== null) {
      const right = Math.min(indexAt(bars, s.ez4RightTime ?? Infinity), last + 1);
      if (!s.ez4Invalid) out.push({ kind: "box", x1: s.ez4Left, x2: right, top: s.ez4.top, bottom: s.ez4.bot, fill: zoneFill(s.bull) });
      if (params.showC4 !== false && chartLabels) out.push(label(s.ez4Left + 1, s.bull ? s.ez4.bot : s.ez4.top, s.ez4Invalid ? "xC4" : "C4", s.ez4Invalid ? RED : lc, s.bull, size));
    }
  };

  // Kept setups: with "visible only", every one on the model's candles and up to History older ones; else History in all
  const onCandles = new Set(r.candles.map((c) => c.oIdx));
  const history = Math.max(0, Math.round(Number(params.history) || 0));
  const visibleOnly = params.visibleOnly !== false;
  let older = 0;
  let total = 0;
  for (const s of r.setups) {
    if (!s.confirmed || !ok(s.bull)) continue;
    if (visibleOnly) {
      if (!onCandles.has(s.htfCandleIdx)) {
        if (older >= history) continue;
        older += 1;
      }
    } else {
      if (total >= history) continue;
      total += 1;
    }
    drawOne(s, false);
  }
  for (const s of [r.liveBear, r.liveBull]) {
    if (!s || !ok(s.bull)) continue;
    if (params.sweepLive !== false ? !(s.confirmed || s.postC2) : !(s.postC2 && s.cisdTriggered)) continue;
    drawOne(s, true);
  }

  // IC-CISD, from the registry, so dots outlast the setups kept
  if (params.icCisd !== false) {
    for (const ic of r.ics) {
      if (!ic.visible || ic.removed || !ok(ic.bull)) continue;
      const c = ic.taken ? GRAY : dirColor(ic.bull);
      if (params.icLine !== false) out.push({ kind: "line", x1: ic.startIdx, y1: ic.level, x2: ic.endIdx, y2: ic.level, color: c, ...cisdLine });
      out.push(label(ic.extremeIdx, ic.extreme, "●", c, ic.bull, px(params.icDotSize), { hint: [`IC-CISD · protected ${ic.bull ? "low" : "high"} ${price(ic.extreme)}`, ic.taken ? "Taken" : `Level ${price(ic.level)}`] } as Partial<Drawing>));
    }
  }

  // This app's: the Fractal Model's T-Spots in place of Boom°'s entry zones
  if (params.zones === "tspot") {
    for (const t of r.tspots) {
      if (!ok(t.bull)) continue;
      const fill = withAlpha(String(t.bull ? params.tspotBull : params.tspotBear), t.dead ? 0.1 : 0.22);
      if (params.showC2 !== false) out.push(label(t.extremeIdx, t.extreme, t.dead ? "XC2" : "C2", t.dead ? RED : lc, t.bull, size));
      t.stages.forEach((st, k) => {
        const current = k === t.stages.length - 1 && !t.dead && t.phase !== 0;
        const right = current ? last : st.right;
        out.push({ kind: "box", x1: st.left, x2: right, top: st.top, bottom: st.bot, fill: st.invalid ? withAlpha(String(t.bull ? params.tspotBull : params.tspotBear), 0.07) : fill });
        if (params.tspotEq !== false) {
          const y = t.bull ? st.bot : st.top;
          out.push({ kind: "line", x1: st.left, y1: y, x2: right, y2: y, color: st.invalid ? RED : lc, width: 1, dash: [1, 3] });
        }
        const stageLabel = st.stage === 3 ? params.showC3 !== false : params.showC4 !== false;
        if (stageLabel) out.push(label(st.left + 2, t.bull ? st.bot : st.top, `${st.invalid ? "XC" : "C"}${st.stage}`, st.invalid ? RED : t.dead ? palette.muted : lc, t.bull, size));
      });
    }
  }
  return out;
}

// ── The sequence table ──
function sequenceTable(v: SequenceView, params: Params, blind: boolean): TableOutput {
  const c = (k: string) => String(params[k]);
  const [hd, hx, rw, ln, tx, wt] = [c("seqHead"), c("seqHeadText"), c("seqRow"), c("seqLane"), c("seqText"), c("seqWait")];
  const [done, watch] = [c("seqDone"), c("seqWatch")];
  const size = { tiny: 9, small: 10, normal: 11 }[String(params.tableSize)] ?? 11;
  const position = (TABLE_PLACES.some((p) => p.value === params.tablePosition) ? params.tablePosition : "bottom-right") as TableOutput["position"];
  const classic = params.sequence === "classic";
  const name = tfLabel(v.dirTf);
  if (!v.tfOk) {
    const why = classic ? "Pick a Fractal above the chart" : `Use a chart below ${name}`;
    return { position, size, background: rw, border: ln, rows: [[{ text: "◆ SEQUENCE", color: hx, background: hd, bold: true }], [{ text: `⚠ ${why}`, color: tx }]] };
  }
  const when = (t: number | null) => (t === null ? "--" : timeframeSeconds(v.dirTf) >= 86_400 ? (blind ? "" : etDate(t)) : clock(t));
  const white = (s: string, background: string): TableCell => ({ text: s, color: "#ffffff", background, bold: true });
  const pad = (background: string): TableCell => ({ text: "", background });
  const rows: TableCell[][] = [];
  const c3 = v.dNum === 3 && v.dBias !== 0 && !v.broke;
  const c2Ok = v.dBias !== 0 && !v.broke && (params.c3Only === false || c3);
  const gradeColor = (g: string) => ({ BOOM: c("gradeBoom"), HIGH: c("gradeHigh"), LOW: c("gradeLow"), INVALID: c("gradeInvalid") })[g] ?? wt;

  rows.push([{ text: "◆ SEQUENCE", color: hx, background: hd, bold: true }, { text: `${classic ? "Classic" : "Boom"} · ${name}`, color: hx, background: hd }, pad(hd)]);
  const biasBg = v.bias === 1 ? c("seqBull") : v.bias === -1 ? c("seqBear") : wt;
  rows.push([{ text: "BIAS", color: wt }, white(v.bias === 1 ? "▲ BULLISH" : v.bias === -1 ? "▼ BEARISH" : "● NO C2 YET", biasBg), pad(biasBg)]);
  const cand = v.lastC2 ? "C2 CLOSED" : c3 ? "C3" : (v.dNum === 4 || v.dNum === 5) && !v.broke ? `C${v.dNum}` : "WAITING C2";
  const candBg = c3 ? c("seqC3") : c("seqOther");
  rows.push([{ text: "LIVE CANDLE", color: wt }, white(cand, candBg), pad(candBg)]);

  const q = v.quality;
  const qp = scorePoints(q, v.hi);
  const qg = scoreGrade(q, v.hi);
  const qd = v.qualityDir;
  const qTx = `${qd === 1 ? "▲ " : qd === -1 ? "▼ " : ""}${v.qualityIsC2 ? "" : "WAITING · "}${qg}${q.flags[0] ? ` ${qp}%` : ""}`;
  const c3Only = params.c3Only !== false;
  const c2T = c3Only || classic ? `   ${when(v.qualityIsC2 ? v.c2Time : v.candleTime)}` : "";
  rows.push([{ text: `C2 QUALITY${c2T}`, color: hx, background: hd, bold: true }, white(qTx, gradeColor(qg)), pad(gradeColor(qg))]);
  if (params.checklist !== false) {
    SCORE_WEIGHTS.forEach((w, k) => {
      const on = scoreRowOn(v.hi, k);
      const ok = on && q.flags[k];
      const kc = ok ? done : wt;
      const poi = q.poi ? `POI (${tfLabel(q.poi.tf)} ${q.poi.dir === 1 ? "BISI" : "SIBI"})` : v.poiErr ? "POI (platform err)" : `POI (${v.poiAll} FVG)`;
      const text = !on ? `·  ${SCORE_LABELS[k]}` : `${ok ? "✓" : "✗"} ${k === 0 ? `${tfLabel(v.c2ExecTf)} ` : ""}${k === 2 ? poi : SCORE_LABELS[k]}`;
      rows.push([{ text, color: kc }, { text: "" }, { text: on ? `+${w}` : "--", color: kc }]);
    });
  }
  if (!classic) {
    rows.push([{ text: `C3 SETUP${c3Only && c3 ? `   ${when(v.candleTime)}` : ""}`, color: hx, background: hd, bold: true }, pad(hd), pad(hd)]);
    if (v.hi) rows.push([{ text: "--", color: wt }, { text: "" }, { text: "" }]);
    else {
      let doneN = 0;
      const entered: string[] = [];
      const armed: string[] = [];
      const status = (prev: boolean, isDone: boolean, okData: boolean): TableCell =>
        !okData ? { text: "platform err", color: wt } : isDone ? { text: "DONE", color: done } : prev ? { text: "WATCHING", color: watch } : { text: "NOT YET", color: wt };
      const icon = (prev: boolean, isDone: boolean, okData: boolean) => (!okData ? "·  " : isDone ? "✓ " : prev ? "◔ " : "·  ");
      for (const lane of v.lanes) {
        const sw = c2Ok && lane.sweep;
        const en = sw && lane.entry;
        doneN += (sw ? 1 : 0) + (en ? 1 : 0);
        if (sw) armed.push(lane.name);
        if (en) entered.push(lane.name);
        const s = tfLabel(lane.sweepTf);
        const e = tfLabel(lane.execTf);
        rows.push([{ text: `▸ LANE ${lane.name}`, color: wt, background: ln }, { text: `${s} ▸ ${e}`, color: wt, background: ln }, pad(ln)]);
        const c1 = !lane.sweepOk ? "--" : c2Ok ? ((sw ? lane.c1T : lane.watchT) === null ? "" : `C1 - ${clock((sw ? lane.c1T : lane.watchT)!)}`) : "";
        rows.push([{ text: `${icon(c2Ok, sw, lane.sweepOk)}${s} sweep` , color: tx }, { text: c1, color: sw ? done : wt }, status(c2Ok, sw, lane.sweepOk)]);
        const eT = !lane.entryOk ? "--" : en && lane.eT !== null ? clock(lane.eT) : "";
        rows.push([{ text: `${icon(sw, en, lane.entryOk)}${e} entry`, color: tx }, { text: eT, color: tx }, status(sw, en, lane.entryOk)]);
      }
      const lanes = (l: string[]) => (l.length > 1 ? "A+B" : l[0] ?? "B");
      const g3 = c3 && v.behindHas;
      const sg = scoreGrade(v.behind, v.hi);
      const gs = g3 ? ` · ${sg}` : "";
      const arrow = v.dBias === 1 ? "▲ " : v.dBias === -1 ? "▼ " : "";
      let exTx = "WAIT C2";
      let exC = wt;
      if (v.pending !== 0) {
        exTx = "◔ C2 CISD PENDING";
        exC = watch;
      } else if (v.dBias !== 0) {
        if (!c2Ok) exTx = "NOT C3";
        else if (entered.length) {
          exTx = `${arrow}ENTRY ${lanes(entered)}${gs}`;
          exC = g3 ? gradeColor(sg) : done;
        } else if (armed.length) {
          exTx = `ARMED ${lanes(armed)}${gs}`;
          exC = watch;
        } else exTx = `WAIT SWEEP${gs}`;
      }
      rows.push([{ text: "EXECUTION", color: wt }, white(exTx, exC), pad(exC)]);
      const barCol = doneN >= 4 ? done : doneN === 3 ? watch : c("seqBear");
      rows.push([{ text: "▰▰▰▰".slice(0, doneN) + "▱▱▱▱".slice(0, 4 - doneN), color: barCol }, { text: "" }, { text: `${doneN} / 4`, color: wt }]);
    }
  }
  // Folds to one line out of the way (this app's, 22 Oct 2026): the model, its bias and where execution stands
  const standing = (!classic && rows.find((row) => row[0].text === "EXECUTION")?.[1]) || rows[2][1];
  const fold = { key: "boom", rows: [[{ text: `${classic ? "Classic" : "Boom°"} · ${name}`, bold: true, color: tx }, rows[1][1], standing]] };
  return { position, rows, size, background: rw, border: ln, fold };
}

/** The dashboard: asset, alignment, the SMT pairs and the date */
function dashboard(params: Params, palette: ChartPalette, o: { ticker: string; chart: Timeframe; htf: Timeframe | null; ltf: Timeframe; classic: boolean; pairs: string[]; manual: boolean; now: number; blind: boolean }): TableOutput {
  const text = resolveColor(params.dashText, palette);
  const background = String(params.dashBg);
  const cell = (s: string): TableCell => ({ text: s, color: text, background });
  const rows: TableCell[][] = [[cell(`Asset : ${o.ticker}`)]];
  rows.push([cell(`Alignment : ${tfLabel(o.classic ? o.ltf : o.chart)} / ${o.htf ? tfLabel(o.htf) : "--"}`)]);
  if (o.pairs.length) rows.push([cell(`SMT : ${o.pairs.join(" / ")}${o.manual ? "" : " (auto)"}`)]);
  const d = new Date((o.now + etOffsetSeconds(o.now)) * 1000);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  rows.push([cell(o.blind ? `Date : ${day}` : `Date : ${day}, ${monthName(d.getUTCMonth())} ${String(d.getUTCDate()).padStart(2, "0")} ${d.getUTCFullYear()}`)]);
  const position = (TABLE_PLACES.some((p) => p.value === params.dashPosition) ? params.dashPosition : "top-right") as TableOutput["position"];
  // Folds to one line as the sequence table does (this app's, 9 Nov 2026: it could not be put away from the chart)
  const fold = { key: "boom-dash", rows: [[cell(`Boom° · ${o.ticker}`)]] };
  return { position, rows, size: 10, align: "center", background, border: text, fold };
}

/** Which SMT families are on (Auto SMT: 15m, 1H, 4H with the Classic ladder, the rest by hand) */
const rankOn = (params: Params) => (rank: number) => (params.autoHtf !== false && params.smtAuto === true && rank <= 8 ? rank === 1 || rank === 3 || rank === 5 : Boolean(params[`smt${rank}`]));

export const boomIndicator: IndicatorDefinition = {
  id: BOOM_ID,
  name: "Boom°",
  description:
    "athenav135's Boom° (MPL-2.0), ported whole: the model (an HTF candle sweeping the one before, C1 to C2, its CISD, the C3 and C4 entry zones, IC-CISD, projections), the HTF panels right of price with their gaps, SMTs and C1-C4 labels, the vertical and H/L lines, the day open and PD/PW/PM levels, its SMT lines on the chart, the dashboard and the sequence table (bias from the last valid C2, the C3 lanes, the C2 score). Its Entry Zone can be the Fractal Model's T-Spots instead.",
  inputs,
  defaults,
  summary: (params) => (params.sequence === "classic" ? `Classic ${params.fractal === "auto" ? "" : String(params.fractal)}`.trim() : "Boom") + (params.zones === "tspot" ? " · T-Spots" : ""),

  relatedSymbols(symbol, params) {
    const needs = params.htfSmt !== false || params.pspTag !== false || SMT_RANKS.some((_, i) => params[`smt${i + 1}`]);
    return needs ? boomPairs(symbol.symbol, params).map((p) => p.symbol) : [];
  },

  // Boom° reads lower-timeframe candles for its lanes, C2 tracker and POI zones (request.security_lower_tf)
  lowerTimeframe: (chart, params) => (params.table === false && params.alerts === false ? null : timeframeSeconds(chart) > 60 && timeframeSeconds(chart) <= 86_400 ? "1m" : null),

  compute(ctx, own) {
    // The workspace's triad panel, or a chart not worked on, takes the panels' place (10 Nov 2026)
    const params = ctx.noPanes ? { ...own, hidePanels: true } : own;
    const { palette, symbol } = ctx;
    if (ctx.bars.length < 10) return {};
    const chart = ctx.timeframe;
    const chartSec = timeframeSeconds(chart);
    const full = ctx.bars;
    const lastFull = full.length - 1;
    const now = ctx.now ?? Math.floor(Date.now() / 1000);
    const tfs = boomTimeframes(params, chart);
    const valid = validHtf(tfs.htf, chart);
    const history = Math.max(0, Math.round(Number(params.history) || 0));
    const calcBars = Math.min(5000, Math.max(100, Math.round(Number(params.calcBars) || 1000)));
    const bullOk = params.bias !== "bearish";
    const bearOk = params.bias !== "bullish";

    // ── The SMT pairs ──
    const choices = boomPairs(symbol.symbol, params);
    const pairs = choices.map((p) => ({ ...p, bars: ctx.related?.[p.symbol] ?? [] }));
    const loaded = pairs.filter((p) => p.bars.length > 0);
    const invert = (bars: readonly Bar[]) => bars.map((b) => ({ ...b, open: -b.open, high: -b.low, low: -b.high, close: -b.close }));

    // ── The panels' timeframes: Boom°'s Classic ladder or HTF1-3 as set, or 15m, 30m, 4H and 1D whatever the chart's
    // timeframe (this app's choice) ──
    const ladder = autoLadder(chartSec);
    const fixed = params.htfSet === "four";
    const panes = (fixed ? FIXED_PANELS : [1, 2, 3]).map((entry, i) => {
      const n = i + 1;
      const tf = typeof entry === "string" ? entry : params.autoHtf !== false ? ladder[n - 1] : String(params[`htf${n}Tf`]);
      const count = fixed ? FIXED_COUNT : Math.max(1, Math.round(Number(params[`htf${n}Count`]) || 6));
      const sec = tfSeconds(tf);
      const ok = (fixed || Boolean(params[`htf${n}Show`])) && count > 0 && sec !== null && chartSec < sec && DRAWABLE(tf);
      return { n, tf, count, ok, sec };
    });
    const modelSec = tfs.htf ? timeframeSeconds(tfs.htf) : null;
    const matchPane = panes.find((p) => p.ok && p.sec === modelSec)?.n ?? 0;
    const maxDisplay = Math.max(4, matchPane ? panes[matchPane - 1].count : 0);

    // ── On the newest bars (recent.ts); drawings moved back at the end ──
    const need = tfs.htf ? Math.ceil(((maxDisplay + history + 2) * timeframeSeconds(tfs.htf)) / chartSec) : 0;
    const start = recentStart(full, Math.max(RECENT_BARS, 2 * need, 5000));
    const bars = start ? full.slice(start) : full;
    const last = bars.length - 1;

    // ── The model ──
    const result: ModelResult | null =
      valid && tfs.htf
        ? runModel(bars, chart, {
            htf: tfs.htf,
            maxDisplay,
            history,
            projWick: params.projType !== "body",
            maxCandle: Math.min(6, Math.max(4, Math.round(Number(params.tspotLast) || 6))),
            tspotHistory: Math.max(0, Math.round(Number(params.tspotHistory) || 0)),
            runtime: Math.min(5000, Math.max(calcBars, need)),
            onClose: params.calcOnClose !== false,
          })
        : null;

    // ── Panels ──
    const width = params.candleSize === "Big" ? 6 : params.candleSize === "Normal" ? 4 : 2;
    const look: PanelLook = {
      width,
      bullBody: String(params.bullBody),
      bearBody: String(params.bearBody),
      bullBorder: resolveColor(params.bullBorder, palette),
      bearBorder: resolveColor(params.bearBorder, palette),
      bullWick: resolveColor(params.bullWick, palette),
      bearWick: resolveColor(params.bearWick, palette),
      dow: { on: params.intervalValue !== false, color: resolveColor(params.dowColor, palette), size: px(params.dowSize), position: (params.dowPos as PanelLook["dow"]["position"]) ?? "Bottom" },
      label: { on: params.htfLabel !== false, color: resolveColor(params.htfLabelColor, palette), size: px(params.htfLabelSize, 14), position: (params.htfLabelPos as PanelLook["label"]["position"]) ?? "Top", timer: params.timer !== false },
      fvg: { on: params.htfFvg !== false, bull: String(params.fvgBull), bear: String(params.fvgBear) },
      smt: {
        on: params.htfSmt !== false,
        bull: resolveColor(params.htfSmtBull, palette),
        bear: resolveColor(params.htfSmtBear, palette),
        alpha: 1,
      },
      psp: params.pspTag !== false,
      sweep: { on: params.showSweeps !== false, live: params.sweepLive !== false, color: resolveColor(params.sweepColor, palette), dash: dashOf(params.sweepStyle), width: widthOf(params.sweepWidth) },
      clabel: { size: px(params.labelSize), color: resolveColor(params.labelColor, palette), c2: params.showC2 !== false, c3: params.showC3 !== false, c4: params.showC4 !== false, dotColor: String(params.dotColor), dot: (params.dotSize as PanelLook["clabel"]["dot"]) ?? "Medium" },
      bullOk,
      bearOk,
      hideSetups: params.hideSetups === true,
      tick: symbol.tickSize,
      now,
    };
    // The pairs' bars over the panels' window only (at most 5,000 bars back), inverse ones upside down
    const windowFrom = bars[Math.max(0, last - 5000)].time;
    const panelPairs = loaded.map((p) => {
      const from = barsFromTime(p.bars, windowFrom);
      return { bars: p.inverse ? invert(from) : from };
    });
    const pairOn = (params.htfSmt !== false || params.pspTag !== false) && params.hidePanels !== true;
    const feat = { smt: params.htfSmt !== false, psp: params.pspTag !== false };
    // The model's candles with their SMT and PSP flags (the C2 label's +PSP reads them, panels or not)
    const modelCandles = result ? modelPanelCandles(result.candles, bars, periodTf(tfs.htf!)) : [];
    if (modelCandles.length && ((pairOn && matchPane > 0) || params.pspTag !== false)) panelFeatures(bars, modelCandles, panelPairs, feat);
    const psp = new Map(modelCandles.map((c) => [c.oIdx, c.psp]));
    const drawings: Drawing[] = [];
    const modelOnPanel = valid && params.hidePanels !== true && matchPane > 0 && modelCandles.length > 0;
    const panelLabels = params.cLabelsOn !== "Chart";
    let x = last + Math.round(Number(params.offset) || 10);
    const gap = Math.round(Number(params.gap) || 6);
    const step = width + 1;
    if (params.hidePanels !== true) {
      for (const p of panes) {
        if (!p.ok) continue;
        if (modelOnPanel && p.n === matchPane) {
          placeCandles(modelCandles, x, width);
          drawings.push(...drawPanelCandles(modelCandles, p.tf, look));
          const mid = x + ((step * (modelCandles.length - 1)) / 2);
          drawings.push(...drawPanelLabel(modelCandles, mid, `✦ ${tfLabel(tfs.htf!)}`, p.tf, look));
          if (params.trace === true && modelCandles.length) {
            const c = modelCandles[0];
            drawings.push({ kind: "line", x1: c.oIdx, y1: c.o, x2: c.left, y2: c.o, color: withAlpha(resolveColor(params.traceColor, palette), 0.5), width: widthOf(params.traceWidth), dash: dashOf(params.traceStyle), part: "pane" });
          }
          x = x + step * (Math.max(modelCandles.length, 1) - 1) + width + gap;
          continue;
        }
        const from = Math.max(0, last - runtimeBars(p.tf, p.count, chartSec, calcBars));
        const arr = collectCandles(bars, p.tf, p.count, from);
        if (!arr.length) continue;
        if (pairOn) panelFeatures(bars, arr, panelPairs, feat);
        placeCandles(arr, x, width);
        drawings.push(...drawPanelCandles(arr, p.tf, look));
        drawings.push(...drawPanelSweeps(arr, look));
        const mid = x + Math.floor((step * (arr.length - 1)) / 2) + Math.floor(width / 2);
        drawings.push(...drawPanelLabel(arr, mid, periodLabel(p.tf), p.tf, look));
        if (panelLabels && params.otherPanelLabels !== false) drawings.push(...drawPanelCLabels(arr, look, [], 0, false, -1));
        x = x + step * (arr.length - 1) + width + gap;
      }
    }

    // ── The model on the chart ──
    if (result) {
      drawings.push(...drawVtHl(result, bars, params, palette));
      if (params.hideSetups !== true) drawings.push(...drawModel(result, bars, params, { symbol, palette, htf: tfs.htf!, modelPanel: modelOnPanel ? modelCandles : null, psp }));
    }

    // ── Boom°'s SMT lines on the chart (GXV's engine), and when each was first seen, for the score ──
    const enabled = rankOn(params);
    const smtTimes = { bull: [] as number[], bear: [] as number[] };
    const smtDrawings: Drawing[] = [];
    if (loaded.length && SMT_RANKS.some((_, i) => enabled(i + 1))) {
      const smtPairs: SmtPair[] = loaded.map((p) => ({ symbol: p.symbol, displayName: p.symbol, inverse: p.inverse, bars: p.bars }));
      const engine = createSmtEngine({ bars: full, chartSeconds: chartSec, pairs: smtPairs, dailyOpen: "session", ownTimeframe: false });
      const isFinal = (index: number) => index <= lastFull - 2 || smtPairs.every((p) => !p.bars.length || p.bars[p.bars.length - 1].time > full[index].time);
      const smtStart = Math.max(0, Math.floor((full.length - 40_000) / 2_000) * 2_000);
      const key = `boom:smt:${symbol.symbol}:${chart}:${smtPairs.map((p) => `${p.symbol}${p.inverse ? "-" : "+"}${p.bars[0]?.time ?? 0}`).join(",")}`;
      const state = runIncremental(key, full, smtStart, { ...engine, isFinal });
      for (const c of state.created) {
        if (!enabled(c.rank) || !rankRuns(SMT_RANKS[c.rank - 1], chartSec, false)) continue;
        (c.dir === 1 ? smtTimes.bull : smtTimes.bear).push(full[c.bar].time);
      }
      // Current day: midnight to midnight on the exchange's clock (Chicago for CME), charts under 4H
      const day = (() => {
        if (params.smtToday !== true || chartSec >= 14_400) return null;
        const t = full[lastFull].time;
        const chicago = etOffsetSeconds(t) - 3600;
        const from = Math.floor((t + chicago) / 86_400) * 86_400 - chicago;
        return { from, to: from + 86_400 };
      })();
      const monthlyMin = { None: 0, "1 Hour": 3600, "4 Hour": 14_400, "1 Day": 86_400 }[String(params.smtMonthly)] ?? 0;
      const projection: SmtProjectionConfig = {
        rankEnabled: enabled,
        directionVisible: (dir) => (dir === 1 ? bullOk : bearOk),
        monthlyMinSeconds: monthlyMin,
        chartSeconds: chartSec,
        nearbyBars: params.smtGate === true ? Math.round(Number(params.smtGateBars) || 400) : null,
        dayWindow: day,
        cleanupMode: String(params.smtCleanup) as SmtProjectionConfig["cleanupMode"],
        aestheticBypass: params.smtAesthetic !== false,
        historyLimit: Math.max(1, Math.round(Number(params.smtCap) || 20)),
      };
      const smtText = resolveColor(params.smtText, palette);
      const tick = symbol.tickSize;
      for (const event of projectSmtEvents(state.events, full, projection)) {
        const rank = SMT_RANKS[event.rank - 1];
        const color = resolveColor(params[`smt${event.rank}Color`], palette);
        smtDrawings.push({ kind: "line", x1: event.pivotABar, y1: event.pivotAPrice, x2: event.pivotBBar, y2: event.pivotBPrice, color: event.bypassed ? withAlpha(color, 0.35) : color, dash: dashOf(params.smtLineStyle) });
        const dynamicHidden = params.smtDynamic === true && event.rank < 12 && chartSec >= rank.gateSeconds;
        if (params.smtLabels === false || dynamicHidden || (event.bypassed && params.smtBypassLabels !== true)) continue;
        const bull = event.dir === 1;
        const pair = smtPairs[event.pairSlot - 1]?.displayName ?? "";
        smtDrawings.push({
          kind: "label",
          x: Math.floor((event.pivotABar + event.pivotBBar) / 2),
          y: bull ? Math.min(event.pivotAPrice, event.pivotBPrice) - tick : Math.max(event.pivotAPrice, event.pivotBPrice) + tick,
          text: `${rank.name}\n${pair}`.trim(),
          color: event.bypassed ? withAlpha(smtText, 0.5) : smtText,
          align: "center",
          baseline: bull ? "top" : "bottom",
          size: px(params.smtLabelSize),
          bold: false,
        });
      }
    }

    // ── The Liquidity Suite ──
    const lvl = (k: "pd" | "pw" | "pm") => ({
      on: params[k] !== false,
      color: resolveColor(params[`${k}Color`], palette),
      dash: dashOf(params[`${k}Style`]),
      width: widthOf(params[`${k}Width`]),
      eq: { on: params[`${k}Eq`] === true, color: resolveColor(params[`${k}EqColor`], palette), dash: dashOf(params[`${k}EqStyle`]) },
    });
    drawings.push(
      ...liquidityDrawings(bars, {
        dayOpen: { on: params.tdo !== false, mode: params.tdoMode === "6 PM" ? "6 PM" : "Midnight", color: resolveColor(params.tdoColor, palette), dash: dashOf(params.tdoStyle), width: widthOf(params.tdoWidth), label: params.tdoLabel !== false, below: timeframeSeconds(String(params.tdoHideAbove || "1h") as Timeframe) },
        pd: lvl("pd"),
        pw: lvl("pw"),
        pm: lvl("pm"),
        chartSec,
      }),
    );

    // ── The sequence engine: the table, the model panel's C-labels and the alerts ──
    const tables: TableOutput[] = [];
    const events: IndicatorEvent[] = [];
    let view: SequenceView | null = null;
    if (tfs.htf && (params.table !== false || params.alerts !== false)) {
      // The 1-minute bars run live past a replay's moment: read only to it
      const fine = ctx.lower?.timeframe === "1m" && ctx.lower.bars.length ? ctx.lower.bars : null;
      const options: SequenceOptions = {
        classic: tfs.classic,
        dirTf: tfs.htf,
        c2ExecTf: tfs.ltf,
        graceInC3: params.graceInC3 === true,
        c3Only: params.c3Only !== false,
        fine,
        fineTo: ctx.now !== undefined ? ctx.now + 60 : undefined,
        smtTimes,
        biasOk: (d) => (d === 1 ? bullOk : bearOk),
        ticker: symbol.symbol,
        alerts: { c2: params.alertC2 !== false, c1: params.alertC1 !== false, entry: params.alertEntry !== false },
      };
      const engine = createSequenceEngine(bars, chart, options);
      const key = [
        "boom:seq",
        symbol.symbol,
        chart,
        tfs.htf,
        tfs.ltf,
        tfs.classic,
        options.graceInC3,
        options.c3Only,
        String(params.bias),
        Object.values(options.alerts).join(""),
        fine?.[0]?.time ?? "none",
        SMT_RANKS.map((_, i) => (enabled(i + 1) ? 1 : 0)).join(""),
        loaded.map((p) => p.symbol).join(","),
      ].join(":");
      view = engine.view(runIncremental(key, bars, 0, { ...engine, isFinal: (index) => index <= last - 2 }));
      if (params.table !== false) tables.push(sequenceTable(view, params, Boolean(ctx.blind)));
      if (params.alerts !== false) for (const a of view.alerts) events.push({ id: `boom:${symbol.symbol}:${a.id}`, kind: "alert", dir: a.dir, text: a.text, at: a.at });
    }
    // The model panel's C1-C4: the latest standing sweep (Live), or the C2 the table confirmed while it stands (Confirmed)
    if (view && modelOnPanel && panelLabels && params.hideSetups !== true) {
      const ms = timeframeSeconds(tfs.htf!);
      const biasOk = view.bias === 1 ? bullOk : view.bias === -1 ? bearOk : false;
      let ci = -1;
      if (view.c2Time !== null && view.bias !== 0 && !view.c2Dead && biasOk) ci = modelCandles.findIndex((c) => c.time >= view!.c2Time! && c.time < view!.c2Time! + ms);
      const live = params.panelLabels !== "Confirmed" || view.c2Dead;
      if (live || ci >= 0) drawings.push(...drawPanelCLabels(modelCandles, look, view.c2History, ms, view.bias === 1, live ? -1 : ci));
    } else if (!view && modelOnPanel && panelLabels && params.hideSetups !== true) drawings.push(...drawPanelCLabels(modelCandles, look, [], 0, false, -1));

    if (params.dash !== false)
      tables.unshift(
        dashboard(params, palette, {
          ticker: symbol.symbol,
          chart,
          htf: tfs.htf,
          ltf: tfs.ltf,
          classic: tfs.classic,
          pairs: choices.map((p) => p.symbol),
          manual: params.correlationMode === "Manual",
          now,
          blind: Boolean(ctx.blind),
        }),
      );

    const rightPadding = Math.max(3, x - last);
    const output: IndicatorOutput = { drawings: [...shiftDrawings(drawings, start), ...smtDrawings], tables, events, rightPadding };

    return output;
  },
};
