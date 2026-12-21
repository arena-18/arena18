import { pointOnChart } from "../drawings/geometry";
import { shownOn, type Drawing, type Point } from "../drawings/model";
import { barOpenUtc } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { newId, type Anchor, type Mark, type ShareCard, type ShareTrade, type Tone } from "./card";

// Cards saved from the chart (21 Dec 2026): mark a trade up on the main chart, across markets and timeframes, and save
// what the chart shows onto the trade's share sheet.
// While a trade is being marked up the Trade page replays its day, and Save card keeps what the chart worked on shows:
// its market, its timeframe, the candles in view and what was drawn there, as a card of that trade. The drawings become
// the card's own marks, so the studio can still restyle, rename and move them and the video can draw them in. This
// file is the maths: the window, the marks and the card.

/** The most candles a card saved from the chart holds: more are too thin to read */
export const MOST_MARKUP = 320;
/** The empty candle slots left after a card whose candles stop before the trade is over, for its plan to be read */
const ROOM = 8;

/** Where the replay starts for a mark-up: the whole trade on screen, a quarter of an hour after it went out */
export const afterMoment = (trade: Pick<ShareTrade, "exitTime">): number => Math.ceil(trade.exitTime / 60) * 60 + 15 * 60;
/** The chart as it stood when the trade went in: every minute closed before the fill's own */
export const entryMoment = (trade: Pick<ShareTrade, "entryTime">): number => Math.floor(trade.entryTime / 60) * 60;

/**
 * The candles a chart shows, as a card's window: its first and last candle in view by their times, the newest
 * `MOST_MARKUP` at most. Null when no candle is in view.
 */
export function markupWindow(view: { left: number; right: number }, bars: readonly Bar[], timeframe: Timeframe): { from: number; to: number } | null {
  const span = timeframeSeconds(timeframe);
  let first = -1;
  let last = -1;
  for (let i = 0; i < bars.length; i++) {
    const open = barOpenUtc(bars[i].time, timeframe);
    if (open + span <= view.left || open > view.right) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0) return null;
  return { from: bars[Math.max(first, last - MOST_MARKUP + 1)].time, to: bars[last].time };
}

const TONE_RGB: [Tone, number, number, number][] = [
  ["blue", 0x3b, 0x82, 0xf6],
  ["amber", 0xf5, 0x9e, 0x0b],
  ["red", 0xef, 0x44, 0x44],
  ["green", 0x22, 0xc5, 0x5e],
];

/**
 * A drawing's colour as a card's: the chart's own text colour is the card's ink, a grey its grey, and any other the
 * nearest of the card's four colours (a card has no purple: it reads as blue)
 */
export function toneOf(color: string): Tone {
  const hex = /^#?([0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return "ink";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // Little colour in it: black and white are the card's ink, anything between its grey
  if (max - min < 28) return max < 70 || min > 200 ? "ink" : "muted";
  let best: Tone = "ink";
  let gap = Infinity;
  for (const [tone, tr, tg, tb] of TONE_RGB) {
    const d = (r - tr) ** 2 + (g - tg) ** 2 + (b - tb) ** 2;
    if (d < gap) {
      gap = d;
      best = tone;
    }
  }
  return best;
}

export interface MarkupMarks {
  marks: Mark[];
  /** Drawings in view that a card has no shape for (a vertical line, a Fibonacci), by how many */
  left: number;
}

/**
 * What is drawn on the chart, as a card's marks: each placed as this chart placed it (a point caught on a longer
 * candle goes on the bar that made the price, `pointOnChart`), in the card's nearest colour and weight. Hidden
 * drawings, those kept to other timeframes and those wholly outside the window are left out, and so are the kinds a
 * card has no shape for, which are counted.
 */
export function marksFromDrawings(drawings: readonly Drawing[], on: { bars: readonly Bar[]; timeframe: Timeframe; tick: number; from: number; to: number }): MarkupMarks {
  const span = timeframeSeconds(on.timeframe);
  const end = on.to + span;
  const place = (p: Point): Anchor => {
    const at = pointOnChart(p, on.bars, on.timeframe, span, on.tick);
    return { t: at.time, p: at.price };
  };
  const marks: Mark[] = [];
  let left = 0;
  for (const d of drawings) {
    if (d.hidden || !shownOn(d, span)) continue;
    const base = {
      id: newId("m"),
      tone: toneOf(d.style.color),
      weight: (d.style.width <= 1 ? 1 : d.style.width === 2 ? 2 : 3) as 1 | 2 | 3,
      ...(d.style.dash !== "solid" ? { dash: true } : {}),
      ...(d.label ? { label: d.label } : {}),
    };
    // Within the card: some of it between its first candle and its last, or running on into them from before
    const within = (a: Anchor, b: Anchor, runsOn: boolean) => Math.min(a.t, b.t) < end && (runsOn || Math.max(a.t, b.t) >= on.from);
    switch (d.kind) {
      case "trend":
      case "arrow":
      case "range": {
        const a = place(d.a);
        const b = place(d.b);
        const extend = d.kind === "trend" && d.extend !== "none";
        if (!within(a, b, extend)) break;
        marks.push({ ...base, type: d.kind === "trend" ? "line" : d.kind === "arrow" ? "arrow" : "measure", a, b, ...(extend ? { extend: true } : {}) });
        break;
      }
      case "rect":
      case "half": {
        const a = place(d.a);
        const b = place(d.b);
        const extend = d.kind === "rect" ? d.extend === "right" || d.extend === "fill" : !!d.extend;
        if (!within(a, b, extend)) break;
        if (d.kind === "rect") marks.push({ ...base, type: "zone", a, b, ...(extend ? { extend: true } : {}), ...(!d.label && d.fvg ? { label: "FVG" } : {}) });
        else marks.push({ ...base, type: "half", a, b, ...(extend ? { extend: true } : {}), ...(d.shade === "b" ? { flip: true } : {}) });
        break;
      }
      case "hline": {
        // A level across the chart starts at the card's first candle; a ray from its own
        const a: Anchor = { t: d.from ? Math.max(place(d.from).t, on.from) : on.from, p: d.price };
        if (d.from && place(d.from).t >= end) break;
        marks.push({ ...base, type: "level", a, ...(d.draw ? { dash: true } : {}), ...(!d.label && d.draw ? { label: "DOL" } : {}) });
        break;
      }
      case "text": {
        const a = place(d.at);
        const words = d.text.trim().replace(/\s*\n\s*/g, " ");
        if (!words || a.t < on.from || a.t >= end) break;
        marks.push({ ...base, type: "text", a, label: words });
        break;
      }
      default:
        left += 1;
    }
  }
  return { marks, left };
}

/**
 * The card for what a chart shows. `at` is the replay's moment (null: the candles as they are now, whole). A card of
 * the trade's own market saved before the trade was out is its before card, cut at the entry; before the entry, or
 * on another market, its candles stop at that moment. A card cut short is given room after its last candle.
 */
export function markupCard(
  trade: Pick<ShareTrade, "symbol" | "entryTime" | "exitTime">,
  shown: { symbol: string; timeframe: Timeframe; window: { from: number; to: number }; at: number | null; marks: Mark[] },
): ShareCard {
  const other = shown.symbol !== trade.symbol;
  const span = timeframeSeconds(shown.timeframe);
  const cut = shown.at !== null && shown.at < trade.exitTime;
  const before = cut && !other && shown.at! >= entryMoment(trade);
  return {
    id: newId("c"),
    timeframe: shown.timeframe,
    from: shown.window.from,
    to: shown.window.to + (cut ? ROOM * span : 0),
    title: "",
    sub: "",
    marks: shown.marks,
    ...(other ? { symbol: shown.symbol } : {}),
    ...(before ? { before: true } : cut ? { until: shown.at! } : {}),
  };
}
