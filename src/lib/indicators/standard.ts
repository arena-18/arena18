import { etMinuteOfDay, parseClock, tradeDay } from "../market/time";
import { isDateBar, timeframeSeconds } from "../market/types";
import { atr, ema, emaOf, rsi, sma, stdev } from "./ta";
import { withAlpha, type Drawing, type IndicatorDefinition, type PlotLine } from "./types";

// The standard indicators every charting app has, worked out as TradingView's built-ins work them out: SMA, Bollinger
// Bands, volume, RSI, MACD, ATR, the previous day's high and low, the opening range and the session highs and lows.
// RSI, MACD, ATR and volume each draw in a pane of their own under the price.

const len = (value: unknown, fallback: number) => Math.max(1, Math.round(Number(value) || fallback));
const closes = (bars: { close: number }[]) => bars.map((b) => b.close);

export const smaIndicator: IndicatorDefinition = {
  id: "sma",
  name: "SMA",
  kind: "standard",
  description: "Simple moving average of the close.",
  inputs: [
    { key: "length", label: "Length", type: "number", min: 1, max: 500, step: 1 },
    { key: "color", label: "Color", type: "color", lines: ["sma"] },
  ],
  defaults: { length: 50, color: "#f59e0b" },
  summary: (params) => String(params.length),
  compute(ctx, params) {
    const length = len(params.length, 50);
    return { lines: [{ id: "sma", title: `SMA ${length}`, color: String(params.color), width: 2, values: sma(closes(ctx.bars), length) }] };
  },
};

export const bollingerIndicator: IndicatorDefinition = {
  id: "bollinger",
  name: "Bollinger Bands",
  kind: "standard",
  description: "A moving average of the close with bands a number of standard deviations above and below it.",
  inputs: [
    { key: "length", label: "Length", type: "number", min: 2, max: 500, step: 1 },
    { key: "mult", label: "Standard deviations", type: "number", min: 0.1, max: 10, step: 0.1 },
    { key: "basisColor", label: "Basis", type: "color", lines: ["basis"] },
    { key: "bandColor", label: "Bands", type: "color", lines: ["upper", "lower"] },
  ],
  defaults: { length: 20, mult: 2, basisColor: "#ff6d00", bandColor: "#2962ff" },
  summary: (params) => `${params.length} · ${params.mult}`,
  compute(ctx, params) {
    const length = len(params.length, 20);
    const mult = Number(params.mult) || 2;
    const values = closes(ctx.bars);
    const basis = sma(values, length);
    const dev = stdev(values, length);
    const band = (sign: 1 | -1) => basis.map((b, i) => (b === null || dev[i] === null ? null : b + sign * mult * (dev[i] as number)));
    return {
      lines: [
        { id: "basis", title: "Basis", color: String(params.basisColor), width: 1, values: basis },
        { id: "upper", title: "Upper", color: String(params.bandColor), width: 1, values: band(1) },
        { id: "lower", title: "Lower", color: String(params.bandColor), width: 1, values: band(-1) },
      ],
    };
  },
};

export const volumeIndicator: IndicatorDefinition = {
  id: "volume",
  name: "Volume",
  kind: "standard",
  pane: "own",
  description: "Each candle's volume as a column, coloured by whether the candle closed up or down, with its moving average.",
  inputs: [
    { key: "maOn", label: "Moving average", type: "boolean" },
    { key: "maLength", label: "Average length", type: "number", min: 1, max: 500, step: 1 },
    { key: "upColor", label: "Up", type: "color" },
    { key: "downColor", label: "Down", type: "color" },
    { key: "maColor", label: "Average", type: "color", lines: ["ma"] },
  ],
  defaults: { maOn: true, maLength: 20, upColor: "#26a69a", downColor: "#ef5350", maColor: "#2962ff" },
  summary: (params) => (params.maOn ? `MA ${params.maLength}` : ""),
  compute(ctx, params) {
    const { bars } = ctx;
    const up = withAlpha(String(params.upColor), 0.55);
    const down = withAlpha(String(params.downColor), 0.55);
    const volumes = bars.map((b) => b.volume);
    const lines: PlotLine[] = [
      { id: "volume", title: "Volume", color: up, style: "histogram", values: volumes, colors: bars.map((b) => (b.close >= b.open ? up : down)), precision: 0 },
    ];
    if (params.maOn !== false) {
      const length = len(params.maLength, 20);
      lines.push({ id: "ma", title: `MA ${length}`, color: String(params.maColor), width: 1, values: sma(volumes, length), precision: 0 });
    }
    return { lines };
  },
};

export const rsiIndicator: IndicatorDefinition = {
  id: "rsi",
  name: "RSI",
  kind: "standard",
  pane: "own",
  description: "Relative strength index of the close, Wilder's way, with its 70 and 30 levels.",
  inputs: [
    { key: "length", label: "Length", type: "number", min: 1, max: 200, step: 1 },
    { key: "upper", label: "Upper level", type: "number", min: 50, max: 100, step: 1 },
    { key: "lower", label: "Lower level", type: "number", min: 0, max: 50, step: 1 },
    { key: "maOn", label: "Moving average", type: "boolean" },
    { key: "maLength", label: "Average length", type: "number", min: 1, max: 200, step: 1 },
    { key: "color", label: "RSI", type: "color", lines: ["rsi"] },
    { key: "maColor", label: "Average", type: "color", lines: ["ma"] },
  ],
  defaults: { length: 14, upper: 70, lower: 30, maOn: false, maLength: 14, color: "#7e57c2", maColor: "#f59e0b" },
  summary: (params) => String(params.length),
  compute(ctx, params) {
    const length = len(params.length, 14);
    const values = rsi(closes(ctx.bars), length);
    const lines: PlotLine[] = [{ id: "rsi", title: `RSI ${length}`, color: String(params.color), width: 2, values, precision: 2 }];
    if (params.maOn === true)
      lines.push({ id: "ma", title: "MA", color: String(params.maColor), width: 1, values: smaOf(values, len(params.maLength, 14)), precision: 2 });
    const muted = withAlpha(ctx.palette.muted, 0.7);
    return {
      lines,
      guides: [
        { price: Number(params.upper) || 70, color: muted, dashed: true },
        { price: 50, color: withAlpha(ctx.palette.muted, 0.35), dashed: true },
        { price: Number(params.lower) || 30, color: muted, dashed: true },
      ],
    };
  },
};

/** An SMA of a series that starts with gaps */
function smaOf(values: (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const first = values.findIndex((v) => v !== null);
  if (first < 0) return out;
  const tail = sma(values.slice(first) as number[], length);
  for (let i = 0; i < tail.length; i++) out[first + i] = tail[i];
  return out;
}

export const macdIndicator: IndicatorDefinition = {
  id: "macd",
  name: "MACD",
  kind: "standard",
  pane: "own",
  description: "The gap between a fast and a slow EMA of the close, its signal line, and the histogram between them.",
  inputs: [
    { key: "fast", label: "Fast length", type: "number", min: 1, max: 200, step: 1 },
    { key: "slow", label: "Slow length", type: "number", min: 1, max: 400, step: 1 },
    { key: "signal", label: "Signal length", type: "number", min: 1, max: 200, step: 1 },
    { key: "macdColor", label: "MACD", type: "color", lines: ["macd"] },
    { key: "signalColor", label: "Signal", type: "color", lines: ["signal"] },
  ],
  defaults: { fast: 12, slow: 26, signal: 9, macdColor: "#2962ff", signalColor: "#ff6d00" },
  summary: (params) => `${params.fast} ${params.slow} ${params.signal}`,
  compute(ctx, params) {
    const values = closes(ctx.bars);
    const fast = ema(values, len(params.fast, 12));
    const slow = ema(values, len(params.slow, 26));
    const macd = fast.map((f, i) => (f === null || slow[i] === null ? null : f - (slow[i] as number)));
    const signal = emaOf(macd, len(params.signal, 9));
    const hist = macd.map((m, i) => (m === null || signal[i] === null ? null : m - (signal[i] as number)));
    // TradingView's four shades: above zero growing or falling, below zero falling or growing
    const colors = hist.map((h, i) => {
      if (h === null) return null;
      const before = hist[i - 1] ?? h;
      return h >= 0 ? (h >= before ? "#26a69a" : "#b2dfdb") : h <= before ? "#ff5252" : "#ffcdd2";
    });
    return {
      lines: [
        { id: "hist", title: "Histogram", color: "#26a69a", style: "histogram", values: hist, colors },
        { id: "macd", title: "MACD", color: String(params.macdColor), width: 2, values: macd },
        { id: "signal", title: "Signal", color: String(params.signalColor), width: 2, values: signal },
      ],
      guides: [{ price: 0, color: withAlpha(ctx.palette.muted, 0.4), dashed: true }],
    };
  },
};

export const atrIndicator: IndicatorDefinition = {
  id: "atr",
  name: "ATR",
  kind: "standard",
  pane: "own",
  description: "Average true range: how far price usually travels in a candle, Wilder's way.",
  inputs: [
    { key: "length", label: "Length", type: "number", min: 1, max: 200, step: 1 },
    { key: "color", label: "Color", type: "color", lines: ["atr"] },
  ],
  defaults: { length: 14, color: "#ef5350" },
  summary: (params) => String(params.length),
  compute(ctx, params) {
    const length = len(params.length, 14);
    return { lines: [{ id: "atr", title: `ATR ${length}`, color: String(params.color), width: 2, values: atr(ctx.bars, length) }] };
  },
};

export const prevDayIndicator: IndicatorDefinition = {
  id: "prev-day",
  name: "Previous Day High & Low",
  kind: "standard",
  description: "Yesterday's high and low (and its close if asked) across today, the trading day running from the 18:00 ET open.",
  inputs: [
    { key: "close", label: "Previous close", type: "boolean" },
    { key: "highColor", label: "High", type: "color", lines: ["pdh"] },
    { key: "lowColor", label: "Low", type: "color", lines: ["pdl"] },
    { key: "closeColor", label: "Close", type: "color", lines: ["pdc"] },
  ],
  defaults: { close: false, highColor: "#22ab94", lowColor: "#f23645", closeColor: "#9e9e9e" },
  compute(ctx, params) {
    const { bars, timeframe } = ctx;
    if (isDateBar(timeframe) || !bars.length) return {};
    const days = bars.map((b) => tradeDay(b.time));
    const high: (number | null)[] = new Array(bars.length).fill(null);
    const low: (number | null)[] = new Array(bars.length).fill(null);
    const close: (number | null)[] = new Array(bars.length).fill(null);
    const breaks: number[] = [];
    let prev: { h: number; l: number; c: number } | null = null;
    let cur = { h: -Infinity, l: Infinity, c: 0 };
    for (let i = 0; i < bars.length; i++) {
      if (i > 0 && days[i] !== days[i - 1]) {
        prev = cur;
        cur = { h: -Infinity, l: Infinity, c: 0 };
        breaks.push(i);
      }
      const b = bars[i];
      cur = { h: Math.max(cur.h, b.high), l: Math.min(cur.l, b.low), c: b.close };
      if (prev) {
        high[i] = prev.h;
        low[i] = prev.l;
        close[i] = prev.c;
      }
    }
    const lines: PlotLine[] = [
      { id: "pdh", title: "PDH", color: String(params.highColor), width: 1, values: high, breaks },
      { id: "pdl", title: "PDL", color: String(params.lowColor), width: 1, values: low, breaks },
    ];
    if (params.close === true) lines.push({ id: "pdc", title: "PDC", color: String(params.closeColor), width: 1, dashed: true, values: close, breaks });
    const last = bars.length - 1;
    const drawings: Drawing[] = [];
    for (const line of lines) {
      const v = line.values[last];
      if (v !== null && v !== undefined) drawings.push({ kind: "label", x: last + 1, y: v, text: line.title, color: line.color, align: "left", size: 10, bold: false });
    }
    return { lines, drawings, rightPadding: 4 };
  },
};

export const openingRangeIndicator: IndicatorDefinition = {
  id: "opening-range",
  name: "Opening Range",
  kind: "standard",
  description: "The high and low of the first minutes from New York's 09:30 open, carried across the rest of the session.",
  inputs: [
    { key: "start", label: "Opens at (ET)", type: "time" },
    { key: "minutes", label: "Range minutes", type: "number", min: 1, max: 240, step: 1 },
    { key: "until", label: "Carried until (ET)", type: "time" },
    { key: "mid", label: "Middle line", type: "boolean" },
    { key: "color", label: "Color", type: "color", lines: ["orh", "orl", "orm"] },
  ],
  defaults: { start: "09:30", minutes: 15, until: "16:00", mid: true, color: "#2962ff" },
  summary: (params) => `${params.minutes}m`,
  compute(ctx, params) {
    const { bars, timeframe } = ctx;
    const minutes = len(params.minutes, 15);
    const start = parseClock(String(params.start ?? "09:30")) ?? 570;
    const until = parseClock(String(params.until ?? "16:00")) ?? 960;
    const barMinutes = timeframeSeconds(timeframe) / 60;
    // The range needs candles inside it
    if (isDateBar(timeframe) || barMinutes > minutes) return {};
    const end = start + minutes;
    const high: (number | null)[] = new Array(bars.length).fill(null);
    const low: (number | null)[] = new Array(bars.length).fill(null);
    const mid: (number | null)[] = new Array(bars.length).fill(null);
    const breaks: number[] = [];
    let day = -1;
    let range: { h: number; l: number } | null = null;
    let formed = false;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const m = etMinuteOfDay(b.time);
      const d = tradeDay(b.time);
      if (d !== day) {
        day = d;
        range = null;
        formed = false;
      }
      if (m >= start && m < end) {
        range = range ? { h: Math.max(range.h, b.high), l: Math.min(range.l, b.low) } : { h: b.high, l: b.low };
        continue;
      }
      if (range && m >= end && m < until) {
        if (!formed) {
          formed = true;
          breaks.push(i);
        }
        high[i] = range.h;
        low[i] = range.l;
        mid[i] = (range.h + range.l) / 2;
      }
    }
    const color = String(params.color);
    const lines: PlotLine[] = [
      { id: "orh", title: "OR high", color, width: 1, values: high, breaks },
      { id: "orl", title: "OR low", color, width: 1, values: low, breaks },
    ];
    if (params.mid !== false) lines.push({ id: "orm", title: "OR mid", color: withAlpha(color, 0.5), width: 1, dashed: true, values: mid, breaks });
    return { lines };
  },
};

interface SessionDef {
  key: string;
  name: string;
  start: number;
  end: number;
}

/** The sessions' hours in New York time: Asia 20:00-00:00, London 02:00-05:00, New York 09:30-16:00 */
const SESSIONS: SessionDef[] = [
  { key: "asia", name: "Asia", start: 20 * 60, end: 24 * 60 },
  { key: "london", name: "London", start: 2 * 60, end: 5 * 60 },
  { key: "ny", name: "NY", start: 9 * 60 + 30, end: 16 * 60 },
];

export const sessionLevelsIndicator: IndicatorDefinition = {
  id: "session-levels",
  name: "Session Highs & Lows",
  kind: "standard",
  description: "Asia's (20:00-00:00 ET), London's (02:00-05:00) and New York's (09:30-16:00) highs and lows, each drawn on until price trades through it.",
  inputs: [
    { key: "days", label: "Days shown", type: "number", min: 1, max: 10, step: 1 },
    { key: "asia", label: "Asia", type: "boolean" },
    { key: "london", label: "London", type: "boolean" },
    { key: "ny", label: "New York", type: "boolean" },
    { key: "taken", label: "Keep levels already taken", type: "boolean", hint: "Off: a level goes once price trades through it." },
    { key: "asiaColor", label: "Asia", type: "color", group: "Colours" },
    { key: "londonColor", label: "London", type: "color", group: "Colours" },
    { key: "nyColor", label: "New York", type: "color", group: "Colours" },
  ],
  defaults: { days: 2, asia: true, london: true, ny: true, taken: true, asiaColor: "#ab47bc", londonColor: "#26a69a", nyColor: "#ff9800" },
  compute(ctx, params) {
    const { bars, timeframe } = ctx;
    if (isDateBar(timeframe) || timeframeSeconds(timeframe) > 3600 || !bars.length) return {};
    const lastDay = tradeDay(bars[bars.length - 1].time);
    const firstDay = lastDay - len(params.days, 2) + 1;
    const last = bars.length - 1;
    const drawings: Drawing[] = [];
    for (const s of SESSIONS) {
      if (params[s.key] === false) continue;
      const color = String(params[`${s.key}Color`]);
      // Each day's session: its bars' first and last index and its high and low with the bars that made them
      const found = new Map<number, { from: number; to: number; h: number; l: number }>();
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        const d = tradeDay(b.time);
        if (d < firstDay) continue;
        const m = etMinuteOfDay(b.time);
        if (m < s.start || m >= s.end) continue;
        const was = found.get(d);
        found.set(d, was ? { ...was, to: i, h: Math.max(was.h, b.high), l: Math.min(was.l, b.low) } : { from: i, to: i, h: b.high, l: b.low });
      }
      for (const run of found.values()) {
        for (const side of ["h", "l"] as const) {
          const price = run[side];
          // Taken by the first candle after the session through it
          let takenAt: number | null = null;
          for (let i = run.to + 1; i <= last; i++) {
            if (side === "h" ? bars[i].high > price : bars[i].low < price) {
              takenAt = i;
              break;
            }
          }
          if (takenAt !== null && params.taken === false) continue;
          const to = takenAt ?? last;
          const label = `${s.name} ${side === "h" ? "H" : "L"}`;
          drawings.push({
            kind: "line",
            x1: run.from,
            x2: to,
            y1: price,
            y2: price,
            color: withAlpha(color, takenAt === null ? 0.9 : 0.4),
            width: 1,
            dash: takenAt === null ? [] : [3, 3],
            label,
            labelColor: withAlpha(color, takenAt === null ? 0.95 : 0.5),
            ...(takenAt === null ? { labelAt: "after" as const } : {}),
          });
        }
      }
    }
    return { drawings, rightPadding: drawings.length ? 6 : 0 };
  },
};
