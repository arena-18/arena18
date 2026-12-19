import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { MismatchDirection } from "lightweight-charts";
import type {
  CandlestickData,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { candleBodyWidth, candleInk, candleRadius, dashPattern, inkOn, type CandleColors, type PriceLineStyle } from "@/lib/chartStyle";

// The candles and the price line as the chart style asks (4 Dec 2026). The chart library draws only square bodies, so
// with any roundness the candle series is made transparent (it still gives the crosshair, the price fit and the legend
// what they read) and this paints the candles under the indicators' lines, from the same data, at the library's own
// widths. The price line and its tag are always drawn here, so their colour, dash and thickness are the trader's: the
// library colours both like the last candle's body, which on a dark theme is the background's own colour.

type Candle = CandlestickData<Time>;

export interface CandleTint {
  body: string;
  border: string;
  wick: string;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  if (r <= 0.5) return void ctx.rect(x, y, w, h);
  if (typeof ctx.roundRect === "function") return void ctx.roundRect(x, y, w, h, r);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

class CandleRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly layer: CandleLayer) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { chart, series, colors, roundness, borders } = this.layer;
    if (!chart || !series || !colors) return;
    const scale = chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    if (!range) return;
    const from = Math.max(0, Math.floor(range.from) - 1);
    const to = Math.ceil(range.to) + 1;
    const spacing = scale.options().barSpacing;

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const wick = Math.max(1, Math.floor(hr));
      let body = candleBodyWidth(spacing, hr);
      // The wick on the body's middle pixel, as the library places it
      if ((body - wick) % 2) body = body > wick ? body - 1 : body + 1;
      const line = Math.max(1, Math.floor(hr));
      const outlined = borders && body > 2 * line;
      for (let i = from; i <= to; i++) {
        const c = this.layer.candleAt(i);
        if (!c) continue;
        const x = scale.logicalToCoordinate(i as Logical);
        const yo = series.priceToCoordinate(c.open);
        const yc = series.priceToCoordinate(c.close);
        const yh = series.priceToCoordinate(c.high);
        const yl = series.priceToCoordinate(c.low);
        if (x === null || yo === null || yc === null || yh === null || yl === null) continue;
        const up = c.close >= c.open;
        const tint = this.layer.tintOf?.(Number(c.time)) ?? null;
        const fill = tint?.body ?? (up ? colors.upBody : colors.downBody);
        const edge = tint?.border ?? (up ? colors.upBorder : colors.downBorder);
        const stem = tint?.wick ?? (up ? colors.upWick : colors.downWick);

        const left = Math.round(x * hr) - Math.floor(body / 2);
        const top = Math.round(Math.min(yo, yc) * vr);
        const height = Math.max(line, Math.round(Math.max(yo, yc) * vr) - top);
        const r = candleRadius(body, height, roundness);

        // The wick, broken where the body sits so a hollow or rounded body never shows it through
        ctx.fillStyle = stem;
        const wickLeft = left + (body - wick) / 2;
        const hi = Math.round(yh * vr);
        const lo = Math.round(yl * vr);
        if (top > hi) ctx.fillRect(wickLeft, hi, wick, top - hi);
        if (lo > top + height) ctx.fillRect(wickLeft, top + height, wick, lo - top - height);

        if (outlined && height > 2 * line) {
          // The outline drawn inside the body, so outlined and plain candles are the same size; a see-through (hollow)
          // body then shows the chart behind it
          const half = line / 2;
          roundedRect(ctx, left + half, top + half, body - line, height - line, Math.max(0, r - half));
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.lineWidth = line;
          ctx.strokeStyle = edge;
          ctx.stroke();
        } else if (outlined) {
          // Too flat for an outline and a body: the outline's colour alone
          roundedRect(ctx, left, top, body, height, r);
          ctx.fillStyle = edge;
          ctx.fill();
        } else {
          roundedRect(ctx, left, top, body, height, r);
          ctx.fillStyle = fill;
          ctx.fill();
        }
      }
    });
  }
}

class PriceLineRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly layer: CandleLayer) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { series, line } = this.layer;
    const last = this.layer.lastCandle();
    if (!series || !last || !line.show) return;
    const y = series.priceToCoordinate(last.close);
    if (y === null) return;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const width = Math.max(1, Math.round(line.width * vr));
      const at = Math.round(y * vr) + (width % 2 ? 0.5 : 0);
      ctx.save();
      ctx.strokeStyle = this.layer.lineColor();
      ctx.lineWidth = width;
      ctx.setLineDash(dashPattern(line.dash, line.width).map((d) => d * hr));
      ctx.beginPath();
      ctx.moveTo(0, at);
      ctx.lineTo(bitmapSize.width, at);
      ctx.stroke();
      ctx.restore();
    });
  }
}

class PaneView implements IPrimitivePaneView {
  constructor(
    private readonly painter: IPrimitivePaneRenderer,
    private readonly order: PrimitivePaneViewZOrder,
  ) {}
  zOrder(): PrimitivePaneViewZOrder {
    return this.order;
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

/** The last price's tag on the scale, in the price line's colour */
class PriceTag implements ISeriesPrimitiveAxisView {
  constructor(private readonly layer: CandleLayer) {}
  coordinate(): number {
    const last = this.layer.lastCandle();
    const y = last ? this.layer.series?.priceToCoordinate(last.close) : null;
    return y === null || y === undefined ? -100 : y;
  }
  text(): string {
    const last = this.layer.lastCandle();
    return last && this.layer.series ? this.layer.series.priceFormatter().format(last.close) : "";
  }
  backColor(): string {
    return this.layer.lineColor();
  }
  textColor(): string {
    return inkOn(this.backColor());
  }
  visible(): boolean {
    return this.layer.line.label && this.layer.lastCandle() !== null;
  }
}

export class CandleLayer implements ISeriesPrimitive<Time> {
  chart: IChartApi | null = null;
  series: ISeriesApi<"Candlestick"> | null = null;
  colors: CandleColors | null = null;
  background = "#000000";
  roundness = 0;
  borders = true;
  line: PriceLineStyle = { show: true, color: null, dash: "dotted", width: 1, label: true };
  /** Candles an indicator colours, by time */
  tintOf: ((time: number) => CandleTint | null) | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly candleView = new PaneView(new CandleRenderer(this), "bottom");
  private readonly lineView = new PaneView(new PriceLineRenderer(this), "normal");
  private readonly tags = [new PriceTag(this)];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series as ISeriesApi<"Candlestick">;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  update(): void {
    this.requestUpdate?.();
  }

  /** Whether this paints the candles (any roundness), rather than the library */
  get painting(): boolean {
    return this.roundness > 0;
  }

  candleAt(index: number): Candle | null {
    const c = this.series?.dataByIndex(index) as Candle | null | undefined;
    return c && typeof c.open === "number" ? c : null;
  }

  /**
   * The candle the price line is at: the last one in view, as the chart library places its own (and as the countdown
   * reads it), so scrolling back shows the close of the newest candle on screen
   */
  lastCandle(): Candle | null {
    const range = this.chart?.timeScale().getVisibleLogicalRange();
    const at = range ? Math.max(0, Math.floor(range.to)) : Number.MAX_SAFE_INTEGER;
    const last = this.series?.dataByIndex(at, MismatchDirection.NearestLeft) as Candle | null | undefined;
    return last && typeof last.open === "number" ? last : null;
  }

  /** The price line's colour: the trader's, else the last candle's that shows on the background */
  lineColor(): string {
    if (this.line.color) return this.line.color;
    const last = this.lastCandle();
    if (!last || !this.colors) return "#71717a";
    const tint = this.tintOf?.(Number(last.time));
    const up = last.close >= last.open;
    return candleInk(
      up,
      tint ? { upBody: tint.body, upBorder: tint.border, upWick: tint.wick, downBody: tint.body, downBorder: tint.border, downWick: tint.wick } : this.colors,
      this.background,
    );
  }

  paneViews(): readonly IPrimitivePaneView[] {
    if (this.painting) return this.line.show ? [this.candleView, this.lineView] : [this.candleView];
    return this.line.show ? [this.lineView] : [];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.tags;
  }
}
