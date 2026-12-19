import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";

// A crosshair following another chart's pointer past this chart's last candle, into the empty room on the right (where
// the higher-timeframe candles sit). The chart's own crosshair cannot go there: it is set by a candle's time, and there
// are no candles yet. So it is drawn here the same way: a dashed line down at the bar the moment falls in, across at the
// price when it carries over, and their tags on the time and price scales.

export interface GhostAt {
  /** The bar position (a whole number past the last candle's) */
  logical: number;
  /** The price when it carries across from the chart pointed at, else null */
  price: number | null;
  /** What the time scale's tag says */
  timeText: string;
  /** What the price scale's tag says, when there is a price */
  priceText: string | null;
}

class GhostRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly ghost: GhostCrosshair) {}
  draw(target: CanvasRenderingTarget2D): void {
    const at = this.ghost.at;
    const x = this.ghost.x();
    if (!at || x === null) return;
    const y = this.ghost.y();
    const { color, width } = this.ghost.lineStyle();
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
      context.save();
      context.strokeStyle = color;
      context.lineWidth = Math.max(1, Math.floor(width * horizontalPixelRatio));
      context.setLineDash([6 * horizontalPixelRatio, 6 * horizontalPixelRatio]);
      const px = Math.round(x * horizontalPixelRatio) + 0.5;
      context.beginPath();
      context.moveTo(px, 0);
      context.lineTo(px, bitmapSize.height);
      if (y !== null) {
        const py = Math.round(y * verticalPixelRatio) + 0.5;
        context.moveTo(0, py);
        context.lineTo(bitmapSize.width, py);
      }
      context.stroke();
      context.restore();
    });
  }
}

class GhostPaneView implements IPrimitivePaneView {
  private readonly painter: GhostRenderer;
  constructor(ghost: GhostCrosshair) {
    this.painter = new GhostRenderer(ghost);
  }
  zOrder(): "top" {
    return "top";
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

class GhostTimeTag implements ISeriesPrimitiveAxisView {
  constructor(private readonly ghost: GhostCrosshair) {}
  coordinate(): number {
    return this.ghost.x() ?? -100;
  }
  text(): string {
    return this.ghost.at?.timeText ?? "";
  }
  backColor(): string {
    return this.ghost.lineStyle().label;
  }
  textColor(): string {
    return "white";
  }
  visible(): boolean {
    return this.ghost.x() !== null;
  }
}

class GhostPriceTag implements ISeriesPrimitiveAxisView {
  constructor(private readonly ghost: GhostCrosshair) {}
  coordinate(): number {
    return this.ghost.y() ?? -100;
  }
  text(): string {
    return this.ghost.at?.priceText ?? "";
  }
  backColor(): string {
    return this.ghost.lineStyle().label;
  }
  textColor(): string {
    return "white";
  }
  visible(): boolean {
    return this.ghost.y() !== null && this.ghost.x() !== null;
  }
}

export class GhostCrosshair implements ISeriesPrimitive<Time> {
  at: GhostAt | null = null;
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly panes = [new GhostPaneView(this)];
  private readonly times = [new GhostTimeTag(this)];
  private readonly prices = [new GhostPriceTag(this)];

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

  set(at: GhostAt | null): void {
    if (at === this.at || (at && this.at && at.logical === this.at.logical && at.price === this.at.price && at.timeText === this.at.timeText)) return;
    this.at = at;
    this.requestUpdate?.();
  }

  x(): number | null {
    if (!this.at || !this.chart) return null;
    return this.chart.timeScale().logicalToCoordinate(this.at.logical as never);
  }

  y(): number | null {
    if (!this.at || this.at.price === null || !this.series) return null;
    return this.series.priceToCoordinate(this.at.price);
  }

  /** As the chart draws its own crosshair */
  lineStyle(): { color: string; width: number; label: string } {
    const line = this.chart?.options().crosshair.vertLine;
    return { color: line?.color ?? "#9598a1", width: line?.width ?? 1, label: line?.labelBackgroundColor ?? "#131722" };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.panes;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.times;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.prices;
  }
}
