import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { BoxDrawing, Drawing, LineDrawing, TableOutput } from "@/lib/indicators/types";

// Every indicator's lines, boxes, labels and corner tables, painted over the candles (boxes marked `behind` under them).
// Positions are bar indexes, so drawings reach into the room past the last candle as Pine's do with bar_index.

const FONT_STACK = "ui-monospace, SFMono-Regular, Menlo, monospace";
const LABEL_FONT = `10px ${FONT_STACK}`;
/** The height kept between two labels written after their lines */
const AFTER_LINE = 12;
/** A right-edge label's height, for stacking them */
const LABEL_LINE = 12;
/** A filled tag at the right edge (a level that has to be seen): its font and height */
const FILLED_FONT = `600 11px ${FONT_STACK}`;
const FILLED_LINE = 17;
const TABLE_FONT_SIZE = 11;
const TABLE_PAD_X = 8;
const TABLE_PAD_Y = 5;
const TABLE_MARGIN = 8;
/** How near the pointer must come to a label with a hint, in pixels; a finger is less exact */
const HINT_REACH = 6;
const HINT_REACH_TOUCH = 16;

export interface PaintColors {
  text: string;
  surface: string;
  border: string;
}

/** A label with a hint under the pointer: its lines and where it sits in the pane, for the page to show beside it */
export interface ChartHint {
  lines: string[];
  left: number;
  top: number;
  right: number;
  bottom: number;
  paneWidth: number;
  paneHeight: number;
}

interface Spot {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface HintSpot extends Spot {
  lines: string[];
}

/** A folding table's header (or its folded chip), whose click folds it or opens it */
interface FoldSpot extends Spot {
  key: string;
}

interface Scene {
  drawings: Drawing[];
  tables: TableOutput[];
  colors: PaintColors;
  /** The legend over the chart's top left, which tables there step under */
  legend: { width: number; height: number };
  folded: ReadonlySet<string>;
}

/** An rgb triple from a #rrggbb or rgb()/rgba() colour, for picking ink that reads on it */
function rgbOf(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{6})/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** Black or white, whichever reads on `color` */
function inkOn(color: string): string {
  const rgb = rgbOf(color);
  if (!rgb) return "#000";
  const [r, g, b] = rgb.map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#000" : "#fff";
}

/** Bar index to x; the library maps only whole indexes, so positions between bars are worked out from the spacing */
function xMapper(chart: IChartApi): (index: number) => number | null {
  const scale = chart.timeScale();
  const spacing = scale.options().barSpacing;
  return (index: number) => {
    const whole = Math.floor(index);
    const base = scale.logicalToCoordinate(whole as Logical);
    return base === null ? null : base + (index - whole) * spacing;
  };
}

/** A box, unless off the pane */
function paintBox(ctx: CanvasRenderingContext2D, drawing: BoxDrawing, x: (index: number) => number | null, y: (price: number) => number | null, paneWidth: number): void {
  const x1 = x(drawing.x1);
  const x2 = x(drawing.x2);
  const top = y(drawing.top);
  const bottom = y(drawing.bottom);
  if (x1 === null || x2 === null || top === null || bottom === null) return;
  if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > paneWidth) return;
  const left = Math.round(Math.min(x1, x2));
  const width = Math.max(1, Math.round(Math.abs(x2 - x1)));
  const upper = Math.round(Math.min(top, bottom));
  const height = Math.max(1, Math.round(Math.abs(bottom - top)));
  if (drawing.fill) {
    ctx.fillStyle = drawing.fill;
    ctx.fillRect(left, upper, width, height);
  }
  if (drawing.border) {
    ctx.strokeStyle = drawing.border;
    ctx.lineWidth = drawing.borderWidth ?? 1;
    ctx.setLineDash(drawing.dash ?? []);
    ctx.strokeRect(left + 0.5, upper + 0.5, width, height);
  }
}

class FrontRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly source: IndicatorPaint) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { chart, series, scene } = this.source;
    if (!chart || !series) return;
    const x = xMapper(chart);
    const y = (price: number) => series.priceToCoordinate(price);
    const viewRight = chart.timeScale().getVisibleLogicalRange()?.to ?? null;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.font = LABEL_FONT;
      const hints: HintSpot[] = [];
      /** Labels written after a line's end: laid out together from the top so none overlaps another */
      const afterLabels: { text: string; left: number; right: number; y: number; color: string; alpha: number }[] = [];
      /** Labels at the right edge over lines carried to it: stacked, so levels a few ticks apart keep their names apart */
      const edgeLabels: { text: string; x: number; y: number; below: boolean; color: string; fill: boolean; alpha: number }[] = [];

      for (const drawing of scene.drawings) {
        if (drawing.kind === "tag") continue;
        ctx.globalAlpha = drawing.alpha ?? 1;
        if (drawing.kind === "line") {
          if (drawing.vertical) {
            const vx = x(drawing.x1);
            if (vx === null || vx < 0 || vx > mediaSize.width) continue;
            ctx.beginPath();
            ctx.strokeStyle = drawing.color;
            ctx.lineWidth = drawing.width ?? 1;
            ctx.setLineDash(drawing.dash ?? []);
            ctx.moveTo(Math.round(vx) + 0.5, 0);
            ctx.lineTo(Math.round(vx) + 0.5, mediaSize.height);
            ctx.stroke();
            continue;
          }
          const start = x(drawing.x1);
          // A level held to the strip by the price scale starts there, or where it starts if further right
          const strip = drawing.extendRight && drawing.pinnedFrom !== undefined ? mediaSize.width * drawing.pinnedFrom : null;
          const x1 = strip === null ? start : start === null ? strip : Math.max(start, strip);
          const x2 = drawing.extendRight ? mediaSize.width : x(drawing.x2);
          const y1 = y(drawing.y1);
          const y2 = y(drawing.y2);
          if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
          if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > mediaSize.width) continue;
          ctx.beginPath();
          ctx.strokeStyle = drawing.color;
          ctx.lineWidth = drawing.width ?? 1;
          ctx.setLineDash(drawing.dash ?? []);
          // Half a pixel keeps 1px level and upright lines crisp
          ctx.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
          ctx.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5);
          ctx.stroke();
          if (!drawing.label) continue;
          const labelX = labelXOf(drawing, Math.max(x1, x2), viewRight, mediaSize.width);
          if (labelX === null) continue;
          const below = drawing.labelSide === "below";
          const color = drawing.labelColor ?? drawing.color;
          if (drawing.labelAt === "after") {
            const left = labelX + 8;
            afterLabels.push({ text: drawing.label, left, right: left + ctx.measureText(drawing.label).width, y: y2 + 0.5, color, alpha: drawing.alpha ?? 1 });
          } else if (drawing.extendRight && !drawing.labelFollowsView) {
            edgeLabels.push({
              text: drawing.label,
              x: labelX - 3,
              y: Math.max(y1, y2) + (below ? 3 : -2),
              below,
              color,
              fill: Boolean(drawing.labelFill),
              alpha: drawing.alpha ?? 1,
            });
          } else {
            ctx.fillStyle = color;
            ctx.textAlign = "right";
            ctx.textBaseline = below ? "top" : "bottom";
            ctx.fillText(drawing.label, labelX - 3, Math.max(y1, y2) + (below ? 3 : -2));
          }
        } else if (drawing.kind === "box") {
          if (!drawing.behind) paintBox(ctx, drawing, x, y, mediaSize.width);
        } else {
          const bx = x(drawing.x);
          const py = y(drawing.y);
          if (bx === null || py === null) continue;
          const px = bx + (drawing.dx ?? 0);
          const align = drawing.align ?? "left";
          const baseline = drawing.baseline ?? "middle";
          const size = drawing.size ?? 11;
          ctx.font = `${drawing.bold === false ? "400" : "600"} ${size}px ${FONT_STACK}`;
          const lines = drawing.text.split("\n");
          const lineHeight = size + 2;
          const lift = baseline === "bottom" ? -6 : baseline === "top" ? 6 : 0;
          // Text anchored at its bottom grows upward, so the last line sits on the anchor
          const first = baseline === "bottom" ? -(lines.length - 1) * lineHeight : baseline === "top" ? 0 : (-(lines.length - 1) * lineHeight) / 2;
          const w = Math.max(...lines.map((line) => ctx.measureText(line).width));
          const left = align === "center" ? px - w / 2 : align === "right" ? px - w : px;
          const anchor = py + lift + (drawing.dy ?? 0) + first;
          const top = baseline === "bottom" ? anchor - size : baseline === "top" ? anchor : anchor - size / 2;
          if (drawing.backdrop) {
            ctx.fillStyle = drawing.backdrop;
            ctx.beginPath();
            ctx.roundRect(left - 3, top - 2, w + 6, lines.length * lineHeight + 2, 3);
            ctx.fill();
          }
          ctx.fillStyle = drawing.color;
          ctx.textAlign = align;
          ctx.textBaseline = baseline;
          lines.forEach((line, n) => ctx.fillText(line, px, anchor + n * lineHeight));
          // A ring round a one-line label, a pill round longer text
          if (drawing.ring && lines.length === 1) {
            const cx = left + w / 2;
            const cy = py + lift + (drawing.dy ?? 0) + (baseline === "bottom" ? -size / 2 : baseline === "top" ? size / 2 : 0);
            const half = Math.max(w, size * 0.9) / 2 + 3;
            const tall = size / 2 + 3;
            ctx.beginPath();
            ctx.roundRect(cx - half, cy - tall, half * 2, tall * 2, tall);
            ctx.strokeStyle = drawing.ring;
            ctx.lineWidth = 1.25;
            ctx.setLineDash(drawing.ringDashed ? [2, 2] : []);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          if (drawing.hint?.length) hints.push({ left, top, right: left + w, bottom: top + lines.length * lineHeight, lines: drawing.hint });
          ctx.font = LABEL_FONT;
        }
      }

      // The labels after lines' ends, from the top: each a line below any above it that shares its room
      ctx.font = LABEL_FONT;
      afterLabels.sort((a, b) => a.y - b.y);
      const laid: typeof afterLabels = [];
      for (const label of afterLabels) {
        let at = label.y;
        for (const above of laid) if (label.left < above.right && label.right > above.left && at - above.y < AFTER_LINE) at = above.y + AFTER_LINE;
        laid.push({ ...label, y: at });
        ctx.globalAlpha = label.alpha;
        ctx.fillStyle = label.color;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label.text, label.left, at);
      }
      // The right edge's labels, from the top, each at least a line below the one above it; a filled one a tag's height
      const bottomOf = (label: (typeof edgeLabels)[number]) => (label.below ? label.y + LABEL_LINE : label.y);
      edgeLabels.sort((a, b) => bottomOf(a) - bottomOf(b));
      let lastBottom = -Infinity;
      for (const label of edgeLabels) {
        const height = label.fill ? FILLED_LINE : LABEL_LINE;
        const bottom = Math.max(bottomOf(label), lastBottom + height);
        lastBottom = bottom;
        ctx.globalAlpha = label.alpha;
        ctx.font = label.fill ? FILLED_FONT : LABEL_FONT;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        if (label.fill) {
          const width = ctx.measureText(label.text).width + 10;
          ctx.fillStyle = label.color;
          ctx.beginPath();
          ctx.roundRect(label.x - width, bottom - FILLED_LINE + 1, width, FILLED_LINE - 1, 3);
          ctx.fill();
          ctx.fillStyle = inkOn(label.color);
          ctx.fillText(label.text, label.x - 5, bottom - 2);
          continue;
        }
        ctx.fillStyle = label.color;
        ctx.fillText(label.text, label.x, bottom);
      }
      ctx.globalAlpha = 1;
      const folds: FoldSpot[] = [];
      this.drawTables(ctx, mediaSize.width, mediaSize.height, folds);
      this.source.hintSpots = hints;
      this.source.foldSpots = folds;
      const spot = this.source.hovered();
      this.source.report(
        spot
          ? { lines: spot.lines, left: spot.left, top: spot.top, right: spot.right, bottom: spot.bottom, paneWidth: mediaSize.width, paneHeight: mediaSize.height }
          : null,
      );
      ctx.restore();
    });
  }

  /** Each table in its corner, tables sharing a corner stacked away from it, those at the top kept under the legend */
  private drawTables(ctx: CanvasRenderingContext2D, paneWidth: number, paneHeight: number, folds: FoldSpot[]): void {
    const { colors, legend, folded } = this.source.scene;
    const used: Record<string, number> = {};
    const placed: Spot[] = [];
    ctx.setLineDash([]);
    ctx.textBaseline = "middle";
    for (const shown of this.source.scene.tables) {
      // A folding table: its chip while folded, else the table, marked ▸ or ▾ at the start of its first row
      const fold = shown.fold;
      const isFolded = fold ? folded.has(fold.key) : false;
      const rows = fold ? (isFolded ? fold.rows : shown.rows) : shown.rows;
      const table: TableOutput = fold
        ? { ...shown, rows: rows.map((row, r) => (r === 0 ? row.map((cell, c) => (c === 0 ? { ...cell, text: `${isFolded ? "▸" : "▾"} ${cell.text}` } : cell)) : row)) }
        : shown;
      if (!table.rows.length) continue;
      const fontSize = table.size ?? TABLE_FONT_SIZE;
      const rowHeight = fontSize + TABLE_PAD_Y * 2;
      const columns = Math.max(...table.rows.map((row) => row.length));
      const widths = new Array<number>(columns).fill(0);
      for (const row of table.rows) {
        row.forEach((cell, c) => {
          ctx.font = `${cell.bold ? "600" : "400"} ${fontSize}px ${FONT_STACK}`;
          widths[c] = Math.max(widths[c], ctx.measureText(cell.text).width + TABLE_PAD_X * 2);
        });
      }
      const width = widths.reduce((sum, w) => sum + w, 0);
      const height = table.rows.length * rowHeight;
      const offset = used[table.position] ?? 0;
      used[table.position] = offset + height + TABLE_MARGIN;
      const left =
        table.position === "top-center" || table.position === "bottom-center"
          ? (paneWidth - width) / 2
          : table.position === "bottom-left" || table.position === "top-left"
            ? TABLE_MARGIN
            : paneWidth - width - TABLE_MARGIN;
      const fromTop = table.position.startsWith("top");
      const underLegend = left < legend.width + TABLE_MARGIN;
      let top = fromTop ? TABLE_MARGIN + offset + (underLegend ? legend.height + TABLE_MARGIN : 0) : paneHeight - TABLE_MARGIN - offset - height;
      // One from the bottom taller than the chart keeps its first row (a folding table's ▾) clear of the legend
      if (!fromTop) top = Math.max(top, TABLE_MARGIN + (underLegend ? legend.height + TABLE_MARGIN : 0));
      // Tables from different corners can meet on a narrow chart; step clear of them
      for (let tries = 0; tries < placed.length + 1; tries++) {
        const hit = placed.find((box) => left < box.right && left + width > box.left && top < box.bottom && top + height > box.top);
        if (!hit) break;
        top = fromTop ? hit.bottom + TABLE_MARGIN : hit.top - TABLE_MARGIN - height;
      }
      placed.push({ left, top, right: left + width, bottom: top + height });
      if (fold) folds.push({ left, top, right: left + width, bottom: top + (isFolded ? height : rowHeight), key: fold.key });

      // A bare note (no background) is drawn as plain text
      if (table.background !== "none") {
        ctx.fillStyle = table.background ?? colors.surface;
        ctx.globalAlpha = 0.92;
        ctx.fillRect(Math.round(left), Math.round(top), Math.round(width), height);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = table.border ?? colors.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(width), height);
      }
      const centred = table.align === "center";
      table.rows.forEach((row, r) => {
        let cellLeft = left;
        const rowTop = top + r * rowHeight;
        row.forEach((cell, c) => {
          if (cell.background) {
            ctx.fillStyle = cell.background;
            ctx.fillRect(Math.round(cellLeft), rowTop, Math.round(widths[c]), rowHeight);
          }
          ctx.font = `${cell.bold ? "600" : "400"} ${fontSize}px ${FONT_STACK}`;
          ctx.fillStyle = cell.color ?? colors.text;
          ctx.textAlign = centred ? "center" : "left";
          ctx.fillText(cell.text, centred ? cellLeft + widths[c] / 2 : cellLeft + TABLE_PAD_X, rowTop + rowHeight / 2 + 0.5);
          if (cell.underline) {
            ctx.fillStyle = cell.underline;
            ctx.fillRect(Math.round(cellLeft) + 2, rowTop + rowHeight - 1, Math.round(widths[c]) - 4, 1);
          }
          cellLeft += widths[c];
        });
      });
    }
  }
}

/** Where a line's label sits, or null when it should be hidden */
function labelXOf(drawing: LineDrawing, lineEnd: number, viewRight: number | null, paneWidth: number): number | null {
  if (!drawing.labelFollowsView || viewRight === null) return lineEnd;
  if (viewRight < drawing.x1) return null;
  if (viewRight > drawing.x2) return drawing.labelWhenPast ? lineEnd : null;
  return Math.min(lineEnd, paneWidth);
}

/** Boxes behind the candles (a volume profile's rows), some held to the screen rather than the candles */
class BehindRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly boxes: BoxDrawing[],
    private readonly source: IndicatorPaint,
  ) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { chart, series } = this.source;
    if (!chart || !series) return;
    const x = xMapper(chart);
    const y = (price: number) => series.priceToCoordinate(price);
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      for (const box of this.boxes) {
        ctx.globalAlpha = (box as Drawing).alpha ?? 1;
        if (!box.pinned) {
          paintBox(ctx, box, x, y, mediaSize.width);
          continue;
        }
        // Held to the screen: its place a share of the chart's width from the left edge
        const top = y(box.top);
        const bottom = y(box.bottom);
        if (top === null || bottom === null || !box.fill) continue;
        const left = Math.round(box.pinned.from * mediaSize.width);
        const width = Math.max(1, Math.round((box.pinned.to - box.pinned.from) * mediaSize.width));
        const rows = Math.abs(bottom - top);
        ctx.fillStyle = box.fill;
        if (box.pinned.thick) {
          const height = Math.max(1, Math.min(box.pinned.thick, Math.round(rows)));
          ctx.fillRect(left, Math.round((top + bottom) / 2 - height / 2), width, height);
        } else ctx.fillRect(left, Math.round(Math.min(top, bottom)), width, Math.max(1, Math.round(rows)));
      }
      ctx.restore();
    });
  }
}

class BehindView implements IPrimitivePaneView {
  constructor(private readonly source: IndicatorPaint) {}
  zOrder(): "bottom" {
    return "bottom";
  }
  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.source.scene.drawings.filter((d): d is BoxDrawing => d.kind === "box" && Boolean(d.behind));
    return boxes.length ? new BehindRenderer(boxes, this.source) : null;
  }
}

class FrontView implements IPrimitivePaneView {
  constructor(private readonly source: IndicatorPaint) {}
  renderer(): IPrimitivePaneRenderer | null {
    const { drawings, tables } = this.source.scene;
    return drawings.length || tables.length ? new FrontRenderer(this.source) : null;
  }
}

/** The indicators' drawings and tables on the chart, with the hint under the pointer and the folding tables' clicks */
export class IndicatorPaint implements ISeriesPrimitive<Time> {
  scene: Scene = { drawings: [], tables: [], colors: { text: "#000", surface: "#fff", border: "#ccc" }, legend: { width: 0, height: 0 }, folded: new Set() };
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType> | null = null;
  hintSpots: HintSpot[] = [];
  foldSpots: FoldSpot[] = [];
  /** Told when the hint under the pointer appears, moves or goes */
  onHint: ((hint: ChartHint | null) => void) | null = null;
  private pointer: { x: number; y: number; touch: boolean } | null = null;
  private shownLines: string[] | null = null;
  private reported: ChartHint | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views = [new BehindView(this), new FrontView(this)];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  set(drawings: Drawing[], tables: TableOutput[]): void {
    this.scene = { ...this.scene, drawings, tables };
    if (!drawings.length) this.report(null);
    this.requestUpdate?.();
  }

  setColors(colors: PaintColors): void {
    this.scene = { ...this.scene, colors };
    this.requestUpdate?.();
  }

  setLegend(legend: { width: number; height: number }): void {
    if (legend.width === this.scene.legend.width && legend.height === this.scene.legend.height) return;
    this.scene = { ...this.scene, legend };
    this.requestUpdate?.();
  }

  setFolded(folded: ReadonlySet<string>): void {
    this.scene = { ...this.scene, folded };
    this.requestUpdate?.();
  }

  /** The folding table's key at a point of the pane, if any */
  foldAt(x: number, y: number): string | null {
    return this.foldSpots.find((s) => x >= s.left && x <= s.right && y >= s.top && y <= s.bottom)?.key ?? null;
  }

  /** The label with a hint nearest the pointer, within reach */
  hovered(): HintSpot | null {
    const at = this.pointer;
    if (!at) return null;
    let best: HintSpot | null = null;
    let bestDistance = at.touch ? HINT_REACH_TOUCH : HINT_REACH;
    for (const spot of this.hintSpots) {
      const distance = Math.hypot(Math.max(spot.left - at.x, 0, at.x - spot.right), Math.max(spot.top - at.y, 0, at.y - spot.bottom));
      if (distance <= bestDistance) {
        best = spot;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** The pointer over the pane (null once it leaves); redraws only when the hint under it changes */
  setPointer(point: { x: number; y: number } | null, touch = false): void {
    this.pointer = point ? { ...point, touch } : null;
    const spot = this.hovered();
    if ((spot?.lines ?? null) === this.shownLines) return;
    this.shownLines = spot?.lines ?? null;
    this.requestUpdate?.();
  }

  /** Passes the hint on when it differs from the last one passed */
  report(hint: ChartHint | null): void {
    const last = this.reported;
    if (!hint && !last) return;
    if (hint && last && hint.lines === last.lines && Math.abs(hint.left - last.left) < 1 && Math.abs(hint.top - last.top) < 1) return;
    this.reported = hint;
    this.onHint?.(hint);
  }
}
