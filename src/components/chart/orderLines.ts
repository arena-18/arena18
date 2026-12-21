import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import { paintCatch, paintLeader, paintLevel, paintTag, TAG_IN, tagWidth } from "./positionBox";
import { stackTags, TAGS_TOP, type Lane } from "./tradeLane";

// The account's position and working orders on the chart, in the trade lane beside the last candle (tradeLane.ts): each a
// line across the lane with a tag saying what it is (size, dollars, R) and, where it can be closed from the chart, an ×
// that cancels the order or flattens the position. Nothing of them is drawn over the candles (16 Dec 2026) but the level
// being worked on, whose line runs back across them. Fills are marked on their candles, and each finished trade is a line
// from its entry to its exit. While an add is planned, its box has the lane and only the position's tag shows, past it.

/** A working order or the open position, as a line across the chart */
export interface OrderLine {
  key: string;
  price: number;
  /** What its tag says */
  title: string;
  tone: "text" | "gain" | "loss" | "muted";
  /** A stop or target waiting on an entry that has not filled */
  waiting?: boolean;
  /** Not an order yet: a handle dragged to add one (a stop for a position with none) */
  ghost?: boolean;
  /** Can be dragged, catching these levels within R_CATCH_PX, or within a level's own `reach` in pixels */
  drag?: { snaps: { price: number; name: string; reach?: number }[] };
  /** Its tag has an ×; this says what pressing it does ("Cancel", "Flatten") */
  close?: string;
}

/** What another line says while one is dragged: a resting entry the dragged stop would cancel, or keep */
export interface LineSaid {
  key: string;
  title: string;
  tone: OrderLine["tone"];
}

/** A fill, marked where it happened */
export interface FillMark {
  /** Unix seconds */
  time: number;
  price: number;
  side: "buy" | "sell";
}

/** A finished trade, as a line from its entry to its exit */
export interface TradePath {
  fromTime: number;
  fromPrice: number;
  toTime: number;
  toPrice: number;
  won: boolean;
}

export interface LineColors {
  text: string;
  muted: string;
  background: string;
  gain: string;
  loss: string;
  font: string;
}

interface Rect {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const TAG_H = 18;
const CLOSE_W = 18;
/** The least space between two tags' middles */
const TAG_STEP = TAG_H + 3;

const toneOf = (colors: LineColors, tone: OrderLine["tone"]) => (tone === "gain" ? colors.gain : tone === "loss" ? colors.loss : tone === "muted" ? colors.muted : colors.text);

class LinesRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: OrderLinesPrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    const o = this.owner;
    const { colors, chart, series } = o;
    if (!colors || !chart || !series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const width = mediaSize.width;
      const x = (time: number) => {
        const bar = o.barTime?.(time);
        return bar === null || bar === undefined ? null : chart.timeScale().timeToCoordinate(bar as Time);
      };

      // Finished trades, then the fills on top of them
      for (const path of o.paths) {
        const x1 = x(path.fromTime);
        const x2 = x(path.toTime);
        const y1 = series.priceToCoordinate(path.fromPrice);
        const y2 = series.priceToCoordinate(path.toPrice);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
        ctx.strokeStyle = path.won ? colors.gain : colors.loss;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const fill of o.fills) {
        const fx = x(fill.time);
        const fy = series.priceToCoordinate(fill.price);
        if (fx === null || fy === null) continue;
        // A buy points up from under its price, a sell down from over it
        const up = fill.side === "buy";
        ctx.fillStyle = up ? colors.gain : colors.loss;
        ctx.strokeStyle = colors.background;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx - 5, fy + (up ? 8 : -8));
        ctx.lineTo(fx + 5, fy + (up ? 8 : -8));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // The lines in the trade lane, then their tags, each on its line or stepped clear of the others
      const closes: Rect[] = [];
      const tags: Rect[] = [];
      const lane = o.lane?.(width) ?? { left: 0, right: width };
      // A box being planned (an add, while a trade is on) has the lane: its levels are in the way of nothing, so only what
      // is clear of them shows here, faint and with no tag; the order strip says what is held
      const planned = o.planning?.() ?? null;
      const planning = planned !== null;
      const plannedYs = (planned ?? []).map((p) => series.priceToCoordinate(p)).filter((v) => v !== null);
      const lines = o.lines
        .map((line) => {
          const over = o.moving?.key === line.key ? o.moving : null;
          const price = over ? over.price : line.price;
          // A line the dragged one acts on says so, in the tone of what would happen to it
          const said = over ? null : (o.moving?.others?.find((s) => s.key === line.key) ?? null);
          return { line: said ? { ...line, tone: said.tone } : line, title: over ? over.title : said ? said.title : line.title, y: series.priceToCoordinate(price), said: !!said };
        })
        .filter((l): l is { line: OrderLine; title: string; y: NonNullable<ReturnType<typeof series.priceToCoordinate>>; said: boolean } => l.y !== null);
      for (const { line, y, said } of lines) {
        const hot = said || o.hot === line.key || o.moving?.key === line.key || o.picked === line.key;
        if (planning && !hot && plannedYs.some((p) => Math.abs(p - y) < TAG_STEP / 2)) continue;
        paintLevel(ctx, y, lane, width, toneOf(colors, line.tone), {
          weight: hot ? 2 : 1.25,
          dash: line.ghost || line.waiting ? [2, 3] : [],
          strength: line.ghost ? 0.55 : planning ? 0.4 : 1,
          across: said || o.hot === line.key || o.moving?.key === line.key,
        });
      }
      // The position's tag stays on its line and the others step clear of it; with none, the entry still resting
      const tagged = planning ? lines.filter((l) => l.said || o.moving?.key === l.line.key) : lines;
      const held = tagged.findIndex((l) => l.line.tone === "text");
      const anchor = held >= 0 ? held : Math.max(0, tagged.findIndex((l) => l.line.tone === "muted"));
      const half = TAG_H / 2 + 3;
      const rows = stackTags(tagged.map((l) => l.y), anchor, TAG_STEP, TAGS_TOP + half, mediaSize.height - half);
      ctx.font = `500 11px ${colors.font}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (const [i, { line, title: words, y: lineY, said }] of tagged.entries()) {
        const color = toneOf(colors, line.tone);
        const hot = said || o.hot === line.key || o.moving?.key === line.key || o.picked === line.key;
        const y = rows[i];
        const off = lineY < 0 ? "↑ " : lineY > mediaSize.height ? "↓ " : "";
        const title = off + words;
        const w = tagWidth(ctx, title, !!line.drag) + (line.close ? CLOSE_W : 0);
        const left = Math.max(2, Math.min(lane.left + TAG_IN, width - w - 4));
        ctx.globalAlpha = line.ghost ? 0.7 : 1;
        if (!off && !planning) paintLeader(ctx, lane.left + 3, y, lineY, color);
        const top = Math.round(y - TAG_H / 2) + 0.5;
        paintTag(ctx, { left, y, w, h: TAG_H }, title, color, colors.background, hot, !!line.drag);
        ctx.lineWidth = 1;
        tags.push({ key: line.key, x: left, y: top, w, h: TAG_H });
        if (line.close) {
          const cx = left + w - CLOSE_W;
          const hotClose = o.hotClose === line.key;
          if (hotClose) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.roundRect(cx + 0.5, top, CLOSE_W, TAG_H, [0, 4, 4, 0]);
            ctx.fill();
          }
          ctx.strokeStyle = color;
          ctx.globalAlpha = hotClose ? 1 : 0.4;
          ctx.beginPath();
          ctx.moveTo(cx + 0.5, top + 3);
          ctx.lineTo(cx + 0.5, top + TAG_H - 3);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = hotClose ? colors.background : color;
          ctx.lineWidth = 1.5;
          const mx = cx + CLOSE_W / 2;
          ctx.beginPath();
          ctx.moveTo(mx - 3, y - 3);
          ctx.lineTo(mx + 3, y + 3);
          ctx.moveTo(mx + 3, y - 3);
          ctx.lineTo(mx - 3, y + 3);
          ctx.stroke();
          closes.push({ key: line.key, x: cx, y: top, w: CLOSE_W, h: TAG_H });
        }
        ctx.globalAlpha = 1;
      }
      o.closes = closes;
      o.tags = tags;
      if (o.caught) paintCatch(ctx, o.caught.x, o.caught.y, colors.text);
    });
  }
}

class LinesPaneView implements IPrimitivePaneView {
  private readonly painter: LinesRenderer;
  constructor(owner: OrderLinesPrimitive) {
    this.painter = new LinesRenderer(owner);
  }
  zOrder() {
    return "top" as const;
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

class PriceTag implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly owner: OrderLinesPrimitive,
    readonly key: string,
  ) {}
  private line(): OrderLine | undefined {
    return this.owner.lines.find((l) => l.key === this.key);
  }
  private price(): number | null {
    const moving = this.owner.moving;
    return moving?.key === this.key ? moving.price : (this.line()?.price ?? null);
  }
  coordinate(): number {
    const price = this.price();
    return price === null ? -100 : (this.owner.series?.priceToCoordinate(price) ?? -100);
  }
  text(): string {
    const price = this.price();
    return price === null || !this.owner.format ? "" : this.owner.format(price);
  }
  textColor(): string {
    const line = this.line();
    return line && (line.tone === "gain" || line.tone === "loss") ? "#ffffff" : (this.owner.colors?.background ?? "#ffffff");
  }
  backColor(): string {
    const line = this.line();
    return line && this.owner.colors ? toneOf(this.owner.colors, line.tone) : "transparent";
  }
  visible(): boolean {
    const line = this.line();
    // The box being planned tags its own levels, so one price never shows twice
    return line !== undefined && !line.ghost && !(this.owner.planning?.() ?? []).includes(line.price);
  }
}

export class OrderLinesPrimitive implements ISeriesPrimitive<Time> {
  lines: OrderLine[] = [];
  fills: FillMark[] = [];
  paths: TradePath[] = [];
  colors: LineColors | null = null;
  format: ((price: number) => string) | null = null;
  /** The bar a moment falls in, by its time; null when the chart holds none */
  barTime: ((time: number) => number | null) | null = null;
  /** The trade lane on the chart as it is now */
  lane: ((width: number) => Lane) | null = null;
  /** An add (or another entry) is being planned, its box in the lane */
  planning: (() => readonly number[] | null) | null = null;
  /** The line last let go, which the arrow keys move */
  picked: string | null = null;
  /** The wick a dragged line has caught, in the pane's pixels */
  caught: { x: number; y: number } | null = null;
  /** The line being dragged: where it is now and what it says, and what the lines it acts on say meanwhile */
  moving: { key: string; price: number; title: string; others?: LineSaid[] } | null = null;
  /** The line, and the ×, under the pointer */
  hot: string | null = null;
  hotClose: string | null = null;
  /** Where each × and tag was last drawn, in the pane's pixels */
  closes: Rect[] = [];
  tags: Rect[] = [];
  chart: IChartApiBase<Time> | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;

  private requestUpdate: (() => void) | null = null;
  private readonly views = [new LinesPaneView(this)];
  private axis: PriceTag[] = [];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  setLines(lines: OrderLine[]): void {
    this.lines = lines;
    const keys = lines.map((l) => l.key);
    if (keys.length !== this.axis.length || keys.some((k, i) => k !== this.axis[i].key)) {
      this.axis = keys.map((key) => new PriceTag(this, key));
    }
    if (!lines.some((l) => l.key === this.hot)) this.hot = null;
    if (!lines.some((l) => l.key === this.hotClose)) this.hotClose = null;
    if (!lines.some((l) => l.key === this.picked)) this.picked = null;
    this.requestUpdate?.();
  }

  setExecutions(fills: FillMark[], paths: TradePath[]): void {
    this.fills = fills;
    this.paths = paths;
    this.requestUpdate?.();
  }

  setMoving(moving: OrderLinesPrimitive["moving"]): void {
    this.moving = moving;
    this.requestUpdate?.();
  }

  setPicked(key: string | null): void {
    if (key === this.picked) return;
    this.picked = key;
    this.requestUpdate?.();
  }

  setCaught(caught: { x: number; y: number } | null): void {
    if (!caught && !this.caught) return;
    this.caught = caught;
    this.requestUpdate?.();
  }

  setHot(line: string | null, close: string | null): void {
    if (line === this.hot && close === this.hotClose) return;
    this.hot = line;
    this.hotClose = close;
    this.requestUpdate?.();
  }

  setColors(colors: LineColors, format: (price: number) => string): void {
    this.colors = colors;
    this.format = format;
    this.requestUpdate?.();
  }

  /** The × under a point, if any */
  closeAt(x: number, y: number): string | null {
    return this.closes.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)?.key ?? null;
  }

  /** The tag under a point, if any: a line can be grabbed by its tag as well as along itself */
  tagAt(x: number, y: number): string | null {
    return this.tags.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)?.key ?? null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axis;
  }
}
