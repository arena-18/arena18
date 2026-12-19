import { pairsOf } from "../htf/panels";
import { formatPrice } from "../market/symbols";
import { bucketStart, tradeDay } from "../market/time";
import { isDateBar, timeframeSeconds, type Bar } from "../market/types";
import { pairedSmts, type SwingSmt } from "../smt/swingSmt";
import { withAlpha, type Drawing, type IndicatorDefinition, type Params, type TableCell, type TableOutput } from "./types";
import { modelMarks } from "./boom/chartModel";

// Day map (4 Dec 2026, the trader showed a clean TradingView chart and asked for everything on it): the day's levels
// named in small grey at the right (PDH, PDL, their EQ, the week's and the day's opens, the ADR from today's low and
// high), the 18:00 open and the day's 4H opens as lines down the chart, today's fair value gaps as soft boxes, swing SMTs
// against the compared markets as thin lines named by the market that parted ways, a table of which markets have taken
// PDH and PDL, the ADR and today's range against it, and the market and timeframe as a faint watermark. The look follows
// the picture; the rules are this app's readings of what it shows (EQ the middle of yesterday's range, ADR+ today's low
// plus the average range, the 4H opens from 18:00, gaps from today's open). No one else's name or words are copied.
// Since 15 Dec 2026 (asked for, with a picture of Boom° on the chart) it also draws Boom°'s model: its CISD lines, the
// IC-CISD dots and the C2, C3 and C4 zones (boom/chartModel.ts, athenav135's Boom°, MPL-2.0), each with a switch.

/** Today's opens and gaps reach back this many bars at most (a 1m chart's day is 1,380) */
const DAY_REACH = 2000;
/** SMTs are read over the newest bars only, an earlier swing found up to SMT_HOURS back (his 3m YM: 3.5 hours) */
const SMT_REACH = 400;
const SMT_HOURS = 10;

/**
 * The markets an SMT is read against: the index triad among ES, NQ and YM as his YM chart names them ("NQ/ES"), the
 * Russell against ES and NQ (this app's guess); others the app's pairs
 */
const SMT_PAIRS: Record<string, string[]> = {
  YM: ["NQ", "ES"],
  NQ: ["ES", "YM"],
  ES: ["NQ", "YM"],
  RTY: ["NQ", "ES"],
  MYM: ["MNQ", "MES"],
  MNQ: ["MES", "MYM"],
  MES: ["MNQ", "MYM"],
  M2K: ["MNQ", "MES"],
};
export const smtPairsOf = (symbol: string): string[] => SMT_PAIRS[symbol] ?? pairsOf(symbol);
/** Gaps smaller than this share of a usual candle's range are left out */
const GAP_LEAST = 0.5;
/** Bars past the last candle the levels run to, and their names sit after */
const LEVEL_PAST = 3;

const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const on = (value: unknown) => value !== false;

interface Day {
  key: number;
  first: number;
  last: number;
  high: number;
  low: number;
  highAt: number;
  lowAt: number;
  open: number;
}

/** The trading days (from 18:00) in the bars, oldest first */
export function tradingDays(bars: readonly Bar[]): Day[] {
  const days: Day[] = [];
  // A trading day starts at 18:00 New York time, always on the hour, so the day is worked out once an hour of bars
  // (10 Dec 2026: once a bar, it was a good part of a live 1m chart's time)
  let hour = NaN;
  let key = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const h = Math.floor(b.time / 3600);
    if (h !== hour) [hour, key] = [h, tradeDay(b.time)];
    const day = days[days.length - 1];
    if (!day || day.key !== key) {
      days.push({ key, first: i, last: i, high: b.high, low: b.low, highAt: i, lowAt: i, open: b.open });
      continue;
    }
    day.last = i;
    if (b.high > day.high) [day.high, day.highAt] = [b.high, i];
    if (b.low < day.low) [day.low, day.lowAt] = [b.low, i];
  }
  return days;
}

/** The average range of the complete days before today, the newest `count` of them; null with none */
export function averageRange(days: readonly Day[], count: number): number | null {
  const done = days.slice(0, -1).slice(-count);
  // The oldest day may start partway through the loaded bars: left out when there are others
  const whole = done.length > 1 ? done.slice(1) : done;
  if (!whole.length) return null;
  return whole.reduce((sum, d) => sum + (d.high - d.low), 0) / whole.length;
}

/** The week's opening bar (Sunday 18:00, the first bar of Monday's trade date or the week's first): its index */
export function weekOpenIndex(bars: readonly Bar[], days: readonly Day[]): number | null {
  if (!days.length) return null;
  const monday = (day: number) => day - ((((day + 4) % 7) + 7 + 6) % 7);
  const week = monday(days[days.length - 1].key);
  const first = days.find((d) => monday(d.key) === week);
  return first ? first.first : null;
}

export interface DayGap {
  bull: boolean;
  /** The gap's first candle, and the candle that traded through it (null while open) */
  from: number;
  to: number | null;
  top: number;
  bottom: number;
}

/**
 * Fair value gaps from bar `from` on: three candles with the first's high below the third's low (or the reverse), each
 * until the first later candle that trades back into it (as his chart ends a box), else on to now
 */
export function dayGaps(bars: readonly Bar[], from: number, least: number): DayGap[] {
  const out: DayGap[] = [];
  for (let i = Math.max(1, from + 1); i + 1 < bars.length; i++) {
    const a = bars[i - 1];
    const c = bars[i + 1];
    for (const bull of [true, false]) {
      const top = bull ? c.low : a.low;
      const bottom = bull ? a.high : c.high;
      if (top - bottom < least || top <= bottom) continue;
      let to: number | null = null;
      for (let k = i + 2; k < bars.length; k++) {
        if (bull ? bars[k].low <= top : bars[k].high >= bottom) {
          to = k;
          break;
        }
      }
      out.push({ bull, from: i - 1, to, top, bottom });
    }
  }
  return out;
}

/** The names of the markets that parted ways with this one at an SMT */
export function smtNames(smt: SwingSmt, own: string): string {
  const others = smt.took.some((t) => t.name === own) ? smt.held : smt.took;
  return others
    .map((m) => m.name)
    .filter((n) => n !== own)
    .join("/");
}

export const dayMapIndicator: IndicatorDefinition = {
  id: "day-map",
  name: "Day map: levels & SMTs",
  kind: "community",
  description:
    "A clean chart's map of the day: PDH, PDL and their EQ, the week's and day's opens, the ADR from today's low and high, the 18:00 and 4H opens down the chart, today's gaps, swing SMTs against the compared markets, which markets took PDH and PDL, and a watermark. Also the candle model from athenav135's Boom° (MPL-2.0): a 4H candle (1H on a 1m chart) sweeping the one before, its CISD lines and dots, and the C2, C3 and C4 zones.",
  inputs: [
    { key: "smt", label: "Swing SMTs", type: "boolean", group: "SMTs" },
    { key: "smtNames", label: "Name the market that parted ways", type: "boolean", group: "SMTs" },
    { key: "smtCount", label: "SMTs shown", type: "number", min: 1, max: 20, step: 1, group: "SMTs" },
    { key: "smtRun", label: "Keep SMTs price has run through", type: "boolean", group: "SMTs" },
    { key: "smtColor", label: "Colour", type: "color", group: "SMTs" },
    { key: "pd", label: "PDH and PDL", type: "boolean", group: "Levels" },
    { key: "eq", label: "EQ (the middle of yesterday's range)", type: "boolean", group: "Levels" },
    { key: "wo", label: "Week open (WO)", type: "boolean", group: "Levels" },
    { key: "do", label: "Day open (D.O., 18:00)", type: "boolean", group: "Levels" },
    { key: "adr", label: "ADR from today's low and high", type: "boolean", group: "Levels" },
    { key: "adrDays", label: "ADR over the last days", type: "number", min: 3, max: 60, step: 1, group: "Levels" },
    { key: "levelColor", label: "Colour", type: "color", allowAuto: true, group: "Levels" },
    { key: "openLine", label: "18:00 open down the chart", type: "boolean", group: "Lines down the chart" },
    { key: "fourHour", label: "The day's 4H opens", type: "boolean", group: "Lines down the chart" },
    { key: "fourHourColor", label: "4H colour", type: "color", group: "Lines down the chart" },
    { key: "gaps", label: "Today's fair value gaps", type: "boolean", group: "Gaps" },
    { key: "gapCount", label: "Gaps shown, newest", type: "number", min: 1, max: 20, step: 1, group: "Gaps" },
    { key: "gapColor", label: "Colour", type: "color", group: "Gaps" },
    { key: "cisd", label: "CISD lines", type: "boolean", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "cisdDots", label: "CISD dots (the swing each protects)", type: "boolean", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "czones", label: "C3 and C4 zones", type: "boolean", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "czoneColor", label: "Zones' colour", type: "color", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "cnames", label: "Name them: C2, C3, C4", type: "boolean", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "modelBull", label: "Bullish", type: "color", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "modelBear", label: "Bearish", type: "color", group: "C2 · C3 · C4 (Boom°'s model)" },
    { key: "sweeps", label: "PDH / PDL taken, by market", type: "boolean", group: "Tables" },
    { key: "range", label: "ADR and today's range", type: "boolean", group: "Tables" },
    { key: "mark", label: "Market and timeframe watermark", type: "boolean", group: "Watermark" },
    { key: "title", label: "Title", type: "text", placeholder: "Your words, at the top", group: "Watermark" },
    { key: "subtitle", label: "Line under it", type: "text", placeholder: "Optional", group: "Watermark" },
  ],
  defaults: {
    smt: true,
    smtNames: true,
    smtCount: 6,
    smtRun: false,
    smtColor: "#56c1dc",
    pd: true,
    eq: true,
    wo: true,
    do: true,
    adr: true,
    adrDays: 14,
    levelColor: "auto",
    openLine: true,
    fourHour: true,
    fourHourColor: "#f0a43a",
    gaps: true,
    gapCount: 4,
    gapColor: "#56c1dc",
    cisd: true,
    cisdDots: true,
    czones: true,
    // Light grey either way (15 Dec 2026, asked for), so a zone reads apart from the gaps' blue
    czoneColor: "#9a9aa4",
    cnames: true,
    modelBull: "#2f5fd0",
    modelBear: "#b22833",
    sweeps: true,
    range: true,
    mark: true,
    title: "",
    subtitle: "",
  },
  relatedSymbols: (symbol) => smtPairsOf(symbol.symbol),
  compute(ctx, params: Params) {
    const { bars, symbol, timeframe, palette } = ctx;
    if (bars.length < 5) return {};
    const drawings: Drawing[] = [];
    const tables: TableOutput[] = [];
    const last = bars.length - 1;
    const muted = params.levelColor && params.levelColor !== "auto" ? String(params.levelColor) : palette.muted;
    const smtColor = String(params.smtColor || "#56c1dc");
    const intraday = !isDateBar(timeframe);
    const pairs = smtPairsOf(symbol.symbol).filter((p) => ctx.related?.[p]?.length);

    // Swing SMTs: a thin line between this market's two swings, named under (over) its middle by the market that parted ways
    if (on(params.smt) && pairs.length) {
      const reach = Math.max(40, Math.ceil((SMT_HOURS * 3600) / (intraday ? timeframeSeconds(timeframe) : 86400)));
      const from = Math.max(0, bars.length - SMT_REACH);
      const found = pairedSmts(
        bars,
        pairs.map((name) => ({ name, bars: ctx.related![name] })),
        symbol.symbol,
        from,
        reach,
      );
      const shown = found.filter((s) => on(params.smtRun) || !s.voided).slice(-Math.max(1, num(params.smtCount, 6)));
      for (const s of shown) {
        const color = s.voided ? withAlpha(smtColor, 0.4) : smtColor;
        drawings.push({ kind: "line", smt: true, x1: s.a, y1: s.aPrice, x2: s.b, y2: s.bPrice, color, width: 1 });
        const names = smtNames(s, symbol.symbol);
        if (on(params.smtNames) && names)
          drawings.push({
            kind: "label",
            smt: true,
            x: (s.a + s.b) / 2,
            // At the line's middle, under it at the lows and over it at the highs
            y: (s.aPrice + s.bPrice) / 2,
            text: names,
            color,
            size: 8,
            bold: false,
            align: "center",
            baseline: s.dir === 1 ? "top" : "bottom",
            dy: s.dir === 1 ? 4 : -4,
            hint: [
              `SMT at the ${s.dir === 1 ? "lows" : "highs"}`,
              `Took the earlier swing: ${s.took.map((m) => m.name).join(", ")}`,
              `Held it: ${s.held.map((m) => m.name).join(", ")}`,
              ...(s.voided ? ["Price has since run through it"] : []),
            ],
          });
      }
    }

    if (!intraday) return { drawings };
    const days = tradingDays(bars);
    const today = days[days.length - 1];
    const yesterday = days.length > 1 ? days[days.length - 2] : null;
    const end = last + LEVEL_PAST;
    const names: { price: number; text: string; color: string }[] = [];
    const level = (from: number, price: number, color: string, dash: number[] | undefined, text: string) => {
      drawings.push({ kind: "line", x1: from, y1: price, x2: end, y2: price, color, width: 1, dash });
      names.push({ price, text, color });
    };
    const solid = withAlpha(muted, 0.85);
    const faint = withAlpha(muted, 0.6);
    const dotted = [1, 3];

    if (yesterday) {
      if (on(params.pd)) {
        level(yesterday.highAt, yesterday.high, solid, undefined, "PDH");
        level(yesterday.lowAt, yesterday.low, solid, undefined, "PDL");
      }
      if (on(params.eq)) level(yesterday.first, (yesterday.high + yesterday.low) / 2, faint, dotted, "EQ");
    }
    if (on(params.wo)) {
      const wo = weekOpenIndex(bars, days);
      if (wo !== null) level(wo, bars[wo].open, faint, dotted, "WO");
    }
    if (on(params.do)) level(today.first, today.open, faint, dotted, "D.O.");
    const adr = averageRange(days, Math.round(num(params.adrDays, 14)));
    if (on(params.adr) && adr !== null) {
      const dashed = [5, 4];
      level(today.first, today.low + adr, withAlpha(muted, 0.45), dashed, "ADR+");
      level(today.first, today.high - adr, withAlpha(muted, 0.45), dashed, "ADR−");
    }
    // The names after the lines' ends, small; names at one price share a line
    const merged = new Map<string, { price: number; text: string; color: string }>();
    for (const n of names) {
      const key = formatPrice(n.price, symbol);
      const was = merged.get(key);
      merged.set(key, was ? { ...was, text: `${was.text} · ${n.text}` } : n);
    }
    for (const n of merged.values())
      drawings.push({
        kind: "label",
        name: true,
        x: end,
        y: n.price,
        text: n.text,
        color: n.color,
        size: 9,
        bold: false,
        align: "left",
        baseline: "middle",
        dx: 4,
        capCentre: true,
      });

    // Lines down the chart: the 18:00 open, and the day's 4H opens after it
    const first = Math.max(today.first, bars.length - DAY_REACH);
    if (on(params.openLine))
      drawings.push({
        kind: "line",
        vertical: true,
        x1: today.first,
        y1: today.open,
        x2: today.first,
        y2: today.open,
        color: withAlpha(muted, 0.55),
        width: 1,
        dash: [1, 3],
      });
    if (on(params.fourHour) && timeframeSeconds(timeframe) < 4 * 3600) {
      const fourColor = withAlpha(String(params.fourHourColor || "#f0a43a"), 0.6);
      for (let i = first + 1; i < bars.length; i++) {
        if (bucketStart(bars[i].time, "4h") === bucketStart(bars[i - 1].time, "4h")) continue;
        drawings.push({ kind: "line", vertical: true, x1: i, y1: bars[i].open, x2: i, y2: bars[i].open, color: fourColor, width: 1, dash: [3, 3] });
      }
    }

    // Today's fair value gaps: soft boxes from their first candle to the candle that traded through them, or on to now
    if (on(params.gaps)) {
      const recent = bars.slice(-50);
      const usual = recent.reduce((sum, b) => sum + (b.high - b.low), 0) / recent.length;
      const fill = withAlpha(String(params.gapColor || "#56c1dc"), 0.28);
      const gaps = dayGaps(bars, first, Math.max(symbol.tickSize, usual * GAP_LEAST)).slice(-Math.max(1, num(params.gapCount, 4)));
      for (const g of gaps) drawings.push({ kind: "box", role: "gap", x1: g.from, x2: g.to ?? last + 1, top: g.top, bottom: g.bottom, fill, behind: true });
    }

    // Boom°'s model: its CISD lines and dots and the C2, C3 and C4 zones. A switch absent from a Day map saved before
    // reads as on, like the rest
    drawings.push(
      ...modelMarks(bars, timeframe, symbol, {
        cisd: on(params.cisd),
        dots: on(params.cisdDots),
        zones: on(params.czones),
        names: on(params.cnames),
        bull: String(params.modelBull || "#2f5fd0"),
        bear: String(params.modelBear || "#b22833"),
        zone: String(params.czoneColor || "#9a9aa4"),
        ink: withAlpha(palette.text, 0.85),
      }),
    );

    // Which markets have taken PDH and PDL today
    if (on(params.sweeps) && yesterday) {
      const markets = [{ name: symbol.symbol, days }, ...pairs.map((name) => ({ name, days: tradingDays(ctx.related![name]) }))];
      const cell = (taken: boolean | null): TableCell =>
        taken === null ? { text: "–", color: palette.muted } : taken ? { text: "✓", color: "#22ab94" } : { text: "✗", color: "#f23645" };
      const read = (list: Day[], high: boolean): boolean | null => {
        const t = list[list.length - 1];
        const y = list[list.length - 2];
        if (!t || !y || t.key !== today.key) return null;
        return high ? t.high > y.high : t.low < y.low;
      };
      tables.push({
        position: "top-right",
        size: 9,
        align: "center",
        rows: [
          [{ text: "" }, ...markets.map((m) => ({ text: m.name, color: palette.muted }))],
          [{ text: "PDH", color: palette.muted }, ...markets.map((m) => cell(read(m.days, true)))],
          [{ text: "PDL", color: palette.muted }, ...markets.map((m) => cell(read(m.days, false)))],
        ],
      });
    }

    // The ADR, and today's range against it
    if (on(params.range) && adr !== null) {
      const cdr = today.high - today.low;
      tables.push({
        position: "bottom-right",
        size: 9,
        rows: [
          [{ text: "ADR", color: palette.muted }, { text: `${formatPrice(adr, symbol)} pts` }],
          [{ text: "CDR", color: palette.muted }, { text: `${formatPrice(cdr, symbol)} pts (${Math.round((cdr / adr) * 1000) / 10}%)` }],
        ],
      });
    }

    // The watermark: the market and timeframe at the foot, the trader's own words at the top
    if (on(params.mark))
      tables.push({
        position: "bottom-center",
        background: "none",
        size: 12,
        align: "center",
        rows: [[{ text: `${symbol.symbol} ${timeframe.toUpperCase()}`, color: withAlpha(palette.muted, 0.7) }]],
      });
    const title = String(params.title ?? "").trim();
    const subtitle = String(params.subtitle ?? "").trim();
    if (title || subtitle)
      tables.push({
        position: "top-center",
        background: "none",
        align: "center",
        size: 15,
        rows: [
          ...(title ? [[{ text: title, bold: true, color: withAlpha(palette.text, 0.85) }]] : []),
          ...(subtitle ? [[{ text: subtitle, color: withAlpha(palette.muted, 0.85) }]] : []),
        ],
      });

    return { drawings, tables, rightPadding: LEVEL_PAST + 6 };
  },
};
