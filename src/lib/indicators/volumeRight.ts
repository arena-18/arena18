import { closedSessions, developingSession, etMoment, sessionTimeframe, type SessionWindow } from "../market/sessionProfiles";
import { etCalendarDay } from "../market/time";
import { isDateBar } from "../market/types";
import { rowBand, type Profile } from "../market/volumeProfile";
import { OVERNIGHT_COLOR, readSession, sourcesOf } from "./sessionProfiles";
import { withAlpha, type ChartLevel, type Drawing, type IndicatorContext, type IndicatorDefinition, type Params, type VolumeColumn } from "./types";

// A volume profile at the chart's right edge: thin rows held to the right of price, the value area pale yellow and the
// rest grey, to try as confluence with an entry model. The
// session it reads is the trader's choice, today's from the 18:00 open by default, developing as it trades and the last
// one closed while none is; its rows are drawn behind the candles wherever the chart is scrolled, held to the screen as the
// session profiles' can be. Its POC is named the VPOC (the volume point of control), the price that traded the most.
// The reading is the FRVP's maths (volumeProfile.ts) on the finer bars the
// session profiles read (sessionTimeframe, the kept minutes in a replay).

type Reads = "day" | "overnight" | "ny" | "nyLast" | "week";

/** The session to read at `now`: the one developing, else the last one closed */
function windowOf(reads: Reads, now: number): SessionWindow | null {
  // The overnight forming until the bell, then the one that closed at 09:30 all through New York, as the session
  // profiles' OVAH, OPOC and OVAL are read (26 Oct 2026)
  if (reads === "overnight") {
    const forming = developingSession(now, "any");
    return forming?.kind === "overnight" ? forming : (closedSessions("overnight", now, 1)[0] ?? null);
  }
  // New York's last closed session, the session profiles' PD
  if (reads === "nyLast") return closedSessions("ny", now, 1)[0] ?? null;
  if (reads === "week") {
    const last = closedSessions("week", now, 1)[0];
    if (!last) return null;
    // This week, from its Sunday 18:00 open, while it trades; else the week just closed
    const sunday = etCalendarDay(last.start) + 7;
    const current = { kind: "week" as const, start: etMoment(sunday, 18 * 60), end: etMoment(sunday + 5, 17 * 60) };
    return now >= current.start && now < current.end ? current : last;
  }
  return developingSession(now, reads === "day" ? "day" : "ny") ?? closedSessions(reads, now, 1)[0] ?? null;
}

interface Column {
  /** Which profile it is, for V */
  column: VolumeColumn;
  /** Its right edge and largest row's length, as shares of the chart's width */
  right: number;
  width: number;
  poc: string;
  va: string;
  outside: string;
  /** Each colour's strength: the POC, the value area, outside it */
  alphas: [number, number, number];
}

/** The profile's rows held to the screen in a column ending at `right`, each as long as its volume against the largest */
function rowsOf(profile: Profile, column: Column, params: Params): Drawing[] {
  const totals = profile.up.map((up, r) => up + profile.down[r]);
  const largest = Math.max(0, ...totals);
  if (largest <= 0) return [];
  const thick = Number(params.thick);
  const drawings: Drawing[] = [];
  totals.forEach((total, r) => {
    if (total <= 0) return;
    const inValue = r >= profile.vaLow && r <= profile.vaHigh;
    const isPoc = Boolean(params.markPoc) && r === profile.poc;
    const [color, alpha] = isPoc ? [column.poc, column.alphas[0]] : inValue ? [column.va, column.alphas[1]] : [column.outside, column.alphas[2]];
    const band = rowBand(profile, r);
    drawings.push({
      kind: "box",
      x1: 0,
      x2: 0,
      top: band.high,
      bottom: band.low,
      fill: withAlpha(color, alpha),
      behind: true,
      pinned: { from: column.right - (total / largest) * column.width, to: column.right, ...(thick > 0 ? { thick } : {}) },
      // Shown and hidden with the other volume bars at the right (V), or by itself
      part: "volumeBars",
      column: column.column,
    });
  });
  return drawings;
}

/** Each colour's strength made fainter by a setting in percent (26 Oct 2026, asked for); 100 or absent as drawn */
const scaled = (alphas: [number, number, number], percent: unknown): [number, number, number] => {
  const k = Math.min(1, Math.max(0.05, Number(percent ?? 100) / 100));
  return [alphas[0] * k, alphas[1] * k, alphas[2] * k];
};

/** The first of the chart's bars at or after a moment, the last bar when none is */
const barAt = (ctx: IndicatorContext, time: number) => {
  const i = ctx.bars.findIndex((b) => b.time >= time);
  return i < 0 ? ctx.bars.length - 1 : i;
};

/**
 * The overnight's VAH, POC and VAL as lines across the chart (26 Oct 2026: the overnight's levels here,
 * across the chart, with this profile's tidy look): from the bell, where it closed, to the right edge, 2px and solid,
 * named on filled tags at the edge and tagged on the price scale, as the session profiles draw them. While it forms,
 * from 18:00 and named "so far"; levels at one price share a line
 */
function overnightLevels(ctx: IndicatorContext, window: SessionWindow, profile: Profile, now: number, color: string): { drawings: Drawing[]; levels: ChartLevel[] } {
  const forming = now < window.end;
  const from = barAt(ctx, forming ? window.start : window.end);
  const suffix = forming ? " so far" : "";
  const byPrice = new Map<number, string[]>();
  const tick = ctx.symbol.tickSize;
  for (const [name, price] of [
    ["OVAH", profile.vah],
    ["OPOC", profile.pocPrice],
    ["OVAL", profile.val],
  ] as const) {
    const key = Math.round(price / tick);
    byPrice.set(key, [...(byPrice.get(key) ?? []), `${name}${suffix}`]);
  }
  const drawings: Drawing[] = [];
  for (const [key, names] of byPrice) {
    const price = key * tick;
    drawings.push({
      kind: "line",
      x1: from,
      y1: price,
      x2: from + 1,
      y2: price,
      color,
      width: 2,
      extendRight: true,
      label: names.join(" · "),
      labelColor: color,
      labelFill: true,
      axisTag: true,
    });
  }
  const levels: ChartLevel[] = [
    { price: profile.vah, name: `OVAH${suffix}`, rank: 3, from, color },
    { price: profile.pocPrice, name: `OPOC${suffix}`, rank: 2, from, color },
    { price: profile.val, name: `OVAL${suffix}`, rank: 3, from, color },
  ];
  return { drawings, levels };
}

export const volumeRightIndicator: IndicatorDefinition = {
  id: "volumeRight",
  name: "Volume Profile · Right",
  description:
    "A session's volume profile held to the chart's right edge in thin rows, the value area pale yellow and the VPOC marked; the overnight's levels across the chart, and its bars beside it if asked.",
  inputs: [
    {
      key: "reads",
      label: "Reads",
      type: "select",
      options: [
        { value: "day", label: "Today, from 18:00" },
        { value: "overnight", label: "The overnight, 18:00 → 09:30 (OVAH, OPOC, OVAL)" },
        { value: "ny", label: "New York, from 09:30" },
        { value: "nyLast", label: "New York, the last closed (PD)" },
        { value: "week", label: "This week, from Sunday 18:00" },
      ],
      hint: "Developing as it trades; the last one closed while none is",
    },
    { key: "rowSize", label: "Rows", type: "number", min: 10, max: 400, step: 5, hint: "His picture has about 60" },
    { key: "valueArea", label: "Value area (%)", type: "number", min: 10, max: 100, step: 5 },
    { key: "width", label: "Width (% of the chart)", type: "number", min: 5, max: 60, step: 1, group: "Look" },
    { key: "margin", label: "Gap from the right edge (%)", type: "number", min: 0, max: 40, step: 1, group: "Look" },
    { key: "thick", label: "Row thickness (px)", type: "number", min: 0, max: 8, step: 1, group: "Look", hint: "0 fills each row" },
    { key: "strength", label: "Bars' strength (%)", type: "number", min: 5, max: 100, step: 5, group: "Look", hint: "Lower for fainter rows" },
    { key: "vaColor", label: "Value area", type: "color", group: "Look" },
    { key: "outsideColor", label: "Outside it", type: "color", group: "Look" },
    { key: "markPoc", label: "Mark the VPOC row", type: "boolean", group: "Look" },
    { key: "pocColor", label: "VPOC", type: "color", group: "Look" },
    { key: "pocLine", label: "VPOC line across the chart", type: "boolean", group: "Look" },
    {
      key: "onLevels",
      label: "Its levels across the chart",
      type: "boolean",
      group: "Overnight",
      hint: "OVAH, OPOC and OVAL from the bell (from 18:00 while it forms), on filled tags at the edge. Turn the session profiles' overnight off if both are on",
    },
    { key: "onBars", label: "Its bars beside this profile", type: "boolean", group: "Overnight", hint: "The overnight's own rows in its colour, just left of this profile" },
    { key: "onWidth", label: "Its bars' width (% of the chart)", type: "number", min: 5, max: 40, step: 1, group: "Overnight" },
    { key: "onStrength", label: "Its bars' strength (%)", type: "number", min: 5, max: 100, step: 5, group: "Overnight" },
    {
      key: "weekBars",
      label: "Last week's bars at the very right",
      type: "boolean",
      group: "Week",
      hint: "Sunday 18:00 to Friday 17:00, the week the PW levels come from, by the price scale with this profile to its left",
    },
    {
      key: "weekReads",
      label: "Reads",
      type: "select",
      group: "Week",
      options: [
        { value: "last", label: "Last week (PW)" },
        { value: "this", label: "This week so far" },
      ],
    },
    { key: "weekWidth", label: "Its bars' width (% of the chart)", type: "number", min: 5, max: 40, step: 1, group: "Week" },
    { key: "weekStrength", label: "Its bars' strength (%)", type: "number", min: 5, max: 100, step: 5, group: "Week" },
    { key: "weekColor", label: "Colour", type: "color", group: "Week" },
    { key: "onColor", label: "Colour", type: "color", group: "Overnight" },
  ],
  defaults: {
    reads: "day",
    layout: "rows",
    rowSize: 70,
    valueArea: 70,
    width: 22,
    margin: 3,
    thick: 2,
    vaColor: "#d6cf96",
    outsideColor: "#9aa0a6",
    markPoc: true,
    pocColor: "#e8b400",
    pocLine: false,
    onLevels: true,
    onBars: false,
    onWidth: 12,
    onColor: OVERNIGHT_COLOR,
    strength: 100,
    onStrength: 100,
    weekBars: true,
    weekReads: "last",
    weekWidth: 12,
    weekStrength: 100,
    weekColor: "#ff9800",
  },
  summary(params) {
    return { day: "today", overnight: "overnight", ny: "New York", nyLast: "PD", week: "this week" }[String(params.reads) as Reads] ?? "";
  },
  lowerTimeframe(chart) {
    return sessionTimeframe(chart);
  },
  compute(ctx: IndicatorContext, params) {
    if (isDateBar(ctx.timeframe) || !ctx.bars.length) return {};
    const now = ctx.now ?? Date.now() / 1000;
    const window = windowOf((String(params.reads) as Reads) ?? "day", now);
    if (!window) return {};
    const sources = sourcesOf(ctx);
    const profile = readSession(ctx, sources, window, { ...params, layout: "rows" });
    if (!profile) return {};
    const edge = 1 - Number(params.margin) / 100;
    const drawings: Drawing[] = [];
    // Last week's at the very right (26 Oct 2026), this profile to its left, the overnight's left of that
    const weekWidth = Number(params.weekWidth ?? 12) / 100;
    const weekWindow = params.weekBars ? (String(params.weekReads) === "this" ? windowOf("week", now) : (closedSessions("week", now, 1)[0] ?? null)) : null;
    const week = weekWindow ? readSession(ctx, sources, weekWindow, { ...params, layout: "rows" }) : null;
    if (week) {
      const color = String(params.weekColor ?? "#ff9800");
      drawings.push(...rowsOf(week, { column: "week", right: edge, width: weekWidth, poc: color, va: color, outside: color, alphas: scaled([0.95, 0.55, 0.25], params.weekStrength) }, params));
    }
    const right = week ? edge - weekWidth - 0.01 : edge;
    const width = Number(params.width) / 100;
    drawings.push(...rowsOf(profile, { column: "today", right, width, poc: String(params.pocColor), va: String(params.vaColor), outside: String(params.outsideColor), alphas: scaled([1, 0.85, 0.6], params.strength) }, params));
    const extra: ChartLevel[] = [];
    // The overnight: its levels across the chart, its bars beside this profile (not again when this one is the overnight)
    if (params.onLevels || params.onBars) {
      const onWindow = windowOf("overnight", now);
      const overnight = onWindow ? readSession(ctx, sources, onWindow, { ...params, layout: "rows" }) : null;
      const onColor = String(params.onColor);
      if (overnight && onWindow) {
        if (params.onBars && String(params.reads) !== "overnight") {
          const onWidth = Number(params.onWidth) / 100;
          drawings.push(...rowsOf(overnight, { column: "overnight", right: right - width - 0.01, width: onWidth, poc: onColor, va: onColor, outside: onColor, alphas: scaled([0.95, 0.55, 0.25], params.onStrength) }, params));
        }
        // The levels at the session profiles' 1000 rows, so they sit on the same prices as their OVAH, OPOC and OVAL
        const fine = params.onLevels ? readSession(ctx, sources, onWindow, { ...params, layout: "rows", rowSize: 1000 }) : null;
        if (fine) {
          const on = overnightLevels(ctx, onWindow, fine, now, onColor);
          drawings.push(...on.drawings);
          extra.push(...on.levels);
        }
      }
    }
    // The session's first bar on the chart, where its levels start
    const from = Math.max(0, ctx.bars.findIndex((b) => b.time >= window.start));
    if (params.pocLine) {
      drawings.push({
        kind: "line",
        x1: from,
        y1: profile.pocPrice,
        x2: from + 1,
        y2: profile.pocPrice,
        color: withAlpha(String(params.pocColor), 0.8),
        width: 1,
        dash: [4, 3],
        extendRight: true,
        label: "VPOC",
        labelColor: String(params.pocColor),
      });
    }
    const levels: ChartLevel[] = [
      { price: profile.pocPrice, name: "VPOC", rank: 2, from, color: String(params.pocColor) },
      { price: profile.vah, name: "VP VAH", rank: 3, from, color: String(params.vaColor) },
      { price: profile.val, name: "VP VAL", rank: 3, from, color: String(params.vaColor) },
      ...extra,
    ];
    return { drawings, levels };
  },
};
