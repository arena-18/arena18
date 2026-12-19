// "7h°" (Athenav135; the trader's .pine, 10 Dec 2026, asked for as an exact copy). The 7-hour session idea is AMTrades';
// the script credits him. Ported block by block in the Pine's order: the 7h session candles of the trading day as a strip
// right of the last bar (18:00, 01:00, 08:00 and the 15:00 stub, New York time) with Daily candles after them, SMT
// against the correlated markets on the strip and the chart (7h, 15m, 30m, 1H, 4H, Daily), every CISD on the chart's
// timeframe (session swings tagged), the 18 / 01 / 08 session highs and lows, PDH / PDL / PD EQ, higher-timeframe FVGs
// (5m to 1W, fresh ✦, first-tap alerts), ADR and the info table.
//
// Where this app gives what TradingView cannot, said where it is: the pairs are this app's markets (gold and silver have
// none, as their Pine pairs are SIL and OANDA's XAUEUR / XAGEUR; CFD pairs do not apply); Pine label and table sizes are
// read as pixels (Tiny 9, Small 11, Normal 13, Large 17, Huge 24); the default black borders, wicks, FVG midlines and
// labels follow the chart's text colour (Auto) so they read on a dark chart; the 1W FVGs appear as their third candle
// closes, as the script says, where TradingView's history shows them a week later; the info table goes in a top or
// bottom corner (no middle row here); alerts are worked out, and this edition does not call them out yet.

import { formatPrice } from "../market/symbols";
import { barOpenUtc, etMinuteOfDay, etOffsetSeconds, tradeDay } from "../market/time";
import { isDateBar, timeframeSeconds, TIMEFRAMES, type Bar, type Timeframe } from "../market/types";
import {
  AUTO_COLOR,
  type ChartPalette,
  type Drawing,
  type IndicatorDefinition,
  type IndicatorEvent,
  type InputSpec,
  type LabelDrawing,
  type Params,
  type TableCell,
  type TableOutput,
} from "./types";

export const SEVEN_H_ID = "sevenH";

const MAX_SESS = 36; // 7 days x 4 + headroom for a partial day
const D_GAP = 4; // bars between the 7h strip and the Daily candle
const C_WIDTH = 2; // 7h / Daily candle body width in bars
const DAY = 86_400;
const HOUR = 3600;

// ── inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const STYLES = ["Solid", "Dashed", "Dotted"].map((v) => ({ value: v, label: v }));
const SIZES4 = ["Tiny", "Small", "Normal", "Large"].map((v) => ({ value: v, label: v }));
const SIZES5 = [...SIZES4, { value: "Huge", label: "Huge" }];
const TOP_BOTTOM = ["Top", "Bottom"].map((v) => ({ value: v, label: v }));
const TFS = TIMEFRAMES.map((tf) => ({ value: tf, label: tf }));
const MARKETS = ["ES", "MES", "NQ", "MNQ", "YM", "MYM", "RTY", "M2K", "CL", "MCL", "RB", "HO", "GC", "MGC", "SI"].map((v) => ({ value: v, label: v }));

const G_C = "Candles";
const G_S = "Candle style";
const G_L = "Labels";
const G_SHL = "Session high / low";
const G_CISD = "CISD";
const G_SMT = "SMT";
const G_FVG = "HTF FVG";
const G_ADR = "ADR";
const G_TBL = "Info table";

/** Pine's color.new(c, transparency) as #rrggbbaa */
const pc = (hex: string, transparency: number) => hex + Math.round(((100 - transparency) / 100) * 255).toString(16).padStart(2, "0");

const FVG_ROWS: { tf: Timeframe; bu: string; be: string; max: number }[] = [
  { tf: "5m", bu: pc("#00897b", 85), be: pc("#d81b60", 85), max: 20 },
  { tf: "15m", bu: pc("#43a047", 85), be: pc("#e53935", 85), max: 20 },
  { tf: "1h", bu: pc("#1e88e5", 85), be: pc("#fb8c00", 85), max: 20 },
  { tf: "4h", bu: pc("#5e35b1", 85), be: pc("#f4511e", 85), max: 10 },
  { tf: "1D", bu: pc("#3949ab", 85), be: pc("#c62828", 85), max: 10 },
  { tf: "1W", bu: pc("#6d4c41", 85), be: pc("#546e7a", 85), max: 2 },
];

const inputs: InputSpec[] = [
  { key: "days_back", label: "Days back", type: "number", min: 1, max: 7, step: 1, group: G_C, hint: "Trading days of 7h candles to show (a day starts 18:00 NY)." },
  { key: "hide_15", label: "Hide 15:00 candle", type: "boolean", group: G_C, hint: "Hide the short 15:00–18:00 candle." },
  { key: "show_d", label: "Daily candles", type: "boolean", group: G_C },
  { key: "d_count", label: "Daily candles shown", type: "number", min: 1, max: 7, step: 1, group: G_C, hint: "Daily candles (NY trading day) after the 7h candles." },

  { key: "bull_body", label: "Body up", type: "color", group: G_S },
  { key: "bear_body", label: "Body down", type: "color", group: G_S },
  { key: "bull_border", label: "Border up", type: "color", allowAuto: true, group: G_S },
  { key: "bear_border", label: "Border down", type: "color", allowAuto: true, group: G_S },
  { key: "bull_wick", label: "Wick up", type: "color", allowAuto: true, group: G_S },
  { key: "bear_wick", label: "Wick down", type: "color", allowAuto: true, group: G_S },
  { key: "c_gap", label: "Gap", type: "number", min: 0, max: 20, step: 1, group: G_S, hint: "Empty bars between the candles." },
  { key: "offset_bars", label: "Offset from last bar", type: "number", min: 1, max: 300, step: 1, group: G_S, hint: "Bars between the last price bar and the 7h candles." },
  { key: "vl_show", label: "Vertical lines", type: "boolean", group: G_S, hint: "Line at each session start (1H charts and below)." },
  { key: "vl_color", label: "Vertical line colour", type: "color", group: G_S },
  { key: "vl_style", label: "Vertical line style", type: "select", options: STYLES, group: G_S },
  { key: "vl_width", label: "Vertical line width", type: "number", min: 1, max: 4, step: 1, group: G_S },

  { key: "lbl_show", label: "Time", type: "boolean", group: G_L },
  { key: "lbl_color", label: "Time colour", type: "color", group: G_L },
  { key: "lbl_size", label: "Time size", type: "select", options: SIZES4, group: G_L },
  { key: "lbl_pos", label: "Time place", type: "select", options: TOP_BOTTOM, group: G_L, hint: "Session time labels, above or below the candles." },
  { key: "wd_show", label: "Weekday", type: "boolean", group: G_L },
  { key: "wd_size", label: "Weekday size", type: "select", options: SIZES4, group: G_L },
  { key: "wd_pos", label: "Weekday place", type: "select", options: TOP_BOTTOM, group: G_L, hint: "Weekday on each 18:00 candle." },
  { key: "ttl_show", label: "HTF label", type: "boolean", group: G_L },
  { key: "ttl_color", label: "HTF label colour", type: "color", group: G_L },
  { key: "ttl_size", label: "HTF label size", type: "select", options: SIZES5, group: G_L },
  { key: "ttl_pos", label: "HTF label place", type: "select", options: [...TOP_BOTTOM, { value: "Both", label: "Both" }], group: G_L, hint: "7h / D title over the candle blocks." },
  { key: "tmr_show", label: "Remaining time", type: "boolean", group: G_L },
  { key: "tmr_color", label: "Remaining time colour", type: "color", group: G_L },
  { key: "tmr_size", label: "Remaining time size", type: "select", options: SIZES5, group: G_L, hint: "Countdown to the current candle's close." },
  { key: "pd_show", label: "PDH / PDL", type: "boolean", group: G_L },
  { key: "pd_color", label: "PDH / PDL colour", type: "color", group: G_L },
  { key: "pd_style", label: "PDH / PDL style", type: "select", options: STYLES, group: G_L },
  { key: "pd_width", label: "PDH / PDL width", type: "number", min: 1, max: 4, step: 1, group: G_L, hint: "Previous trading day's high and low." },
  { key: "pdeq_show", label: "PD EQ", type: "boolean", group: G_L },
  { key: "pdeq_color", label: "PD EQ colour", type: "color", group: G_L },
  { key: "pdeq_style", label: "PD EQ style", type: "select", options: STYLES, group: G_L, hint: "Midpoint of the previous day's range." },
  { key: "pnleq_show", label: "Panel EQ", type: "boolean", group: G_L },
  { key: "pnleq_color", label: "Panel EQ colour", type: "color", group: G_L },
  { key: "pnleq_style", label: "Panel EQ style", type: "select", options: STYLES, group: G_L, hint: "Midpoint of each previous Daily candle (2+ Daily candles)." },

  { key: "shl_show", label: "Session H / L", type: "boolean", group: G_SHL },
  { key: "shl_days", label: "Days", type: "number", min: 1, max: 5, step: 1, group: G_SHL, hint: "High / low lines of the 18, 01 and 08 candles for the last N days." },
  { key: "shl_a_on", label: "Asia 18", type: "boolean", group: G_SHL },
  { key: "shl_a_col", label: "Asia colour", type: "color", group: G_SHL },
  { key: "shl_l_on", label: "London 01", type: "boolean", group: G_SHL },
  { key: "shl_l_col", label: "London colour", type: "color", group: G_SHL },
  { key: "shl_n_on", label: "NY 08", type: "boolean", group: G_SHL },
  { key: "shl_n_col", label: "NY colour", type: "color", group: G_SHL },
  { key: "shl_style", label: "Line", type: "select", options: STYLES, group: G_SHL },
  { key: "shl_width", label: "Width", type: "number", min: 1, max: 4, step: 1, group: G_SHL },
  { key: "shl_lbl", label: "Labels", type: "boolean", group: G_SHL },
  { key: "shl_lsize", label: "Label size", type: "select", options: SIZES4, group: G_SHL },

  { key: "cisd_show", label: "CISD", type: "boolean", group: G_CISD, hint: "Every CISD on the chart timeframe (1H and below), on closed candles." },
  { key: "cisd_bull", label: "Bullish", type: "color", group: G_CISD },
  { key: "cisd_bear", label: "Bearish", type: "color", group: G_CISD },
  { key: "cisd_style", label: "Style", type: "select", options: STYLES, group: G_CISD },
  { key: "cisd_width", label: "Width", type: "number", min: 1, max: 4, step: 1, group: G_CISD },
  { key: "cisd_tag", label: "Session tag", type: "boolean", group: G_CISD, hint: "Thicker line and tag when the swing is a session high / low." },
  { key: "cisd_side", label: "Show", type: "select", options: ["Both", "Bullish", "Bearish"].map((v) => ({ value: v, label: v })), group: G_CISD },
  { key: "cisd_dot", label: "Swing dot", type: "boolean", group: G_CISD },
  { key: "cisd_dot_shape", label: "Dot", type: "select", options: ["●", "○", "◆", "■", "▲"].map((v) => ({ value: v, label: v })), group: G_CISD },
  { key: "cisd_dot_size", label: "Dot size", type: "select", options: SIZES4, group: G_CISD },
  { key: "cisd_dot_taken", label: "Taken", type: "color", group: G_CISD, hint: "Dot on each CISD swing; turns this colour once the swing is taken." },

  { key: "show_smt", label: "SMT", type: "boolean", group: G_SMT, hint: "SMT against correlated pairs. Can appear and disappear on the forming candle." },
  { key: "smtTfMode", label: "Timeframes", type: "select", options: ["All", "Selected"].map((v) => ({ value: v, label: v })), group: G_SMT },
  { key: "smt15", label: "15m", type: "boolean", group: G_SMT },
  { key: "smt30", label: "30m", type: "boolean", group: G_SMT },
  { key: "smt60", label: "1H", type: "boolean", group: G_SMT },
  { key: "smt240", label: "4H", type: "boolean", group: G_SMT },
  { key: "smt7", label: "7h", type: "boolean", group: G_SMT },
  { key: "smtD", label: "Daily", type: "boolean", group: G_SMT, hint: "With Selected. 15m–4H need a chart at or below that timeframe." },
  { key: "smtOnStrip", label: "On panel", type: "boolean", group: G_SMT },
  { key: "smtOnChart", label: "On chart", type: "boolean", group: G_SMT },
  { key: "smtLineColor", label: "SMT line", type: "color", group: G_SMT },
  { key: "smtLabelColor", label: "SMT label", type: "color", group: G_SMT },
  { key: "smtStyle", label: "SMT style", type: "select", options: STYLES, group: G_SMT },
  { key: "smtWidth", label: "SMT width", type: "number", min: 1, max: 4, step: 1, group: G_SMT },
  { key: "smtLabels", label: "SMT labels", type: "boolean", group: G_SMT },
  { key: "smtLblWhere", label: "Labels on", type: "select", options: ["Chart", "Panel", "Both"].map((v) => ({ value: v, label: v })), group: G_SMT },
  { key: "smtLblSize", label: "Label size", type: "select", options: SIZES4, group: G_SMT },
  { key: "pairMode", label: "Pairs", type: "select", options: ["Automatic", "Custom"].map((v) => ({ value: v, label: v })), group: G_SMT, hint: "Automatic: pairs picked from the chart's market. Custom: the two below." },
  { key: "useSecondPair", label: "Second pair", type: "boolean", group: G_SMT },
  { key: "pair1", label: "Pair 1", type: "select", options: MARKETS, group: G_SMT },
  { key: "pair1Inv", label: "Pair 1 inverse", type: "boolean", group: G_SMT },
  { key: "pair2", label: "Pair 2", type: "select", options: MARKETS, group: G_SMT },
  { key: "pair2Inv", label: "Pair 2 inverse", type: "boolean", group: G_SMT },

  { key: "fvg_on", label: "FVG", type: "boolean", group: G_FVG },
  { key: "fvg_same", label: "Same colour", type: "boolean", group: G_FVG },
  { key: "fvg_same_bu", label: "Same colour bullish", type: "color", group: G_FVG },
  { key: "fvg_same_be", label: "Same colour bearish", type: "color", group: G_FVG },
  { key: "fvg_days", label: "Look-back (days)", type: "number", min: 1, max: 365, step: 1, group: G_FVG, hint: "How far back FVGs are searched (rows up to 1D)." },
  ...FVG_ROWS.flatMap((r, i): InputSpec[] => {
    const n = i + 1;
    return [
      { key: `f${n}_on`, label: `Row ${n}`, type: "boolean", group: G_FVG },
      { key: `f${n}_tf`, label: `Row ${n} timeframe`, type: "select", options: TFS, group: G_FVG },
      { key: `f${n}_bu`, label: `Row ${n} bullish`, type: "color", group: G_FVG },
      { key: `f${n}_be`, label: `Row ${n} bearish`, type: "color", group: G_FVG },
      { key: `f${n}_max`, label: `Row ${n} max shown`, type: "number", min: 0, max: 30, step: 1, group: G_FVG },
      { key: `f${n}_al`, label: `Row ${n} 🔔 alert on first tap`, type: "boolean", group: G_FVG },
    ];
  }),
  { key: "fvg_hide_ltf", label: "Hide lower timeframes", type: "boolean", group: G_FVG, hint: "Only timeframes above the chart's." },
  { key: "fvg_border", label: "Show border", type: "boolean", group: G_FVG, hint: "Border on tapped / filled FVGs. Untouched FVGs always get a dark border and ✦." },
  { key: "fvg_only_fr", label: "Show fresh only", type: "boolean", group: G_FVG },
  { key: "fvg_mit_show", label: "Show mitigated", type: "boolean", group: G_FVG },
  { key: "fvg_mit_bu", label: "Mitigated bullish", type: "color", group: G_FVG },
  { key: "fvg_mit_be", label: "Mitigated bearish", type: "color", group: G_FVG },
  {
    key: "fvg_mit_type",
    label: "Mitigated when",
    type: "select",
    options: ["None", "Wick filled", "Body filled", "Wick filled half", "Body filled half"].map((v) => ({ value: v, label: v })),
    group: G_FVG,
    hint: "Keep filled FVGs (grey) or remove them, and when an FVG counts as filled.",
  },
  { key: "fvg_ce_show", label: "Show C.E.", type: "boolean", group: G_FVG },
  { key: "fvg_ce_color", label: "C.E. colour", type: "color", allowAuto: true, group: G_FVG },
  { key: "fvg_ce_style", label: "C.E. style", type: "select", options: STYLES, group: G_FVG, hint: "FVG midpoint line." },
  { key: "fvg_lbl_show", label: "Show label", type: "boolean", group: G_FVG },
  { key: "fvg_lbl_col", label: "Label colour", type: "color", allowAuto: true, group: G_FVG },
  { key: "fvg_lbl_bg", label: "Label background", type: "color", group: G_FVG },
  { key: "fvg_lbl_size", label: "Label size", type: "select", options: SIZES5, group: G_FVG, hint: "Timeframe label after each box (✦ = untouched)." },
  { key: "fvg_dist", label: "Distance from current candle", type: "number", min: 0, max: 300, step: 1, group: G_FVG, hint: "Bars between the last price bar and the box ends." },

  { key: "adrLen", label: "Length", type: "number", min: 1, max: 100, step: 1, group: G_ADR, hint: "Average daily range of this many completed days; % = today's range of ADR." },
  { key: "adrLinesShow", label: "ADR+ / ADR- lines", type: "boolean", group: G_ADR, hint: "Today's low + ADR and high − ADR." },
  { key: "adrLineColor", label: "ADR line colour", type: "color", group: G_ADR },
  { key: "adrLineStyle", label: "ADR line style", type: "select", options: STYLES, group: G_ADR },

  { key: "tbl_show", label: "Info table", type: "boolean", group: G_TBL },
  { key: "tbl_size", label: "Size", type: "select", options: SIZES4, group: G_TBL },
  { key: "tbl_border", label: "Border", type: "boolean", group: G_TBL },
  { key: "tbl_pos_v", label: "Location", type: "select", options: TOP_BOTTOM, group: G_TBL },
  { key: "tbl_pos_h", label: "Side", type: "select", options: ["Left", "Center", "Right"].map((v) => ({ value: v, label: v })), group: G_TBL },
  { key: "tbl_asset", label: "Asset", type: "boolean", group: G_TBL },
  { key: "tbl_ttc", label: "Time to close", type: "boolean", group: G_TBL },
  { key: "tbl_sess", label: "Session", type: "boolean", group: G_TBL },
  { key: "tbl_adr", label: "ADR", type: "boolean", group: G_TBL },
  { key: "tbl_smt", label: "SMT", type: "boolean", group: G_TBL },
  { key: "tbl_date", label: "Date", type: "boolean", group: G_TBL },
  { key: "tbl_bg", label: "Value background", type: "color", group: G_TBL },
  { key: "tbl_head_bg", label: "Name background", type: "color", group: G_TBL },
  { key: "tbl_txt", label: "Text", type: "color", group: G_TBL },
];

const defaults: Params = {
  days_back: 1,
  hide_15: true,
  show_d: true,
  d_count: 1,
  bull_body: "#f7f7f7",
  bear_body: "#222222",
  bull_border: AUTO_COLOR,
  bear_border: AUTO_COLOR,
  bull_wick: AUTO_COLOR,
  bear_wick: AUTO_COLOR,
  c_gap: 1,
  offset_bars: 10,
  vl_show: true,
  vl_color: pc("#434651", 80),
  vl_style: "Solid",
  vl_width: 1,
  lbl_show: true,
  lbl_color: "#434651",
  lbl_size: "Tiny",
  lbl_pos: "Bottom",
  wd_show: true,
  wd_size: "Tiny",
  wd_pos: "Bottom",
  ttl_show: true,
  ttl_color: "#434651",
  ttl_size: "Normal",
  ttl_pos: "Top",
  tmr_show: true,
  tmr_color: "#434651",
  tmr_size: "Small",
  pd_show: true,
  pd_color: "#434651",
  pd_style: "Solid",
  pd_width: 1,
  pdeq_show: true,
  pdeq_color: "#434651",
  pdeq_style: "Dotted",
  pnleq_show: true,
  pnleq_color: "#434651",
  pnleq_style: "Dotted",
  shl_show: true,
  shl_days: 1,
  shl_a_on: true,
  shl_a_col: "#434651",
  shl_l_on: true,
  shl_l_col: "#434651",
  shl_n_on: true,
  shl_n_col: "#434651",
  shl_style: "Dashed",
  shl_width: 1,
  shl_lbl: true,
  shl_lsize: "Small",
  cisd_show: true,
  cisd_bull: "#0c3299",
  cisd_bear: "#b22833",
  cisd_style: "Solid",
  cisd_width: 2,
  cisd_tag: true,
  cisd_side: "Both",
  cisd_dot: true,
  cisd_dot_shape: "●",
  cisd_dot_size: "Tiny",
  cisd_dot_taken: "#787b86",
  show_smt: true,
  smtTfMode: "All",
  smt15: true,
  smt30: true,
  smt60: true,
  smt240: true,
  smt7: true,
  smtD: true,
  smtOnStrip: true,
  smtOnChart: true,
  smtLineColor: "#801922",
  smtLabelColor: "#434651",
  smtStyle: "Solid",
  smtWidth: 1,
  smtLabels: true,
  smtLblWhere: "Both",
  smtLblSize: "Small",
  pairMode: "Automatic",
  useSecondPair: true,
  pair1: "ES",
  pair1Inv: false,
  pair2: "YM",
  pair2Inv: false,
  fvg_on: true,
  fvg_same: false,
  fvg_same_bu: pc("#4caf50", 90),
  fvg_same_be: pc("#2196f3", 90),
  fvg_days: 30,
  ...Object.fromEntries(
    FVG_ROWS.flatMap((r, i) => [
      [`f${i + 1}_on`, true],
      [`f${i + 1}_tf`, r.tf],
      [`f${i + 1}_bu`, r.bu],
      [`f${i + 1}_be`, r.be],
      [`f${i + 1}_max`, r.max],
      [`f${i + 1}_al`, false],
    ]),
  ),
  fvg_hide_ltf: true,
  fvg_border: true,
  fvg_only_fr: false,
  fvg_mit_show: false,
  fvg_mit_bu: pc("#787b86", 95),
  fvg_mit_be: pc("#787b86", 95),
  fvg_mit_type: "None",
  fvg_ce_show: true,
  fvg_ce_color: AUTO_COLOR,
  fvg_ce_style: "Dotted",
  fvg_lbl_show: true,
  fvg_lbl_col: AUTO_COLOR,
  fvg_lbl_bg: pc("#ffffff", 100),
  fvg_lbl_size: "Small",
  fvg_dist: 4,
  adrLen: 10,
  adrLinesShow: false,
  adrLineColor: "#b2b5be",
  adrLineStyle: "Dashed",
  tbl_show: true,
  tbl_size: "Small",
  tbl_border: true,
  tbl_pos_v: "Bottom",
  tbl_pos_h: "Right",
  tbl_asset: true,
  tbl_ttc: true,
  tbl_sess: true,
  tbl_adr: true,
  tbl_smt: true,
  tbl_date: true,
  tbl_bg: "#ffffff",
  tbl_head_bg: "#f0f3fa",
  tbl_txt: "#434651",
};

// ── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const on = (v: unknown) => v === true;
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);

/** Pine label and table sizes, as pixels */
const SIZE_PX: Record<string, number> = { Tiny: 9, Small: 11, Normal: 13, Large: 17, Huge: 24 };
const sizeOf = (s: string) => SIZE_PX[s] ?? 11;
const dashOf = (s: string, width = 1): number[] | undefined =>
  s === "Dashed" ? [4 * width + 2, 3 * width + 1] : s === "Dotted" ? [Math.max(1, width), 2 * width + 1] : undefined;

/** A colour setting: Auto follows the chart's text colour, at `alpha` (Pine's black at its transparency) */
function colorOf(v: unknown, palette: ChartPalette, alpha = 1): string {
  if (v === AUTO_COLOR || v === undefined) return alpha >= 1 ? palette.text : withAlphaAny(palette.text, alpha);
  return String(v);
}

/** Any #rgb / #rrggbb / rgb() colour at this alpha */
function withAlphaAny(color: string, alpha: number): string {
  const rgb = rgbOf(color);
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})` : color;
}

function rgbOf(color: string): [number, number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const n = parseInt(h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
  }
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(color);
  return fn ? [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])] : null;
}

/** New York hour and minute */
function nyClock(t: number): { h: number; m: number } {
  const m = etMinuteOfDay(t);
  return { h: Math.floor(m / 60), m: m % 60 };
}

/** 0 = 18:00 (Asia), 1 = 01:00 (London), 2 = 08:00 (NY), 3 = the 15:00 stub */
export function sessionOf(t: number): number {
  const { h } = nyClock(t);
  return h >= 18 || h < 1 ? 0 : h < 8 ? 1 : h < 15 ? 2 : 3;
}

/** Trading date of a time (the NY date 6h later), as days since the epoch */
const dayKey = (t: number) => tradeDay(t);
const sessKey = (t: number) => dayKey(t) * 4 + sessionOf(t);
/** Minutes since 18:00 New York */
const minutesFrom18 = (t: number) => {
  const { h, m } = nyClock(t);
  return ((h - 18 + 24) % 24) * 60 + m;
};

const SESSION_TEXT = ["18:00", "01:00", "08:00", "15:00"];
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Th", "Fri", "Sat"];
/** Weekday of the trading day a time belongs to ("Th", as the script writes Thursday) */
const weekdayText = (t: number) => WEEKDAY[(((dayKey(t) + 4) % 7) + 7) % 7];

/** One store of candles, oldest first: the 7h sessions, or one SMT timeframe. Used for this market and every pair */
class Sess {
  k: number[] = [];
  t: number[] = [];
  e: number[] = [];
  /** The chart bar (index) holding the high and the low */
  ht: number[] = [];
  lt: number[] = [];
  o: number[] = [];
  h: number[] = [];
  l: number[] = [];
  c: number[] = [];
  constructor(readonly mx: number) {}

  /** Books one source bar into candle `key` (idempotent for a repeated bar) */
  book(key: number, t: number, tc: number, o: number, h: number, l: number, c: number, barI: number): void {
    const sz = this.k.length;
    if (sz === 0 || key !== this.k[sz - 1]) {
      this.k.push(key);
      this.t.push(t);
      this.e.push(tc);
      this.ht.push(barI);
      this.lt.push(barI);
      this.o.push(o);
      this.h.push(h);
      this.l.push(l);
      this.c.push(c);
      if (this.k.length > this.mx) for (const a of [this.k, this.t, this.e, this.ht, this.lt, this.o, this.h, this.l, this.c]) a.shift();
      return;
    }
    const j = sz - 1;
    if (h > this.h[j]) {
      this.h[j] = h;
      this.ht[j] = barI;
    }
    if (l < this.l[j]) {
      this.l[j] = l;
      this.lt[j] = barI;
    }
    this.c[j] = c;
    this.e[j] = tc;
  }

  size(): number {
    return this.k.length;
  }

  find(key: number): number {
    let lo = 0;
    let hi = this.k.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.k[mid] === key) return mid;
      if (this.k[mid] < key) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }
}

/** Extra SMT timeframes (index 0-4): 15m, 30m, 1H, 4H, Daily; counted from 18:00 NY, Daily the NY trading day */
const X_MIN = [15, 30, 60, 240, 1440];
const X_NAME = ["15m", "30m", "1H", "4H", "D"];
const xKey = (i: number, dk: number, m18: number) => (i === 4 ? dk : dk * 1000 + Math.floor(m18 / X_MIN[i]));

/** The automatic pairs, as the script names them for futures (its micros with micros, minis with minis) */
const FUT_PAIRS: [string, [string, string]][] = [
  ["MES", ["MNQ", "MYM"]],
  ["MNQ", ["MES", "MYM"]],
  ["MYM", ["MES", "MNQ"]],
  ["M2K", ["MES", "MNQ"]],
  // micro gold pairs with micro silver (SIL) and gold in euro on TradingView: neither is a market here
  ["MGC", ["", ""]],
  ["ES", ["NQ", "YM"]],
  ["NQ", ["ES", "YM"]],
  ["YM", ["ES", "NQ"]],
  ["RTY", ["ES", "NQ"]],
  // a metal pairs with the same metal in euro and pound on TradingView: not here
  ["GC", ["", ""]],
  ["SI", ["", ""]],
  ["CL", ["RB", "HO"]],
  ["MCL", ["RB", "HO"]],
  ["HO", ["CL", "RB"]],
  ["RB", ["CL", "HO"]],
];

/** The script's pairs: [pair 1, pair 2, inverse 1, inverse 2], "" for none */
export function sevenHPairs(symbol: string, params: Params): { p1: string; p2: string; inv1: boolean; inv2: boolean } {
  const second = params.useSecondPair !== false;
  if (params.pairMode === "Custom") {
    const p1 = str(params.pair1, "");
    const p2 = second ? str(params.pair2, "") : "";
    return { p1: p1 === symbol ? "" : p1, p2: p2 === symbol ? "" : p2, inv1: on(params.pair1Inv), inv2: on(params.pair2Inv) };
  }
  const found = FUT_PAIRS.find(([root]) => symbol.startsWith(root));
  const [p1, p2] = found ? found[1] : ["", ""];
  return { p1, p2: second ? p2 : "", inv1: false, inv2: false };
}

/** Short name for SMT labels: micros shown as the full-size root (MES as ES, M2K as RTY, MGC as GC, MCL as CL) */
const SHORT: Record<string, string> = { MES: "ES", MNQ: "NQ", MYM: "YM", M2K: "RTY", MGC: "GC", MCL: "CL" };
const shortSym = (s: string) => SHORT[s] ?? s;

/** Seconds as "H:MM:SS"-style: hours:mm:ss, mm:ss, or ss when that is all that is left */
function fmtLeft(seconds: number): string {
  const sec = Math.floor(Math.max(0, seconds));
  const hh = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  let r = String(ss).padStart(2, "0");
  if (mm > 0 || hh > 0) r = `${String(mm).padStart(2, "0")}:${r}`;
  if (hh > 0) r = `${hh}:${r}`;
  return r;
}

function formatHms(seconds: number): string {
  const sec = Math.floor(Math.max(0, seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(sec / 3600))}:${two(Math.floor((sec % 3600) / 60))}:${two(sec % 60)}`;
}

/** End of the 7h session that started at t0: its boundary hour + 7h, or + 3h for the 15:00 stub */
function sessEnd(idx: number, t0: number): number {
  const bh = [18, 1, 8, 15][idx];
  const { h, m } = nyClock(t0);
  const elap = ((h - bh + 24) % 24) * 60 + m;
  const open = t0 - elap * 60 - (((t0 % 60) + 60) % 60);
  return open + (idx === 3 ? 3 : 7) * HOUR;
}

/** End of the trading day holding t: 17:00 NY on its trading date */
function dayEnd(t: number): number {
  const local = dayKey(t) * DAY + 17 * HOUR;
  return local - etOffsetSeconds(local + 5 * HOUR);
}

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "Thu, Dec 10 2026" in New York */
function dateText(t: number): string {
  const d = new Date((t + etOffsetSeconds(t)) * 1000);
  return `${DAY_NAME[d.getUTCDay()]}, ${MONTH[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")} ${d.getUTCFullYear()}`;
}

// ── SMT ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A pair's OHLC for one candle key (an inverse pair flipped so its highs line up with this market's lows) */
function pairAt(p: Sess, key: number, inv: boolean): { h: number; l: number } | null {
  const j = p.size() > 0 ? p.find(key) : -1;
  if (j < 0) return null;
  return inv ? { h: -p.l[j], l: -p.h[j] } : { h: p.h[j], l: p.l[j] };
}

/**
 * SMT between consecutive candles of one store (i newer, i - 1 older), per pair, strict, gone once a newer candle trades
 * beyond it; only candles starting at or after fromT are checked
 */
function smtFlags(m: Sess, p1: Sess, p2: Sess, inv1: boolean, inv2: boolean, fromT: number) {
  const nM = m.size();
  const be1 = new Array<boolean>(nM).fill(false);
  const be2 = new Array<boolean>(nM).fill(false);
  const bu1 = new Array<boolean>(nM).fill(false);
  const bu2 = new Array<boolean>(nM).fill(false);
  let newerH = NaN;
  let newerL = NaN;
  for (let i = nM - 1; i >= 1; i--) {
    const ch = m.h[i];
    const cl = m.l[i];
    if (m.t[i - 1] < fromT) break;
    const oh = m.h[i - 1];
    const ol = m.l[i - 1];
    const c1 = pairAt(p1, m.k[i], inv1);
    const o1 = pairAt(p1, m.k[i - 1], inv1);
    const c2 = pairAt(p2, m.k[i], inv2);
    const o2 = pairAt(p2, m.k[i - 1], inv2);
    const hiGone = !Number.isNaN(newerH) && newerH > ch;
    const loGone = !Number.isNaN(newerL) && newerL < cl;
    be1[i] = !hiGone && !!c1 && !!o1 && ((ch > oh && c1.h < o1.h) || (ch < oh && c1.h > o1.h));
    be2[i] = !hiGone && !!c2 && !!o2 && ((ch > oh && c2.h < o2.h) || (ch < oh && c2.h > o2.h));
    bu1[i] = !loGone && !!c1 && !!o1 && ((cl < ol && c1.l > o1.l) || (cl > ol && c1.l < o1.l));
    bu2[i] = !loGone && !!c2 && !!o2 && ((cl < ol && c2.l > o2.l) || (cl > ol && c2.l < o2.l));
    newerH = Number.isNaN(newerH) ? ch : Math.max(newerH, ch);
    newerL = Number.isNaN(newerL) ? cl : Math.min(newerL, cl);
  }
  return { be1, be2, bu1, bu2 };
}

// ── CISD on the chart timeframe ─────────────────────────────────────────────────────────────────────────────────────

interface CisdMark {
  lvl: number;
  /** The level candle's index, and the confirming candle's (the line runs to its close) */
  i1: number;
  i2: number;
  bull: boolean;
  ext: number;
  extI: number;
  takenI: number | null;
}

/** [level, the run's first candle], searching back from `from` (bias 1 an up-close run, -1 a down-close run) */
function cisdLevel(bars: readonly Bar[], at: number, bias: 1 | -1): { lvl: number; i: number } | null {
  let found: { lvl: number; i: number } | null = null;
  const last = Math.min(100, at, 4999);
  for (let off = 0; off <= last; off++) {
    const b = bars[at - off];
    const att = b.close > b.open ? 1 : b.close < b.open ? -1 : 0;
    if (att === 0) continue;
    if (!found) {
      if (att === bias) found = { lvl: b.open, i: at - off };
    } else {
      if (att !== bias) break;
      found = { lvl: b.open, i: at - off };
    }
  }
  return found;
}

/** Lowest pivot low (bull) / highest pivot high (bear) between indexes a and b - 1 (3-bar pivot) */
function cisdSwing(bars: readonly Bar[], a: number, b: number, bull: boolean): { px: number; i: number } | null {
  let best: { px: number; i: number } | null = null;
  if (b - 1 < a) return null;
  for (let m = Math.max(a, b - 300, 1); m <= b - 1; m++) {
    const o = b - m;
    if (o < 1 || o >= 4999) continue;
    const piv = bull
      ? bars[m].low <= bars[m - 1].low && bars[m].low <= bars[m + 1].low
      : bars[m].high >= bars[m - 1].high && bars[m].high >= bars[m + 1].high;
    const px = bull ? bars[m].low : bars[m].high;
    if (piv && (!best || (bull ? px < best.px : px > best.px))) best = { px, i: m };
  }
  return best;
}

/** Every CISD on closed candles from `from` (IC-CISD method), with when each swing was taken */
export function cisdMarks(bars: readonly Bar[], from: number): CisdMark[] {
  const done: CisdMark[] = [];
  let bu: { lvl: number; i1: number; s: number; ext: number; extI: number } | null = null;
  let be: { lvl: number; i1: number; s: number; ext: number; extI: number } | null = null;
  const keep = (lvl: number, i1: number, i2: number, bull: boolean, ext: number, extI: number) => {
    done.push({ lvl, i1, i2, bull, ext, extI, takenI: null });
    if (done.length > 150) done.shift();
  };
  const last = bars.length - 1;
  for (let i = Math.max(from, 1); i <= last; i++) {
    const b = bars[i];
    // Closed candles only (the forming one is the last)
    if (i < last) {
      if (bu) {
        const newExt = b.low < bu.ext;
        if (newExt) {
          bu.ext = b.low;
          bu.extI = i;
          const lv = cisdLevel(bars, i, -1);
          if (lv) {
            bu.lvl = lv.lvl;
            bu.s = lv.i;
            bu.i1 = lv.i;
          }
        }
        if (i > bu.extI && b.close > bu.lvl) {
          const sw = cisdSwing(bars, bu.s, i, true);
          if (sw) {
            keep(bu.lvl, bu.i1, i + 1, true, sw.px, sw.i);
            bu = null;
            be = null; // a confirmed CISD ends the armed one the other way
          } else if (!newExt) bu = null;
        }
      } else if (b.close < b.open) bu = { lvl: b.open, i1: i, s: i, ext: b.low, extI: i };
      if (be) {
        const newExt = b.high > be.ext;
        if (newExt) {
          be.ext = b.high;
          be.extI = i;
          const lv = cisdLevel(bars, i, 1);
          if (lv) {
            be.lvl = lv.lvl;
            be.s = lv.i;
            be.i1 = lv.i;
          }
        }
        if (i > be.extI && b.close < be.lvl) {
          const sw = cisdSwing(bars, be.s, i, false);
          if (sw) {
            keep(be.lvl, be.i1, i + 1, false, sw.px, sw.i);
            be = null;
            bu = null;
          } else if (!newExt) be = null;
        }
      } else if (b.close > b.open) be = { lvl: b.open, i1: i, s: i, ext: b.high, extI: i };
    }
    // A swing is taken once price trades beyond it (its dot turns grey)
    for (const m of done) if (m.takenI === null && b.time > bars[m.extI].time && (m.bull ? b.low < m.ext : b.high > m.ext)) m.takenI = i;
  }
  return done;
}

// ── HTF FVG ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Fvg {
  /** The oldest candle's open: a chart bar index (rows built from the chart) or a time (the 1W row) */
  x0: number;
  byTime: boolean;
  top: number;
  bot: number;
  bull: boolean;
  tapped: boolean;
  mit: boolean;
  mitI: number | null;
}

interface Candle {
  key: number;
  x: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

class FvgRow {
  list: Fvg[] = [];
  cur: Candle | null = null;
  /** The three closed candles, newest first */
  c1: { h: number; l: number; x: number } | null = null;
  c2: { h: number; l: number; x: number } | null = null;
  c3: { h: number; l: number; x: number } | null = null;
  bullHi = NaN;
  bearLo = NaN;
  lastT1 = NaN;
  constructor(
    readonly src: 0 | 1 | 2,
    readonly mins: number,
    readonly name: string,
    readonly bu: string,
    readonly be: string,
    readonly mx: number,
    readonly al: boolean,
  ) {}
}

interface FvgRules {
  wick: boolean;
  body: boolean;
  half: boolean;
  keepMit: boolean;
}

function fvgName(tf: Timeframe): string {
  const s = timeframeSeconds(tf);
  return s < 3600 ? `${s / 60}m` : s < DAY ? `${s / 3600}H` : tf;
}

function fvgBounds(r: FvgRow, rules: FvgRules): void {
  let bh = NaN;
  let bl = NaN;
  for (const f of r.list)
    if (!f.mit && (!f.tapped || rules.wick)) {
      if (f.bull) bh = Number.isNaN(bh) ? f.top : Math.max(bh, f.top);
      else bl = Number.isNaN(bl) ? f.bot : Math.min(bl, f.bot);
    }
  r.bullHi = bh;
  r.bearLo = bl;
}

function fvgMitigate(r: FvgRow, i: number, f: Fvg, at: number, rules: FvgRules): void {
  f.mit = true;
  if (rules.keepMit) f.mitI = at;
  else r.list.splice(i, 1);
}

/** A candle closed: a new FVG from the three, then body mitigation with its body */
function fvgClosed(r: FvgRow, o1: number, c1: number, at: number, byTime: boolean, rules: FvgRules): void {
  const [n1, n3] = [r.c1, r.c3];
  if (n1 && n3 && (n1.l > n3.h || n1.h < n3.l)) {
    const bu = n1.l > n3.h;
    if (r.list.length === 0 || r.list[r.list.length - 1].x0 < n3.x) {
      r.list.push({ x0: n3.x, byTime, top: bu ? n1.l : n3.l, bot: bu ? n3.h : n1.h, bull: bu, tapped: false, mit: false, mitI: null });
      if (r.list.length > 100) {
        const drop = Math.max(0, r.list.findIndex((g) => g.mit));
        r.list.splice(drop, 1);
      }
    }
  }
  if (rules.body && r.list.length > 0) {
    const bLo = Math.min(o1, c1);
    const bHi = Math.max(o1, c1);
    for (let i = r.list.length - 1; i >= 0; i--) {
      const f = r.list[i];
      if (f.mit) continue;
      const lvl = rules.half ? (f.top + f.bot) / 2 : f.bull ? f.bot : f.top;
      if (f.bull ? bLo <= lvl : bHi >= lvl) fvgMitigate(r, i, f, at, rules);
    }
  }
  fvgBounds(r, rules);
}

/** Every bar: wick mitigation, then the first tap */
function fvgBar(r: FvgRow, b: Bar, i: number, rules: FvgRules, taps: Fvg[] | null): void {
  if (r.list.length === 0 || !((!Number.isNaN(r.bullHi) && b.low <= r.bullHi) || (!Number.isNaN(r.bearLo) && b.high >= r.bearLo))) return;
  for (let j = r.list.length - 1; j >= 0; j--) {
    const f = r.list[j];
    if (f.mit) continue;
    if (rules.wick) {
      const lvl = rules.half ? (f.top + f.bot) / 2 : f.bull ? f.bot : f.top;
      if (f.bull ? b.low <= lvl : b.high >= lvl) fvgMitigate(r, j, f, i, rules);
    }
    if (!f.mit && !f.tapped && b.low <= f.top && b.high >= f.bot) {
      f.tapped = true;
      taps?.push(f);
    }
  }
  fvgBounds(r, rules);
}

// ── ADR ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The average high-low of the last `len` completed days, from hourly bars (days from 18:00), as of the hour before the
 * newest, as the script reads it ([1] with lookahead); null until there are `len` days
 */
export function adrOf(hours: readonly Bar[], len: number): number | null {
  const use = hours.slice(-Math.max(1, (len + 3) * 24));
  let dH = NaN;
  let dL = NaN;
  const ranges: number[] = [];
  let adr: number | null = null;
  let before: number | null = null;
  for (let i = 0; i < use.length; i++) {
    const b = use[i];
    if (i > 0 && dayKey(b.time) !== dayKey(use[i - 1].time)) {
      if (!Number.isNaN(dH)) {
        ranges.push(dH - dL);
        if (ranges.length > len) ranges.shift();
      }
      dH = b.high;
      dL = b.low;
    } else {
      dH = Number.isNaN(dH) ? b.high : Math.max(dH, b.high);
      dL = Number.isNaN(dL) ? b.low : Math.min(dL, b.low);
    }
    before = adr;
    adr = ranges.length === len ? ranges.reduce((s, x) => s + x, 0) / len : null;
  }
  return before;
}

// ── the source bars ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Chart bars that nest in the hour are read as they are; else the largest timeframe nesting both in them and the hour */
export function sourceTimeframe(chart: Timeframe): Timeframe | null {
  const sec = timeframeSeconds(chart);
  if (sec < 60 || (sec <= 3600 && 3600 % sec === 0)) return null;
  if (sec % 3600 === 0 || sec >= DAY) return "1h";
  const min = sec / 60;
  const pick = [30, 20, 15, 12, 10, 6, 5, 4, 3, 2].find((d) => min % d === 0) ?? 1;
  return `${pick}m` as Timeframe;
}

/** In a replay, only bars closed by its moment */
const closedBy = (bars: readonly Bar[], tf: Timeframe, now: number | undefined) =>
  now === undefined ? bars : bars.filter((b) => barOpenUtc(b.time, tf) + timeframeSeconds(tf) <= now);

// ── the definition ──────────────────────────────────────────────────────────────────────────────────────────────────

export const sevenHIndicator: IndicatorDefinition = {
  id: SEVEN_H_ID,
  name: "7h°",
  description:
    "Athenav135's 7h°: the 7-hour session candles (18:00, 01:00, 08:00) and Daily candles right of price, SMT against the correlated markets, CISD, session highs and lows, PDH / PDL, HTF FVGs, ADR and an info table. The 7-hour session idea is AMTrades'.",
  kind: "community",
  inputs,
  defaults,
  relatedSymbols: (symbol, params) => {
    if (params.show_smt === false) return [];
    const { p1, p2 } = sevenHPairs(symbol.symbol, params);
    return [p1, p2].filter(Boolean);
  },
  relatedTimeframe: (chart) => sourceTimeframe(chart) ?? chart,
  alsoReads: (chart, params) => {
    const want = new Set<Timeframe>();
    const src = sourceTimeframe(chart);
    if (src) want.add(src);
    if (chart !== "1h" && (params.tbl_adr !== false || params.adrLinesShow === true || params.fvg_on !== false)) want.add("1h");
    if (params.fvg_on !== false)
      for (let n = 1; n <= 6; n++) {
        const tf = String(params[`f${n}_tf`] ?? "") as Timeframe;
        if (params[`f${n}_on`] !== false && TIMEFRAMES.includes(tf) && timeframeSeconds(tf) > DAY) want.add(tf);
      }
    return [...want];
  },
  compute(ctx, p) {
    const { bars, symbol, palette, timeframe } = ctx;
    const n = bars.length;
    if (n < 3) return {};
    const last = n - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const chartSec = timeframeSeconds(timeframe);
    const dateBars = isDateBar(timeframe);
    /** Each chart bar's real open time (date bars are labelled with their trade date) */
    const openOf = (i: number) => (dateBars ? barOpenUtc(bars[i].time, timeframe) : bars[i].time);
    const lastT = openOf(last);

    // Inputs
    const daysBack = num(p.days_back, 1);
    const hide15 = p.hide_15 !== false;
    const showD = p.show_d !== false;
    const dCount = num(p.d_count, 1);
    const pdShow = p.pd_show !== false;
    const pdeqShow = p.pdeq_show !== false;
    const showSmt = p.show_smt !== false;
    const smtAll = p.smtTfMode !== "Selected";
    const offsetBars = num(p.offset_bars, 10);
    const cGap = num(p.c_gap, 1);

    // ── data source ──
    const src = sourceTimeframe(timeframe);
    const srcTf: Timeframe = src ?? timeframe;
    const srcSec = timeframeSeconds(srcTf);
    const daysNeed = Math.max(Math.max(daysBack, showD ? dCount : 1), pdShow || pdeqShow || (showSmt && (smtAll || p.smtD !== false)) ? 2 : 1);
    const winDays = daysNeed + 2 * (Math.floor(daysNeed / 5) + 1) + 2;
    const winFrom = lastT - winDays * DAY;
    let first = last;
    while (first > 0 && openOf(first - 1) >= winFrom) first -= 1;
    if (openOf(first) < winFrom) first = last + 1;

    // ── SMT timeframes ──
    const smt7On = showSmt && (smtAll || p.smt7 !== false);
    const xOn = [p.smt15, p.smt30, p.smt60, p.smt240, p.smtD].map((v, i) => {
      const want = showSmt && (smtAll || v !== false);
      if (i === 4) return want;
      const s = X_MIN[i] * 60;
      return want && s >= srcSec && s % srcSec === 0;
    });
    const newX = () => X_MIN.map((m, i) => new Sess(i === 4 ? 14 : Math.floor(((winDays + 1) * 1440) / m) + 8));
    const S = new Sess(MAX_SESS);
    const XS = newX();
    const P1 = new Sess(MAX_SESS);
    const P2 = new Sess(MAX_SESS);
    const X1 = newX();
    const X2 = newX();

    const bookBar = (s7: Sess, xs: Sess[], b: Bar, t: number, barI: number) => {
      const dk = dayKey(t);
      const m18 = minutesFrom18(t);
      const tc = t + srcSec;
      s7.book(dk * 4 + sessionOf(t), t, tc, b.open, b.high, b.low, b.close, barI);
      for (let i = 0; i < 5; i++) if (xOn[i]) xs[i].book(xKey(i, dk, m18), t, tc, b.open, b.high, b.low, b.close, barI);
    };

    /** Books a market's source bars into the stores: each by its own time, held by the chart bar it falls in */
    const bookSource = (s7: Sess, xs: Sess[], source: readonly Bar[], sameTime: boolean) => {
      if (first > last || !source.length) return;
      if (sameTime) {
        // One bar a chart bar, the pair's bar at the chart bar's time (gaps left out)
        const at = new Map<number, Bar>();
        for (const b of source) at.set(b.time, b);
        for (let i = first; i <= last; i++) {
          const b = at.get(bars[i].time);
          if (b) bookBar(s7, xs, b, openOf(i), i);
        }
        return;
      }
      // Finer bars: those inside each chart bar
      let j = 0;
      const startT = openOf(first);
      while (j < source.length && source[j].time < startT) j++;
      for (let i = first; i <= last; i++) {
        const end = i < last ? openOf(i + 1) : Infinity;
        while (j < source.length && source[j].time < end) {
          if (source[j].time <= now) bookBar(s7, xs, source[j], source[j].time, i);
          j++;
        }
      }
    };

    if (src) bookSource(S, XS, closedBy(ctx.also?.[src] ?? [], src, ctx.now === undefined ? undefined : now + srcSec), false);
    else bookSource(S, XS, bars, true);
    const pairs = sevenHPairs(symbol.symbol, p);
    const pair1Bars = pairs.p1 ? (ctx.related?.[pairs.p1] ?? []) : [];
    const pair2Bars = pairs.p2 ? (ctx.related?.[pairs.p2] ?? []) : [];
    if (showSmt) {
      bookSource(P1, X1, pair1Bars, !src);
      bookSource(P2, X2, pair2Bars, !src);
    }
    const pair1Seen = P1.size() > 0;
    const pair2Seen = P2.size() > 0;

    // ── CISD ──
    const cisdOn = on(p.cisd_show !== false) && chartSec <= 3600;
    const cisd = cisdOn && first <= last ? cisdMarks(bars, first) : [];

    // ── HTF FVG ──
    const fvgOn = p.fvg_on !== false;
    const mitType = str(p.fvg_mit_type, "None");
    const rules: FvgRules = {
      wick: mitType === "Wick filled" || mitType === "Wick filled half",
      body: mitType === "Body filled" || mitType === "Body filled half",
      half: mitType === "Wick filled half" || mitType === "Body filled half",
      keepMit: p.fvg_mit_show === true,
    };
    const rows: FvgRow[] = [];
    const lastTaps: { row: FvgRow; f: Fvg }[] = [];
    if (fvgOn) {
      for (let r = 1; r <= 6; r++) {
        const tf = String(p[`f${r}_tf`] ?? FVG_ROWS[r - 1].tf) as Timeframe;
        const okTf = TIMEFRAMES.includes(tf);
        const s = okTf ? timeframeSeconds(tf) : 0;
        const ok = okTf && p[`f${r}_on`] !== false && (p.fvg_hide_ltf !== false ? chartSec < s : chartSec <= s);
        const srcKind: 0 | 1 | 2 = !ok ? 0 : s < DAY ? (chartSec < DAY && s % 60 === 0 && s % chartSec === 0 ? 1 : 0) : s === DAY ? 1 : 2;
        rows.push(
          new FvgRow(
            srcKind,
            Math.floor(s / 60),
            okTf ? fvgName(tf) : "",
            String(p[`f${r}_bu`] ?? FVG_ROWS[r - 1].bu),
            String(p[`f${r}_be`] ?? FVG_ROWS[r - 1].be),
            num(p[`f${r}_max`], FVG_ROWS[r - 1].max),
            p[`f${r}_al`] === true,
          ),
        );
      }
      const fvgFrom = lastT - num(p.fvg_days, 30) * DAY;
      // Rows above 1D read their own candles: the last three closed at each chart bar
      const reqRows = rows
        .map((row, ri) => ({ row, tf: String(p[`f${ri + 1}_tf`]) as Timeframe }))
        .filter(({ row }) => row.src === 2)
        .map(({ row, tf }) => ({ row, tf, bars: ctx.also?.[tf] ?? [], at: -1 }));
      for (let i = 0; i < n; i++) {
        const b = bars[i];
        const t = openOf(i);
        const taps = i === last ? ([] as Fvg[]) : null;
        if (t >= fvgFrom) {
          const dk = dayKey(t);
          const m18 = minutesFrom18(t);
          for (const r of rows) {
            if (r.src !== 1) continue;
            const key = r.mins >= 1440 ? dk : dk * 10000 + Math.floor(m18 / r.mins);
            if (!r.cur || key !== r.cur.key) {
              if (r.cur) {
                r.c3 = r.c2;
                r.c2 = r.c1;
                r.c1 = { h: r.cur.h, l: r.cur.l, x: r.cur.x };
                fvgClosed(r, r.cur.o, r.cur.c, i, false, rules);
              }
              r.cur = { key, x: i, o: b.open, h: b.high, l: b.low, c: b.close };
            } else {
              r.cur.h = Math.max(r.cur.h, b.high);
              r.cur.l = Math.min(r.cur.l, b.low);
              r.cur.c = b.close;
            }
            const before = taps?.length ?? 0;
            fvgBar(r, b, i, rules, taps);
            if (taps) for (const f of taps.slice(before)) lastTaps.push({ row: r, f });
          }
        }
        for (const q of reqRows) {
          while (q.at + 1 < q.bars.length && barOpenUtc(q.bars[q.at + 1].time, q.tf) <= t) q.at += 1;
          if (q.at >= 3) {
            const w1 = q.bars[q.at - 1];
            const w3 = q.bars[q.at - 3];
            if (w1.time !== q.row.lastT1) {
              q.row.lastT1 = w1.time;
              q.row.c1 = { h: w1.high, l: w1.low, x: barOpenUtc(w1.time, q.tf) };
              q.row.c3 = { h: w3.high, l: w3.low, x: barOpenUtc(w3.time, q.tf) };
              fvgClosed(q.row, w1.open, w1.close, i, true, rules);
            }
          }
          const before = taps?.length ?? 0;
          fvgBar(q.row, b, i, rules, taps);
          if (taps) for (const f of taps.slice(before)) lastTaps.push({ row: q.row, f });
        }
      }
    }

    // ── ADR ──
    const adrLen = num(p.adrLen, 10);
    const hours = timeframe === "1h" ? bars : closedBy(ctx.also?.["1h"] ?? [], "1h", ctx.now === undefined ? undefined : now + HOUR);
    const adrVal = adrOf(hours, adrLen);
    // Today's high and low so far, from the chart bars
    let adrDayStart: number | null = null;
    let adrDayH = NaN;
    let adrDayL = NaN;
    {
      let i = last;
      while (i > 0 && dayKey(openOf(i - 1)) === dayKey(openOf(last))) i -= 1;
      if (i > 0) adrDayStart = i;
      for (let k = i; k <= last; k++) {
        adrDayH = Number.isNaN(adrDayH) ? bars[k].high : Math.max(adrDayH, bars[k].high);
        adrDayL = Number.isNaN(adrDayL) ? bars[k].low : Math.min(adrDayL, bars[k].low);
      }
    }
    const fmtPts = (v: number) => `${v.toFixed(symbol.precision)} pts`;

    // ── draw ──
    const drawings: Drawing[] = [];
    const tables: TableOutput[] = [];
    const events: IndicatorEvent[] = [];
    let farX = last;
    /** A chart index for a time (the bar holding it, part of the way to the next), past the last bar by its length */
    const xOfTime = (t: number): number => {
      if (t >= lastT) return last + (t - lastT) / chartSec;
      let lo = 0;
      let hi = last;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (openOf(mid) <= t) lo = mid;
        else hi = mid - 1;
      }
      return lo + Math.min(1, Math.max(0, (t - openOf(lo)) / chartSec));
    };
    const line = (x1: number, y1: number, x2: number, y2: number, color: string, width = 1, style = "Solid", extra: Partial<Drawing> = {}) => {
      farX = Math.max(farX, x1, x2);
      drawings.push({ kind: "line", x1, y1, x2, y2, color, width, dash: dashOf(style, width), ...extra } as Drawing);
    };
    const label = (x: number, y: number, text: string, color: string, size: number, place: "above" | "below" | "right", slot = 0, hint?: string) => {
      farX = Math.max(farX, x);
      const lineH = Math.round(size * 1.3);
      const d: LabelDrawing =
        place === "right"
          ? { kind: "label", x, y, text, color, size, bold: false, align: "left", baseline: "middle", dx: 4 }
          : {
              kind: "label",
              x,
              y,
              text,
              color,
              size,
              bold: false,
              align: "center",
              baseline: place === "above" ? "bottom" : "top",
              dy: place === "above" ? -(3 + slot * lineH) : 3 + slot * lineH,
            };
      if (hint) d.hint = [hint];
      drawings.push(d);
    };

    // HTF FVGs, drawn first: nearest first, within 1 ADR of price on intraday charts, every box ending before the 7h
    // candles with its timeframe just right of it (✦ = fresh, no candle has traded into it yet: dark 2 px border)
    if (fvgOn && rows.length) {
      const close = bars[last].close;
      const fRng = chartSec < DAY ? adrVal : null;
      const fRight = last + Math.max(0, Math.min(num(p.fvg_dist, 4), offsetBars - 1));
      const fSz = sizeOf(str(p.fvg_lbl_size, "Small"));
      const ceColor = colorOf(p.fvg_ce_color, palette, 0.4);
      const lblColor = colorOf(p.fvg_lbl_col, palette, 0.9);
      const lblBg = String(p.fvg_lbl_bg ?? "");
      const lblBgShown = (rgbOf(lblBg)?.[3] ?? 0) > 0;
      const border = p.fvg_border !== false;
      const onlyFresh = p.fvg_only_fr === true;
      for (const r of rows) {
        if (r.src === 0 || r.mx <= 0 || r.list.length === 0) continue;
        for (const wantMit of [true, false]) {
          if (wantMit && !(rules.keepMit && !onlyFresh)) continue;
          let cnt = 0;
          for (let i = r.list.length - 1; i >= 0; i--) {
            const f = r.list[i];
            const fresh = !f.tapped && !f.mit;
            if (f.mit !== wantMit) continue;
            if (fRng !== null && !(f.top > close - fRng && f.bot < close + fRng)) continue;
            if (!fresh && onlyFresh) continue;
            const base = p.fvg_same === true ? String(f.bull ? p.fvg_same_bu : p.fvg_same_be) : f.bull ? r.bu : r.be;
            const bg = f.mit ? String(f.bull ? p.fvg_mit_bu : p.fvg_mit_be) : base;
            const rgb = rgbOf(base) ?? [128, 128, 128, 1];
            const bgA = rgbOf(bg)?.[3] ?? 1;
            const bd = fresh
              ? `rgb(${Math.round(rgb[0] * 0.7)}, ${Math.round(rgb[1] * 0.7)}, ${Math.round(rgb[2] * 0.7)})`
              : border
                ? withAlphaAny(bg, 1 - (1 - bgA) / 3)
                : "transparent";
            const x1 = f.byTime ? xOfTime(f.x0) : f.x0;
            const right = f.mit && f.mitI !== null ? f.mitI : fRight;
            const mid = (f.top + f.bot) / 2;
            drawings.push({ kind: "box", x1, x2: right, top: f.top, bottom: f.bot, fill: bg, border: bd, borderWidth: fresh ? 2 : border ? 1 : 0, role: "gap" });
            if (p.fvg_ce_show !== false) line(x1, mid, right, mid, ceColor, 1, str(p.fvg_ce_style, "Dotted"), { role: "gapMid" } as Partial<Drawing>);
            if (p.fvg_lbl_show !== false) {
              farX = Math.max(farX, right);
              drawings.push({
                kind: "label",
                x: right,
                y: mid,
                text: (fresh ? "✦" : "") + r.name,
                color: lblColor,
                size: fSz,
                bold: false,
                align: "left",
                baseline: "middle",
                dx: 4,
                ...(lblBgShown ? { backdrop: lblBg } : {}),
                role: "gapLabel",
              });
            }
            cnt += 1;
            if (cnt >= r.mx) break;
          }
        }
      }
    }

    const nS = S.size();
    const smtStyle = str(p.smtStyle, "Solid");
    const smtWidth = num(p.smtWidth, 1);
    const smtLine = String(p.smtLineColor ?? "#801922");
    const smtLabel = String(p.smtLabelColor ?? "#434651");
    const smtLSize = sizeOf(str(p.smtLblSize, "Small"));
    const smtLblStrip = p.smtLabels !== false && p.smtLblWhere !== "Chart";
    const smtLblChart = p.smtLabels !== false && p.smtLblWhere !== "Panel";
    const onStrip = p.smtOnStrip !== false;
    const onChart = p.smtOnChart !== false;
    const lblNames = (d1: boolean, d2: boolean) => [d1 ? shortSym(pairs.p1) : "", d2 ? shortSym(pairs.p2) : ""].filter(Boolean).join("/");
    const havePairs = (pairs.p1 !== "" || pairs.p2 !== "") && showSmt;

    if (nS > 0) {
      // Walk back from the newest session, counting 18:00 candles (day starts)
      let start = 0;
      let daysSeen = 0;
      for (let i = nS - 1; i >= 0; i--) {
        start = i;
        if (S.k[i] % 4 === 0) {
          daysSeen += 1;
          if (daysSeen >= daysBack) break;
        }
      }
      const drawn: number[] = [];
      for (let i = start; i < nS; i++) if (!(hide15 && S.k[i] % 4 === 3)) drawn.push(i);
      const cnt = drawn.length;
      if (cnt > 0) {
        let hi = -Infinity;
        let lo = Infinity;
        for (const i of drawn) {
          hi = Math.max(hi, S.h[i]);
          lo = Math.min(lo, S.l[i]);
        }
        let pad = (hi - lo) * 0.03;
        if (pad <= 0) pad = symbol.tickSize * 10;
        let step = C_WIDTH + cGap;
        const room = 500 - offsetBars - C_WIDTH - (showD ? D_GAP + dCount * (C_WIDTH + cGap) : 0);
        if (cnt > 1 && step * (cnt - 1) > room) step = Math.max(1, Math.floor(room / (cnt - 1)));
        const base = last + offsetBars;
        const midOf = new Array<number>(nS).fill(-1);
        const slotTop = new Array<number>(nS).fill(0);
        const slotBot = new Array<number>(nS).fill(0);
        const upBody = String(p.bull_body ?? "#f7f7f7");
        const dnBody = String(p.bear_body ?? "#222222");
        const upBorder = colorOf(p.bull_border, palette);
        const dnBorder = colorOf(p.bear_border, palette);
        const upWick = colorOf(p.bull_wick, palette);
        const dnWick = colorOf(p.bear_wick, palette);
        const lblColor = String(p.lbl_color ?? "#434651");
        const lblSize = sizeOf(str(p.lbl_size, "Tiny"));
        const wdSize = sizeOf(str(p.wd_size, "Tiny"));
        const lblTop = p.lbl_pos === "Top";
        const wdTop = p.wd_pos === "Top";

        const candle = (left: number, o: number, h: number, l: number, c: number) => {
          const bull = c >= o;
          const top = Math.max(o, c);
          const bot = Math.min(o, c);
          const mid = left + Math.floor(C_WIDTH / 2);
          const wc = bull ? upWick : dnWick;
          if (h > top) line(mid, h, mid, top, wc, 1, "Solid", { role: "wick", up: bull, part: "pane" } as Partial<Drawing>);
          if (l < bot) line(mid, bot, mid, l, wc, 1, "Solid", { role: "wick", up: bull, part: "pane" } as Partial<Drawing>);
          farX = Math.max(farX, left + C_WIDTH);
          drawings.push({ kind: "box", x1: left, x2: left + C_WIDTH, top, bottom: bot, fill: bull ? upBody : dnBody, border: bull ? upBorder : dnBorder, borderWidth: 1, role: "candle", up: bull, part: "pane" });
          return mid;
        };

        for (let k = 0; k < cnt; k++) {
          const i = drawn[k];
          const mid = candle(base + k * step, S.o[i], S.h[i], S.l[i], S.c[i]);
          midOf[i] = mid;
          if (p.lbl_show !== false) {
            label(mid, lblTop ? S.h[i] + pad : S.l[i] - pad, SESSION_TEXT[S.k[i] % 4], lblColor, lblSize, lblTop ? "above" : "below");
            if (lblTop) slotTop[i] = 1;
            else slotBot[i] = 1;
          }
          if (p.wd_show !== false && S.k[i] % 4 === 0) {
            const sl = wdTop ? slotTop[i] : slotBot[i];
            label(mid, wdTop ? S.h[i] + pad : S.l[i] - pad, weekdayText(S.t[i]), lblColor, wdSize, wdTop ? "above" : "below", sl);
            if (wdTop) slotTop[i] = sl + 1;
            else slotBot[i] = sl + 1;
          }
        }

        // Daily candles: NY trading days, put together from their own 7h sessions
        let dX1: number | null = null;
        let dX2: number | null = null;
        let dHi = -Infinity;
        let dLo = Infinity;
        const dPanX: number[] = [];
        const dPanK: number[] = [];
        if (showD) {
          const dO: number[] = [];
          const dH: number[] = [];
          const dL: number[] = [];
          const dC: number[] = [];
          const dT: number[] = [];
          let curDay: number | null = null;
          for (let i = nS - 1; i >= 0; i--) {
            const dayK = S.k[i] - (S.k[i] % 4);
            if (curDay === null || dayK !== curDay) {
              if (dO.length >= dCount) break;
              curDay = dayK;
              dO.push(S.o[i]);
              dH.push(S.h[i]);
              dL.push(S.l[i]);
              dC.push(S.c[i]);
              dT.push(S.t[i]);
            } else {
              const j = dO.length - 1;
              dO[j] = S.o[i];
              dH[j] = Math.max(dH[j], S.h[i]);
              dL[j] = Math.min(dL[j], S.l[i]);
              dT[j] = S.t[i];
            }
          }
          const nd = dO.length;
          if (nd > 0) {
            const dBase = base + (cnt - 1) * step + C_WIDTH + D_GAP;
            const dMids: number[] = [];
            for (let k = 0; k < nd; k++) {
              const j = nd - 1 - k;
              const dMid = candle(dBase + k * step, dO[j], dH[j], dL[j], dC[j]);
              dMids.push(dMid);
              dPanX.push(dMid);
              dPanK.push(dayKey(dT[j]));
              dX1 ??= dMid;
              dX2 = dMid;
              dHi = Math.max(dHi, dH[j]);
              dLo = Math.min(dLo, dL[j]);
              if (p.lbl_show !== false) label(dMid, lblTop ? dH[j] + pad : dL[j] - pad, weekdayText(dT[j]), lblColor, lblSize, lblTop ? "above" : "below", 0, "Daily");
            }
            if (p.pnleq_show !== false && nd > 1)
              for (let k = 0; k < nd - 1; k++) {
                const j = nd - 1 - k;
                const eq = (dH[j] + dL[j]) / 2;
                line(dMids[k], eq, dMids[k + 1], eq, String(p.pnleq_color ?? "#434651"), 1, str(p.pnleq_style, "Dotted"), { part: "pane" } as Partial<Drawing>);
              }
          }
        }

        // Block titles: "7h" over the 7h candles, "D" over the Daily candles, each with its countdown
        const ttlShow = p.ttl_show !== false;
        const tmrShow = p.tmr_show !== false;
        if (ttlShow || tmrShow) {
          const ttlPos = str(p.ttl_pos, "Top");
          const blockTitle = (x: number, yTop: number, yBot: number, title: string, endT: number, skipTop: number, skipBot: number) => {
            const tmrTxt = endT > now ? `(${fmtLeft(endT - now)})` : "(Closed)";
            for (const top of [true, false]) {
              if (top ? ttlPos === "Bottom" : ttlPos === "Top") continue;
              let skip = top ? skipTop : skipBot;
              const y = top ? yTop : yBot;
              if (tmrShow) {
                label(x, y, tmrTxt, String(p.tmr_color ?? "#434651"), sizeOf(str(p.tmr_size, "Small")), top ? "above" : "below", skip, "Remaining time");
                skip += 1;
              }
              if (ttlShow) label(x, y, title, String(p.ttl_color ?? "#434651"), sizeOf(str(p.ttl_size, "Normal")), top ? "above" : "below", skip);
            }
          };
          let sTop = 0;
          let sBot = 0;
          for (const i of drawn) {
            sTop = Math.max(sTop, slotTop[i]);
            sBot = Math.max(sBot, slotBot[i]);
          }
          const x7 = Math.floor((midOf[drawn[0]] + midOf[drawn[cnt - 1]]) / 2);
          blockTitle(x7, hi + pad, lo - pad, "7h", sessEnd(S.k[nS - 1] % 4, S.t[nS - 1]), sTop, sBot);
          if (dX1 !== null && dX2 !== null) {
            const lblShow = p.lbl_show !== false;
            blockTitle(Math.floor((dX1 + dX2) / 2), dHi + pad, dLo - pad, "D", dayEnd(S.t[nS - 1]), lblShow && lblTop ? 1 : 0, lblShow && !lblTop ? 1 : 0);
          }
        }

        // SMT between consecutive sessions (i newer, i - 1 older), per pair
        if (smt7On && havePairs && (onStrip || onChart)) {
          let newerH = NaN;
          let newerL = NaN;
          for (let i = nS - 1; i >= start; i--) {
            const ch = S.h[i];
            const cl = S.l[i];
            if (i > start) {
              const oh = S.h[i - 1];
              const ol = S.l[i - 1];
              const c1 = pairAt(P1, S.k[i], pairs.inv1);
              const o1 = pairAt(P1, S.k[i - 1], pairs.inv1);
              const c2 = pairAt(P2, S.k[i], pairs.inv2);
              const o2 = pairAt(P2, S.k[i - 1], pairs.inv2);
              let bear1 = !!c1 && !!o1 && ((ch > oh && c1.h < o1.h) || (ch < oh && c1.h > o1.h));
              let bull1 = !!c1 && !!o1 && ((cl < ol && c1.l > o1.l) || (cl > ol && c1.l < o1.l));
              let bear2 = !!c2 && !!o2 && ((ch > oh && c2.h < o2.h) || (ch < oh && c2.h > o2.h));
              let bull2 = !!c2 && !!o2 && ((cl < ol && c2.l > o2.l) || (cl > ol && c2.l < o2.l));
              if (!Number.isNaN(newerH) && newerH > ch) bear1 = bear2 = false;
              if (!Number.isNaN(newerL) && newerL < cl) bull1 = bull2 = false;
              const vis = midOf[i] >= 0 && midOf[i - 1] >= 0;
              const drawSmt = (bear: boolean, d1: boolean, d2: boolean) => {
                const [y1, y2] = bear ? [oh, ch] : [ol, cl];
                if (onStrip) {
                  line(midOf[i - 1], y1, midOf[i], y2, smtLine, smtWidth, smtStyle, { part: "pane" } as Partial<Drawing>);
                  if (smtLblStrip) label((midOf[i - 1] + midOf[i]) / 2, (y1 + y2) / 2, lblNames(d1, d2), smtLabel, smtLSize, bear ? "above" : "below");
                }
                if (onChart) {
                  const x1 = bear ? S.ht[i - 1] : S.lt[i - 1];
                  const x2 = bear ? S.ht[i] : S.lt[i];
                  line(x1, y1, x2, y2, smtLine, smtWidth, smtStyle);
                  if (smtLblChart) label(Math.floor((x1 + x2) / 2), (y1 + y2) / 2, `${lblNames(d1, d2)} 7h`, smtLabel, smtLSize, bear ? "above" : "below");
                }
              };
              if (vis && (bear1 || bear2)) drawSmt(true, bear1, bear2);
              if (vis && (bull1 || bull2)) drawSmt(false, bull1, bull2);
            }
            newerH = Number.isNaN(newerH) ? ch : Math.max(newerH, ch);
            newerL = Number.isNaN(newerL) ? cl : Math.min(newerL, cl);
          }
        }

        // SMT on the other timeframes: chart lines, plus the Daily panel
        if (havePairs)
          for (let x = 0; x < 5; x++) {
            if (!xOn[x]) continue;
            const m = XS[x];
            const nM = m.size();
            if (nM <= 1) continue;
            const fromT = x === 4 ? m.t[Math.max(0, nM - Math.max(dCount, 2))] : S.t[start];
            const { be1, be2, bu1, bu2 } = smtFlags(m, X1[x], X2[x], pairs.inv1, pairs.inv2, fromT);
            for (let i = 1; i < nM; i++) {
              const bear = be1[i] || be2[i];
              const bull = bu1[i] || bu2[i];
              const [oh, ch, ol, cl] = [m.h[i - 1], m.h[i], m.l[i - 1], m.l[i]];
              if (onChart) {
                if (bear) {
                  const [x1, x2] = [m.ht[i - 1], m.ht[i]];
                  line(x1, oh, x2, ch, smtLine, smtWidth, smtStyle);
                  if (smtLblChart) label(Math.floor((x1 + x2) / 2), (oh + ch) / 2, `${lblNames(be1[i], be2[i])} ${X_NAME[x]}`, smtLabel, smtLSize, "above");
                }
                if (bull) {
                  const [x1, x2] = [m.lt[i - 1], m.lt[i]];
                  line(x1, ol, x2, cl, smtLine, smtWidth, smtStyle);
                  if (smtLblChart) label(Math.floor((x1 + x2) / 2), (ol + cl) / 2, `${lblNames(bu1[i], bu2[i])} ${X_NAME[x]}`, smtLabel, smtLSize, "below");
                }
              }
              if (x === 4 && onStrip && (bear || bull)) {
                const a = dPanK.indexOf(m.k[i - 1]);
                const b = dPanK.indexOf(m.k[i]);
                if (a >= 0 && b >= 0) {
                  const [xa, xb] = [dPanX[a], dPanX[b]];
                  if (bear) {
                    line(xa, oh, xb, ch, smtLine, smtWidth, smtStyle, { part: "pane" } as Partial<Drawing>);
                    if (smtLblStrip) label((xa + xb) / 2, (oh + ch) / 2, lblNames(be1[i], be2[i]), smtLabel, smtLSize, "above");
                  }
                  if (bull) {
                    line(xa, ol, xb, cl, smtLine, smtWidth, smtStyle, { part: "pane" } as Partial<Drawing>);
                    if (smtLblStrip) label((xa + xb) / 2, (ol + cl) / 2, lblNames(bu1[i], bu2[i]), smtLabel, smtLSize, "below");
                  }
                }
              }
            }
          }

        // CISD marks in view; those whose swing is its 7h session's high / low are drawn thicker and tagged
        if (cisdOn) {
          const fromT = S.t[start];
          const side = str(p.cisd_side, "Both");
          const dSz = sizeOf(str(p.cisd_dot_size, "Tiny"));
          const width = num(p.cisd_width, 2);
          for (const m of cisd) {
            if (openOf(m.i1) < fromT || !(side === "Both" || m.bull === (side === "Bullish"))) continue;
            const sj = S.find(sessKey(openOf(m.extI)));
            const sess = sj >= 0 && (m.bull ? S.l[sj] === m.ext : S.h[sj] === m.ext);
            const col = String(m.bull ? p.cisd_bull : p.cisd_bear);
            const tagged = sess && p.cisd_tag !== false;
            line(m.i1, m.lvl, m.i2, m.lvl, col, tagged ? width + 1 : width, str(p.cisd_style, "Solid"));
            if (tagged) {
              const ix = S.k[sj] % 4;
              label(m.i2, m.lvl, (["A", "L", "N", "15"][ix] ?? "") + (m.bull ? ".L" : ".H"), col, 9, "right");
            }
            if (p.cisd_dot !== false && (m.takenI === null || bars[last].time - bars[m.takenI].time < 10 * chartSec)) {
              const dc = m.takenI !== null ? String(p.cisd_dot_taken ?? "#787b86") : col;
              label(m.extI, m.ext, str(p.cisd_dot_shape, "●"), dc, dSz, m.bull ? "below" : "above");
            }
          }
        }

        // Vertical session lines on the price bars (1H charts and below)
        if (p.vl_show !== false && chartSec <= 3600) {
          const vw = num(p.vl_width, 1);
          for (const i of drawn) {
            const x = xOfTime(S.t[i]);
            drawings.push({ kind: "line", x1: x, y1: bars[last].close, x2: x, y2: bars[last].close, vertical: true, color: String(p.vl_color), width: vw, dash: dashOf(str(p.vl_style, "Solid"), vw) });
          }
        }
      }
    }

    // Previous day high / low / EQ: the trading day before today, from the 7h store
    if ((pdShow || pdeqShow) && nS > 1) {
      const todayK = S.k[nS - 1] - (S.k[nS - 1] % 4);
      let iEnd = -1;
      for (let i = nS - 1; i >= 0; i--)
        if (S.k[i] - (S.k[i] % 4) !== todayK) {
          iEnd = i;
          break;
        }
      if (iEnd >= 0) {
        const prevK = S.k[iEnd] - (S.k[iEnd] % 4);
        const tToday = S.t[iEnd + 1];
        let pStart = NaN;
        let pH = NaN;
        let pL = NaN;
        let pHI = 0;
        let pLI = 0;
        for (let i = iEnd; i >= 0; i--) {
          if (S.k[i] - (S.k[i] % 4) !== prevK) break;
          pStart = S.t[i];
          if (Number.isNaN(pH) || S.h[i] > pH) [pH, pHI] = [S.h[i], S.ht[i]];
          if (Number.isNaN(pL) || S.l[i] < pL) [pL, pLI] = [S.l[i], S.lt[i]];
        }
        const pdColor = String(p.pd_color ?? "#434651");
        const pdW = num(p.pd_width, 1);
        if (pdShow) {
          line(pHI, pH, last, pH, pdColor, pdW, str(p.pd_style, "Solid"));
          line(pLI, pL, last, pL, pdColor, pdW, str(p.pd_style, "Solid"));
          label(last, pH, "PDH", pdColor, 11, "right");
          label(last, pL, "PDL", pdColor, 11, "right");
        }
        if (pdeqShow) {
          // EQ starts at the latest previous-day chart bar whose body crosses it (none, no line)
          const eq = (pH + pL) / 2;
          let eqI: number | null = null;
          for (let o = 0; o <= Math.min(last, 4999); o++) {
            const i = last - o;
            const tb = openOf(i);
            if (tb < pStart) break;
            const b = bars[i];
            if (tb < tToday && Math.min(b.open, b.close) <= eq && Math.max(b.open, b.close) >= eq) {
              eqI = i;
              break;
            }
          }
          if (eqI !== null) {
            const c = String(p.pdeq_color ?? "#434651");
            line(eqI, eq, last, eq, c, pdW, str(p.pdeq_style, "Dotted"));
            label(last, eq, "PD-EQ", c, 11, "right");
          }
        }
      }
    }

    // Session high / low lines: 18 (Asia), 01 (London), 08 (NY) of the last N trading days
    if (p.shl_show !== false && nS > 0) {
      let seen = 0;
      let shlDay: number | null = null;
      const days = num(p.shl_days, 1);
      for (let j = nS - 1; j >= 0; j--) {
        const k = S.k[j];
        const d = Math.floor(k / 4);
        if (shlDay === null || d !== shlDay) {
          seen += 1;
          shlDay = d;
        }
        if (seen > days) break;
        const idx = k % 4;
        const shown = idx === 0 ? p.shl_a_on !== false : idx === 1 ? p.shl_l_on !== false : idx === 2 ? p.shl_n_on !== false : false;
        if (!shown) continue;
        const col = String(idx === 0 ? p.shl_a_col : idx === 1 ? p.shl_l_col : p.shl_n_col);
        const tag = ["A", "L", "N"][idx];
        const sh = SESSION_TEXT[idx].slice(0, 2);
        const w = num(p.shl_width, 1);
        line(S.ht[j], S.h[j], last, S.h[j], col, w, str(p.shl_style, "Dashed"));
        line(S.lt[j], S.l[j], last, S.l[j], col, w, str(p.shl_style, "Dashed"));
        if (p.shl_lbl !== false) {
          const sz = sizeOf(str(p.shl_lsize, "Small"));
          label(last, S.h[j], `${tag}.H (${sh})`, col, sz, "right");
          label(last, S.l[j], `${tag}.L (${sh})`, col, sz, "right");
        }
      }
    }

    // ADR+ / ADR- lines for the current day
    if (p.adrLinesShow === true && adrVal !== null && adrVal > 0 && adrDayStart !== null) {
      const up = adrDayL + adrVal;
      const dn = adrDayH - adrVal;
      const c = String(p.adrLineColor ?? "#b2b5be");
      line(adrDayStart, up, last, up, c, 1, str(p.adrLineStyle, "Dashed"));
      line(adrDayStart, dn, last, dn, c, 1, str(p.adrLineStyle, "Dashed"));
      label(last, up, "ADR+", c, 11, "right");
      label(last, dn, "ADR-", c, 11, "right");
    }

    // Info table: Asset, Time to Close, Session, ADR, SMT, Date
    if (p.tbl_show !== false) {
      const txt = String(p.tbl_txt ?? "#434651");
      const dim = withAlphaAny(txt, 0.55);
      const rowsOut: [string, string, string][] = [];
      const idx = nS > 0 ? S.k[nS - 1] % 4 : 0;
      if (p.tbl_asset !== false) rowsOut.push(["Asset", `${symbol.symbol} (${tfLabel(timeframe)})`, txt]);
      if (p.tbl_ttc !== false && nS > 0) {
        const end = sessEnd(idx, S.t[nS - 1]);
        rowsOut.push(["Time to Close", end > now ? formatHms(end - now) : "Closed", end > now ? txt : dim]);
      }
      if (p.tbl_sess !== false && nS > 0) rowsOut.push(["Session", SESSION_TEXT[idx], txt]);
      if (p.tbl_adr !== false) {
        const ok = adrVal !== null && adrVal > 0 && !Number.isNaN(adrDayH);
        rowsOut.push(["ADR", ok ? `${fmtPts(adrVal!)} · ${Math.round(((adrDayH - adrDayL) / adrVal!) * 100)}%` : "n/a", ok ? txt : dim]);
      }
      if (p.tbl_smt !== false) {
        const parts: string[] = [];
        if (pairs.p1) parts.push(pairs.p1 + (pair1Seen ? "" : " (no data)"));
        if (pairs.p2) parts.push(pairs.p2 + (pair2Seen ? "" : " (no data)"));
        const t = parts.join(", ");
        rowsOut.push([`SMT${p.pairMode === "Custom" ? " (Custom)" : ""}`, !showSmt ? "Off" : t || "n/a", !showSmt || !t ? dim : txt]);
      }
      if (p.tbl_date !== false) rowsOut.push(["Date", dateText(lastT + chartSec), txt]);
      if (rowsOut.length) {
        const bg = String(p.tbl_bg ?? "#ffffff");
        const head = String(p.tbl_head_bg ?? "#f0f3fa");
        const size = sizeOf(str(p.tbl_size, "Small"));
        const v = p.tbl_pos_v === "Top" ? "top" : "bottom";
        const h = p.tbl_pos_h === "Left" ? "left" : p.tbl_pos_h === "Center" ? "center" : "right";
        tables.push({
          position: `${v}-${h}` as TableOutput["position"],
          rows: rowsOut.map(([k, val, color]): TableCell[] => [
            { text: k, color: txt, background: head, bold: true },
            { text: val, color, background: bg },
          ]),
          background: bg,
          ...(p.tbl_border !== false ? { border: withAlphaAny(txt, 0.25) } : {}),
          size,
        });
      }
    }

    // Alerts: the first tap of an FVG on the newest bar, for rows with 🔔
    for (const { row, f } of lastTaps) {
      if (!row.al) continue;
      events.push({
        id: `sevenH:${symbol.symbol}:${row.name}:${f.x0}:${f.bull ? 1 : -1}`,
        kind: "alert",
        badge: "7h°",
        dir: f.bull ? 1 : -1,
        text: `${f.bull ? "Bullish" : "Bearish"} FVG TAP — ${row.name} | ${symbol.symbol} @ ${formatPrice(bars[last].close, symbol)}`,
        at: bars[last].time,
      });
    }

    return { drawings, tables, events, rightPadding: Math.max(3, Math.ceil(farX - last) + 6) };
  },
};

/** The chart's timeframe as the script writes it: 45m, 4H, 1D */
function tfLabel(tf: Timeframe): string {
  const s = timeframeSeconds(tf);
  return s < 3600 ? `${s / 60}m` : s < DAY ? `${s / 3600}H` : tf;
}
