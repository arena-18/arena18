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

// The position tool's box: the reward shaded green, the risk red, each level a line with a tag naming it and its price on
// the price scale. It is drawn in the trade lane beside the last candle (tradeLane.ts, 16 Dec 2026: it ran
// right across the page, over the candles), the same width on every timeframe; only while a level is pointed
// at or dragged does its line run back across the candles, to set it against them.
//
// Every timeframe (5 Dec 2026, a user moving targets on longer timeframes): on a longer timeframe the box is a few pixels
// tall, so its tags step clear of each other, joined to their lines, and a press on one grabs its level. A level dragged
// over a candle catches its wick (wickCatch), ringed, and one let go is picked, for the arrow keys to move by a tick.

import { LANE_PX, stackTags, TAGS_TOP, type Lane } from "./tradeLane";

export interface PositionBox {
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  /** The moment it was placed (unix seconds, the opening of the candle it was placed on): it starts on the candle holding it */
  from: number;
  /** The target pinned at this many times the stop's distance; null once dragged off */
  targetR: number | null;
  /** Taken at market: the entry follows the last price until it is placed */
  market: boolean;
}

export type BoxPart = "entry" | "stop" | "target" | "body";

/** What the pills on each line say, worked out by the order card (contracts, dollars, R) */
export interface BoxLabels {
  entry: string;
  stop: string;
  target: string;
  /**
   * A Risk-Sync idea's legs past the first (8 Dec 2026): a dashed rung at each one's entry, named at the box's right
   * ("L2 7 · 23,583.25 · L1 SL" in equal division, where the leg before it is stopped)
   */
  legs?: { slot: number; price: number; text: string }[];
}

export interface BoxColors {
  text: string;
  background: string;
  gain: string;
  loss: string;
  font: string;
}

/** Where a tag starts in from the lane's left edge */
export const TAG_IN = 10;

/** The target counts as past 1R, and gets the 1R tick, from this many R */
const PAST_ONE_R = 1.15;

/**
 * Where 1R sits for a trade in at `entry` with its first stop at `stop`, when its `target` is past 1R; else null
 * (a target at or near 1R is the mark itself)
 */
export function oneRLevel(entry: number, stop: number | null, target: number | null): number | null {
  if (stop === null || target === null) return null;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  // The stop and target on the same side (a stop moved past the entry) leave no 1R to mark from these alone
  if (!(risk > 0) || (target - entry) * (entry - stop) <= 0) return null;
  return reward >= risk * PAST_ONE_R ? entry + Math.sign(target - entry) * risk : null;
}

export interface BoxGeometry {
  left: number;
  right: number;
  entry: number;
  stop: number;
  target: number;
}

/** The x of the candle holding a moment on the chart as it is now (any timeframe), or null while it has no candles */
export type MomentX = (moment: number) => number | null;

/** Where the box sits on screen, in the pane's pixels; null while its prices cannot be placed */
export function boxGeometry(series: ISeriesApi<SeriesType, Time>, box: PositionBox, lane: Lane): BoxGeometry | null {
  const entry = series.priceToCoordinate(box.entry);
  const stop = series.priceToCoordinate(box.stop);
  const target = series.priceToCoordinate(box.target);
  if (entry === null || stop === null || target === null) return null;
  return { left: lane.left, right: lane.right, entry, stop, target };
}

/** A label's height, and the least gap between two */
export const PILL_HEIGHT = 18;
const PILL_GAP = 3;

/**
 * Where each label sits (the middle of its pill): on its line where there is room, else moved away from the entry, the
 * entry's label staying on its line, so the three never overlap however close the lines are; a level off the chart keeps
 * its label at the edge
 */
export function pillRows(geometry: Pick<BoxGeometry, "entry" | "stop" | "target">, min = -Infinity, max = Infinity): Record<"entry" | "stop" | "target", number> {
  // Levels on one line (a stop at the entry) keep the order their kinds lie in: the target's side first when it is above
  const up = geometry.target < geometry.entry || geometry.stop > geometry.entry ? 1 : -1;
  const nudge = 1e-6 * up;
  const [target, entry, stop] = stackTags([geometry.target - nudge, geometry.entry, geometry.stop + nudge], 1, PILL_HEIGHT + PILL_GAP, min, max).map((y) => Math.round(y * 1000) / 1000);
  return { entry, stop, target };
}

/** The part of the box under a point: a label first (it may sit off its line), then the lines, so a thin box is still adjustable */
export function partAt(geometry: BoxGeometry, x: number, y: number, reach: number, pills?: readonly PillRect[]): BoxPart | null {
  for (const pill of pills ?? []) if (x >= pill.x && x <= pill.x + pill.w && y >= pill.y - PILL_HEIGHT / 2 && y <= pill.y + PILL_HEIGHT / 2) return pill.part;
  // Only in the lane: a press on the candles is the candles'
  if (x < geometry.left - reach || x > geometry.right + reach) return null;
  const near = (lineY: number) => Math.abs(y - lineY);
  const lines: [BoxPart, number][] = [
    ["stop", near(geometry.stop)],
    ["target", near(geometry.target)],
    ["entry", near(geometry.entry)],
  ];
  const closest = lines.sort((a, b) => a[1] - b[1])[0];
  if (closest[1] <= reach) return closest[0];
  const top = Math.min(geometry.stop, geometry.target);
  const bottom = Math.max(geometry.stop, geometry.target);
  return x >= geometry.left && y >= top && y <= bottom ? "body" : null;
}

export function alpha(color: string, a: number): string {
  const hex = color.trim().replace("#", "");
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    const n = parseInt(hex, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return color;
}

type Ctx = CanvasRenderingContext2D;

/** Room inside a tag for the dots that say it drags */
export const GRIP_W = 10;

/**
 * A quiet tag: the chart's background under the words, its outline faint until `strong` (pointed at, dragged or picked).
 * One that drags has two columns of dots before its words.
 */
export function paintTag(ctx: Ctx, at: { left: number; y: number; w: number; h: number }, text: string, color: string, background: string, strong: boolean, drags = false): void {
  const left = Math.round(at.left);
  const top = Math.round(at.y - at.h / 2) + 0.5;
  ctx.fillStyle = background;
  ctx.strokeStyle = strong ? color : alpha(color, 0.5);
  ctx.lineWidth = strong ? 1.5 : 1;
  ctx.beginPath();
  ctx.roundRect(left + 0.5, top, at.w, at.h, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = strong ? color : alpha(color, 0.6);
  if (drags) for (const dx of [5.5, 8.5]) for (const dy of [-3, 0, 3]) ctx.fillRect(left + dx, Math.round(at.y) + dy - 0.5, 1.25, 1.25);
  ctx.fillStyle = color;
  ctx.fillText(text, left + 6.5 + (drags ? GRIP_W - 3 : 0), at.y + 0.5);
}

/** How wide a tag is for its words, with the 500 11px font already set */
export const tagWidth = (ctx: Ctx, text: string, drags: boolean): number => ctx.measureText(text).width + 12 + (drags ? GRIP_W - 3 : 0);

/**
 * A level's line: solid across the lane, a hairline on to its price on the scale, and, while it is being worked on
 * (`across`), back across the candles so it can be set against them
 */
export function paintLevel(ctx: Ctx, y: number, lane: Lane, width: number, color: string, opts: { weight?: number; dash?: number[]; strength?: number; across?: boolean } = {}): void {
  const at = Math.round(y) + 0.5;
  const stroke = (x1: number, x2: number, a: number, w: number, dash: number[]) => {
    if (x2 <= x1) return;
    ctx.strokeStyle = alpha(color, a);
    ctx.lineWidth = w;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, at);
    ctx.lineTo(x2, at);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const strength = opts.strength ?? 1;
  if (opts.across) stroke(0, lane.left, 0.6 * strength, 1, [4, 4]);
  stroke(lane.left, lane.right, strength, opts.weight ?? 1.25, opts.dash ?? []);
  stroke(lane.right, width, 0.32 * strength, 1, [1, 3]);
}

/** From a tag moved off its line back to the line, at the lane's left edge */
export function paintLeader(ctx: Ctx, x: number, tagY: number, lineY: number, color: string): void {
  if (Math.abs(tagY - lineY) <= 1) return;
  ctx.strokeStyle = alpha(color, 0.7);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, Math.round(lineY) + 0.5);
  ctx.lineTo(Math.round(x) + 0.5, Math.round(tagY) + 0.5);
  ctx.lineTo(Math.round(x) + TAG_IN - 2, Math.round(tagY) + 0.5);
  ctx.stroke();
}

/** A faint dashed tick in the lane with a small name at its right: 1R, a deeper leg's entry */
export function paintRung(ctx: Ctx, lane: Lane, y: number, name: string, colors: Pick<BoxColors, "text" | "font" | "background">, strength = 0.4, dash: number[] = [3, 3]): void {
  const at = Math.round(y) + 0.5;
  ctx.font = `500 10px ${colors.font}`;
  const w = ctx.measureText(name).width;
  ctx.strokeStyle = alpha(colors.text, strength);
  ctx.lineWidth = 1;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(lane.left, at);
  ctx.lineTo(lane.right - w - 9, at);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = alpha(colors.text, Math.min(1, strength + 0.3));
  ctx.fillText(name, lane.right - w - 5, at);
}

/** Over the candles, the risk and reward are a strip this wide at the lane's right edge */
const STRIP_PX = 5;

/** The reward or risk between two levels, softly shaded; over the candles, a thin strip by the price scale instead */
export function paintZone(ctx: Ctx, lane: Lane, y1: number, y2: number, color: string, a: number): void {
  ctx.fillStyle = alpha(color, lane.over ? Math.min(1, a * 3) : a);
  const left = lane.over ? lane.right - STRIP_PX : lane.left;
  ctx.fillRect(left, Math.min(y1, y2), lane.right - left, Math.abs(y1 - y2));
}

/** The wick a dragged level has caught, ringed */
export function paintCatch(ctx: Ctx, x: number, y: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.stroke();
}

/** A label as last drawn, for a press to grab its level */
export interface PillRect {
  part: "entry" | "stop" | "target";
  x: number;
  /** Its middle */
  y: number;
  w: number;
}

class BoxRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: PositionBoxPrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { box, labels, colors, chart, series, active, picked } = this.owner;
    this.owner.pills = [];
    if (!box || !labels || !colors || !chart || !series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const lane = this.owner.lane?.(mediaSize.width) ?? { left: Math.max(0, mediaSize.width - LANE_PX), right: mediaSize.width };
      const g = boxGeometry(series, box, lane);
      if (!g) return;
      paintZone(ctx, lane, g.entry, g.target, colors.gain, 0.14);
      paintZone(ctx, lane, g.entry, g.stop, colors.loss, 0.14);

      // 1R on the way to a further target, where there is room for it between the lines
      const oneR = oneRLevel(box.entry, box.stop, box.target);
      const oneY = oneR === null ? null : series.priceToCoordinate(oneR);
      const legYs = (labels.legs ?? []).map((l) => series.priceToCoordinate(l.price));
      if (oneY !== null && [g.target, g.entry].every((y) => Math.abs(oneY - y) >= 14)) paintRung(ctx, lane, oneY, "1R", colors);

      const strong = (part: BoxPart) => active === part || picked === part;
      const level = (part: "entry" | "stop" | "target", color: string) =>
        paintLevel(ctx, g[part], lane, mediaSize.width, color, { weight: strong(part) ? 2 : 1.25, dash: part === "entry" && box.market ? [4, 3] : [], across: active === part });
      level("target", colors.gain);
      level("stop", colors.loss);
      level("entry", colors.text);
      // A Risk-Sync idea's deeper legs, each named at its entry
      // named only where the name is clear of the lines and of the other legs (a short box, a long timeframe)
      const roomy = [g.target, g.entry, g.stop, ...legYs.filter((v) => v !== null)];
      (labels.legs ?? []).forEach((leg, i) => {
        const y = legYs[i];
        if (y === null) return;
        const clear = roomy.filter((v) => Math.abs(v - y) < 14).length <= 1;
        paintRung(ctx, lane, y, clear ? leg.text : "", colors, 0.55, [4, 3]);
      });

      ctx.font = `500 11px ${colors.font}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const half = PILL_HEIGHT / 2 + 3;
      const rows = pillRows(g, TAGS_TOP + half, mediaSize.height - half);
      const pill = (part: "entry" | "stop" | "target", text: string, color: string) => {
        const y = rows[part];
        const off = g[part] < 0 ? "↑ " : g[part] > mediaSize.height ? "↓ " : "";
        const w = tagWidth(ctx, off + text, true);
        // A phone: moved in from the price scale rather than cut off by it
        const x = Math.max(2, Math.min(lane.left + TAG_IN, mediaSize.width - w - 4));
        if (!off) paintLeader(ctx, lane.left + 3, y, g[part], color);
        paintTag(ctx, { left: x, y, w, h: PILL_HEIGHT }, off + text, color, colors.background, strong(part), true);
        this.owner.pills.push({ part, x, y, w });
      };
      pill("target", labels.target, colors.gain);
      pill("stop", labels.stop, colors.loss);
      pill("entry", labels.entry, colors.text);

      const caught = this.owner.caught;
      if (caught) paintCatch(ctx, caught.x, caught.y, colors.text);
    });
  }
}

class BoxPaneView implements IPrimitivePaneView {
  private readonly painter: BoxRenderer;
  constructor(owner: PositionBoxPrimitive) {
    this.painter = new BoxRenderer(owner);
  }
  zOrder() {
    return "top" as const;
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

class LevelTag implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly owner: PositionBoxPrimitive,
    private readonly level: "entry" | "stop" | "target",
  ) {}
  coordinate(): number {
    const { box, series } = this.owner;
    if (!box || !series) return -100;
    return series.priceToCoordinate(box[this.level]) ?? -100;
  }
  text(): string {
    const { box, format } = this.owner;
    return box && format ? format(box[this.level]) : "";
  }
  textColor(): string {
    return this.level === "entry" ? (this.owner.colors?.background ?? "#fff") : "#ffffff";
  }
  backColor(): string {
    const colors = this.owner.colors;
    if (!colors) return "transparent";
    return this.level === "target" ? colors.gain : this.level === "stop" ? colors.loss : colors.text;
  }
  visible(): boolean {
    return this.owner.box !== null;
  }
}

export class PositionBoxPrimitive implements ISeriesPrimitive<Time> {
  box: PositionBox | null = null;
  labels: BoxLabels | null = null;
  colors: BoxColors | null = null;
  format: ((price: number) => string) | null = null;
  /** The part hovered or dragged, drawn heavier */
  active: BoxPart | null = null;
  chart: IChartApiBase<Time> | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  /** The trade lane on the chart as it is now */
  lane: ((width: number) => Lane) | null = null;
  /** The level last let go, which the arrow keys move */
  picked: BoxPart | null = null;
  /** The wick a dragged level has caught, in the pane's pixels */
  caught: { x: number; y: number } | null = null;
  /** The labels as last drawn */
  pills: PillRect[] = [];

  private requestUpdate: (() => void) | null = null;
  private readonly views = [new BoxPaneView(this)];
  private readonly tags = [new LevelTag(this, "target"), new LevelTag(this, "entry"), new LevelTag(this, "stop")];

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

  set(box: PositionBox | null, labels: BoxLabels | null): void {
    this.box = box;
    this.labels = labels;
    this.requestUpdate?.();
  }

  setActive(part: BoxPart | null): void {
    if (part === this.active) return;
    this.active = part;
    this.requestUpdate?.();
  }

  setPicked(part: BoxPart | null): void {
    if (part === this.picked) return;
    this.picked = part;
    this.requestUpdate?.();
  }

  setCaught(caught: { x: number; y: number } | null): void {
    if (!caught && !this.caught) return;
    this.caught = caught;
    this.requestUpdate?.();
  }

  setColors(colors: BoxColors, format: (price: number) => string): void {
    this.colors = colors;
    this.format = format;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.box ? this.views : [];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.box ? this.tags : [];
  }
}
