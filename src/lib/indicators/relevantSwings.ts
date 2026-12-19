import { FOUR_HOURS, fourHourCandles, fourHourSwings, type FourHourSwing } from "../levels/fourHourSwings";
import { engagedRead, swingTests, usualDay, type SwingTest } from "../levels/reactions";
import {
  nearestEachSide,
  readRelevant,
  swingBodyOf,
  type BodyChoice,
  type DayCandle,
  type RelevantRead,
  type RelevantSwing,
  type TakenSwing,
} from "../levels/relevantSwings";
import { aggregateBars } from "../market/aggregate";
import { firstAtOrAfter } from "../market/replay";
import { formatPrice, type SymbolInfo } from "../market/symbols";
import { barWallClock, formatClock, formatMonthDay, tradeDay } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { fadeColor, resolveColor, withAlpha, type ChartPalette, type Drawing, type IndicatorDefinition, type Params } from "./types";

// AMTrades' daily relevant swings on the chart (3 Dec 2026): each standing relevant high and low a line from the wick of the candle that made it to just
// past price, "RH" or "RL" where it starts, in purple, 2px and dashed with its price on the scale as the trader set them
// there; one today has traded through amber, its tag today's read so far on 5m ("watching", "FTM ↑", "Manip ↓"); those
// taken in the last few days faint, to the candle that took them. The engine is src/lib/levels/relevantSwings.ts.
//
// The 4H relevant swings too (11 Dec 2026: every relevant swing on the daily and 4H, cleanly
// displayed; src/lib/levels/fourHourSwings.ts): on charts of 4H or less, each standing one a thinner, lighter line
// from its candle, "4H RH" or "4H RL" where it starts. One at a daily relevant swing's price is the daily's line alone.
// The daily look back is a setting (30 days, his week's; 60 or 120 show older untaken ones).
//
// The daily candles are the market's own (held while it is on), with days the chart's bars hold where those do not reach
// (an old replay); today's from the chart's bars since the 18:00 open, so a replay reads the day as it stood.

const DAY = 86_400;
/** A daily bar's trade date, whether it is stamped at midnight UTC of the date or at the 18:00 open before it */
const dayOfDaily = (bar: Bar) => tradeDay(bar.time + 12 * 3600);

const candleOf = (list: readonly Bar[], day: number): DayCandle => {
  let high = -Infinity;
  let low = Infinity;
  for (const b of list) {
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
  }
  return { day, open: list[0].open, high, low, close: list[list.length - 1].close };
};

/** The bars of trade date `day`, as [from, to), found by time */
function dayRange(bars: readonly Bar[], day: number): [number, number] {
  // The day opens at 18:00 New York the evening before: 22:00 or 23:00 UTC
  let from = firstAtOrAfter(bars, day * DAY - 3 * 3600);
  while (from < bars.length && tradeDay(bars[from].time) < day) from += 1;
  let to = from;
  while (to < bars.length && tradeDay(bars[to].time) === day) to += 1;
  return [from, to];
}

/** The complete daily candles before today (oldest first) and today's so far */
export function dailyCandles(bars: readonly Bar[], daily: readonly Bar[] | undefined, isDaily: boolean): { days: DayCandle[]; today: DayCandle | null } {
  if (!bars.length) return { days: [], today: null };
  const last = bars[bars.length - 1];
  const todayDay = isDaily ? dayOfDaily(last) : tradeDay(last.time);
  const byDay = new Map<number, DayCandle>();
  let today: DayCandle | null = null;
  if (isDaily) {
    for (const b of bars) byDay.set(dayOfDaily(b), candleOf([b], dayOfDaily(b)));
    today = byDay.get(todayDay) ?? null;
  } else {
    // The chart's own days, the first left out as it may be cut short
    let start = 0;
    let first = true;
    for (let i = 1; i <= bars.length; i++) {
      if (i < bars.length && tradeDay(bars[i].time) === tradeDay(bars[start].time)) continue;
      const day = tradeDay(bars[start].time);
      if (!first || day === todayDay) byDay.set(day, candleOf(bars.slice(start, i), day));
      first = false;
      start = i;
    }
    today = byDay.get(todayDay) ?? null;
    // The market's daily candles win for the days they hold
    for (const b of daily ?? []) {
      const day = dayOfDaily(b);
      if (day < todayDay) byDay.set(day, candleOf([b], day));
    }
  }
  byDay.delete(todayDay);
  const days = [...byDay.values()].filter((d) => d.day < todayDay).sort((a, b) => a.day - b.day);
  return { days, today };
}

/** The chart bar holding a relevant swing: its day's on a daily chart, else that day's bar that made the extreme */
function swingBar(bars: readonly Bar[], swing: RelevantSwing, isDaily: boolean): number {
  if (isDaily)
    return Math.max(
      0,
      bars.findIndex((b) => dayOfDaily(b) === swing.day),
    );
  const [from, to] = dayRange(bars, swing.day);
  let found = -1;
  for (let i = from; i < to; i++) if (found < 0 || (swing.side === 1 ? bars[i].high > bars[found].high : bars[i].low < bars[found].low)) found = i;
  return Math.max(0, found);
}

/** The bar that took a relevant swing: its day's on a daily chart, else the first bar of that day through it */
function takenBar(bars: readonly Bar[], taken: TakenSwing, isDaily: boolean): number {
  const { swing } = taken;
  if (isDaily)
    return Math.max(
      0,
      bars.findIndex((b) => dayOfDaily(b) === taken.day),
    );
  const [from, to] = dayRange(bars, taken.day);
  for (let i = from; i < to; i++) if (swing.side === 1 ? bars[i].high > swing.price : bars[i].low < swing.price) return i;
  return bars.length - 1;
}

/** "Relevant high · Fri 9 Oct" */
function swingName(swing: RelevantSwing): string {
  const weekday = new Date(swing.day * DAY * 1000).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return `Relevant ${swing.side === 1 ? "high" : "low"} · ${weekday} ${formatMonthDay(barWallClock(swing.day * DAY, "1D"))}`;
}

/**
 * Today's tests of the swings standing as it opened, read on 5m as the private app this edition came from reads them: the chart's bars built up
 * to 5m on a 1m to 5m chart, the chart's own up to 15m, none longer
 */
function todaysTests(bars: readonly Bar[], seconds: number, read: RelevantRead, usual: number): SwingTest[] {
  if (seconds > 900 || !bars.length) return [];
  if (seconds < 300 && 300 % seconds === 0) {
    // Today's bars and the day before's, for the CISD's run back into an extreme
    const todayDay = tradeDay(bars[bars.length - 1].time);
    const [from] = dayRange(bars, todayDay - 1);
    const five = aggregateBars(bars.slice(Math.min(from, bars.length - 1)) as Bar[], "5m");
    return swingTests(five, 300, five.length - 1, read.standing, usual);
  }
  return swingTests(bars, seconds, bars.length - 1, read.standing, usual);
}

const dashOf = (value: unknown): number[] | undefined => (value === "dashed" ? [6, 4] : value === "dotted" ? [2, 3] : undefined);

/** The swings' lines, tags and hovers, from the read */
export function relevantDrawings(
  bars: readonly Bar[],
  read: RelevantRead,
  tests: readonly SwingTest[],
  isDaily: boolean,
  params: Params,
  palette: ChartPalette,
  symbol: SymbolInfo,
): Drawing[] {
  const last = bars.length - 1;
  const end = last + 2;
  const color = resolveColor(params.color, palette);
  const width = Number(params.width) || 2;
  const dash = dashOf(params.dash);
  const axis = params.axis !== false;
  const large = params.tag === "large";
  const px = (n: number) => formatPrice(n, symbol);
  const clock = (t: number) => formatClock(barWallClock(t, "1m"));
  const tag = (swing: RelevantSwing, x: number, tagColor: string, story: string[], read?: string, big = large): Drawing => ({
    kind: "label",
    name: true,
    x,
    y: swing.price,
    text: `${swing.side === 1 ? "RH" : "RL"}${read ? ` · ${read}` : ""}`,
    color: tagColor,
    align: "left",
    baseline: swing.side === 1 ? "bottom" : "top",
    dy: swing.side === 1 ? -2 : 2,
    size: big ? 13 : 10,
    bold: big,
    hint: [`${swingName(swing)} · ${px(swing.price)}`, ...story],
  });
  const out: Drawing[] = [];
  const same = (a: RelevantSwing | null, b: RelevantSwing) => !!a && a.side === b.side && a.price === b.price && a.day === b.day;

  // The standing ones: all of them, or the nearest each side of price styled and the rest plain
  const swings = [...read.highs, ...read.lows];
  const styled = new Set(params.which === "nearest" ? nearestEachSide(swings, bars[last]?.close ?? 0) : swings);
  for (const swing of swings) {
    const x1 = swingBar(bars, swing, isDaily);
    const story = ["Standing: a reversal is read here, nowhere between"];
    if (same(read.draw, swing) && read.reaction)
      story.push(
        `The bias's draw ${read.bias === 1 ? "↑" : "↓"}: the nearest relevant ${swing.side === 1 ? "high" : "low"} the ${read.reaction.kind} of the ${read.reaction.swing.side === 1 ? "RH" : "RL"} ${formatMonthDay(barWallClock(read.reaction.day * DAY, "1D"))} points to`,
      );
    if (!styled.has(swing)) {
      const plain = withAlpha(palette.text, 0.6);
      out.push({ kind: "line", x1, x2: end, y1: swing.price, y2: swing.price, color: plain, width: 1 }, tag(swing, x1, plain, story, undefined, false));
      continue;
    }
    out.push(
      { kind: "line", x1, x2: end, y1: swing.price, y2: swing.price, color, width, ...(dash ? { dash } : {}), ...(axis ? { axisTag: true } : {}) },
      tag(swing, x1, color, story),
    );
  }

  // Taken ones: today's engaged in amber with its read; earlier ones faint, to the candle that took them
  const engagedColor = resolveColor(params.engagedColor, palette);
  const engagedWidth = Number(params.engagedWidth) || 2;
  const engagedDash = dashOf(params.engagedDash);
  for (const taken of read.taken) {
    const x1 = swingBar(bars, taken.swing, isDaily);
    if (taken.kind === null) {
      const { label, test } = engagedRead(taken.swing, tests);
      const story = test
        ? test.kind === "ftm"
          ? `Failed to manipulate at ${clock(test.at)}: it reads ${test.dir === 1 ? "↑" : "↓"}, carrying on through it`
          : `Manipulated at ${clock(test.at)}: back inside, it reads ${test.dir === 1 ? "↑" : "↓"}`
        : `Engaged today, ${taken.back ? "back inside" : "beyond it"} so far: watch for a failure to manipulate (an opposing candle, then a close back through)`;
      out.push(
        {
          kind: "line",
          x1,
          x2: end,
          y1: taken.swing.price,
          y2: taken.swing.price,
          color: engagedColor,
          width: engagedWidth,
          ...(engagedDash ? { dash: engagedDash } : {}),
          ...(axis ? { axisTag: true } : {}),
        },
        tag(taken.swing, x1, engagedColor, [story], label),
      );
      continue;
    }
    if (params.taken === false) continue;
    const on = formatMonthDay(barWallClock(taken.day * DAY, "1D"));
    const way = (taken.swing.side === 1) === taken.back ? "↓" : "↑";
    const story = `${taken.kind === "manipulation" ? "Swept" : "Broken"} ${on}: ${taken.kind === "manipulation" ? "closed back" : "closed through"}${taken.holds ? `, the bias ${way}` : ""}`;
    const faint = withAlpha(palette.text, taken.holds ? 0.5 : 0.3);
    out.push(
      { kind: "line", x1, x2: taken.holds ? end : takenBar(bars, taken, isDaily), y1: taken.swing.price, y2: taken.swing.price, color: faint, width: 1, dash: [4, 3] },
      tag(taken.swing, x1, withAlpha(palette.muted, taken.holds ? 0.8 : 0.5), [story], undefined, false),
    );
  }
  return out;
}

const TF_NAMES: Record<string, string> = { "1h": "1H", "30m": "30m", "15m": "15m" };

/**
 * The 15m candles of trade date `day`: the market's own (held while the bodies are on), else built from the chart's bars
 * where they fit a 15m whole (an old replay)
 */
function quartersOf(day: number, held: readonly Bar[] | undefined, bars: readonly Bar[], seconds: number): readonly Bar[] {
  if (held?.length) {
    const [from, to] = dayRange(held, day);
    if (to > from) return held.slice(from, to);
  }
  if (seconds > 900 || 900 % seconds !== 0) return [];
  const [from, to] = dayRange(bars, day);
  return to > from ? aggregateBars(bars.slice(from, to) as Bar[], "15m") : [];
}

/**
 * The body each standing relevant swing is targeted at (since 5 Nov 2026: the 1H body is the usual
 * target for the corresponding RL or RH, the 30m's where the 1H candle is a giant wick;
 * `swingBodyOf`): a faint dashed line in the swing's colour from its candle to just past price, "1H body" (or "30m body",
 * "15m body") just past its right end, each timeframe's body on hover
 */
export function bodyDrawings(
  bars: readonly Bar[],
  read: RelevantRead,
  quarters: readonly Bar[] | undefined,
  seconds: number,
  isDaily: boolean,
  params: Params,
  palette: ChartPalette,
  symbol: SymbolInfo,
): Drawing[] {
  const last = bars.length - 1;
  const end = last + 2;
  const choice = (["auto", "1h", "30m", "15m"].includes(String(params.bodyTf)) ? params.bodyTf : "auto") as BodyChoice;
  const swings = [...read.highs, ...read.lows];
  const styled = new Set(params.which === "nearest" ? nearestEachSide(swings, bars[last]?.close ?? 0) : swings);
  const px = (n: number) => formatPrice(n, symbol);
  return swings.flatMap((swing): Drawing[] => {
    const body = swingBodyOf(swing, quartersOf(swing.day, quarters, bars, isDaily ? Infinity : seconds), symbol.tickSize, choice);
    if (!body) return [];
    const color = fadeColor(styled.has(swing) ? resolveColor(params.color, palette) : palette.text, 0.4);
    const x1 = swingBar(bars, swing, isDaily);
    const high = swing.side === 1;
    const name = TF_NAMES[body.tf] ?? body.tf;
    const stepped = choice === "auto" && body.tf !== "1h";
    const wicky = body.read
      .slice(
        0,
        body.read.findIndex((r) => r.tf === body.tf),
      )
      .map((r) => TF_NAMES[r.tf] ?? r.tf);
    return [
      { kind: "line", x1, x2: end, y1: body.price, y2: body.price, color, width: 1, dash: [3, 3] },
      {
        kind: "label",
        name: true,
        x: end,
        y: body.price,
        text: `${name} body`,
        color: fadeColor(palette.muted, 0.7),
        align: "left",
        baseline: "middle",
        dx: 4,
        size: 9,
        bold: false,
        hint: [
          `${name} body of the ${high ? "RH" : "RL"} · ${px(body.price)} · ${px(Math.abs(swing.price - body.price))} inside the ${high ? "high" : "low"}`,
          ...(stepped ? [`The ${wicky.join(" and ")} candle${wicky.length > 1 ? "s are" : " is"} mostly wick, so the line steps down`] : []),
          ...body.read.map((r) => `${TF_NAMES[r.tf] ?? r.tf} body ${px(r.price)} · wick ${Math.round(r.wick * 100)}% of the candle`),
        ],
      },
    ];
  });
}

/** "4H relevant high · Thu 4 Dec 06:00" */
function fourName(swing: FourHourSwing): string {
  const clock = barWallClock(swing.time, "1m");
  const weekday = new Date(swing.time * 1000).toLocaleDateString("en-US", { weekday: "short", timeZone: "America/New_York" });
  return `4H relevant ${swing.side === 1 ? "high" : "low"} · ${weekday} ${formatMonthDay(clock)} ${formatClock(clock)}`;
}

/**
 * The standing 4H relevant swings: each a line from the chart bar that made it (the chart's left edge for one older
 * than its bars) to just past price. `daily` are the prices the daily swings already draw, which are left to them.
 */
export function fourHourDrawings(
  bars: readonly Bar[],
  swings: readonly FourHourSwing[],
  daily: readonly number[],
  seconds: number,
  params: Params,
  palette: ChartPalette,
  symbol: SymbolInfo,
): Drawing[] {
  const last = bars.length - 1;
  const end = last + 2;
  const color = resolveColor(params.fourColor, palette);
  const width = Number(params.fourWidth) || 1;
  const dash = dashOf(params.fourDash);
  const axis = params.fourAxis === true;
  const close = bars[last]?.close ?? 0;
  const half = symbol.tickSize / 2;
  const own = swings.filter((s) => !daily.some((p) => Math.abs(p - s.price) < half));
  const shown =
    params.which === "nearest"
      ? own.filter((s) => {
          const side = own.filter((o) => o.side === s.side && (s.side === 1 ? o.price >= close : o.price <= close));
          return side.length > 0 && s.price === (s.side === 1 ? Math.min(...side.map((o) => o.price)) : Math.max(...side.map((o) => o.price)));
        })
      : own;
  return shown.flatMap((swing): Drawing[] => {
    // The chart bar of its candle that made the extreme; before the chart's bars, the left edge
    const from = firstAtOrAfter(bars, swing.time);
    let x1 = 0;
    if (from < bars.length && bars[from].time < swing.time + FOUR_HOURS && (from > 0 || bars[0].time <= swing.time + seconds)) {
      x1 = from;
      for (let i = from; i < bars.length && bars[i].time < swing.time + FOUR_HOURS; i++)
        if (swing.side === 1 ? bars[i].high > bars[x1].high : bars[i].low < bars[x1].low) x1 = i;
    }
    return [
      { kind: "line", x1, x2: end, y1: swing.price, y2: swing.price, color, width, ...(dash ? { dash } : {}), ...(axis ? { axisTag: true } : {}) },
      {
        kind: "label",
        name: true,
        x: x1,
        y: swing.price,
        text: swing.side === 1 ? "4H RH" : "4H RL",
        color,
        align: "left",
        baseline: swing.side === 1 ? "bottom" : "top",
        dy: swing.side === 1 ? -2 : 2,
        size: 9,
        bold: false,
        hint: [`${fourName(swing)} · ${formatPrice(swing.price, symbol)}`, "Standing: no 4H candle has traded through it since"],
      },
    ];
  });
}

/** The read is worked out again only when the days, today's range or the bars' tail change */
let memo: { key: string; read: RelevantRead; usual: number } | null = null;

export const relevantSwingsIndicator: IndicatorDefinition = {
  id: "relevant-swings",
  name: "Relevant Swings",
  kind: "community",
  description:
    "AMTrades' daily relevant swings: the daily highs and lows at the extremes of the range, still standing, with nothing near them further out. Possible draws on liquidity, where a reversal is read. One today has traded through turns amber with the day's read on 5m: watching, a failure to manipulate (FTM) or a manipulation. The 4H relevant swings are drawn the same way, thinner, on charts of 4H or less.",
  inputs: [
    {
      key: "which",
      label: "Draw",
      type: "select",
      options: [
        { value: "all", label: "Every relevant swing" },
        { value: "nearest", label: "The nearest each side (the rest plain)" },
      ],
    },
    { key: "taken", label: "Swings taken in the last few days, faint", type: "boolean" },
    {
      key: "lookback",
      label: "Daily look back",
      type: "select",
      hint: "How far back an untaken daily swing still counts. 30 days is the current range; longer shows older ones too",
      options: [
        { value: "30", label: "30 days" },
        { value: "60", label: "60 days" },
        { value: "120", label: "120 days" },
      ],
    },
    { key: "fourH", label: "4H relevant swings", type: "boolean", group: "4H", hint: "On charts of 4H or less. One at a daily swing's price is drawn once, as the daily" },
    { key: "fourColor", label: "Colour", type: "color", allowAuto: true, group: "4H" },
    { key: "fourWidth", label: "Width", type: "select", group: "4H", options: [1, 2, 3, 4].map((w) => ({ value: String(w), label: `${w}px` })) },
    {
      key: "fourDash",
      label: "Line",
      type: "select",
      group: "4H",
      options: [
        { value: "solid", label: "Solid" },
        { value: "dashed", label: "Dashed" },
        { value: "dotted", label: "Dotted" },
      ],
    },
    { key: "fourAxis", label: "Prices on the price scale", type: "boolean", group: "4H" },
    { key: "color", label: "Colour", type: "color", allowAuto: true, group: "Standing" },
    { key: "width", label: "Width", type: "select", group: "Standing", options: [1, 2, 3, 4].map((w) => ({ value: String(w), label: `${w}px` })) },
    {
      key: "dash",
      label: "Line",
      type: "select",
      group: "Standing",
      options: [
        { value: "solid", label: "Solid" },
        { value: "dashed", label: "Dashed" },
        { value: "dotted", label: "Dotted" },
      ],
    },
    { key: "axis", label: "Prices on the price scale", type: "boolean", group: "Standing" },
    {
      key: "tag",
      label: "RH and RL",
      type: "select",
      group: "Standing",
      options: [
        { value: "small", label: "Small" },
        { value: "large", label: "Large and bold" },
      ],
    },
    {
      key: "body",
      label: "Each swing's body",
      type: "boolean",
      group: "Body",
      hint: "A faint line at the body of the candle that made the swing: the 1H's, or the 30m's or 15m's where the 1H candle is mostly wick",
    },
    {
      key: "bodyTf",
      label: "Body of",
      type: "select",
      group: "Body",
      options: [
        { value: "auto", label: "Auto (1H, stepping down past a giant wick)" },
        { value: "1h", label: "The 1H candle" },
        { value: "30m", label: "The 30m candle" },
        { value: "15m", label: "The 15m candle" },
      ],
    },
    { key: "engagedColor", label: "Colour", type: "color", allowAuto: true, group: "Engaged today" },
    { key: "engagedWidth", label: "Width", type: "select", group: "Engaged today", options: [1, 2, 3, 4].map((w) => ({ value: String(w), label: `${w}px` })) },
    {
      key: "engagedDash",
      label: "Line",
      type: "select",
      group: "Engaged today",
      options: [
        { value: "solid", label: "Solid" },
        { value: "dashed", label: "Dashed" },
        { value: "dotted", label: "Dotted" },
      ],
    },
  ],
  defaults: {
    which: "all",
    taken: true,
    color: "#9333ea",
    width: "2",
    dash: "dashed",
    axis: true,
    tag: "small",
    engagedColor: "#f59e0b",
    engagedWidth: "2",
    engagedDash: "dashed",
    body: true,
    bodyTf: "auto",
    lookback: "30",
    fourH: true,
    fourColor: "#c084fc",
    fourWidth: "1",
    fourDash: "dashed",
    fourAxis: false,
  },
  alsoReads(chart, params) {
    const tfs: Timeframe[] = params.body !== false ? ["1D", "15m"] : ["1D"];
    // The 4H candles older than the chart's own bars reach, on charts that show the 4H swings
    if (params.fourH !== false && chart !== "1D" && chart !== "1W" && timeframeSeconds(chart) <= FOUR_HOURS) tfs.push("4h");
    return tfs.filter((tf) => tf !== chart);
  },
  compute(ctx, given) {
    const { bars, timeframe } = ctx;
    if (!bars.length || timeframe === "1W") return {};
    // One added before a setting existed (the 4H lines' look, the look back) reads that setting's default
    const params: Params = { ...relevantSwingsIndicator.defaults, ...given };
    const isDaily = timeframe === "1D";
    const seconds = isDaily ? DAY : timeframeSeconds(timeframe);
    const { days, today } = dailyCandles(bars, ctx.also?.["1D"], isDaily);
    if (days.length < 5) return {};
    const lastDay = days[days.length - 1];
    const lookback = [30, 60, 120].includes(Number(params.lookback)) ? Number(params.lookback) : 30;
    const key = `${ctx.symbol.symbol}:${lookback}:${days.length}:${days[0].day}:${lastDay.day}:${lastDay.high}:${lastDay.low}:${today ? `${today.high}:${today.low}:${today.close}` : ""}`;
    if (memo?.key !== key) memo = { key, read: readRelevant(days, today, lookback), usual: usualDay(days) };
    const { read, usual } = memo;
    const tests = read.taken.some((t) => t.kind === null) ? todaysTests(bars, seconds, read, usual) : [];
    const drawings = relevantDrawings(bars, read, tests, isDaily, params, ctx.palette, ctx.symbol);
    if (params.fourH !== false && !isDaily && seconds <= FOUR_HOURS) {
      const { closed, forming } = fourHourCandles(bars, seconds, timeframe === "4h" ? undefined : ctx.also?.["4h"], ctx.now !== undefined);
      // The daily swings' own prices (standing, and the one engaged today) are theirs to draw
      const daily = [...read.highs, ...read.lows, ...read.taken.filter((t) => t.kind === null).map((t) => t.swing)].map((s) => s.price);
      drawings.push(...fourHourDrawings(bars, fourHourSwings(closed, forming), daily, seconds, params, ctx.palette, ctx.symbol));
    }
    if (params.body === false) return { drawings, rightPadding: 3 };
    const quarters = timeframe === "15m" ? bars : ctx.also?.["15m"];
    drawings.push(...bodyDrawings(bars, read, quarters, seconds, isDaily, params, ctx.palette, ctx.symbol));
    // Room past the last candle for the bodies' names
    return { drawings, rightPadding: 9 };
  },
};
