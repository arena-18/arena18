import { bucketStart } from "../market/time";
import { isDateBar, timeframeSeconds, type Bar } from "../market/types";
import { buildProfile, rowBand, type Profile, type RowsLayout } from "../market/volumeProfile";
import {
  closedSessions,
  cutsSessions,
  developingSession,
  sessionIndexes,
  sessionTimeframe,
  type DevelopMode,
  type SessionKind,
  type SessionWindow,
} from "../market/sessionProfiles";
import { resolveColor, withAlpha, type ChartLevel, type Drawing, type IndicatorContext, type IndicatorDefinition, type Params, type VolumeColumn } from "./types";

// Session volume profiles (24 Oct 2026, from a video, "Volume Profile Trade Setups in ANY SESSION":
// "We get these levels from 4 profiles"): last week's, the overnight's and New York's most recently closed profiles, each's
// POC, VAH and VAL carried on as dotted lines named as on his chart (PW POC, OVAH, PD VAL), and the profile developing now,
// drawn as a histogram with its own lines (his "confirmation" tool). The sessions are his; the profiles are this app's
// volume profile (src/lib/market/volumeProfile.ts, TradingView's rules where they are known), read from the timeframe one
// step below the chart's, at most 30m (sessionTimeframe). His win rate is his claim; nothing here tests it. In his forex
// video the previous day is the whole day, 5pm to 5pm (the 17:00 settlement): "Previous day reads" sets it so.
// His "NY Session" video (25 Oct 2026, "Volume Profile: The NY Session Game Changing Setup", asked for to start a
// prop run with) uses the overnight profile alone (18:00 to 09:29), VAH and VAL blue and the POC red on his chart, and trades
// the first tap of each in New York: a closed profile's lines can take colours by level and be solid, and the first bar to
// touch each after its session ended can be marked ("1st"). The NY Overnight Profile below is this indicator set so.
// The overnight's levels stand out (25 Oct 2026: in the chart's text colour, thin and dotted, "my eyes tend to
// not notice them"): magenta by default, 2px and solid, named on filled tags at the right edge and tagged on the price
// scale ("The overnight's levels stand out", on).

/** The overnight's colour by default (it followed the chart's text colour until 25 Oct 2026, white on a dark chart) */
export const OVERNIGHT_COLOR = "#e040fb";

/**
 * The developing histogram beside price (25 Oct 2026: drawn over its session from 18:00, 30% of the whole day
 * wide, it covered every candle of the evening; it should be seen without covering the candles):
 * this many bars past the last candle before it starts, and the room kept past it for the edge's names
 */
const BESIDE_GAP = 2;
const BESIDE_LABELS = 10;

const NAMES: Record<SessionKind, { poc: string; vah: string; val: string }> = {
  week: { poc: "PW POC", vah: "PW VAH", val: "PW VAL" },
  overnight: { poc: "OPOC", vah: "OVAH", val: "OVAL" },
  ny: { poc: "PD POC", vah: "PD VAH", val: "PD VAL" },
  day: { poc: "PD POC", vah: "PD VAH", val: "PD VAL" },
};

/**
 * A histogram is drawn row by row, as TradingView draws its profiles, up to this many bands (a profile read a tick a row
 * over a wide week is grouped beyond it). 160 until 24 Oct 2026, when Cammy Capital's FRVP was found finer than
 * these: a week of MES at a tick a row came out about eight ticks a band
 */
const MAX_BANDS = 1000;

/** A source of bars: the finer ones (cut at a replay's moment, as they run on live) or the chart's own */
export interface Source {
  bars: readonly Bar[];
  seconds: number;
  until: number | null;
}

/** Closed sessions' profiles, kept: they do not change, and a week of minutes is thousands of bars */
const memo = new Map<string, Profile | null>();
const MEMO_KEEP = 64;

export function profileOf(symbol: string, source: Source, window: SessionWindow, span: [number, number], tick: number, params: Params): Profile | null {
  const [start, end] = span;
  const tail = source.bars[end - 1];
  const inputs = { layout: String(params.layout) as RowsLayout, rowSize: Number(params.rowSize), valueArea: Number(params.valueArea) };
  const key = [symbol, source.seconds, window.start, window.end, inputs.layout, inputs.rowSize, inputs.valueArea, start, end, source.bars[start].time, tail.time, tail.volume, tail.high, tail.low].join(":");
  if (memo.has(key)) return memo.get(key)!;
  const profile = buildProfile(source.bars, start, end, tick, inputs);
  memo.set(key, profile);
  if (memo.size > MEMO_KEEP) memo.delete(memo.keys().next().value!);
  return profile;
}

/** The finer bars first, then the chart's own where its bars fall on the sessions' edges */
export function sourcesOf(ctx: IndicatorContext): Source[] {
  const out: Source[] = [];
  if (ctx.lower) out.push({ bars: ctx.lower.bars, seconds: timeframeSeconds(ctx.lower.timeframe), until: ctx.now ?? null });
  const seconds = timeframeSeconds(ctx.timeframe);
  // The chart's bars are the replay's already
  if (!isDateBar(ctx.timeframe) && cutsSessions(seconds)) out.push({ bars: ctx.bars, seconds, until: null });
  return out;
}

/** A session's profile from the first source holding all of it, or null */
export function readSession(ctx: IndicatorContext, sources: Source[], window: SessionWindow, params: Params): Profile | null {
  for (const source of sources) {
    const span = sessionIndexes(source.bars, source.seconds, window, source.until);
    if (span) return profileOf(ctx.symbol.symbol, source, window, span, ctx.symbol.tickSize, params);
  }
  return null;
}

/**
 * The first bar from `from` that touches a price (its low at or under it and its high at or over it, half a tick either
 * way): a level's first tap after its session ended; null while none has
 */
export function firstTapIndex(bars: readonly Bar[], from: number, price: number, tick: number): number | null {
  const near = tick / 2;
  for (let i = Math.max(0, from); i < bars.length; i++) if (bars[i].low <= price + near && bars[i].high >= price - near) return i;
  return null;
}

const tapClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });

/** The first of the chart's bars at or after the one a moment falls in; bars.length when none is */
function indexAt(bars: readonly Bar[], time: number, timeframe: IndicatorContext["timeframe"]): number {
  const at = bucketStart(time, timeframe);
  let [lo, hi] = [0, bars.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time >= at) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Where a histogram goes: from a bar, its longest row so many bars long, or held to the screen (shares of its width) */
type HistogramPlace =
  | { left: number; width: number }
  /** Held to the screen: rows from `from` rightwards, or with `rightEdge` leftwards from it (shares of the chart's width) */
  | { screen: { from: number; width: number; rightEdge?: number }; at: number };

/**
 * A profile's histogram behind the candles, from its place to the right, in at most MAX_BANDS bands, the value area's at
 * `alphas[0]` and the rest at `alphas[1]`
 */
function histogramOf(profile: Profile, place: HistogramPlace, color: string, alphas: [number, number]): Drawing[] {
  const rows = profile.up.length;
  const group = Math.max(1, Math.ceil(rows / MAX_BANDS));
  const bands: { low: number; high: number; total: number; inValue: boolean }[] = [];
  for (let r0 = 0; r0 < rows; r0 += group) {
    const r1 = Math.min(rows - 1, r0 + group - 1);
    let total = 0;
    for (let r = r0; r <= r1; r++) total += profile.up[r] + profile.down[r];
    const middle = Math.round((r0 + r1) / 2);
    bands.push({ low: rowBand(profile, r0).low, high: rowBand(profile, r1).high, total, inValue: middle >= profile.vaLow && middle <= profile.vaHigh });
  }
  const largest = Math.max(0, ...bands.map((b) => b.total));
  if (largest <= 0) return [];
  return bands
    .filter((band) => band.total > 0)
    .map((band) => {
      const share = band.total / largest;
      const at =
        "screen" in place
          ? {
              x1: place.at,
              x2: place.at,
              pinned:
                place.screen.rightEdge !== undefined
                  ? { from: place.screen.rightEdge - share * place.screen.width, to: place.screen.rightEdge }
                  : { from: place.screen.from, to: place.screen.from + share * place.screen.width },
            }
          : { x1: place.left, x2: place.left + share * place.width };
      return {
        kind: "box" as const,
        ...at,
        top: band.high,
        bottom: band.low,
        fill: withAlpha(color, band.inValue ? alphas[0] : alphas[1]),
        behind: true,
      };
    });
}

export const sessionProfilesIndicator: IndicatorDefinition = {
  id: "sessionProfiles",
  name: "Session Volume Profiles",
  description:
    "Last week's (Sun 18:00 → Fri 17:00), the overnight's (18:00 → 09:30) and the previous day's (New York's 09:30 → 16:00, or the whole day 18:00 → 17:00) POC, VAH and VAL carried on, each's histogram over its candles, and the profile developing now.",
  inputs: [
    { key: "week", label: "Last week (PW)", type: "boolean", group: "Profiles", hint: "Sunday 18:00 to Friday 17:00, the week before this one" },
    { key: "overnight", label: "Overnight (O)", type: "boolean", group: "Profiles", hint: "18:00 to 09:30, the last one closed" },
    {
      key: "overnightForming",
      label: "Before the bell, the overnight so far",
      type: "boolean",
      group: "Profiles",
      hint: "From 18:00 to 09:30 the overnight forming now, its lines named \"so far\", where it was the last one closed: Cammy draws it to 09:29 before the open",
    },
    { key: "ny", label: "Previous day (PD)", type: "boolean", group: "Profiles", hint: "The last one closed, read as below" },
    {
      key: "pdSession",
      label: "Previous day reads",
      type: "select",
      group: "Profiles",
      options: [
        { value: "ny", label: "New York's session (09:30 → 16:00)" },
        { value: "day", label: "The whole day (18:00 → 17:00, the 5pm settlement)" },
      ],
    },
    { key: "developing", label: "Developing", type: "boolean", group: "Profiles", hint: "The session trading now, as a histogram with its own lines" },
    { key: "poc", label: "POC", type: "boolean", group: "Levels" },
    { key: "vah", label: "VAH", type: "boolean", group: "Levels" },
    { key: "val", label: "VAL", type: "boolean", group: "Levels" },
    { key: "valueArea", label: "Value area volume (%)", type: "number", min: 1, max: 100, step: 1, group: "Levels" },
    {
      key: "lineStyle",
      label: "Lines",
      type: "select",
      group: "Levels",
      options: [
        { value: "dotted", label: "Dotted" },
        { value: "solid", label: "Solid" },
      ],
    },
    {
      key: "linesRun",
      label: "Lines run",
      type: "select",
      group: "Levels",
      options: [
        { value: "chart", label: "Across the chart" },
        { value: "strip", label: "In the strip by the price scale" },
      ],
      hint: "In the strip they stay off the candles, over Volume Profile · Right where it is on",
    },
    { key: "stripFrom", label: "The strip starts at (% of the chart)", type: "number", min: 40, max: 95, step: 1, group: "Levels", hint: "75 lines up with Volume Profile · Right's default width" },
    {
      key: "overnightBold",
      label: "The overnight's levels stand out",
      type: "boolean",
      group: "Levels",
      hint: "Its POC, VAH and VAL 2px and solid, named on filled tags at the right edge and tagged on the price scale",
    },
    {
      key: "firstTaps",
      label: "Mark each level's first tap",
      type: "boolean",
      group: "Levels",
      hint: "The first bar to touch a level after its session ended: the overnight's from 09:30, the tap Cammy Capital trades",
    },
    {
      key: "layout",
      label: "Rows layout",
      type: "select",
      group: "Levels",
      options: [
        { value: "ticks", label: "Ticks per row" },
        { value: "rows", label: "Number of rows" },
      ],
    },
    { key: "rowSize", label: "Row size", type: "number", min: 1, max: 1000, step: 1, group: "Levels", hint: "1000 rows as Cammy Capital's FRVP; a tick a row reads every price; TradingView's own default is 24 rows" },
    { key: "weekHist", label: "Last week's", type: "boolean", group: "Histograms", hint: "Over last week's candles, in its colour" },
    { key: "overnightHist", label: "The overnight's", type: "boolean", group: "Histograms" },
    { key: "nyHist", label: "The previous day's", type: "boolean", group: "Histograms" },
    {
      key: "histPlace",
      label: "Where",
      type: "select",
      group: "Histograms",
      options: [
        { value: "screen", label: "At the chart's left edge" },
        { value: "right", label: "At the right, beside Volume Profile · Right" },
        { value: "session", label: "Over their own candles" },
      ],
      hint: "At the left edge they stay in view wherever the chart is scrolled, beside the candles you are trading (the 1m chart's overnight is about 930 candles wide); over their own candles they sit where they traded",
    },
    { key: "histScreenWidth", label: "Width at the left edge (% of the chart)", type: "number", min: 5, max: 60, step: 5, group: "Histograms" },
    {
      key: "histStrength",
      label: "Bars' strength (%)",
      type: "number",
      min: 5,
      max: 100,
      step: 5,
      group: "Histograms",
      hint: "Lower for fainter bars, the developing one too; the lines stay as they are",
    },
    { key: "histRightWidth", label: "Width at the right (% of the chart)", type: "number", min: 4, max: 30, step: 1, group: "Histograms" },
    {
      key: "histRightEdge",
      label: "At the right, ending at (% of the chart)",
      type: "number",
      min: 30,
      max: 100,
      step: 1,
      group: "Histograms",
      hint: "62 sits just left of Volume Profile · Right and its overnight bars at their defaults; 97 with Volume Profile · Right off",
    },
    { key: "devWidth", label: "Width over its own candles (% of the session)", type: "number", min: 5, max: 100, step: 5, group: "Histograms" },
    {
      key: "devSession",
      label: "Develops in",
      type: "select",
      group: "Developing",
      options: [
        { value: "ny", label: "New York (09:30 → 16:00)" },
        { value: "any", label: "New York and the overnight" },
        { value: "day", label: "The whole day (18:00 → 17:00)" },
      ],
    },
    { key: "devHistogram", label: "Histogram", type: "boolean", group: "Developing" },
    {
      key: "devPlace",
      label: "Where",
      type: "select",
      group: "Developing",
      options: [
        { value: "beside", label: "Beside price, in room of its own" },
        { value: "session", label: "Over its own candles" },
      ],
      hint: "Beside price the chart keeps room for it past the last candle, so it never covers one; over its own candles it starts at the session's first bar",
    },
    { key: "devBars", label: "Width beside price (bars)", type: "number", min: 10, max: 200, step: 5, group: "Developing" },
    {
      key: "devKeep",
      label: "Keep the last session up while nothing develops",
      type: "boolean",
      group: "Developing",
      hint: "Evenings and weekends: the last session that developed, as it ended",
    },
    {
      key: "levelColors",
      label: "Level colours",
      type: "select",
      group: "Colours",
      options: [
        { value: "profile", label: "Each profile its own" },
        { value: "level", label: "By level: VAH and VAL, POC" },
      ],
    },
    { key: "levelVaColor", label: "VAH and VAL (by level)", type: "color", group: "Colours" },
    { key: "levelPocColor", label: "POC (by level)", type: "color", group: "Colours" },
    { key: "weekColor", label: "Last week", type: "color", group: "Colours" },
    { key: "overnightColor", label: "Overnight", type: "color", allowAuto: true, group: "Colours" },
    { key: "nyColor", label: "Previous day", type: "color", group: "Colours" },
    { key: "devColor", label: "Developing histogram", type: "color", group: "Colours" },
    { key: "devVaColor", label: "Developing VAH and VAL", type: "color", group: "Colours" },
    { key: "devPocColor", label: "Developing POC", type: "color", group: "Colours" },
  ],
  defaults: {
    week: true,
    overnight: true,
    overnightForming: false,
    ny: true,
    pdSession: "ny",
    developing: true,
    poc: true,
    vah: true,
    val: true,
    valueArea: 70,
    // Cammy Capital's FRVP, 1000 rows (24 Oct 2026; a tick a row before, finer than his on a wide week)
    layout: "rows",
    rowSize: 1000,
    weekHist: true,
    overnightHist: true,
    nyHist: true,
    // At the chart's left edge (25 Oct 2026: on a laptop, panning across to see the nodes)
    histPlace: "screen",
    histRightWidth: 10,
    histStrength: 100,
    histRightEdge: 62,
    linesRun: "chart",
    stripFrom: 75,
    histScreenWidth: 20,
    devWidth: 30,
    lineStyle: "dotted",
    overnightBold: true,
    firstTaps: false,
    levelColors: "profile",
    // TradingView's FRVP colours, as on Cammy Capital's chart
    levelVaColor: "#2962ff",
    levelPocColor: "#f23645",
    devSession: "ny",
    devHistogram: true,
    devPlace: "beside",
    devBars: 30,
    devKeep: true,
    weekColor: "#ff9800",
    overnightColor: OVERNIGHT_COLOR,
    nyColor: "#f9a825",
    devColor: "#4caf50",
    devVaColor: "#2962ff",
    devPocColor: "#f23645",
  },
  summary(params) {
    const on = (["week", "overnight", "ny"] as const).filter((k) => params[k]).map((k) => ({ week: "PW", overnight: "O", ny: "PD" })[k]);
    return [...on, ...(params.developing ? ["dev"] : [])].join(" · ");
  },
  lowerTimeframe(chart) {
    return sessionTimeframe(chart);
  },
  compute(ctx, params) {
    const bars = ctx.bars;
    if (!bars.length) return {};
    const now = ctx.now ?? Date.now() / 1000;
    const sources = sourcesOf(ctx);
    const drawings: Drawing[] = [];
    const levels: ChartLevel[] = [];
    const which = (["poc", "vah", "val"] as const).filter((k) => params[k]);
    // Histograms only where a session spans several bars
    const histograms = !isDateBar(ctx.timeframe);
    const widthOf = (window: SessionWindow) => Math.max(3, ((window.end - window.start) / timeframeSeconds(ctx.timeframe)) * (Number(params.devWidth) / 100));
    // Where a session's histogram starts, half a bar before its first bar; null where the chart's bars do not reach it
    const leftOf = (window: SessionWindow) => (bars[0].time <= window.start ? indexAt(bars, window.start, ctx.timeframe) - 0.5 : null);
    const lastOf = (kind: SessionKind) => {
      for (const window of closedSessions(kind, now)) {
        const profile = readSession(ctx, sources, window, params);
        if (profile) return { kind, window, profile };
      }
      return null;
    };

    // The previous day: New York's session, or the whole day (5pm to 5pm)
    const pd: SessionKind = String(params.pdSession) === "day" ? "day" : "ny";
    // The session developing now, or while nothing develops (evenings, weekends) the last one that did, kept up as it ended
    const mode: DevelopMode = (["any", "day"] as const).find((m) => m === String(params.devSession)) ?? "ny";
    const developing = params.developing && histograms ? developingSession(now, mode) : null;
    const live = developing ? readSession(ctx, sources, developing, params) : null;
    const keptKinds: SessionKind[] = mode === "day" ? ["day"] : mode === "any" ? ["ny", "overnight"] : ["ny"];
    const kept =
      params.developing && params.devKeep && histograms && !live
        ? (keptKinds
            .map(lastOf)
            .filter((s) => s !== null)
            .sort((a, b) => b!.window.end - a!.window.end)[0] ?? null)
        : null;

    // The closed sessions' levels, from the end of each to the right edge, named there (levels at one price share a line),
    // and each's histogram over its own candles in its colour
    const lines = new Map<number, { price: number; names: string[]; color: string; from: number; forming: boolean; bold: boolean }>();
    // Every histogram's strength (26 Oct 2026, asked for to make the bars fainter); the lines stay as they are
    const strength = Math.min(1, Math.max(0.05, Number(params.histStrength ?? 100) / 100));
    const faint = ([inside, outside]: [number, number]): [number, number] => [inside * strength, outside * strength];
    const atRight = String(params.histPlace) === "right";
    const onScreen = String(params.histPlace) !== "session" && !atRight;
    // At the right (26 Oct 2026, moved beside Volume Profile · Right): laid out once all are known, the
    // most recent nearest the price scale, each ending where the one to its right begins
    const rightQueue: { profile: Profile; color: string; column: VolumeColumn }[] = [];
    const screenWidth = Math.min(0.6, Math.max(0.05, Number(params.histScreenWidth) / 100 || 0.2));
    let screenAt = 0;
    const byLevel = String(params.levelColors) === "level";
    const levelColor = (level: "poc" | "vah" | "val", profileColor: string) =>
      byLevel ? resolveColor(level === "poc" ? params.levelPocColor : params.levelVaColor, ctx.palette) : profileColor;
    for (const slot of ["week", "overnight", "ny"] as const) {
      if (!params[slot]) continue;
      // The previous day's slot reads the session chosen for it
      const kind = slot === "ny" ? pd : slot;
      // Before the bell, the overnight forming now where asked (to 09:29, as Cammy draws it before the open)
      const formingWindow = slot === "overnight" && params.overnightForming ? developingSession(now, "any") : null;
      const formingProfile = formingWindow?.kind === "overnight" ? readSession(ctx, sources, formingWindow, params) : null;
      const session = formingWindow && formingProfile ? { kind, window: formingWindow, profile: formingProfile } : lastOf(kind);
      if (!session) continue;
      const { window, profile } = session;
      const forming = window.end > now;
      const color = resolveColor(params[`${slot}Color`], ctx.palette);
      const from = Math.min(indexAt(bars, window.end, ctx.timeframe), bars.length - 1);
      const prices = { poc: profile.pocPrice, vah: profile.vah, val: profile.val };
      // The overnight's levels stand out where asked, and so does a line it shares
      const bold = slot === "overnight" && params.overnightBold !== false;
      for (const level of which) {
        const price = prices[level];
        const name = `${NAMES[kind][level]}${forming ? " so far" : ""}`;
        const key = Math.round(price / ctx.symbol.tickSize);
        const shared = lines.get(key);
        if (shared) {
          shared.names.push(name);
          if (bold) shared.bold = true;
        } else lines.set(key, { price, names: [name], color: levelColor(level, color), from, forming, bold });
        levels.push({ price, name, rank: level === "poc" ? 2 : 3, from, color: levelColor(level, color) });
      }
      // The session kept up as the developing one is drawn once, as that
      const keptOne = kept && kept.window.start === window.start && kept.window.end === window.end;
      if (histograms && params[`${slot}Hist`] && !keptOne) {
        if (atRight) rightQueue.push({ profile, color, column: slot === "ny" ? "pd" : slot });
        else if (onScreen) {
          // At the chart's left edge, side by side in the order shown
          drawings.push(...histogramOf(profile, { screen: { from: screenAt, width: screenWidth }, at: bars.length - 1 }, color, faint([0.3, 0.12])));
          screenAt += screenWidth + 0.01;
        } else {
          const left = leftOf(window);
          if (left !== null) drawings.push(...histogramOf(profile, { left, width: widthOf(window) }, color, faint([0.3, 0.12])));
        }
      }
    }
    if (rightQueue.length) {
      const width = Math.min(0.3, Math.max(0.04, Number(params.histRightWidth ?? 10) / 100));
      let edge = Math.min(1, Math.max(0.3, Number(params.histRightEdge ?? 62) / 100));
      for (const { profile, color, column } of rightQueue.reverse()) {
        const rows = histogramOf(profile, { screen: { from: edge - width, width, rightEdge: edge }, at: bars.length - 1 }, color, faint([0.3, 0.12]));
        drawings.push(...rows.map((d) => ({ ...d, part: "volumeBars" as const, column })));
        edge -= width + 0.01;
      }
    }
    const solid = String(params.lineStyle) === "solid";
    // Option A of 26 Oct 2026, a choice since the same evening (asked for: the overnight's across the chart): the
    // levels drawn only in the strip by the price scale, the candles left clear
    const inStrip = String(params.linesRun ?? "chart") === "strip";
    const stripFrom = Math.min(0.95, Math.max(0.4, Number(params.stripFrom ?? 75) / 100));
    for (const line of lines.values()) {
      drawings.push({
        kind: "line",
        x1: line.from,
        y1: line.price,
        x2: line.from + 1,
        y2: line.price,
        color: line.bold ? line.color : withAlpha(line.color, 0.85),
        width: line.bold ? 2 : 1,
        ...(solid || line.bold ? {} : { dash: [2, 3] }),
        extendRight: true,
        label: line.names.join(" · "),
        labelColor: line.color,
        ...(line.bold ? { labelFill: true, axisTag: true } : {}),
        ...(inStrip ? { pinnedFrom: stripFrom } : {}),
      });
      // A forming overnight's levels are touched by its own bars: its first taps come from the bell
      if (!params.firstTaps || line.forming) continue;
      // Its first tap since the session ended, as the chart stands (a replay's bars stop at its moment)
      const tap = firstTapIndex(bars, line.from, line.price, ctx.symbol.tickSize);
      if (tap === null) continue;
      drawings.push({
        kind: "label",
        x: tap,
        y: line.price,
        text: "1st",
        color: line.color,
        size: 10,
        ring: line.color,
        hint: [`First tap of ${line.names.join(" · ")}`, `${tapClock.format(bars[tap].time * 1000)}, the first bar to touch it since its session ended.`],
      });
    }

    // The developing profile: its histogram beside price in room of its own (or from its first bar), its POC, VAH and VAL to
    // just past it, named there. One kept up has its lines across its own session only, as its levels carry on as the
    // closed session's
    const shown = live && developing ? { window: developing, profile: live } : kept;
    const left = shown ? leftOf(shown.window) : null;
    let room = 0;
    if (shown && left !== null) {
      const { window, profile } = shown;
      const beside = params.devHistogram && String(params.devPlace) !== "session";
      const besideWidth = Math.max(10, Math.min(200, Number(params.devBars) || 30));
      const besideLeft = bars.length - 1 + BESIDE_GAP;
      if (params.devHistogram) {
        const place = beside ? { left: besideLeft, width: besideWidth } : { left, width: widthOf(window) };
        drawings.push(...histogramOf(profile, place, String(params.devColor), faint([0.5, 0.22])));
      }
      if (beside) room = BESIDE_GAP + besideWidth + BESIDE_LABELS;
      const right = live ? (beside ? besideLeft + besideWidth : bars.length - 0.5) : indexAt(bars, window.end, ctx.timeframe) - 0.5;
      const devLines = { vah: [profile.vah, params.devVaColor], poc: [profile.pocPrice, params.devPocColor], val: [profile.val, params.devVaColor] } as const;
      for (const level of which) {
        const [price, color] = devLines[level];
        drawings.push({
          kind: "line",
          x1: left,
          y1: price,
          x2: right,
          y2: price,
          color: String(color),
          width: 1,
          ...(live ? { label: level.toUpperCase(), labelAt: "after" as const } : {}),
        });
      }
    }
    return { drawings, levels, ...(room ? { rightPadding: room } : {}) };
  },
};

/**
 * Cammy Capital's NY session profile (25 Oct 2026, his "Volume Profile: The NY Session Game Changing Setup", which the
 * trader asked for to start a prop run with): the overnight profile alone, 18:00 to 09:29, its histogram over the
 * overnight's candles, its VAH and VAL blue and its POC red as solid lines through New York, and the first tap of each
 * marked. The Session Volume Profiles indicator set so; every setting can still be changed. His trades (the first tap, 1:1
 * or the full rotation to the next level, a broken level on its retest) are the trader's to take.
 */
export const nyOvernightProfileIndicator: IndicatorDefinition = {
  ...sessionProfilesIndicator,
  id: "nyOvernightProfile",
  name: "NY Overnight Profile",
  description:
    "Cammy Capital's NY session volume profile: the overnight's (18:00 → 09:29) VAH, POC and VAL carried through New York, VAH and VAL blue, POC red, the first tap of each marked.",
  defaults: {
    ...sessionProfilesIndicator.defaults,
    week: false,
    ny: false,
    developing: false,
    weekHist: false,
    nyHist: false,
    overnightHist: true,
    lineStyle: "solid",
    firstTaps: true,
    levelColors: "level",
    overnightForming: true,
    // His histogram's blue
    overnightColor: "#2962ff",
  },
};
