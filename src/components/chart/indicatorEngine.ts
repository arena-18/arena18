import {
  HistogramSeries,
  LineSeries,
  LineStyle,
  type HistogramData,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
} from "lightweight-charts";
import { notePlotted, plottedOf, styledLines } from "@/lib/indicators/lineStyle";
import { getIndicator } from "@/lib/indicators/registry";
import {
  fadeColor,
  type ChartPalette,
  type Drawing,
  type Guide,
  type IndicatorContext,
  type IndicatorInstance,
  type PlotLine,
  type TableOutput,
} from "@/lib/indicators/types";
import { heldBars, watchHeld } from "@/lib/market/barBook";
import { barsAt } from "@/lib/market/replay";
import { minutesAround, type HistorySource } from "@/lib/market/replayHistory";
import { tradeDay } from "@/lib/market/time";
import { builtOn } from "./htfLayer";
import type { SymbolInfo } from "@/lib/market/symbols";
import { isSecondBar, timeframeSeconds, type Bar, type MarketDataFeed, type Timeframe } from "@/lib/market/types";
import { IndicatorPaint, type ChartHint } from "./indicatorPaint";

// Runs a chart's indicators on its bars and puts what they return on it: plotted lines as line series, drawings and
// corner tables through IndicatorPaint, price tags for levels that ask for one, the room past the last candle their
// drawings need. The other markets and finer bars an indicator reads are held from the bar book while it is on. One
// asking for a pane of its own (RSI, MACD, volume) gets one under the price, gone again when it is taken off or hidden.

/** Worked out again at most this often while prices come in */
const LIVE_MS = 250;
/** An indicator's own pane against the price pane's 1 */
const PANE_STRETCH = 0.28;

/** One indicator as the legend shows it: its name and settings, and its plotted lines to read values from */
export interface LegendEntry {
  instanceId: string;
  name: string;
  summary: string;
  visible: boolean;
  /** In a pane of its own */
  own: boolean;
  lines: { title: string; color: string; values: (number | null)[]; precision: number | null }[];
}

interface ChartState {
  bars: readonly Bar[];
  symbol: SymbolInfo;
  timeframe: Timeframe;
  /** The replay's moment, unix seconds; undefined when live */
  now?: number;
  /** In a replay, where its minutes come from: the other markets' are read from there when the feed's do not reach */
  history?: HistorySource;
  palette: ChartPalette;
}

interface Hooks {
  state(): ChartState | null;
  /** The bars the indicators' drawings need past the last candle changed */
  onRoom(bars: number): void;
  /** Candles drawn in an indicator's own colours, by time; empty for none */
  onCandleColors(colors: Map<number, { body: string; border: string; wick: string }>): void;
  onHint(hint: ChartHint | null): void;
  /** An indicator failed to compute: its name and why, or null once none is failing */
  onError(error: { name: string; message: string } | null): void;
  /** The indicators were worked out again, so the legend's values may have moved */
  onComputed(): void;
}

interface RenderedLine {
  series: ISeriesApi<"Line"> | ISeriesApi<"Histogram">;
  /** Its style and the indicator whose pane it is in (none for the price pane), which a new series is made for */
  shape: string;
  optionsKey: string;
  /** Bars it was last given, the data version and the settings it was worked out with, to touch only the tail on a tick */
  count: number;
  version: number;
  paramsKey: string;
}

export class IndicatorEngine {
  readonly paint = new IndicatorPaint();
  private instances: IndicatorInstance[] = [];
  private held = new Map<string, () => void>();
  /** In a replay, the other markets' minutes around its trading day, by market (loaded once a day, as the panels') */
  private replayPairs: { key: string; minutes: Map<string, Bar[]> } = { key: "", minutes: new Map() };
  private lines = new Map<string, RenderedLine>();
  /** Each indicator's own pane, and the guides drawn across it */
  private panes = new Map<string, IPaneApi<Time>>();
  private guides = new Map<string, { key: string; lines: IPriceLine[]; on: ISeriesApi<"Line"> | ISeriesApi<"Histogram"> }>();
  /** What the legend reads, as of the last run */
  entries: LegendEntry[] = [];
  private tags: IPriceLine[] = [];
  private tagKey = "";
  private room = 0;
  private colorKey = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastRun = 0;
  /** Counts full resets of the chart's bars (a new market, timeframe or replay), so lines know to set every point again */
  private version = 0;
  private gone = false;

  constructor(
    private readonly chart: IChartApi,
    private readonly candles: ISeriesApi<"Candlestick">,
    private readonly feed: MarketDataFeed,
    private readonly hooks: Hooks,
  ) {
    candles.attachPrimitive(this.paint);
    this.paint.onHint = (hint) => hooks.onHint(hint);
  }

  /** The chart's indicators, as saved */
  set(instances: IndicatorInstance[]): void {
    this.instances = instances;
    this.hold();
    this.run(true);
  }

  has(): boolean {
    return this.instances.some((i) => i.visible);
  }

  /** The chart's bars were replaced (a new market, timeframe or replay): every line set again */
  reset(): void {
    this.version += 1;
    this.hold();
    this.run(true);
  }

  /** The newest bar moved: worked out again soon, at most every LIVE_MS */
  tick(): void {
    if (this.timer || this.gone || !this.has()) return;
    const wait = Math.max(0, LIVE_MS - (performance.now() - this.lastRun));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run(false);
    }, wait);
  }

  setFolded(folded: ReadonlySet<string>): void {
    this.paint.setFolded(folded);
  }

  /** The other markets and finer bars the indicators on the chart read, held while they are on */
  private hold(): void {
    const state = this.hooks.state();
    const want = new Set<string>();
    if (state) {
      for (const instance of this.instances) {
        if (!instance.visible) continue;
        const def = getIndicator(instance.definitionId);
        if (!def) continue;
        const relatedTf = def.relatedTimeframe?.(state.timeframe, instance.params) ?? state.timeframe;
        for (const s of def.relatedSymbols?.(state.symbol, instance.params) ?? []) if (s !== state.symbol.symbol || relatedTf !== state.timeframe) want.add(`${s}|${relatedTf}`);
        const lower = def.lowerTimeframe?.(state.timeframe, instance.params);
        if (lower && lower !== state.timeframe) want.add(`${state.symbol.symbol}|${lower}`);
        for (const tf of def.alsoReads?.(state.timeframe, instance.params) ?? []) if (tf !== state.timeframe) want.add(`${state.symbol.symbol}|${tf}`);
      }
    }
    // Bars under a minute are never the feed's (a backtest builds them from the minutes, `relatedAt`)
    for (const key of [...want]) if (isSecondBar(key.split("|")[1] as Timeframe)) want.delete(key);
    for (const [key, stop] of this.held) {
      if (want.has(key)) continue;
      stop();
      this.held.delete(key);
    }
    for (const key of want) {
      if (this.held.has(key)) continue;
      const [symbol, tf] = key.split("|");
      this.held.set(
        key,
        watchHeld(this.feed, symbol, tf as Timeframe, () => this.tick(), true),
      );
    }
  }

  /** Bars held for another market or timeframe; in a replay only those up to its moment */
  private heldUpTo(symbol: string, tf: Timeframe, now: number | undefined): Bar[] {
    const bars = heldBars(this.feed, symbol, tf) ?? [];
    if (now === undefined) return bars as Bar[];
    let end = bars.length;
    while (end > 0 && bars[end - 1].time > now) end -= 1;
    return bars.slice(0, end);
  }

  /**
   * Another market's bars for the indicators, as the chart's own are at its moment. Live, those held. In a replay those
   * held where they reach back a day before the moment; else (5 Dec 2026: a backtest of 28 Aug 2025 drew no Day map
   * SMTs, the feed's bars for MES and MYM starting months after it) built from that market's minutes around the moment,
   * as the higher-timeframe panels read their correlated markets, loaded once a trading day; empty until they are in.
   */
  private relatedAt(symbol: string, tf: Timeframe, state: ChartState): Bar[] {
    const held = this.heldUpTo(symbol, tf, state.now);
    if (state.now === undefined || !state.history) return held;
    const now = state.now;
    if (held.length && held[0].time <= now - 86_400 && held[held.length - 1].time >= now - Math.max(timeframeSeconds(tf), 3600)) return held;
    const key = `${state.symbol.symbol}:${tradeDay(now)}:${state.history}`;
    if (this.replayPairs.key !== key) this.replayPairs = { key, minutes: new Map() };
    const pairs = this.replayPairs;
    if (!pairs.minutes.has(symbol)) {
      pairs.minutes.set(symbol, []);
      void minutesAround(symbol, now, state.history).then(
        (minutes) => {
          if (this.replayPairs !== pairs) return;
          pairs.minutes.set(symbol, minutes);
          this.tick();
        },
        () => undefined,
      );
    }
    const minutes = this.replayPairs.minutes.get(symbol);
    if (!minutes?.length) return held;
    return barsAt(builtOn(minutes, tf), tf, now, minutes);
  }

  private run(full: boolean): void {
    if (this.gone) return;
    this.lastRun = performance.now();
    const state = this.hooks.state();
    const drawings: Drawing[] = [];
    const tables: TableOutput[] = [];
    const plotted = new Set<string>();
    let room = 0;
    const colors = new Map<number, { body: string; border: string; wick: string }>();
    let failure: { name: string; message: string } | null = null;
    const entries: LegendEntry[] = [];
    const guided = new Set<string>();

    if (state && state.bars.length) {
      const bars = state.bars as Bar[];
      for (const instance of this.instances) {
        const def = getIndicator(instance.definitionId);
        if (!def) continue;
        const entry: LegendEntry = {
          instanceId: instance.instanceId,
          name: def.name,
          summary: def.summary?.(instance.params) ?? "",
          visible: instance.visible,
          own: def.pane === "own",
          lines: [],
        };
        entries.push(entry);
        if (!instance.visible) continue;
        const related: Record<string, Bar[]> = {};
        const relatedTf = def.relatedTimeframe?.(state.timeframe, instance.params) ?? state.timeframe;
        for (const s of def.relatedSymbols?.(state.symbol, instance.params) ?? [])
          related[s] = s === state.symbol.symbol && relatedTf === state.timeframe ? bars : this.relatedAt(s, relatedTf, state);
        const lowerTf = def.lowerTimeframe?.(state.timeframe, instance.params) ?? null;
        const lowerBars = lowerTf ? (lowerTf === state.timeframe ? bars : (heldBars(this.feed, state.symbol.symbol, lowerTf) ?? [])) : [];
        const ctx: IndicatorContext = {
          bars,
          timeframe: state.timeframe,
          symbol: state.symbol,
          palette: state.palette,
          related,
          ...(lowerTf && lowerBars.length ? { lower: { timeframe: lowerTf, bars: lowerBars } } : {}),
          ...(def.alsoReads
            ? {
                also: Object.fromEntries(
                  def.alsoReads(state.timeframe, instance.params).map((tf) => [tf, tf === state.timeframe ? bars : this.heldUpTo(state.symbol.symbol, tf, state.now)]),
                ),
              }
            : {}),
          ...(state.now !== undefined ? { now: state.now } : {}),
        };
        let output;
        try {
          output = def.compute(ctx, instance.params);
        } catch (error) {
          failure ??= { name: def.name, message: error instanceof Error ? error.message : String(error) };
          continue;
        }
        const fade = Math.max(0.1, Math.min(1, instance.opacity ?? 1));
        const paramsKey = JSON.stringify(instance.params);
        const pane = def.pane === "own" ? instance.instanceId : null;
        let first: RenderedLine | null = null;
        notePlotted(instance.instanceId, (output.lines ?? []).map(plottedOf));
        for (const line of styledLines(output.lines ?? [], instance.lines)) {
          const key = `${instance.instanceId}:${line.id}`;
          plotted.add(key);
          const faded =
            fade < 1 ? { ...line, color: fadeColor(line.color, fade), ...(line.colors ? { colors: line.colors.map((c) => (c ? fadeColor(c, fade) : c)) } : {}) } : line;
          const rendered = this.renderLine(key, faded, bars, paramsKey, full, pane, state.symbol.precision);
          first ??= rendered;
          entry.lines.push({ title: line.title, color: line.color, values: line.values, precision: line.precision ?? null });
        }
        if (pane && first) {
          guided.add(instance.instanceId);
          this.showGuides(instance.instanceId, first, output.guides ?? []);
        }
        for (const d of output.drawings ?? []) drawings.push(fade < 1 ? { ...d, alpha: (d.alpha ?? 1) * fade } : d);
        tables.push(...(output.tables ?? []));
        room = Math.max(room, output.rightPadding ?? 0);
        for (const c of output.candleColors ?? []) colors.set(c.time, { body: c.body, border: c.border, wick: c.wick });
      }
    }

    for (const [key, line] of this.lines) {
      if (plotted.has(key)) continue;
      this.chart.removeSeries(line.series);
      this.lines.delete(key);
    }
    for (const [id, g] of this.guides) {
      if (guided.has(id)) continue;
      for (const l of g.lines) if (this.alive(g.on)) g.on.removePriceLine(l);
      this.guides.delete(id);
    }
    // A pane whose series are all gone is taken away by the chart; forget it so a new one is made next time
    for (const id of this.panes.keys()) if (![...this.lines.keys()].some((k) => k.startsWith(`${id}:`))) this.panes.delete(id);
    this.entries = entries;
    this.paint.set(drawings, tables);
    this.showTags(drawings);
    if (room !== this.room) {
      this.room = room;
      this.hooks.onRoom(room);
    }
    const colorKey = colors.size ? JSON.stringify([...colors]) : "";
    if (colorKey !== this.colorKey) {
      this.colorKey = colorKey;
      this.hooks.onCandleColors(colors);
    }
    this.hooks.onError(failure);
    this.hooks.onComputed();
  }

  /** Whether a series is still on the chart */
  private alive(series: ISeriesApi<"Line"> | ISeriesApi<"Histogram">): boolean {
    for (const line of this.lines.values()) if (line.series === series) return true;
    return false;
  }

  /** The pane an indicator draws in: its own (made the first time) or the price pane */
  private paneIndex(pane: string | null): number {
    if (!pane) return 0;
    let api = this.panes.get(pane);
    if (!api) {
      api = this.chart.addPane();
      api.setStretchFactor(PANE_STRETCH);
      this.panes.set(pane, api);
    }
    return api.paneIndex();
  }

  /** The levels across an indicator's own pane, drawn on its first series */
  private showGuides(id: string, on: RenderedLine, guides: Guide[]): void {
    const key = JSON.stringify(guides);
    const was = this.guides.get(id);
    if (was && was.key === key && was.on === on.series) return;
    if (was) for (const l of was.lines) if (this.alive(was.on)) was.on.removePriceLine(l);
    const lines = guides.map((g) =>
      on.series.createPriceLine({ price: g.price, color: g.color, lineWidth: 1, lineStyle: g.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: false }),
    );
    this.guides.set(id, { key, lines, on: on.series });
  }

  private renderLine(key: string, line: PlotLine, bars: Bar[], paramsKey: string, full: boolean, pane: string | null, marketPrecision: number): RenderedLine {
    const histogram = line.style === "histogram";
    const precision = line.precision ?? marketPrecision;
    const priceFormat = { type: "price" as const, precision, minMove: 1 / 10 ** precision };
    const options = histogram
      ? { color: line.color, priceLineVisible: false, lastValueVisible: pane !== null, priceFormat }
      : {
          color: line.color,
          lineWidth: line.width ?? 2,
          lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: pane !== null,
          crosshairMarkerVisible: false,
          priceFormat,
        };
    const shape = `${histogram ? "h" : "l"}:${pane ?? ""}`;
    const optionsKey = JSON.stringify(options);
    let rendered = this.lines.get(key);
    if (rendered && rendered.shape !== shape) {
      this.chart.removeSeries(rendered.series);
      this.lines.delete(key);
      rendered = undefined;
    }
    if (!rendered) {
      const index = this.paneIndex(pane);
      const series = histogram
        ? this.chart.addSeries(HistogramSeries, options, index)
        : this.chart.addSeries(LineSeries, options as Parameters<typeof this.chart.addSeries<"Line">>[1], index);
      rendered = { series, shape, optionsKey, count: 0, version: -1, paramsKey: "" };
      this.lines.set(key, rendered);
    } else if (rendered.optionsKey !== optionsKey) {
      rendered.series.applyOptions(options);
      rendered.optionsKey = optionsKey;
    }
    const breaks = new Set(line.breaks);
    const point = (i: number): LineData<Time> | HistogramData<Time> | WhitespaceData<Time> => {
      const time = bars[i].time as UTCTimestamp;
      const value = line.values[i];
      if (value === null || value === undefined) return { time };
      const color = line.colors?.[i];
      if (histogram) return color ? { time, value, color } : { time, value };
      // A point's colour paints the segment leaving it, so the bar before a break hides the join
      return breaks.has(i + 1) ? { time, value, color: "transparent" } : color ? { time, value, color } : { time, value };
    };
    const count = bars.length;
    const series = rendered.series as ISeriesApi<"Line">;
    // A tick only moves the newest bar (or adds one), so only the tail is touched
    const tailOnly =
      !full && rendered.version === this.version && rendered.paramsKey === paramsKey && rendered.count > 0 && count >= rendered.count && count - rendered.count <= 50;
    if (tailOnly) for (let i = rendered.count - 1; i < count; i++) series.update(point(i) as LineData<Time>);
    else {
      const data = new Array<LineData<Time> | WhitespaceData<Time>>(count);
      for (let i = 0; i < count; i++) data[i] = point(i) as LineData<Time>;
      series.setData(data);
    }
    rendered.count = count;
    rendered.version = this.version;
    rendered.paramsKey = paramsKey;
    return rendered;
  }

  /** Levels asking for their price on the price scale */
  private showTags(drawings: Drawing[]): void {
    const tags = drawings.flatMap((d) => (d.kind === "line" && d.axisTag ? [{ price: d.y2, color: fadeColor(d.labelColor ?? d.color, d.alpha ?? 1) }] : []));
    const key = JSON.stringify(tags);
    if (key === this.tagKey) return;
    this.tagKey = key;
    for (const line of this.tags) this.candles.removePriceLine(line);
    this.tags = tags.map((t) =>
      this.candles.createPriceLine({ price: t.price, color: t.color, lineWidth: 1, lineStyle: LineStyle.Solid, lineVisible: false, axisLabelVisible: true }),
    );
  }

  destroy(): void {
    this.gone = true;
    if (this.timer) clearTimeout(this.timer);
    for (const stop of this.held.values()) stop();
    this.held.clear();
  }
}
