import {
  bodyWidth,
  cardGeometry,
  planText,
  priceTicks,
  halfPrice,
  isBox,
  measureText,
  rayEnd,
  resultText,
  tagText,
  toneColor,
  xAt,
  xOf,
  yOf,
  type CardGeometry,
  type CardTheme,
  type CardView,
  type Measure,
  type PriceRange,
  type ViewMark,
} from "@/lib/share/card";
import { formatPrice } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";

// Paints a share card on a canvas (lib/share/card.ts has the model). One painter draws the still card, the editor's
// preview and every frame of the replay: the options say how much of each part shows.

export let SANS = '"Helvetica Neue", system-ui, sans-serif';
export let MONO = "ui-monospace, Menlo, monospace";

/**
 * The app's own fonts for the cards. next/font gives Geist a generated family name, so the page reads it from its CSS
 * variables and hands it over (useShareFonts in ShareStudio.tsx); until then the system's fonts stand in.
 */
export function setCardFonts(sans: string, mono: string): void {
  if (sans) SANS = `${sans}, "Helvetica Neue", system-ui, sans-serif`;
  if (mono) MONO = `${mono}, ui-monospace, Menlo, monospace`;
}

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const easeOut = (t: number): number => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const easeInOut = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
/** Overshoots a little before settling: for things that pop in */
export const easeBack = (t: number): number => {
  const c = clamp(t, 0, 1);
  return 1 + 2.70158 * Math.pow(c - 1, 3) + 1.70158 * Math.pow(c - 1, 2);
};
/** How far t is from a to b, held to 0-1 */
export const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a), 0, 1);

export function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

interface PillStyle {
  font: string;
  padX: number;
  h: number;
  ink: string;
  bg?: string;
  stroke?: string;
  lineWidth?: number;
  align?: "left" | "right" | "center";
}

/** A rounded label; returns its width */
export function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, o: PillStyle): number {
  ctx.font = o.font;
  const w = ctx.measureText(text).width + o.padX * 2;
  const left = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
  roundRect(ctx, left, y - o.h / 2, w, o.h, o.h * 0.28);
  if (o.bg) {
    ctx.fillStyle = o.bg;
    ctx.fill();
  }
  if (o.stroke) {
    ctx.strokeStyle = o.stroke;
    ctx.lineWidth = o.lineWidth ?? 1;
    ctx.stroke();
  }
  ctx.fillStyle = o.ink;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, left + o.padX, y + o.h * 0.04);
  return w;
}

export interface PaintOptions {
  measure: Measure;
  show?: { box?: boolean; tags?: boolean; path?: boolean; date?: boolean; handle?: boolean; marks?: boolean };
  /** Candles shown, as a count that may end partway through one; all of them when absent (the still card) */
  reveal?: number;
  /** How far in each part is, 0 to 1; all the way when absent */
  headP?: number;
  boxP?: number;
  tagsP?: number;
  pathP?: number;
  resultP?: number;
  /** The share of the result shown, as it counts up */
  share?: number;
  /** The entry's candle as the replay draws it now, in place of the whole one */
  entryBar?: Bar | null;
  /** While the trade runs: the candle and price the path ends at */
  live?: { index: number; price: number } | null;
  /** False leaves the result row out (the replay draws its gauge there) */
  footer?: boolean;
  /** The editor's bench: no header or result, the candles filling the canvas, at this scale (card.ts cardGeometry) */
  bare?: number;
  /** The bench's price scale set by hand: the prices shown, in place of the candles' own fit (card.ts PriceRange) */
  prices?: PriceRange | null;
  /** Small marks under candles, by index: the bench's PSP row */
  ticks?: { index: number; color: string }[];
  /** A card before the trade's own: the trade is ringed and named where it went in, and its box keeps a least height */
  context?: boolean;
  selected?: string | null;
  hovered?: string | null;
  /** A mark being drawn */
  draft?: ViewMark | null;
  /** A mark offered but not on the card (a found SMT pointed at): drawn faint, in the editor only */
  ghost?: ViewMark | null;
  /** Where a point being placed has caught a candle */
  caught?: { index: number; price: number } | null;
  /** Painted over what is there, with no ground of its own: a card coming up out of the one before it in the replay */
  clear?: boolean;
  /** The replay's steps: how far in each mark named here is (0 to 1), in place of arriving with its candle */
  alphas?: Record<string, number>;
}

function candle(ctx: CanvasRenderingContext2D, g: CardGeometry, th: CardTheme, bar: Bar, i: number, part: number): void {
  let { close, high, low } = bar;
  const open = bar.open;
  if (part < 1) {
    // A candle still forming: its close on the way, its wicks growing with it
    close = lerp(open, bar.close, part);
    high = Math.max(open, close) + (bar.high - Math.max(bar.open, bar.close)) * part;
    low = Math.min(open, close) - (Math.min(bar.open, bar.close) - bar.low) * part;
  }
  const up = close >= open;
  const x = xOf(g, i);
  const width = bodyWidth(g);
  const top = yOf(g, Math.max(open, close));
  const bottom = yOf(g, Math.min(open, close));
  ctx.strokeStyle = up ? th.upLine : th.dnLine;
  ctx.lineWidth = Math.max(1, 1.6 * g.s);
  ctx.beginPath();
  ctx.moveTo(x, yOf(g, high));
  ctx.lineTo(x, yOf(g, low));
  ctx.stroke();
  roundRect(ctx, x - width / 2, top, width, Math.max(1.5 * g.s, bottom - top), th.round ? Math.min(width * 0.28, 5 * g.s) : 0);
  ctx.fillStyle = up ? th.upBody : th.dnBody;
  ctx.fill();
  ctx.stroke();
}

const WEIGHTS = { 1: 1.6, 2: 2.6, 3: 4.2 } as const;

function paintMark(ctx: CanvasRenderingContext2D, g: CardGeometry, th: CardTheme, m: ViewMark, alpha: number, state: "selected" | "hovered" | null, view: CardView): void {
  if (alpha <= 0) return;
  const s = g.s;
  const color = toneColor(m.tone, th);
  const width = WEIGHTS[m.weight ?? 2] * s;
  const grow = easeOut(alpha);
  const right = g.plot.x + g.plot.w;
  const ax = xAt(g, m.i1);
  const ay = yOf(g, m.p1);
  const bx = xAt(g, m.i2);
  const by = yOf(g, m.p2);
  ctx.save();
  ctx.globalAlpha *= Math.min(1, alpha * 1.4);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const label = (text: string, x: number, y: number, align: "left" | "center" | "right" = "left") =>
    pill(ctx, text, x, y, { font: `600 ${19 * s}px ${SANS}`, padX: 9 * s, h: 30 * s, bg: th.bg, ink: color, align });
  if (m.type === "level") {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(m.dash ? [9 * s, 7 * s] : []);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(lerp(ax, right, grow), ay);
    ctx.stroke();
    ctx.setLineDash([]);
    if (m.label) label(m.label, ax, ay - 22 * s);
  } else if (m.type === "zone") {
    const x1 = Math.min(ax, bx);
    const x2 = m.extend ? right : Math.max(ax, bx);
    const y1 = Math.min(ay, by);
    roundRect(ctx, x1, y1, (x2 - x1) * grow, Math.abs(by - ay), 4 * s);
    ctx.fillStyle = rgba(color, 0.1);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = width * 0.7;
    ctx.setLineDash(m.dash ? [9 * s, 7 * s] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    if (m.label) label(m.label, x1, y1 - 20 * s);
  } else if (m.type === "half") {
    // A box from one point to the other: a solid line at its middle, and one half shaded (the first point's, unless flipped)
    const x1 = Math.min(ax, bx);
    const x2 = x1 + ((m.extend ? right : Math.max(ax, bx)) - x1) * grow;
    const mid = yOf(g, halfPrice({ a: { t: 0, p: m.p1 }, b: { t: 0, p: m.p2 } }, view.info.tickSize));
    const shaded = m.flip ? by : ay;
    ctx.fillStyle = rgba(th.muted, 0.16);
    ctx.fillRect(x1, Math.min(mid, shaded), x2 - x1, Math.abs(shaded - mid));
    // Its ends, faint, so the range it halves is read
    ctx.strokeStyle = rgba(th.muted, 0.55);
    ctx.lineWidth = 1.4 * s;
    ctx.setLineDash([4 * s, 6 * s]);
    for (const y of [ay, by]) {
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
    }
    ctx.setLineDash(m.dash ? [9 * s, 7 * s] : []);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, mid);
    ctx.lineTo(x2, mid);
    ctx.stroke();
    ctx.setLineDash([]);
    label(m.label ?? "50%", x2 - 6 * s, mid - 20 * s, "right");
  } else if (m.type === "measure") {
    // An upright bracket at its second point, from the first point's price to the second's, with what the move is
    const top = lerp(ay, by, grow);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6 * s;
    ctx.setLineDash([4 * s, 6 * s]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, ay);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = width;
    const cap = 9 * s;
    ctx.beginPath();
    ctx.moveTo(bx - cap, ay);
    ctx.lineTo(bx + cap, ay);
    ctx.moveTo(bx, ay);
    ctx.lineTo(bx, top);
    ctx.moveTo(bx - cap, top);
    ctx.lineTo(bx + cap, top);
    ctx.stroke();
    const t = view.trade;
    const risk = t && t.stop !== null ? Math.abs(t.entry - t.stop) : null;
    const words = `${m.label ? `${m.label} · ` : ""}${measureText(m.p1, m.p2, view.info, risk)}`;
    // Beside the bracket, on the side with more room
    const leftSide = bx > g.plot.x + g.plot.w * 0.6;
    pill(ctx, words, bx + (leftSide ? -14 : 14) * s, (ay + by) / 2, { font: `600 ${19 * s}px ${MONO}`, padX: 9 * s, h: 32 * s, bg: color, ink: th.bg, align: leftSide ? "right" : "left" });
  } else if (m.type === "line" || m.type === "arrow") {
    // A line run on reaches the right edge along its slope
    const [fx, fy] = m.type === "line" && m.extend ? rayEnd(ax, ay, bx, by, right) : [bx, by];
    const ex = lerp(ax, fx, grow);
    const ey = lerp(ay, fy, grow);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(m.dash ? [9 * s, 7 * s] : []);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.setLineDash([]);
    if (m.type === "arrow") {
      const angle = Math.atan2(ey - ay, ex - ax);
      const head = (12 + width * 2.2) * 1;
      ctx.beginPath();
      ctx.moveTo(ex - head * Math.cos(angle - 0.45), ey - head * Math.sin(angle - 0.45));
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex - head * Math.cos(angle + 0.45), ey - head * Math.sin(angle + 0.45));
      ctx.stroke();
      // Its words sit at its tail, on the side away from where it points
      if (m.label) label(m.label, ax, ay + (ay >= by ? 24 : -24) * s, "center");
    } else if (m.label) label(m.label, (ax + bx) / 2, Math.min(ay, by) - 20 * s, "center");
  } else if (m.type === "step") {
    const cy = ay + (m.below ? 34 : -34) * s;
    const r = 17 * s * (0.6 + 0.4 * easeBack(alpha));
    ctx.beginPath();
    ctx.arc(ax, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = th.bg;
    ctx.font = `700 ${19 * s}px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(m.n), ax, cy + s);
    if (m.label) label(m.label, ax + 26 * s, cy);
  } else {
    pill(ctx, m.label || "Text", ax, ay, { font: `${m.weight === 3 ? 700 : 600} ${(m.weight === 1 ? 19 : m.weight === 3 ? 30 : 23) * s}px ${SANS}`, padX: 10 * s, h: (m.weight === 1 ? 30 : m.weight === 3 ? 46 : 36) * s, bg: th.bg, ink: color });
  }
  if (state) {
    // Its ends, to grab
    ctx.setLineDash([]);
    ctx.fillStyle = th.bg;
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 2.5 * s;
    const box = isBox(m.type);
    const ends: [number, number][] = box ? [[ax, ay], [bx, by], [ax, by], [bx, ay]] : "b" in m ? [[ax, ay], [bx, by]] : [[ax, ay]];
    for (const [x, y] of ends) {
      ctx.beginPath();
      ctx.arc(x, y, (state === "selected" ? 8 : 5) * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // A selected box's edges, each dragged alone: its width without its height, or the reverse
    if (box && state === "selected") {
      const carried = "extend" in m && !!m.extend;
      const bar = 7 * s;
      const edges: [number, number, boolean][] = [
        [ax, (ay + by) / 2, true],
        [(ax + bx) / 2, ay, false],
        [(ax + bx) / 2, by, false],
      ];
      if (!carried) edges.push([bx, (ay + by) / 2, true]);
      for (const [x, y, upright] of edges) {
        roundRect(ctx, x - (upright ? bar / 2 : bar * 1.6), y - (upright ? bar * 1.6 : bar / 2), upright ? bar : bar * 3.2, upright ? bar * 3.2 : bar, bar / 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

/** The title, shrunk until it fits its row */
function fitText(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, least: number, width: number): void {
  let px = size;
  ctx.font = `${weight} ${px}px ${SANS}`;
  while (px > least && ctx.measureText(text).width > width) {
    px -= 2;
    ctx.font = `${weight} ${px}px ${SANS}`;
  }
}

/** Paints the card over the whole of a W by H canvas, and returns where everything sat */
export function paintCard(ctx: CanvasRenderingContext2D, W: number, H: number, view: CardView, th: CardTheme, o: PaintOptions): CardGeometry {
  const g = cardGeometry(view, W, H, o.bare, o.prices);
  const { s, n } = g;
  const t = view.trade;
  const show = o.show ?? {};
  const reveal = o.reveal ?? n;
  const still = o.reveal === undefined;
  const P = (value: number | undefined) => value ?? 1;
  const right = g.plot.x + g.plot.w;
  if (!o.clear) {
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);
  }

  // Header: the market and timeframe, what the card says, when
  const headP = o.bare ? 0 : P(o.headP);
  ctx.save();
  ctx.globalAlpha = headP;
  ctx.translate(0, (1 - easeOut(headP)) * -14 * s);
  const chipY = g.top + 22 * s;
  const chipFont = `600 ${24 * s}px ${SANS}`;
  let chipX = g.pad;
  chipX += pill(ctx, view.symbol, chipX, chipY, { font: chipFont, padX: 14 * s, h: 44 * s, bg: th.chipBg, ink: th.chipInk }) + 10 * s;
  pill(ctx, view.tf, chipX, chipY, { font: chipFont, padX: 14 * s, h: 44 * s, ink: th.ink, stroke: th.ink, lineWidth: 2 * s });
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  if (show.date !== false) {
    ctx.font = `500 ${22 * s}px ${SANS}`;
    ctx.fillStyle = th.muted;
    ctx.fillText(view.date, W - g.pad, chipY);
  }
  if (view.simulated) {
    ctx.font = `600 ${17 * s}px ${SANS}`;
    ctx.fillStyle = th.muted;
    ctx.fillText("SIMULATED PRICES", W - g.pad, chipY + (show.date !== false ? 34 * s : 0));
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (view.title) {
    fitText(ctx, view.title, 650, 44 * s, 26 * s, W - g.pad * 2);
    ctx.fillStyle = th.ink;
    ctx.fillText(view.title, g.pad, g.top + 106 * s);
  }
  if (view.sub) {
    fitText(ctx, view.sub, 400, 25 * s, 18 * s, W - g.pad * 2);
    ctx.fillStyle = th.muted;
    ctx.fillText(view.sub, g.pad, g.top + (view.title ? 146 : 106) * s);
  }
  ctx.restore();

  // Marks carried from the trade's other cards lie under this card's own
  const marks = show.marks === false ? [] : [...view.carried, ...view.marks, ...(o.draft ? [o.draft] : [])];
  // In the replay a mark arrives with its last candle, a step when the film reaches it
  const alphaOf = (m: ViewMark) => o.alphas?.[m.id] ?? (still ? 1 : clamp((reveal - Math.min(view.bars.length, Math.max(m.i1, m.i2))) / 2.2, 0, 1));
  const stateOf = (m: ViewMark) => (m.id === o.selected ? "selected" : m.id === o.hovered ? "hovered" : null);

  ctx.save();
  ctx.beginPath();
  // In the bench, candles stretched past the pane stop above its row of dots
  if (o.bare) ctx.rect(0, 0, W, g.plot.y + g.plot.h + 4 * s);
  else ctx.rect(0, g.plot.y - 60 * s, W, g.plot.h + 120 * s);
  ctx.clip();

  // Zones sit behind the candles
  for (const m of marks) if (isBox(m.type)) paintMark(ctx, g, th, m, alphaOf(m), stateOf(m), view);

  // The trade's reward and risk, from the candle it went in on to the one it came out on
  const boxP = P(o.boxP);
  const far = t ? (t.target ?? (t.outcome === "loss" ? null : t.exit)) : null;
  if (t && show.box !== false && boxP > 0) {
    const x = xOf(g, t.entryIdx) - g.slot / 2;
    const width = Math.max(g.slot * 3, xOf(g, t.exitIdx) + g.slot / 2 - x) * easeOut(boxP);
    // On a card before the trade's own, a higher timeframe, the trade can be a sliver: each side keeps a least height
    const least = o.context ? 14 * s : 0;
    const band = (to: number, fill: string) => {
      const y0 = yOf(g, t.entry);
      const y1 = yOf(g, to);
      const tall = Math.max(least, Math.abs(y1 - y0));
      ctx.fillStyle = fill;
      ctx.fillRect(x, y1 < y0 ? y0 - tall : y0, width, tall);
    };
    if (far !== null) band(far, rgba(th.gain, o.context ? 0.22 : 0.13));
    const near = t.stop ?? (t.outcome === "loss" ? t.exit : null);
    if (near !== null) band(near, rgba(th.loss, o.context ? 0.2 : 0.12));
  }

  for (let i = 0; i < view.bars.length && i < reveal; i++) candle(ctx, g, th, o.entryBar && t && i === t.entryIdx ? o.entryBar : view.bars[i], i, clamp(reveal - i, 0, 1));

  // On a card before the trade's own: where the trade went in, ringed and named, so the eye knows where the story goes
  if (t && o.context && show.box !== false && boxP > 0) {
    const ex = xOf(g, t.entryIdx);
    const ey = yOf(g, t.entry);
    const long = t.side === "long";
    const bar = view.bars[t.entryIdx];
    ctx.save();
    ctx.globalAlpha = easeOut(boxP);
    ctx.strokeStyle = th.ink;
    ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.arc(ex, ey, 15 * s * (1.6 - 0.6 * easeOut(boxP)), 0, Math.PI * 2);
    ctx.stroke();
    // Named on the far side of its candle from the way it went: under a long's low, over a short's high
    const edge = bar ? yOf(g, long ? bar.low : bar.high) : ey;
    const ly = clamp(edge + (long ? 44 : -44) * s, g.plot.y + 20 * s, g.plot.y + g.plot.h - 20 * s);
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(ex, ey + (long ? 15 : -15) * s);
    ctx.lineTo(ex, ly + (long ? -17 : 17) * s);
    ctx.stroke();
    pill(ctx, long ? "LONG" : "SHORT", ex, ly, { font: `700 ${19 * s}px ${SANS}`, padX: 11 * s, h: 34 * s, bg: th.ink, ink: th.bg, align: "center" });
    ctx.restore();
  }
  ctx.restore();

  // Entry, stop and target: a line from the entry's candle and a tag at the right
  const tagsP = P(o.tagsP);
  const tagYs: number[] = [];
  if (t && show.tags !== false && tagsP > 0) {
    const rows: [string, number, string][] = [];
    if (t.target !== null) rows.push(["TP", t.target, th.gain]);
    else if (!t.plan) rows.push(["OUT", t.exit, t.outcome === "loss" ? th.loss : th.gain]);
    rows.push(["IN", t.entry, th.ink]);
    if (t.stop !== null) rows.push(["SL", t.stop, th.loss]);
    // Tags of levels close together keep clear of each other
    const tagH = 36 * s;
    const ys = rows.map((r) => yOf(g, r[1]));
    const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b]);
    const placed = [...ys];
    for (let k = 1; k < order.length; k++) placed[order[k]] = Math.max(placed[order[k]], placed[order[k - 1]] + tagH + 4 * s);
    rows.forEach(([name, price, color], i) => {
      const a = seg(tagsP, i * 0.2, i * 0.2 + 0.6);
      if (a <= 0) return;
      const y = ys[i];
      tagYs.push(placed[i]);
      const x = xOf(g, t.entryIdx) - g.slot / 2;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(lerp(x, right + 8 * s, easeOut(a)), y);
      ctx.stroke();
      ctx.translate((1 - easeBack(a)) * 20 * s, 0);
      pill(ctx, tagText(name, price, view.info), right + 12 * s, placed[i], { font: `600 ${20 * s}px ${MONO}`, padX: 10 * s, h: tagH, bg: color, ink: th.bg });
      ctx.restore();
    });
  }

  // The bench's price scale: round prices down its right edge, where no tag sits. Dragged, it stretches the candles
  if (o.bare) {
    ctx.font = `500 ${19 * s}px ${MONO}`;
    ctx.fillStyle = th.muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const price of priceTicks({ lo: g.lo, hi: g.hi }, view.info.tickSize)) {
      const y = yOf(g, price);
      if (y < g.plot.y || y > g.plot.y + g.plot.h || tagYs.some((tag) => Math.abs(tag - y) < 32 * s)) continue;
      ctx.fillText(formatPrice(price, view.info), W - g.pad, y);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  // The path it took: the fill joined to where it is, or where it came out
  const pathP = P(o.pathP);
  if (t && !t.plan && show.path !== false && pathP > 0 && boxP > 0) {
    const x1 = xOf(g, t.entryIdx);
    const y1 = yOf(g, t.entry);
    const x2 = o.live ? xOf(g, o.live.index) : lerp(x1, xOf(g, t.exitIdx), pathP);
    const y2 = o.live ? yOf(g, o.live.price) : lerp(y1, yOf(g, t.exit), pathP);
    ctx.strokeStyle = th.ink;
    ctx.lineWidth = 2.2 * s;
    ctx.setLineDash([3 * s, 8 * s]);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = "butt";
    ctx.fillStyle = th.bg;
    ctx.strokeStyle = th.ink;
    ctx.lineWidth = 2.6 * s;
    ctx.beginPath();
    ctx.arc(x1, y1, 7 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (pathP >= 1 && !o.live) {
      ctx.fillStyle = t.outcome === "loss" ? th.loss : th.gain;
      ctx.beginPath();
      ctx.arc(x2, y2, 8 * s, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const m of marks) if (!isBox(m.type)) paintMark(ctx, g, th, m, alphaOf(m), stateOf(m), view);
  if (o.ghost) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    paintMark(ctx, g, th, o.ghost, 1, null, view);
    ctx.restore();
  }

  for (const tick of o.ticks ?? []) {
    ctx.fillStyle = tick.color;
    ctx.beginPath();
    ctx.arc(xOf(g, tick.index), g.plot.y + g.plot.h + 12 * s, 4.5 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Where a point being placed has caught a candle
  if (o.caught) {
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 2.5 * s;
    ctx.beginPath();
    ctx.arc(xOf(g, o.caught.index), yOf(g, o.caught.price), 11 * s, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Footer: the result, large, and whose card it is
  const footY = H - g.bottom - 34 * s;
  // (another market's card says nothing of the result: the trade was not taken there)
  if (o.footer !== false && !o.bare && !view.other) {
    // A before card says the plan where the result goes
    const text = t?.plan ? planText(view.source).text : resultText(view.source, view.info, o.measure, o.share ?? 1);
    const outcome = view.trade?.outcome ?? "flat";
    ctx.save();
    ctx.globalAlpha = P(o.resultP);
    ctx.font = `700 ${84 * s}px ${SANS}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = outcome === "loss" ? th.loss : outcome === "win" ? th.gain : th.ink;
    ctx.fillText(text, g.pad - 3 * s, footY + 26 * s);
    const width = ctx.measureText(text).width;
    if (t) {
      ctx.font = `600 ${20 * s}px ${SANS}`;
      ctx.fillStyle = th.ink;
      ctx.fillText(t.meta, g.pad + width + 22 * s, footY - 8 * s);
      ctx.font = `400 ${20 * s}px ${SANS}`;
      ctx.fillStyle = th.muted;
      ctx.fillText(t.how, g.pad + width + 22 * s, footY + 20 * s);
    }
    ctx.restore();
  }
  if (show.handle !== false && view.handle && !o.bare) {
    ctx.font = `500 ${22 * s}px ${SANS}`;
    ctx.fillStyle = th.muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(view.handle, W - g.pad, footY + 20 * s);
  }
  ctx.textAlign = "left";
  return g;
}
