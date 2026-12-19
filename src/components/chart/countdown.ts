import type {
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";

// The time left in the forming candle, as a tag on the price scale a pixel under the last price's own tag: the chart
// stacks labels that would overlap, so it sits directly beneath it, as TradingView shows its countdown. It reads the
// last price and its colour each time it draws, so it follows the price between the once-a-second text updates.

/** Black or white, whichever reads on the background */
function inkOn(background: string): "black" | "white" {
  let rgb: number[] | null = null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(background.trim());
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d) : hex[1].match(/../g)!;
    rgb = digits.map((d) => parseInt(d, 16));
  } else {
    const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(background.trim());
    if (fn) rgb = [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  }
  if (!rgb) return "white";
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "black" : "white";
}

class CountdownTag implements ISeriesPrimitiveAxisView {
  constructor(private readonly source: CandleCountdown) {}
  private last(): { price: number; color: string } | null {
    const last = this.source.series?.lastValueData(false);
    return last && !last.noData ? last : null;
  }
  coordinate(): number {
    const last = this.last();
    const y = last ? this.source.series?.priceToCoordinate(last.price) : null;
    return y === null || y === undefined ? -100 : y + 1;
  }
  text(): string {
    return this.source.text ?? "";
  }
  backColor(): string {
    // The price tag's own colour (the candle layer's, from the chart style), else as the library colours its own
    const own = this.source.colorOf?.();
    if (own) return own;
    const lineColor = this.source.series?.options().priceLineColor;
    return lineColor || this.last()?.color || "#71717a";
  }
  textColor(): string {
    return inkOn(this.backColor());
  }
  visible(): boolean {
    return this.source.text !== null && this.last() !== null;
  }
}

export class CandleCountdown implements ISeriesPrimitive<Time> {
  text: string | null = null;
  /** The price tag's colour, which the countdown wears too */
  colorOf: (() => string) | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views = [new CountdownTag(this)];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  set(text: string | null): void {
    if (text === this.text) return;
    this.text = text;
    this.requestUpdate?.();
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.views;
  }
}
