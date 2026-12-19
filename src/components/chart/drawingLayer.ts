import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, Time } from "lightweight-charts";
import { boxRight, extendSegment, isSide, rangeStats, shapeOf, textBox, TEXT_LINE, TEXT_PAD, type ScreenMap } from "@/lib/drawings/geometry";
import { fibPrice, halfLevels, justifyOf, labelAlignOf, TEXT_PX, type Dash, type Drawing, type Point } from "@/lib/drawings/model";

/** A halfway range's shaded half, as the private app this edition came from shades it */
const HALF_GREY = "#8e939c";
import type { Bar } from "@/lib/market/types";
import type { SymbolInfo } from "@/lib/market/symbols";

// Paints the trader's drawings on the chart: lines, levels, rectangles, Fibonacci retracements, price ranges and words,
// the selected one's handles, the drawing being made, a readout by the pointer and the ring round a candle price a point
// is about to catch. Prices of levels, and of the selected drawing's points, are tagged on the price scale.

export interface DrawingTheme {
  text: string;
  background: string;
  muted: string;
  gain: string;
  loss: string;
  mono: string;
  sans: string;
}

export interface DrawingScene {
  drawings: Drawing[];
  selected: string | null;
  hovered: string | null;
  /** What the pointer is near, said by the pointer while drawing or dragging */
  readout: { x: number; y: number; lines: string[] } | null;
  /** A candle price a point will catch */
  ring: { x: number; y: number } | null;
  /** What a click would make, drawn faintly (the gap the FVG tool would catch) */
  preview?: Drawing | null;
}

export interface DrawingContext {
  map(): ScreenMap | null;
  info: SymbolInfo;
  bars: readonly Bar[];
  barSeconds: number;
  format(price: number): string;
}

const EMPTY: DrawingScene = { drawings: [], selected: null, hovered: null, readout: null, ring: null };

export function alpha(color: string, a: number): string {
  const hex = color.trim().replace("#", "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  if (/^[0-9a-f]{6}$/i.test(full)) {
    const n = parseInt(full, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return color;
}

function dashOf(dash: Dash, width: number): number[] {
  if (dash === "dashed") return [6 + width * 2, 4 + width];
  if (dash === "dotted") return [width, 2 + width * 1.5];
  return [];
}

class DrawingRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: DrawingLayer) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { scene, context, theme } = this.owner;
    if (!context || !theme || (!scene.drawings.length && !scene.readout)) return;
    const map = context.map();
    if (!map) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      for (const drawing of scene.drawings) this.paint(ctx, drawing, map, scene, context, theme);
      if (scene.preview) {
        ctx.save();
        ctx.globalAlpha = 0.6;
        this.paint(ctx, scene.preview, map, scene, context, theme);
        ctx.restore();
      }
      const chosen = scene.drawings.find((d) => d.id === scene.selected);
      if (chosen) this.handles(ctx, chosen, map, theme);
      if (scene.ring) {
        ctx.beginPath();
        ctx.arc(scene.ring.x, scene.ring.y, 5, 0, Math.PI * 2);
        ctx.strokeStyle = theme.text;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (scene.readout) this.readout(ctx, scene.readout, theme);
    });
  }

  private color(drawing: Drawing, theme: DrawingTheme): string {
    return drawing.style.color === "auto" ? theme.text : drawing.style.color;
  }

  private paint(ctx: CanvasRenderingContext2D, d: Drawing, map: ScreenMap, scene: DrawingScene, context: DrawingContext, theme: DrawingTheme): void {
    const color = this.color(d, theme);
    const hot = scene.hovered === d.id || scene.selected === d.id;
    const width = d.style.width + (hot && d.kind !== "text" ? 0.5 : 0);
    const xy = (p: Point): [number, number] | null => {
      const x = map.x(p.time);
      const y = map.y(p.price);
      return x === null || y === null ? null : [x, y];
    };
    const stroke = (segment: [number, number, number, number], dash: Dash = d.style.dash, w = width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.setLineDash(dashOf(dash, w));
      ctx.beginPath();
      ctx.moveTo(segment[0], segment[1]);
      ctx.lineTo(segment[2], segment[3]);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    // A draw on liquidity is named DOL, and "DOL reached" once traded to
    const reached = d.kind === "hline" && d.draw ? (map.reachedAt?.(d) ?? null) !== null : false;
    const words = d.kind === "hline" && d.draw ? `${d.label || "DOL"}${reached ? " reached" : ""}` : d.label;
    const labelPx = TEXT_PX[d.labelSize ?? "s"];
    const labelFont = `500 ${labelPx}px ${theme.sans}`;
    /** Words along a line from (x1, y1) to (x2, y2), kept upright, where the drawing asks */
    const lineLabel = (x1: number, y1: number, x2: number, y2: number) => {
      if (!words) return;
      // Read from the left end (the top, for a vertical line)
      if (x2 < x1 || (x2 === x1 && y2 < y1)) [x1, y1, x2, y2] = [x2, y2, x1, y1];
      const length = Math.hypot(x2 - x1, y2 - y1);
      if (length < 1) return;
      const align = labelAlignOf(d);
      const inset = 8;
      const t = align.h === "left" ? Math.min(inset, length / 2) : align.h === "right" ? Math.max(length - inset, length / 2) : length / 2;
      ctx.save();
      ctx.translate(x1 + ((x2 - x1) * t) / length, y1 + ((y2 - y1) * t) / length);
      ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
      ctx.font = labelFont;
      ctx.textAlign = align.h;
      const gap = 3 + d.style.width / 2;
      if (align.v === "middle") {
        // On the line: the line broken under the words
        const w = ctx.measureText(words).width;
        const left = align.h === "left" ? 0 : align.h === "center" ? -w / 2 : -w;
        ctx.fillStyle = theme.background;
        ctx.fillRect(left - 4, -labelPx / 2 - 1, w + 8, labelPx + 2);
        ctx.textBaseline = "middle";
        ctx.fillStyle = color;
        ctx.fillText(words, 0, 0.5);
      } else {
        ctx.textBaseline = align.v === "top" ? "bottom" : "top";
        ctx.fillStyle = color;
        ctx.fillText(words, 0, align.v === "top" ? -gap : gap);
      }
      ctx.restore();
    };
    switch (d.kind) {
      case "hline": {
        const y = map.y(d.price);
        if (y === null) return;
        const from = d.from ? map.x(d.from.time) : 0;
        if (from === null) return;
        const yy = Math.round(y) + (d.style.width % 2 ? 0.5 : 0);
        ctx.save();
        if (reached && !hot) ctx.globalAlpha *= 0.4;
        stroke([Math.max(0, from), yy, map.width, yy]);
        lineLabel(Math.max(0, from), yy, map.width, yy);
        ctx.restore();
        return;
      }
      case "vline": {
        const x = map.x(d.time);
        if (x === null) return;
        const xx = Math.round(x) + 0.5;
        stroke([xx, 0, xx, map.height]);
        lineLabel(xx, 0, xx, map.height);
        return;
      }
      case "trend":
      case "arrow": {
        const a = xy(d.a);
        const b = xy(d.b);
        if (!a || !b) return;
        const segment =
          d.kind === "trend" ? extendSegment(a[0], a[1], b[0], b[1], d.extend, map.width, map.height) : ([a[0], a[1], b[0], b[1]] as [number, number, number, number]);
        stroke(segment);
        if (d.kind === "arrow") {
          const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
          const size = 8 + d.style.width * 2;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(b[0], b[1]);
          ctx.lineTo(b[0] - size * Math.cos(angle - 0.4), b[1] - size * Math.sin(angle - 0.4));
          ctx.lineTo(b[0] - size * Math.cos(angle + 0.4), b[1] - size * Math.sin(angle + 0.4));
          ctx.closePath();
          ctx.fill();
        }
        lineLabel(...segment);
        return;
      }
      case "rect": {
        const a = xy(d.a);
        const b = xy(d.b);
        if (!a || !b) return;
        const left = Math.min(a[0], b[0]);
        const right = boxRight(d, Math.max(a[0], b[0]), map);
        const top = Math.min(a[1], b[1]);
        const bottom = Math.max(a[1], b[1]);
        const w = right - left;
        const h = bottom - top;
        ctx.fillStyle = alpha(color, d.fill);
        ctx.fillRect(left, top, w, h);
        // A box with no outline shows a faint one while worked on, so its sides can be found
        const outline = d.border !== false ? 1 : hot ? 0.45 : 0;
        if (outline) {
          ctx.save();
          ctx.globalAlpha *= outline;
          ctx.strokeStyle = color;
          ctx.lineWidth = d.border !== false ? width : 1;
          ctx.setLineDash(d.border !== false ? dashOf(d.style.dash, width) : [3, 3]);
          ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(w), Math.round(h));
          ctx.restore();
        }
        if (d.mid) {
          const my = Math.round((top + bottom) / 2) + 0.5;
          stroke([left, my, right, my], "dashed", 1);
        }
        if (d.label) {
          const align = labelAlignOf(d);
          ctx.font = labelFont;
          ctx.fillStyle = color;
          ctx.textAlign = align.h;
          const pad = 9;
          const x = align.h === "left" ? left + pad : align.h === "right" ? right - pad : (left + right) / 2;
          // Too short for the words inside: top words sit just over it and bottom words just under it
          const fits = h >= labelPx + 8;
          if (align.v === "top") {
            ctx.textBaseline = fits ? "top" : "bottom";
            ctx.fillText(d.label, x, fits ? top + 4 : top - 3);
          } else if (align.v === "bottom") {
            ctx.textBaseline = fits ? "bottom" : "top";
            ctx.fillText(d.label, x, fits ? bottom - 4 : bottom + 3);
          } else {
            ctx.textBaseline = "middle";
            ctx.fillText(d.label, x, (top + bottom) / 2 + 0.5);
          }
        }
        return;
      }
      case "half": {
        // The line at the middle and one half in light grey; its outline only while it is worked on
        const a = xy(d.a);
        const b = xy(d.b);
        const levels = halfLevels(d);
        const mid = map.y(levels.mid);
        const end = map.y(levels.from);
        if (!a || !b || mid === null || end === null) return;
        const left = Math.min(a[0], b[0]);
        const right = d.extend ? Math.max(Math.max(a[0], b[0]), map.width) : Math.max(a[0], b[0]);
        ctx.fillStyle = alpha(HALF_GREY, scene.selected === d.id ? 0.24 : 0.18);
        ctx.fillRect(left, Math.min(mid, end), right - left, Math.abs(end - mid));
        if (hot) {
          const top = Math.min(a[1], b[1]);
          const bottom = Math.max(a[1], b[1]);
          ctx.save();
          ctx.globalAlpha *= 0.35;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(right - left), Math.round(bottom - top));
          ctx.restore();
        }
        const my = Math.round(mid) + 0.5;
        stroke([left, my, right, my]);
        lineLabel(left, my, right, my);
        return;
      }
      case "fib": {
        const a = xy(d.a);
        const b = xy(d.b);
        if (!a || !b) return;
        stroke([a[0], a[1], b[0], b[1]], "dashed", 1);
        const left = Math.min(a[0], b[0]);
        const right = d.extend ? map.width : Math.max(a[0], b[0]);
        const on = d.levels.filter((l) => l.on).sort((x, y) => x.value - y.value);
        // A light band between each pair of levels, so the zones read at a glance
        for (let i = 0; i < on.length - 1; i++) {
          const y1 = map.y(fibPrice(d, on[i].value));
          const y2 = map.y(fibPrice(d, on[i + 1].value));
          if (y1 === null || y2 === null) continue;
          ctx.fillStyle = alpha(color, i % 2 ? 0.05 : 0.09);
          ctx.fillRect(left, Math.min(y1, y2), right - left, Math.abs(y2 - y1));
        }
        ctx.font = `500 10.5px ${theme.mono}`;
        ctx.textBaseline = "bottom";
        const names = on.map((level) => `${level.value} (${context.format(fibPrice(d, level.value))})`);
        // Named inside the levels' left end, or just left of it where the price scale would cut the names off
        const widest = Math.max(...names.map((n) => ctx.measureText(n).width));
        const outside = left + 4 + widest > map.width && left - 4 - widest > 0;
        ctx.textAlign = outside ? "right" : "left";
        on.forEach((level, i) => {
          const y = map.y(fibPrice(d, level.value));
          if (y === null) return;
          const yy = Math.round(y) + 0.5;
          stroke([left, yy, right, yy], d.style.dash, width);
          ctx.fillStyle = color;
          ctx.fillText(names[i], outside ? left - 4 : left + 4, yy - 2);
        });
        return;
      }
      case "range": {
        const a = xy(d.a);
        const b = xy(d.b);
        if (!a || !b) return;
        const up = d.b.price >= d.a.price;
        const tone = up ? theme.gain : theme.loss;
        const left = Math.min(a[0], b[0]);
        const right = Math.max(a[0], b[0]);
        const top = Math.min(a[1], b[1]);
        const bottom = Math.max(a[1], b[1]);
        ctx.fillStyle = alpha(tone, 0.12);
        ctx.fillRect(left, top, right - left, bottom - top);
        // An arrow down the middle in the move's direction
        const mid = (left + right) / 2;
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(mid, a[1]);
        ctx.lineTo(mid, b[1]);
        ctx.stroke();
        const head = up ? 6 : -6;
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(mid, b[1]);
        ctx.lineTo(mid - 5, b[1] + head);
        ctx.lineTo(mid + 5, b[1] + head);
        ctx.closePath();
        ctx.fill();
        // What it measures, in a box past the end the move went to
        const lines = rangeStats(d.a, d.b, context.info, context.bars, context.barSeconds);
        ctx.font = `500 11px ${theme.mono}`;
        const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
        const h = 36;
        const bx = Math.min(Math.max(4, mid - w / 2), map.width - w - 4);
        const by = up ? Math.max(4, top - h - 6) : Math.min(map.height - h - 4, bottom + 6);
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.roundRect(bx, by, w, h, 5);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lines[0], bx + w / 2, by + 11);
        ctx.fillText(lines[1], bx + w / 2, by + 25);
        return;
      }
      case "text": {
        const at = xy(d.at);
        if (!at) return;
        const to = d.to ? xy(d.to) : null;
        if (to) {
          stroke([at[0], at[1], to[0], to[1]], "solid", 1);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(to[0], to[1], 3, 0, Math.PI * 2);
          ctx.fill();
        }
        const px = TEXT_PX[d.size] ?? TEXT_PX.m;
        const font = `${d.bold ? 600 : 400} ${px}px ${d.mono ? theme.mono : theme.sans}`;
        const measure = (text: string) => {
          ctx.font = font;
          return ctx.measureText(text).width;
        };
        const box = textBox(d, at[0], at[1], measure);
        // A backdrop, so words read over candles; outlined when asked, and while hovered or selected
        ctx.beginPath();
        ctx.roundRect(box.left, box.top, box.right - box.left, box.bottom - box.top, 4);
        if (d.backdrop !== false) {
          ctx.fillStyle = alpha(theme.background, 0.88);
          ctx.fill();
        }
        if (hot || to || d.frame) {
          ctx.strokeStyle = alpha(color, hot || d.frame ? 0.9 : 0.5);
          ctx.lineWidth = 1;
          if (hot && !d.frame && d.backdrop === false) ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.font = font;
        ctx.fillStyle = color;
        const justify = justifyOf(d);
        ctx.textAlign = justify;
        ctx.textBaseline = "middle";
        const x = justify === "left" ? box.left + TEXT_PAD : justify === "right" ? box.right - TEXT_PAD : (box.left + box.right) / 2;
        const lines = (d.text || " ").split("\n");
        const lineH = px * TEXT_LINE;
        lines.forEach((line, i) => ctx.fillText(line, x, box.top + TEXT_PAD + lineH * (i + 0.5)));
        return;
      }
    }
  }

  /** The selected drawing's handles where they are grabbed: round on its points, square on a box's sides */
  private handles(ctx: CanvasRenderingContext2D, d: Drawing, map: ScreenMap, theme: DrawingTheme): void {
    const shape = shapeOf(d, map);
    if (!shape) return;
    const color = this.color(d, theme);
    for (const h of shape.handles) {
      ctx.beginPath();
      if (isSide(h.part)) ctx.roundRect(h.x - 3.5, h.y - 3.5, 7, 7, 1.5);
      else ctx.arc(h.x, h.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = theme.background;
      ctx.fill();
      ctx.strokeStyle = d.locked ? theme.muted : color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  private readout(ctx: CanvasRenderingContext2D, readout: NonNullable<DrawingScene["readout"]>, theme: DrawingTheme): void {
    ctx.font = `500 11px ${theme.mono}`;
    const w = Math.max(...readout.lines.map((l) => ctx.measureText(l).width)) + 14;
    const h = readout.lines.length * 15 + 8;
    const x = readout.x + 14;
    const y = readout.y + 14;
    ctx.fillStyle = alpha(theme.text, 0.92);
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 4);
    ctx.fill();
    ctx.fillStyle = theme.background;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    readout.lines.forEach((line, i) => ctx.fillText(line, x + 7, y + 4 + 15 * (i + 0.5)));
  }
}

class DrawingPaneView implements IPrimitivePaneView {
  private readonly painter: DrawingRenderer;
  constructor(owner: DrawingLayer) {
    this.painter = new DrawingRenderer(owner);
  }
  zOrder() {
    return "top" as const;
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

/** A price tagged on the price scale in a drawing's colour */
class PriceTag implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly price: number,
    private readonly color: string,
    private readonly owner: DrawingLayer,
  ) {}
  coordinate(): number {
    return this.owner.series?.priceToCoordinate(this.price) ?? -100;
  }
  text(): string {
    return this.owner.context?.format(this.price) ?? "";
  }
  textColor(): string {
    return "#ffffff";
  }
  backColor(): string {
    return this.color;
  }
  visible(): boolean {
    return true;
  }
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  scene: DrawingScene = EMPTY;
  context: DrawingContext | null = null;
  theme: DrawingTheme | null = null;
  series: SeriesAttachedParameter<Time>["series"] | null = null;

  private requestUpdate: (() => void) | null = null;
  private readonly views = [new DrawingPaneView(this)];
  private tags: PriceTag[] = [];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  set(scene: DrawingScene): void {
    this.scene = scene;
    this.tags = this.makeTags();
    this.requestUpdate?.();
  }

  setContext(context: DrawingContext, theme: DrawingTheme): void {
    this.context = context;
    this.theme = theme;
    this.tags = this.makeTags();
    this.requestUpdate?.();
  }

  /** Every level's price, and the selected drawing's points' prices */
  private makeTags(): PriceTag[] {
    const theme = this.theme;
    if (!theme) return [];
    const colorOf = (d: Drawing) => (d.style.color === "auto" ? theme.text : d.style.color);
    const tags: PriceTag[] = [];
    const seen = new Set<string>();
    const add = (price: number, color: string) => {
      const key = `${price}|${color}`;
      if (seen.has(key)) return;
      seen.add(key);
      tags.push(new PriceTag(price, color, this));
    };
    for (const d of this.scene.drawings) {
      if (d.kind === "hline") add(d.price, colorOf(d));
      if (d.id !== this.scene.selected) continue;
      if (d.kind === "text") {
        if (d.to) add(d.to.price, colorOf(d));
      } else if (d.kind !== "hline" && d.kind !== "vline") {
        add(d.a.price, colorOf(d));
        add(d.b.price, colorOf(d));
        if ((d.kind === "rect" && d.mid) || d.kind === "half") add((d.a.price + d.b.price) / 2, colorOf(d));
      }
    }
    return tags;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.tags;
  }
}
