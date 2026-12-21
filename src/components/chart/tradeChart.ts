import {
  CandlestickSeries,
  CrosshairMode,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Logical,
  type Time,
  type UTCTimestamp,
  type AutoscaleInfo,
} from "lightweight-charts";
import {
  CANDLE_REACH,
  DRAG_THRESHOLD,
  LEVEL_REACH,
  REACH,
  boxStats,
  candleSnap,
  dragDrawing,
  drawingOnChart,
  findGap,
  gapBox,
  drawReachedAt,
  gapFilledAt,
  hitTest,
  isSide,
  levelSnap,
  lineStats,
  sideSnap,
  logicalToTime,
  shapeOf,
  snapEnd,
  textBox,
  timeToLogical,
  type Gap,
  type Part,
  type ScreenMap,
  type Shape,
} from "@/lib/drawings/geometry";
import { fibPrice, FIB_LEVELS, halfLevels, kindOf, newId, pointsFor, shownOn, type Drawing, type HorizontalLine, type Point, type Rectangle, type Style, type Tool } from "@/lib/drawings/model";
import { boxLook, gapLook, textLook, type Magnet } from "@/lib/drawings/store";
import { openBars, openLoadedBars } from "@/lib/market/barBook";
import { endAtLatest, keepView, viewFor, type KeptView } from "./keptView";
import { candleCloseAt, formatCountdown } from "@/lib/market/periods";
import { barsAt, replayBars, withOlder } from "@/lib/market/replay";
import type { HistorySource } from "@/lib/market/replayHistory";
import { sessionChange } from "@/lib/market/marketGroup";
import { formatPrice, getSymbol, type SymbolInfo } from "@/lib/market/symbols";
import { barOpenUtc, barWallClock, formatBarTime, formatClock, monthName } from "@/lib/market/time";
import { barAtMoment, momentAt } from "@/lib/market/crosshairTime";
import { timeframeSeconds, type Bar, type MarketDataFeed, type Timeframe } from "@/lib/market/types";
import { dragBox, type DragPart } from "@/lib/trading/boxDrag";
import { R_CATCH_PX, TARGET_R_CHOICES, targetAtR } from "@/lib/trading/positionPlan";
import { boxGeometry, partAt, PositionBoxPrimitive, type BoxLabels, type PositionBox } from "./positionBox";
import { CandleCountdown } from "./countdown";
import { DrawingLayer } from "./drawingLayer";
import { GhostCrosshair } from "./ghostCrosshair";
import { HtfFeed, HtfLayer, clearOf, PANELS_LEAD, panelsLayout } from "./htfLayer";
import { PANEL_CANDLES } from "@/lib/htf/panels";
import { IndicatorEngine } from "./indicatorEngine";
import type { ChartHint } from "./indicatorPaint";
import type { IndicatorInstance } from "@/lib/indicators/types";
import { OrderLinesPrimitive, type FillMark, type LineSaid, type OrderLine, type TradePath } from "./orderLines";
import { NewsLayer } from "./newsLayer";
import type { NewsMoment } from "@/lib/news/news";
import { TradeBoxPrimitive, type TradeBox } from "./tradeBox";
import { LANE_GAP, laneWidth, laneAt, wickCatch, type Lane, type WickCatch } from "./tradeLane";
import { fitToFill, FRAMED_PX, framedSpacing, LEAST_FRAMED_PX, MOST_FRAMED, showsFrame, tradeFrame } from "./framing";
import { gridLines, type GridMode } from "@/lib/chartLook";
import { candleColorsOf, DEFAULT_STYLE, withAlpha, type ChartStyle, type LineDash } from "@/lib/chartStyle";
import { CandleLayer } from "./candleLayer";

export type { FillMark, LineSaid, OrderLine, TradePath } from "./orderLines";

// The Trade screen's chart: one market on one timeframe, its candles kept live, the position tool's box and the
// account's working orders. It owns the chart library's instance; React only tells it what to show. Times are New York
// time, as everywhere in the app.

/** Candles shown at most: the chart library rebuilds every candle of a series on each price update */
export const MOST_CANDLES = 20_000;
/** How often a live chart tells the page of its last bar: the legend, a box taken at market, the order card */
const LIVE_UI_MS = 150;
/** How long a frame put on for a trade is kept after the last trade here is gone */
const FRAME_KEEP_MS = 4000;
/** How long a moment that a timeframe switch could not centre is still gone back to */
const FOCUS_KEPT_MS = 120_000;
/** Bars kept past the last candle with nothing there */
const ROOM_PAST_LAST = 8;
/** The room past the last candle changing by more bars than this frames the latest candles again */
const ROOM_JUMP = 4;
/** A zoom by hand is kept once the hand has rested this long */
const ZOOM_REST_MS = 250;
/** The trade lane is given back this long after its last trade is gone */
const LANE_KEEP_MS = 1_500;
/**
 * The price scale's numbers written as every price here is, "32,114.75": with none of their commas the scale was narrower
 * than the tags on it and widened as a box came, moving the chart by a few pixels
 */
const scaleFormat = (info: SymbolInfo) => ({
  type: "custom" as const,
  minMove: info.tickSize,
  formatter: (price: number) => formatPrice(Math.round(price / info.tickSize) * info.tickSize, info),
});

/** A trade's room is kept beside the candles, with the higher-timeframe panels past it, while the two leave the candles this share */
const CANDLES_SHARE = 0.55;
/** …and a trade's room alone is kept while the candles have this share */
const CANDLES_ALONE_SHARE = 0.6;
/** The candles are framed for at least this share, whatever is asked for past them; a phone's for more */
const leastShare = (width: number) => (width < 360 ? 0.62 : 0.45);
/** An order moved by the arrow keys is sent once they have rested this long */
const NUDGE_MS = 700;
/** How near a line has to be pressed to grab it, by mouse and by finger */
const REACH_MOUSE = 6;
const REACH_TOUCH = 14;
/** A finger held still this long on the chart asks for the price menu, as a right-click does */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
/** A press that comes as a mouse shows its ring only after this, so a click shows nothing */
const RING_WAIT_MS = 150;

/** A price on the chart the trader asked to act at, with where on the page to show the choices */
export interface PriceAsk {
  price: number;
  x: number;
  y: number;
  /** The candle under the pointer as the moment it closed (unix seconds, a whole minute), when there is one */
  closedAt?: number;
}

export type ChartPhase = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export interface ChartCallbacks {
  onPhase(phase: ChartPhase): void;
  /** The newest candle and the move since the 18:00 ET open, at most once a frame */
  onLast(bar: Bar | null, change: number | null): void;
  /** The candle under the pointer; null when the pointer leaves */
  onHover(bar: Bar | null): void;
  /** The position box as a drag moves it */
  onBox(box: PositionBox): void;
  /** What a working order's line says while it is dragged to `price` (`snap` names a level it caught) */
  orderDragTitle(key: string, price: number, snap: string | null): string;
  /** What the other lines say while that one is dragged to `price`: an entry still resting that a stop there would cancel */
  orderDragOthers?(key: string, price: number): LineSaid[];
  /** A working order's line let go at `price` */
  onOrderMove(key: string, price: number): void;
  /** A finished trade's × was pressed (its box's key): with this, finished trades show an × under the pointer */
  onTradeBoxClose?(key: string): void;
  /** The × on a line's tag was pressed */
  onOrderClose?(key: string): void;
  /** A right-click, a long press or the + by the price scale: the choices for that price */
  onPriceMenu?(ask: PriceAsk): void;
  /** The moment and price under the trader's own pointer, for charts that follow it; nulls when it leaves */
  onPointer?(moment: number | null, price: number | null): void;
  /** The trader moved the view (a drag, a wheel, a pinch, and the glide after): the moments at its edges */
  onView?(view: ChartView): void;
  /** The chart's size changed (the layout or window), which keeps its bar width rather than its stretch of time */
  onResize?(): void;
  /** The trader's own zoom on a timeframe (lib/chartZoom.ts), and one they just made by hand or let go (null) */
  zoomOf?(timeframe: Timeframe): { px?: number; fill?: number };
  onZoom?(timeframe: Timeframe, change: { px?: number | null; fill?: number | null }): void;
  /** An indicator label's hint under the pointer, or null once it goes */
  onHint?(hint: ChartHint | null): void;
  /** An indicator failed to compute (its name and why), or null once none is failing */
  onIndicatorError?(error: { name: string; message: string } | null): void;
  /** A folding indicator table's header was clicked */
  onFoldTable?(key: string): void;
  /** The indicators were worked out again, so their legend values may have moved */
  onIndicators?(): void;
  /** A double click on an empty spot of the candles (not on a drawing, the box, a line, a table or the scales) */
  onBlankDoubleClick?(): void;
}

/** A chart's view as moments (unix seconds) at its left and right edges, on its timeframe */
export interface ChartView {
  left: number;
  right: number;
  timeframe: Timeframe;
  /** The latest candles as the chart framed them, the trader's hand not on them since */
  framed?: boolean;
}

/** After a press or wheel turn, how long the view's moves still count as the trader's (the chart glides on) */
const HAND_GLIDE_MS = 700;

/** What the drawing tools tell the page: the list changed, one was selected, a tool is done, words to write */
export interface DrawingHandlers {
  onChange(next: Drawing[]): void;
  onSelect(id: string | null): void;
  /** The tool made its drawing and goes back to the cursor (unless kept) */
  onToolDone(): void;
  /** A text or callout wants its words written */
  onEditText(id: string): void;
  /** The look a new drawing of this kind starts with */
  styleFor(kind: Drawing["kind"]): Style;
}

interface Theme {
  font: string;
  sans: string;
  text: string;
  muted: string;
  background: string;
  grid: string;
  border: string;
  gain: string;
  loss: string;
  upBody: string;
  upBorder: string;
  downBody: string;
  downBorder: string;
  upWick: string;
  downWick: string;
}

/** The library's crosshair, as it draws it by default */
const CROSSHAIR = "#9598A1";
const CROSSHAIR_DASH: Record<LineDash, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.LargeDashed, dotted: LineStyle.Dotted };

/** The page's theme with the chart style over it: candles, background and grid as the trader set them */
function readTheme(style: ChartStyle): Theme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const page = {
    font: [v("--font-geist-mono"), "ui-monospace", "monospace"].filter(Boolean).join(", "),
    sans: [v("--font-geist-sans"), "system-ui", "sans-serif"].filter(Boolean).join(", "),
    text: v("--text"),
    muted: v("--muted"),
    background: v("--surface"),
    grid: v("--chart-grid"),
    border: v("--line"),
    gain: v("--gain-bg"),
    loss: v("--loss-bg"),
    upBody: v("--candle-up-body"),
    upBorder: v("--candle-up-border"),
    downBody: v("--candle-down-body"),
    downBorder: v("--candle-down-border"),
  };
  const candles = candleColorsOf(style, {
    ...page,
    slideUpBody: v("--candle-slide-up-body"),
    slideUpBorder: v("--candle-slide-up-border"),
    slideDownBody: v("--candle-slide-down-body"),
    slideDownBorder: v("--candle-slide-down-border"),
    arenaUpBody: v("--candle-arena-up-body"),
    arenaUpBorder: v("--candle-arena-up-border"),
    arenaDownBody: v("--candle-arena-down-body"),
    arenaDownBorder: v("--candle-arena-down-border"),
  });
  return {
    ...page,
    background: style.background ?? page.background,
    grid: withAlpha(style.gridColor ?? page.grid, style.gridStrength / 100),
    ...candles,
  };
}

const candleOf = (bar: Bar) => ({ time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close });

type CandleColors = Map<number, { body: string; border: string; wick: string }>;

/** A candle with an indicator's colours where it gives some */
const paintedCandle = (bar: Bar, colors: CandleColors) => {
  const c = colors.get(bar.time);
  return c ? { ...candleOf(bar), color: c.body, borderColor: c.border, wickColor: c.wick } : candleOf(bar);
};

interface Drag {
  part: DragPart;
  start: PositionBox;
  pressPrice: number;
  pointerId: number;
}

interface LineDrag {
  line: OrderLine;
  price: number;
  pointerId: number;
}

export class TradeChart {
  private readonly chart: IChartApi;
  private readonly candles: ISeriesApi<"Candlestick">;
  private readonly boxLayer = new PositionBoxPrimitive();
  private readonly countdown = new CandleCountdown();
  /** Rounded candles and the price line, as the chart style asks (candleLayer.ts) */
  private readonly candleLayer = new CandleLayer();
  private style: ChartStyle = DEFAULT_STYLE;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  /** The replay's moment, unix seconds, while one is shown; the countdown counts from it */
  private replayAt: number | null = null;
  private bars: Bar[] = [];
  private timeframe: Timeframe = "5m";
  private info: SymbolInfo = getSymbol("MNQ");
  private theme: Theme;
  /** Counts switches, so a load that finishes after a newer one began is dropped */
  private turn = 0;
  private close: (() => void) | null = null;
  private frame = 0;
  /** The page told of the last bar at most every LIVE_UI_MS: when it last was, and the wait for the next */
  private told = 0;
  private tellTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bars from the feed not yet drawn, one a candle, oldest first: drawn once a frame (see queueCandle) */
  private pending: Bar[] = [];
  private candleFrame = 0;
  private gone = false;
  private box: PositionBox | null = null;
  private drag: Drag | null = null;
  private lineDrag: LineDrag | null = null;
  private readonly lineLayer = new OrderLinesPrimitive();
  private readonly tradeBoxLayer = new TradeBoxPrimitive();
  private liveBoxes: TradeBox[] = [];
  private doneBoxes: TradeBox[] = [];
  /** The price scale was framed on a trade (frameTrade), and when to let that go once no trade is left */
  private tradeFramed = false;
  private frameTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly newsLayer = new NewsLayer();
  /** The × pressed, fired when let go on it */
  private closePress: string | null = null;
  /** The + by the price scale, at the crosshair's price */
  private plus: HTMLButtonElement | null = null;
  private plusPrice: number | null = null;
  private longPress: {
    timer: ReturnType<typeof setTimeout>;
    ringTimer?: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
    pointerId: number;
    /** Came as a mouse: asks when let go, once `ready` */
    mouse: boolean;
    ready: boolean;
  } | null = null;
  /** Fills while a finger is held, so a long press shows it is coming */
  private ring: HTMLDivElement | null = null;
  /** When a long press last asked, so the browser's own long-press right-click does not ask again */
  private askedAt = 0;
  /** A past session being replayed: every bar of the timeframe, and the minutes the forming one is built from */
  private replay: { all: Bar[]; minutes: Bar[] } | null = null;
  /** Where the replay's minutes come from, for the panels' correlated markets */
  private replayHistory: HistorySource = "feed";
  private lastOrderLines: OrderLine[] = [];

  // ── Drawings ──
  private readonly drawLayer = new DrawingLayer();
  /** A crosshair following another chart's pointer past the last candle */
  private readonly ghost = new GhostCrosshair();
  /** The higher-timeframe panels past the last candle: the timeframes chosen (null for none), their bars and their drawing */
  private htfChosen: Timeframe[] | null = null;
  private readonly htfLayer = new HtfLayer(
    () => (this.bars.length ? this.bars.length - 1 : null),
    () => this.viewRange(),
  );
  private readonly htf = new HtfFeed(this.feed, () => this.queueHtf());
  private htfFrame = 0;
  /** The bars kept past the last candle, as last applied */
  private roomApplied = ROOM_PAST_LAST;
  /** The moment a timeframe switch kept but could not centre, until the trader moves the chart or it grows old */
  private focus: { middle: number; until: number } | null = null;
  /** The chart's indicators, the room their drawings need past the last candle, and candles they colour */
  private readonly indicators: IndicatorEngine;
  private indicatorRoom = 0;
  private candleColors: CandleColors = new Map();
  private gridMode: GridMode = "both";
  private drawHandlers: DrawingHandlers | null = null;
  /** The market's drawings as saved */
  private saved: Drawing[] = [];
  /** Those this chart shows, each point placed for this timeframe */
  private onChart: Drawing[] = [];
  private tool: Tool = "cursor";
  private magnet: Magnet = "near";
  private keepTool = false;
  private allHidden = false;
  private selected: string | null = null;
  private hovered: string | null = null;
  /** A drawing being made: its first press, then (clicked rather than dragged) following the pointer to the second */
  private draft: { drawing: Drawing; tool: Tool; follow: boolean; pointerId: number; x: number; y: number; gap?: Gap | null; caught?: boolean } | null = null;
  /** The gap the FVG tool would catch at the pointer, drawn faintly */
  private gapPreview: Drawing | null = null;
  /** When each gap's box was filled, worked out once for the bars as they are */
  private fillMemo = new Map<string, number | null>();
  /** A drawing being moved by one of its parts, shown as it goes and saved when let go */
  private moving: { original: Drawing; part: Part; from: Point; pointerId: number; x: number; y: number; moved: boolean; now: Drawing; locked: boolean } | null = null;
  private ringAt: { x: number; y: number } | null = null;
  private readout: { x: number; y: number; lines: string[] } | null = null;
  /** A press on empty chart, which deselects when let go without panning */
  private blankPress: { x: number; y: number; pointerId: number } | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;
  /** The trader's hand on the chart (a press held), and until when its moves still count as theirs */
  private pressing = false;
  private scaleMin = 0;
  private handUntil = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly feed: MarketDataFeed,
    private readonly callbacks: ChartCallbacks,
  ) {
    this.chart = createChart(container, {
      autoSize: true,
      // TradingView's mark is hidden here and credited in CREDITS.md and on the Settings page, as its notice asks
      layout: { attributionLogo: false },
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        rightOffset: ROOM_PAST_LAST,
        tickMarkFormatter: (time: Time, type: TickMarkType) => this.tick(Number(time), type),
      },
      localization: {
        timeFormatter: (time: Time) => {
          if (!this.blind) return formatBarTime(Number(time), this.timeframe);
          const clock = barWallClock(Number(time), this.timeframe);
          return `${weekdayOf(clock)} ${formatClock(clock)}`;
        },
      },
    });
    this.candles = this.chart.addSeries(CandlestickSeries, {
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original();
        if (!info?.priceRange || this.fill === undefined) return info;
        const { min, max } = fitToFill(info.priceRange.minValue, info.priceRange.maxValue, this.fill);
        return { ...info, priceRange: { minValue: min, maxValue: max } };
      },
    });
    this.indicators = new IndicatorEngine(this.chart, this.candles, feed, {
      state: () =>
        this.bars.length
          ? {
              bars: this.bars,
              symbol: this.info,
              timeframe: this.timeframe,
              ...(this.replay && this.replayAt !== null ? { now: this.replayAt, history: this.replayHistory } : {}),
              palette: {
                text: this.theme.text,
                muted: this.theme.muted,
                background: this.theme.background,
                candleUpBody: this.theme.upBody,
                candleUpBorder: this.theme.upBorder,
                candleDownBody: this.theme.downBody,
                candleDownBorder: this.theme.downBorder,
              },
            }
          : null,
      onRoom: (bars) => {
        this.indicatorRoom = bars;
        this.htfLayer.after = bars > 0 ? bars + 2 : 0;
        this.applyRoom();
        this.queueHtf();
      },
      onCandleColors: (colors) => {
        this.candleColors = colors;
        if (this.bars.length) this.setCandles(this.bars.map(this.seriesCandle));
        this.candleLayer.update();
      },
      onHint: (hint) => this.callbacks.onHint?.(hint),
      onError: (error) => this.callbacks.onIndicatorError?.(error),
      onComputed: () => this.callbacks.onIndicators?.(),
    });
    this.candles.attachPrimitive(this.candleLayer);
    this.countdown.colorOf = () => this.candleLayer.lineColor();
    this.candleLayer.tintOf = (time) => this.candleColors.get(time) ?? null;
    this.candles.attachPrimitive(this.htfLayer);
    this.candles.attachPrimitive(this.newsLayer);
    this.candles.attachPrimitive(this.tradeBoxLayer);
    this.candles.attachPrimitive(this.boxLayer);
    this.candles.attachPrimitive(this.countdown);
    this.candles.attachPrimitive(this.lineLayer);
    this.candles.attachPrimitive(this.drawLayer);
    this.candles.attachPrimitive(this.ghost);
    this.lineLayer.barTime = (time) => this.barHolding(time);
    this.boxLayer.lane = this.lane;
    this.tradeBoxLayer.lane = this.lane;
    this.lineLayer.lane = this.lane;
    this.lineLayer.planning = () => (this.box ? [this.box.entry, this.box.stop, this.box.target] : null);
    this.tradeBoxLayer.planning = () => this.box !== null;
    this.tradeBoxLayer.xOf = (moment) => this.xOfMoment(moment);
    this.newsLayer.xOf = (moment) => this.xOfMoment(moment);
    if (callbacks.onPriceMenu && window.matchMedia("(hover: hover)").matches) this.plus = this.makePlus();
    this.theme = readTheme(this.style);
    this.applyTheme();
    // Picking a replay's start: the candle clicked, as it closed
    this.chart.subscribeClick((param) => {
      if (!this.picking || param.time === undefined) return;
      const pick = this.picking;
      this.pickMoment(null);
      pick(this.closeOf(Number(param.time)));
    });
    this.chart.subscribeCrosshairMove((param) => {
      // The + is for the trader's own pointer, not a crosshair following another chart
      this.placePlus(param.sourceEvent ? (param.point?.y ?? null) : null);
      // Only the trader's own pointer is passed on (a crosshair set to follow another chart has no source event)
      if (param.sourceEvent && param.point && param.logical !== undefined) {
        const moment = momentAt(this.bars, param.logical, this.timeframe);
        // A price only over the price pane, not an indicator's pane under it
        const price = (param.paneIndex ?? 0) === 0 ? this.candles.coordinateToPrice(param.point.y) : null;
        // The chart hides its own crosshair past the last candle: drawn here, on the bar there, as the others draw it
        if (this.bars.length && param.logical > this.bars.length - 0.5) this.followPointer(moment, price);
        else this.ghost.set(null);
        this.callbacks.onPointer?.(moment, price);
      }
      if (param.time === undefined) return this.callbacks.onHover(null);
      this.callbacks.onHover(this.barAt(Number(param.time)));
    });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range || !this.callbacks.onView || !this.bars.length) return;
      if (!this.pressing && performance.now() > this.handUntil) return;
      this.framed = false;
      this.callbacks.onView({ left: this.momentOfLogical(range.from), right: this.momentOfLogical(range.to), timeframe: this.timeframe });
    });
    this.chart.timeScale().subscribeSizeChange(() => {
      // A frame later, as a load's first price scale takes its width from the candles while they are being framed
      requestAnimationFrame(() => !this.gone && this.resized());
      this.callbacks.onResize?.();
    });
    container.addEventListener("pointerdown", this.onHand, { capture: true });
    container.addEventListener("wheel", this.onWheelHand, { capture: true, passive: true });
    // Before the chart sees a press, so a press on the box drags it rather than panning the chart
    container.addEventListener("pointerdown", this.onPress, { capture: true });
    container.addEventListener("pointermove", this.onHoverMove);
    container.addEventListener("pointerleave", this.onLeave);
    container.addEventListener("touchmove", this.onTouchMove, { capture: true, passive: false });
    container.addEventListener("contextmenu", this.onContextMenu);
    container.addEventListener("dblclick", this.onDoubleClick);
    // The chart keeps a finger's touch: left to the browser, a resting finger becomes the browser's own gesture and the
    // touch is cancelled, which ended a long press before it fired (1 Dec 2026, on a touch-screen MacBook). The chart
    // pans and zooms on touch by itself.
    container.style.touchAction = "none";
    this.tickCountdown();
  }

  /** Ticks the countdown on each whole second */
  private tickCountdown(): void {
    if (this.gone) return;
    this.countdown.set(this.style.countdown ? this.countdownText() : null);
    this.queueHtf();
    this.countdownTimer = setTimeout(() => this.tickCountdown(), 1000 - (Date.now() % 1000) + 5);
  }

  /**
   * What the countdown shows: nothing while the market is shut or the latest candle is scrolled out of view (the
   * price tag then shows an older candle's close). In a replay it counts from the replay's moment.
   */
  private countdownText(): string | null {
    if (!this.bars.length) return null;
    const now = this.replayAt ?? Date.now() / 1000;
    const closes = candleCloseAt(now, this.timeframe);
    if (closes === null) return null;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (range && range.to < this.bars.length - 1) return null;
    return formatCountdown(closes - now);
  }

  /**
   * The view to carry to `symbol` on `timeframe`, live to live or replay to replay: from another market on the same
   * timeframe the same stretch of time, so the same swing stays in view while the group's markets are switched
   * through; from another timeframe of the same market the moment studied, back in history
   */
  private viewToCarry(symbol: string, timeframe: Timeframe, replay: boolean): KeptView | null {
    // A zoom made a moment ago is kept before its timeframe goes
    if (this.handTimer) this.keepZoom();
    if (!this.bars.length || replay !== !!this.replay) return null;
    const market = symbol !== this.info.symbol;
    const length = timeframe !== this.timeframe;
    if (market === length) return null;
    // Never touched since it was framed: the next market is framed the same way
    if (this.framed && market) return null;
    // The moment a timeframe switch could not centre a little while ago is still the one being studied
    const focus = this.focus;
    if (length && focus && performance.now() < focus.until) return { kind: "moment", middle: focus.middle };
    return keepView(this.viewNow(), this.bars.length, this.roomApplied, (logical) => this.momentOfLogical(logical), market ? "times" : "moment");
  }

  /** The carried view on the candles now shown, else the latest candles framed */
  private frameKept(kept: KeptView | null): void {
    const count = this.bars.length;
    const width = this.chart.paneSize().width;
    let bars = 0;
    if (kept?.kind === "moment" && width > 0) bars = width / this.settleZoom() - 1;
    else if (kept) this.settleRoom(this.spacingNow());
    const room = this.room();
    const wanted = kept && count ? viewFor(kept, count, room, (moment) => this.logicalOfMoment(moment), bars) : null;
    if (!kept || !wanted) {
      this.focus = null;
      return this.frameLatest(count);
    }
    this.framed = false;
    // A moment kept in the middle may leave the right of a longer timeframe empty: the view ends at the last candle
    // instead, and the moment is remembered, so the next timeframe (back to the shorter one, above all) centres on it
    const { range, clamped } = kept.kind === "moment" ? endAtLatest(wanted, count, room) : { range: wanted, clamped: false };
    // …and so is one whose view reaches the last candle here, which would otherwise read as "at the latest candles"
    if (kept.kind === "moment") this.focus = clamped || range.to >= count - 1 ? { middle: kept.middle, until: performance.now() + FOCUS_KEPT_MS } : null;
    this.roomApplied = room;
    const scale = this.chart.timeScale();
    scale.applyOptions({ rightOffset: room });
    this.setView(range);
  }

  /** Shows a market on a timeframe: its history, then every update after */
  show(symbol: string, timeframe: Timeframe): void {
    const turn = ++this.turn;
    const kept = this.viewToCarry(symbol, timeframe, false);
    this.close?.();
    this.htf.show(symbol, timeframe, this.htfChosen);
    this.applyRoom();
    this.close = null;
    this.replay = null;
    this.replayAt = null;
    this.callbacks.onHover(null);
    const onBar = (bar: Bar) => {
      if (turn === this.turn) this.update(bar);
    };
    const put = ({ bars, close }: { bars: Bar[]; close: () => void }) => {
      if (turn !== this.turn || this.gone) return close();
      this.close = close;
      this.timeframe = timeframe;
      this.info = getSymbol(symbol);
      this.bars = bars.length > MOST_CANDLES ? bars.slice(-MOST_CANDLES) : bars;
      this.candles.applyOptions({ priceFormat: scaleFormat(this.info) });
      this.setCandles(this.bars.map((b) => this.seriesCandle(b)));
      this.boxLayer.setColors(this.boxColors(), (price) => formatPrice(price, this.info));
      this.tradeBoxLayer.setColors(this.boxColors());
      this.newsLayer.setColors(this.boxColors());
      this.frameKept(kept);
      this.indicators.reset();
      this.fitPrices();
      this.callbacks.onPhase({ state: "ready" });
      this.tell();
      this.placeDrawings();
    };
    // A market already held (the group's, kept loaded) is on the chart in this turn, with no "Loading" in between
    const held = openLoadedBars(this.feed, symbol, timeframe, onBar);
    if (held) return put(held);
    this.callbacks.onPhase({ state: "loading" });
    // Another market's candles are taken down while this one loads (17 Dec 2026: switching from the
    // oil markets back to M2K, and the chart showed RB's candles and price under M2K's name until its bars came in, which
    // could take half a minute; the boxes and Long and Short read RB's price meanwhile, as lastPrice() is the candles').
    // The same market on another timeframe keeps its candles, its price being the right one
    if (symbol !== this.info.symbol) {
      this.info = getSymbol(symbol);
      this.bars = [];
      this.setCandles([]);
      this.candles.applyOptions({ priceFormat: scaleFormat(this.info) });
      this.indicators.reset();
      this.tell();
      this.placeDrawings();
    }
    openBars(this.feed, symbol, timeframe, onBar).then(put, (error: unknown) => {
      if (turn !== this.turn || this.gone) return;
      this.callbacks.onPhase({ state: "error", message: error instanceof Error ? error.message : "Could not load this chart" });
    });
  }

  /**
   * Shows a market as it stood at `at` in the past, from its 1-minute bars: every bar closed by then, and the forming
   * one built minute by minute. Nothing live reaches it; `replayTo` moves it on.
   */
  showReplay(symbol: string, timeframe: Timeframe, minutes: Bar[], at: number, history: HistorySource = "feed", older: readonly Bar[] = []): void {
    this.turn += 1;
    const kept = this.viewToCarry(symbol, timeframe, true);
    this.close?.();
    // The panels are built from minutes and cut at the replay's moment as the candles are
    this.replayHistory = history;
    this.htf.show(symbol, timeframe, this.htfChosen, { history });
    this.queueHtf();
    this.applyRoom();
    this.close = null;
    this.timeframe = timeframe;
    this.info = getSymbol(symbol);
    this.replay = { all: withOlder(older, replayBars(minutes, timeframe)), minutes };
    this.replayAt = at;
    this.candles.applyOptions({ priceFormat: scaleFormat(this.info) });
    this.boxLayer.setColors(this.boxColors(), (price) => formatPrice(price, this.info));
    this.tradeBoxLayer.setColors(this.boxColors());
    this.newsLayer.setColors(this.boxColors());
    this.bars = [];
    this.shown(barsAt(this.replay.all, timeframe, at, minutes));
    this.frameKept(kept);
    this.fitPrices();
    this.callbacks.onPhase({ state: "ready" });
    this.placeDrawings();
  }

  /** The replay moved to `at` */
  replayTo(at: number): void {
    if (!this.replay) return;
    this.replayAt = at;
    this.shown(barsAt(this.replay.all, this.timeframe, at, this.replay.minutes));
    this.placeDrawings();
    this.queueHtf();
  }

  /** Puts bars on the chart: only the changed tail when they carry on from what is shown, else all of them */
  private shown(next: Bar[]): void {
    const bars = next.length > MOST_CANDLES ? next.slice(-MOST_CANDLES) : next;
    const old = this.bars;
    const last = old[old.length - 1];
    const carriesOn = last !== undefined && bars.length >= old.length && bars[0]?.time === old[0].time && bars[old.length - 1]?.time === last.time;
    if (carriesOn) for (let i = old.length - 1; i < bars.length; i++) this.candles.update(this.seriesCandle(bars[i]));
    else this.setCandles(bars.map((b) => this.seriesCandle(b)));
    this.bars = bars;
    if (carriesOn) this.indicators.tick();
    else this.indicators.reset();
    this.tell();
  }

  /** The last price shown, or null before any candle */
  lastPrice(): number | null {
    return this.bars[this.bars.length - 1]?.close ?? null;
  }

  /** Every candle the chart holds now, for what it shows to be saved as a share card (src/lib/share/markup.ts) */
  shownBars(): readonly Bar[] {
    return this.bars;
  }

  /** The closed candles of the market shown (the forming one left out), for a stop trailing the swings */
  closedBars(): readonly Bar[] {
    return this.bars.slice(Math.max(0, this.bars.length - 400), -1);
  }

  /** The market shown, so a trail reading its candles knows they are that market's */
  shownSymbol(): string {
    return this.info.symbol;
  }

  shownTimeframe(): Timeframe {
    return this.timeframe;
  }

  /** When the newest candle opened (unix seconds), where a new box starts: a moment every timeframe can place */
  lastTime(): number | null {
    const last = this.bars[this.bars.length - 1];
    return last ? barOpenUtc(last.time, this.timeframe) : null;
  }

  /** The x of the candle holding a moment, on this chart's timeframe (past the last candle, in the room there) */
  private xOfMoment(moment: number): number | null {
    if (!this.bars.length) return null;
    const index = Math.floor(this.logicalOfMoment(moment) + 0.5);
    return this.chart.timeScale().logicalToCoordinate(index as Logical);
  }

  /**
   * A stop distance in price that suits this market and timeframe: one and a half times the average range of the last
   * 14 candles. The trader drags it to where it belongs; this only places it somewhere sensible.
   */
  usualStop(): number {
    const recent = this.bars.slice(-14);
    if (!recent.length) return 10 * this.info.tickSize;
    const range = recent.reduce((sum, b) => sum + (b.high - b.low), 0) / recent.length;
    return 1.5 * range;
  }

  /**
   * The position tool's box, with what each of its pills says; null takes it off. A drag under way is not ended here:
   * a page sets the box again on every change, taking the old one off first, and ending the drag then stopped it after
   * its first move (and left the chart unable to pan). The drag ends when let go, or on a move once the box is gone.
   */
  setBox(box: PositionBox | null, labels: BoxLabels | null): void {
    this.box = box;
    this.boxLayer.set(box, labels);
    this.tradeChanged();
  }

  /** The trade lane as the chart is now (tradeLane.ts): just past the last candle, or at the right edge scrolled back */
  private readonly lane = (width: number): Lane => {
    const scale = this.chart.timeScale();
    const x = this.bars.length ? scale.logicalToCoordinate((this.bars.length - 1) as Logical) : null;
    return laneAt(x === null ? null : x + scale.options().barSpacing / 2, width);
  };

  /** Whether a trade is in the lane */
  private laneOn = false;
  private laneTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The lane taken up as a trade is planned or an order rests, and given back a moment after the last is gone (a box
   * placed is gone a moment before its trade is there)
   */
  private laneChanged(): void {
    const wanted = this.box !== null || this.tradesOn().length > 0 || this.lastOrderLines.length > 0;
    if (wanted) {
      if (this.laneTimer) clearTimeout(this.laneTimer);
      this.laneTimer = null;
      if (!this.laneOn) this.setLane(true);
      return;
    }
    if (!this.laneOn || this.laneTimer) return;
    this.laneTimer = setTimeout(() => {
      this.laneTimer = null;
      if (!this.gone) this.setLane(false);
    }, LANE_KEEP_MS);
  }

  private setLane(on: boolean): void {
    this.laneOn = on;
    this.placePanels();
  }

  /** The panels past the lane while its room is kept, so a trade coming moves nothing; else only while one is in it */
  private placePanels(): void {
    this.htfLayer.setLane(this.laneKept || this.laneOn ? laneWidth(this.chart.paneSize().width) + 2 * LANE_GAP : 0);
  }

  /** The trades planned or on here: the box, and every trade box not yet out */
  private tradesOn(): TradeBox[] {
    return this.tradeBoxLayer.boxes.filter((b) => b.status !== "closed");
  }

  /**
   * A trade came or went. The view and the price fit stay as they are (16 Dec 2026: placing the position
   * tool moved and shifted the chart); a frame put on for a trade is let go a few seconds after the last one is gone (not at once: a box placed is gone a moment before
   * its trade is there).
   */
  private tradeChanged(): void {
    this.laneChanged();
    const on = this.box !== null || this.tradesOn().length > 0;
    if (on) {
      if (this.frameTimer) clearTimeout(this.frameTimer);
      this.frameTimer = null;
      return;
    }
    // Counted from when the last trade went, not from each price since (the boxes are set again on every one)
    if (!this.tradeFramed || this.frameTimer) return;
    this.frameTimer = setTimeout(() => {
      this.frameTimer = null;
      if (this.gone || !this.tradeFramed) return;
      this.tradeFramed = false;
      this.chart.priceScale("right").setAutoScale(true);
    }, FRAME_KEEP_MS);
  }

  /**
   * The prices framed on the trade planned or on (Z, or a double click on its box or one of its lines): its stop to
   * its target with a little room, so levels a few pixels apart on a wide day can be grabbed. Again, with the frame
   * still showing, puts the fit back. False with no trade to frame.
   */
  frameTrade(): boolean {
    if (this.gone) return false;
    const on = this.tradesOn();
    const levels = [...(this.box ? [this.box.entry, this.box.stop, this.box.target] : []), ...on.flatMap((b) => [b.entry, b.stop, b.target, b.price])];
    const frame = tradeFrame(levels);
    if (!frame) return false;
    const scale = this.chart.priceScale("right");
    if (this.tradeFramed && showsFrame(scale.getVisibleRange(), frame)) {
      this.tradeFramed = false;
      scale.setAutoScale(true);
      return true;
    }
    this.tradeFramed = true;
    scale.setAutoScale(false);
    scale.setVisibleRange(frame);
    return true;
  }

  /** The trades in this market as boxes: the one on now, one whose entry rests, and the day's finished ones (tradeBox.ts) */
  setTradeBoxes(boxes: TradeBox[]): void {
    this.liveBoxes = boxes;
    this.tradeBoxLayer.set([...this.doneBoxes, ...boxes]);
    this.tradeChanged();
  }

  /**
   * The day's finished trades in this market, kept up beside whatever is on now (21 Dec 2026: on a live chart a trade
   * went as it closed, leaving its fills alone). Set apart from the trades on, which the page sets again at every price
   */
  setDoneBoxes(boxes: TradeBox[], closable = true): void {
    this.doneBoxes = boxes;
    this.tradeBoxLayer.closable = closable && Boolean(this.callbacks.onTradeBoxClose);
    this.tradeBoxLayer.set([...boxes, ...this.liveBoxes]);
  }

  /** US red news moments down the chart (newsLayer.ts); `now` the chart's moment, for which are out. [] takes them off */
  setNews(moments: NewsMoment[], now: number | null): void {
    this.newsLayer.set(moments, now);
  }

  /** The account's working orders and position in this market, as lines with their tags */
  setOrderLines(lines: OrderLine[]): void {
    this.lastOrderLines = lines;
    this.lineLayer.setLines(lines);
    this.laneChanged();
  }

  /** The account's fills in this market, marked on their candles, and its finished trades from entry to exit */
  setExecutions(fills: FillMark[], paths: TradePath[]): void {
    this.lineLayer.setExecutions(fills, paths);
  }

  /**
   * A candle as the series gets it: an indicator's colours on it, unless the candles are painted here (rounded), when
   * the series is see-through and the painter reads those colours itself
   */
  private readonly seriesCandle = (bar: Bar) => (this.candleLayer.painting ? candleOf(bar) : paintedCandle(bar, this.candleColors));

  /** The chart's style (chartStyle.ts): candles, price line, background, grid, crosshair and the scales' text */
  setStyle(style: ChartStyle): void {
    if (JSON.stringify(style) === JSON.stringify(this.style)) return;
    this.style = style;
    this.applyTheme();
    this.countdown.set(this.style.countdown ? this.countdownText() : null);
  }

  /** The grid behind the candles: both lines, one way or none (chartLook.ts) */
  setGrid(mode: GridMode): void {
    if (mode === this.gridMode) return;
    this.gridMode = mode;
    this.chart.applyOptions({ grid: this.gridOptions(this.theme) });
  }

  private gridOptions(theme: Theme) {
    const { vert, horz } = gridLines(this.gridMode);
    return { vertLines: { color: theme.grid, visible: vert }, horzLines: { color: theme.grid, visible: horz } };
  }

  /** Colours read again from the page, after the theme changes */
  applyTheme(): void {
    const theme = readTheme(this.style);
    this.theme = theme;
    const { style } = this;
    const cross = { color: style.crosshair.color ?? CROSSHAIR, style: CROSSHAIR_DASH[style.crosshair.dash] };
    this.chart.applyOptions({
      layout: { background: { color: theme.background }, textColor: theme.text, fontFamily: theme.font, fontSize: style.textSize },
      crosshair: { mode: style.crosshair.magnet ? CrosshairMode.Magnet : CrosshairMode.Normal, vertLine: cross, horzLine: cross },
      grid: this.gridOptions(theme),
      rightPriceScale: { borderColor: theme.border },
      timeScale: { borderColor: theme.border },
    });
    // Rounded candles are painted by the candle layer over a see-through series; square ones by the library
    const wasPainting = this.candleLayer.painting;
    Object.assign(this.candleLayer, {
      colors: { upBody: theme.upBody, upBorder: theme.upBorder, upWick: theme.upWick, downBody: theme.downBody, downBorder: theme.downBorder, downWick: theme.downWick },
      background: theme.background,
      roundness: style.roundness,
      borders: style.borders,
      line: style.priceLine,
    });
    const clear = "rgba(0, 0, 0, 0)";
    const painting = this.candleLayer.painting;
    this.candles.applyOptions({
      upColor: painting ? clear : theme.upBody,
      borderUpColor: painting ? clear : theme.upBorder,
      wickUpColor: painting ? clear : theme.upWick,
      downColor: painting ? clear : theme.downBody,
      borderDownColor: painting ? clear : theme.downBorder,
      wickDownColor: painting ? clear : theme.downWick,
      borderVisible: style.borders,
      // The price line and its tag are the candle layer's
      priceLineVisible: false,
      lastValueVisible: false,
    });
    if (painting !== wasPainting && this.bars.length) this.setCandles(this.bars.map(this.seriesCandle));
    this.candleLayer.update();
    this.boxLayer.setColors(this.boxColors(), (price) => formatPrice(price, this.info));
    this.tradeBoxLayer.setColors(this.boxColors());
    this.newsLayer.setColors(this.boxColors());
    this.lineLayer.setColors({ ...this.boxColors(), muted: theme.muted }, (price) => formatPrice(price, this.info));
    this.htfLayer.setColors({
      upBody: theme.upBody,
      upBorder: theme.upBorder,
      downBody: theme.downBody,
      downBorder: theme.downBorder,
      text: theme.text,
      muted: theme.muted,
      font: theme.font,
      roundness: style.roundness,
    });
    this.indicators.paint.setColors({ text: theme.text, surface: theme.background, border: theme.border });
    if (this.bars.length) this.indicators.reset();
    this.giveDrawContext();
    if (this.plus) Object.assign(this.plus.style, { background: theme.text, color: theme.background });
  }

  /**
   * Takes the chart down. The grid can still hold it for the render that removed it (a setup switching charts away),
   * so the methods other charts call do nothing once it is gone: a call reaching the chart library after remove()
   * schedules a draw on a disposed canvas ("Object is disposed", 5 Dec 2026).
   */
  destroy(): void {
    this.gone = true;
    this.turn += 1;
    this.close?.();
    this.htf.close();
    this.indicators.destroy();
    cancelAnimationFrame(this.htfFrame);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.candleFrame);
    if (this.tellTimer) clearTimeout(this.tellTimer);
    if (this.countdownTimer) clearTimeout(this.countdownTimer);
    this.container.removeEventListener("pointerdown", this.onPress, { capture: true });
    this.container.removeEventListener("pointerdown", this.onHand, { capture: true });
    this.container.removeEventListener("wheel", this.onWheelHand, { capture: true });
    window.removeEventListener("pointerup", this.onHandUp);
    window.removeEventListener("pointercancel", this.onHandUp);
    this.container.removeEventListener("pointermove", this.onHoverMove);
    this.container.removeEventListener("pointerleave", this.onLeave);
    this.container.removeEventListener("touchmove", this.onTouchMove, { capture: true });
    this.container.removeEventListener("contextmenu", this.onContextMenu);
    this.container.removeEventListener("dblclick", this.onDoubleClick);
    if (this.frameTimer) clearTimeout(this.frameTimer);
    window.removeEventListener("pointermove", this.onDraftMove);
    window.removeEventListener("pointerup", this.onDraftUp);
    window.removeEventListener("pointermove", this.onMoveDrawing);
    window.removeEventListener("pointerup", this.onMoveDrawingEnd);
    window.removeEventListener("pointercancel", this.onMoveDrawingEnd);
    window.removeEventListener("pointerup", this.onBlankUp);
    this.cancelLongPress();
    this.plus?.remove();
    this.ring?.remove();
    this.endDrag();
    if (this.laneTimer) clearTimeout(this.laneTimer);
    if (this.nudging) clearTimeout(this.nudging.timer);
    this.nudging = null;
    this.chart.remove();
  }

  private boxColors() {
    return { text: this.theme.text, background: this.theme.background, gain: this.theme.gain, loss: this.theme.loss, font: this.theme.font };
  }

  // ── Dragging the box ──

  /** The point in the pane's own pixels, or null over the price or time scale */
  private paneXY(event: PointerEvent): { x: number; y: number } | null {
    const rect = this.container.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const width = this.chart.timeScale().width();
    const height = this.chart.paneSize().height;
    return x >= 0 && x <= width && y >= 0 && y <= height ? { x, y } : null;
  }

  private partUnder(event: PointerEvent): DragPart | null {
    if (!this.box) return null;
    const at = this.paneXY(event);
    if (!at) return null;
    const geometry = boxGeometry(this.candles, this.box, this.lane(this.chart.timeScale().width()));
    if (!geometry) return null;
    return partAt(geometry, at.x, at.y, event.pointerType === "touch" ? REACH_TOUCH : REACH_MOUSE, this.boxLayer.pills);
  }

  /** The draggable order line nearest a point, within reach */
  private lineUnder(event: PointerEvent): OrderLine | null {
    const at = this.paneXY(event);
    if (!at) return null;
    const tagged = this.lineLayer.tagAt(at.x, at.y);
    const byTag = tagged ? this.lastOrderLines.find((l) => l.key === tagged && l.drag) : undefined;
    if (byTag) return byTag;
    const reach = event.pointerType === "touch" ? REACH_TOUCH : REACH_MOUSE;
    // Only in the lane: a press on the candles is the candles'
    const lane = this.lane(this.chart.timeScale().width());
    if (at.x < lane.left - reach || at.x > lane.right + reach) return null;
    let best: OrderLine | null = null;
    let bestGap = reach + 1;
    for (const line of this.lastOrderLines) {
      if (!line.drag) continue;
      const y = this.candles.priceToCoordinate(line.price);
      if (y === null) continue;
      const gap = Math.abs(y - at.y);
      if (gap <= reach && gap < bestGap) {
        best = line;
        bestGap = gap;
      }
    }
    return best;
  }

  private readonly onPress = (event: PointerEvent) => {
    if (event.button !== 0 || event.target === this.plus) return;
    const at = this.paneXY(event);
    if (!at) return;
    // A folding indicator table's header folds it or opens it
    const fold = this.draft ? null : this.indicators.paint.foldAt(at.x, at.y);
    if (fold && this.callbacks.onFoldTable) {
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onFoldTable(fold);
      return;
    }
    // A drawing tool picked, or a drawing waiting for its second point: the press draws. A tool kept picked still lets
    // the drawing just made be reshaped by its handles and sides, as TradingView's drawing mode does
    if (!this.draft && pointsFor(this.tool) > 0 && this.selected) {
      const own = this.drawingAt(at.x, at.y, event.pointerType === "touch");
      if (own && own.id === this.selected && own.part !== "body") return this.startMoving(event, at, own);
    }
    if (this.draft || pointsFor(this.tool) > 0) return this.pressDraw(event, at);
    // A finished trade's ×, shown while the pointer is on its header: the trade is put away (a finger's first tap on
    // the header shows it)
    const head = this.tradeBoxLayer.closable ? this.tradeBoxLayer.headerAt(at.x, at.y) : null;
    if (head?.close) {
      event.preventDefault();
      event.stopPropagation();
      this.tradeBoxLayer.setHot(null);
      this.callbacks.onTradeBoxClose?.(head.key);
      return;
    }
    if (head && event.pointerType === "touch") this.tradeBoxLayer.setHot(head.key);
    // An × first: it sits on a line's tag, which would otherwise be grabbed
    const close = this.callbacks.onOrderClose ? this.lineLayer.closeAt(at.x, at.y) : null;
    if (close) {
      event.preventDefault();
      event.stopPropagation();
      this.closePress = close;
      window.addEventListener("pointerup", this.onCloseUp, { once: true });
      return;
    }
    // The selected drawing's handles before anything else, so a point on top of the box or an order line can still move
    const hit = this.drawingAt(at.x, at.y, event.pointerType === "touch");
    if (hit && hit.id === this.selected && hit.part !== "body") return this.startMoving(event, at, hit);
    const part = this.partUnder(event);
    if (!part) {
      const line = this.lineUnder(event);
      if (!line) {
        if (hit) return this.startMoving(event, at, hit);
        this.pick(null);
        this.pressBlank(event, at);
        return this.startLongPress(event);
      }
      event.preventDefault();
      event.stopPropagation();
      this.lineDrag = { line, price: line.price, pointerId: event.pointerId };
      this.lineLayer.setHot(line.key, null);
      this.pick({ line: line.key });
      this.chart.applyOptions({ handleScroll: false, handleScale: false });
      window.addEventListener("pointermove", this.onDragMove);
      window.addEventListener("pointerup", this.onDragEnd);
      window.addEventListener("pointercancel", this.onDragEnd);
      return;
    }
    if (!this.box) return;
    const pressPrice = this.candles.coordinateToPrice(at.y);
    if (pressPrice === null) return;
    // Kept from the chart, so it neither pans nor zooms while the box moves
    event.preventDefault();
    event.stopPropagation();
    this.drag = { part, start: this.box, pressPrice, pointerId: event.pointerId };
    this.boxLayer.setActive(part);
    this.pick({ part });
    this.chart.applyOptions({ handleScroll: false, handleScale: false });
    window.addEventListener("pointermove", this.onDragMove);
    window.addEventListener("pointerup", this.onDragEnd);
    window.addEventListener("pointercancel", this.onDragEnd);
  };

  private readonly onDragMove = (event: PointerEvent) => {
    if (this.lineDrag) return this.moveLine(event);
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!this.box) return this.endDrag();
    const rect = this.container.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const price = this.candles.coordinateToPrice(y);
    if (price === null) return;
    // A level moves by as much as the pointer has, so one grabbed by its label (which may sit clear of its line on a
    // longer timeframe) does not jump to the label
    // …and dragged over a candle it catches that candle's wick (⌘ or Ctrl held: not)
    const wick = drag.part === "body" ? null : this.wickUnder(event, drag.part, drag.start.side);
    this.boxLayer.setCaught(wick);
    const level = drag.part === "body" ? price : wick ? wick.price : drag.start[drag.part] + (price - drag.pressPrice);
    const levelY = drag.part === "target" && !wick ? this.candles.priceToCoordinate(level) : null;
    const next = dragBox(this.info, drag.start, drag.part, drag.pressPrice, level, levelY === null ? null : this.rCaught(drag.start, levelY));
    this.box = next;
    this.callbacks.onBox(next);
    this.chart.setCrosshairPosition(price, this.chart.timeScale().coordinateToTime(event.clientX - rect.left) ?? (next.from as Time), this.candles);
  };

  /** The wick of the candle under the pointer, where a level dragged there is near its tip; null past the last candle */
  private wickUnder(event: PointerEvent, part: "entry" | "stop" | "target", side: "long" | "short"): (WickCatch & { x: number; y: number }) | null {
    if (event.metaKey || event.ctrlKey || !this.bars.length) return null;
    const rect = this.container.getBoundingClientRect();
    const scale = this.chart.timeScale();
    const logical = scale.coordinateToLogical(event.clientX - rect.left);
    const bar = logical === null ? undefined : this.bars[Math.round(logical)];
    if (!bar) return null;
    const caught = wickCatch(bar, (price) => this.candles.priceToCoordinate(price), event.clientY - rect.top, part, side, this.info.tickSize);
    const x = scale.logicalToCoordinate(Math.round(logical!) as Logical);
    const y = caught && this.candles.priceToCoordinate(caught.tip);
    return caught && x !== null && y !== null ? { ...caught, x, y } : null;
  }

  /** The level the arrow keys move: the box's, or an order line's, last pressed */
  private picked: { part: DragPart } | { line: string } | null = null;

  private pick(picked: { part: DragPart } | { line: string } | null): void {
    this.commitNudge();
    this.picked = picked;
    this.boxLayer.setPicked(picked && "part" in picked && picked.part !== "body" ? picked.part : null);
    this.lineLayer.setPicked(picked && "line" in picked ? picked.line : null);
  }

  /** An order line being moved by the arrow keys: sent once they rest for NUDGE_MS, not at every press */
  private nudging: { line: OrderLine; price: number; timer: ReturnType<typeof setTimeout> } | null = null;

  private commitNudge(): void {
    const nudging = this.nudging;
    if (!nudging) return;
    clearTimeout(nudging.timer);
    this.nudging = null;
    this.lineLayer.setMoving(null);
    if (!this.gone && nudging.price !== nudging.line.price) this.callbacks.onOrderMove(nudging.line.key, nudging.price);
  }

  /** ↑ or ↓ with a level picked: it moves by `ticks`; false with none picked, so the key is free */
  nudge(ticks: number): boolean {
    const picked = this.picked;
    if (this.gone || !picked || this.drag || this.lineDrag) return false;
    const by = ticks * this.info.tickSize;
    if ("part" in picked) {
      if (!this.box) return false;
      const from = picked.part === "body" ? this.box.entry : this.box[picked.part];
      const next = dragBox(this.info, this.box, picked.part, from, from + by);
      this.box = next;
      this.callbacks.onBox(next);
      return true;
    }
    const line = this.lastOrderLines.find((l) => l.key === picked.line && l.drag);
    if (!line) return false;
    const from = this.nudging?.line.key === line.key ? this.nudging.price : line.price;
    if (this.nudging) clearTimeout(this.nudging.timer);
    const price = Number((from + by).toFixed(6));
    this.nudging = { line: this.nudging?.line.key === line.key ? this.nudging.line : line, price, timer: setTimeout(() => this.commitNudge(), NUDGE_MS) };
    this.lineLayer.setMoving({ key: line.key, price, title: this.callbacks.orderDragTitle(line.key, price, null), others: this.callbacks.orderDragOthers?.(line.key, price) });
    return true;
  }

  /** The R choice a dragged target is let go within R_CATCH_PX of, if any */
  private rCaught(box: PositionBox, y: number): number | null {
    for (const r of TARGET_R_CHOICES) {
      const at = this.candles.priceToCoordinate(targetAtR(box.entry, box.stop, r, this.info.tickSize));
      if (at !== null && Math.abs(at - y) <= R_CATCH_PX) return r;
    }
    return null;
  }

  /** A working order's line follows the pointer, catching its levels, until let go */
  private moveLine(event: PointerEvent): void {
    const drag = this.lineDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const y = event.clientY - this.container.getBoundingClientRect().top;
    const raw = this.candles.coordinateToPrice(y);
    if (raw === null) return;
    let price = Math.round(raw / this.info.tickSize) * this.info.tickSize;
    let snap: string | null = null;
    for (const level of drag.line.drag?.snaps ?? []) {
      const at = this.candles.priceToCoordinate(level.price);
      if (at !== null && Math.abs(at - y) <= (level.reach ?? R_CATCH_PX)) {
        price = level.price;
        snap = level.name;
        break;
      }
    }
    // Dragged over a candle, a stop goes a tick past its wick and a target on it (⌘ or Ctrl held: not). A stop's side is
    // read from where it sits: under the price for a long
    const last = this.lastPrice();
    const part = drag.line.tone === "loss" ? "stop" : drag.line.tone === "gain" ? "target" : "entry";
    const wick = snap ? null : this.wickUnder(event, part, last !== null && drag.line.price > last ? "short" : "long");
    this.lineLayer.setCaught(wick);
    if (wick) {
      price = wick.price;
      snap = wick.name;
    }
    drag.price = Number(price.toFixed(6));
    this.lineLayer.setMoving({ key: drag.line.key, price: drag.price, title: this.callbacks.orderDragTitle(drag.line.key, drag.price, snap), others: this.callbacks.orderDragOthers?.(drag.line.key, drag.price) });
  }

  private readonly onDragEnd = () => this.endDrag();

  private endDrag(): void {
    window.removeEventListener("pointermove", this.onDragMove);
    window.removeEventListener("pointerup", this.onDragEnd);
    window.removeEventListener("pointercancel", this.onDragEnd);
    this.boxLayer.setCaught(null);
    this.lineLayer.setCaught(null);
    const line = this.lineDrag;
    if (line) {
      this.lineDrag = null;
      if (!this.gone) {
        this.chart.applyOptions({ handleScroll: true, handleScale: true });
        // Back where the account has it until the account says it moved
        this.lineLayer.setMoving(null);
        if (line.price !== line.line.price) this.callbacks.onOrderMove(line.line.key, line.price);
      }
      return;
    }
    if (!this.drag) return;
    this.drag = null;
    this.boxLayer.setActive(null);
    if (!this.gone) {
      this.chart.applyOptions({ handleScroll: pointsFor(this.tool) === 0, handleScale: true });
      this.chart.clearCrosshairPosition();
    }
  }

  private readonly onHoverMove = (event: PointerEvent) => {
    const over = this.paneXY(event);
    this.indicators.paint.setPointer(over, event.pointerType === "touch");
    if (this.drag || this.lineDrag || this.moving) return;
    if (over && this.indicators.paint.foldAt(over.x, over.y)) {
      this.container.style.cursor = "pointer";
      return;
    }
    // A finished trade's header: under the pointer it says its dollars and shows its ×
    const head = over && !this.draft && pointsFor(this.tool) === 0 ? this.tradeBoxLayer.headerAt(over.x, over.y) : null;
    this.tradeBoxLayer.setHot(head?.key ?? null);
    if (head?.close) {
      this.container.style.cursor = "pointer";
      return;
    }
    if (this.hoverDraw(event)) return;
    const part = this.partUnder(event);
    this.boxLayer.setActive(part === "body" ? null : part);
    const at = this.paneXY(event);
    const close = at && this.callbacks.onOrderClose ? this.lineLayer.closeAt(at.x, at.y) : null;
    const line = part || close ? null : this.lineUnder(event);
    this.lineLayer.setHot(close ?? line?.key ?? null, close);
    const hit = !part && !close && !line && at ? this.drawingAt(at.x, at.y, event.pointerType === "touch") : null;
    this.setHovered(hit?.id ?? null);
    this.container.style.cursor = close
      ? "pointer"
      : part === "body"
        ? "move"
        : part || line
          ? "ns-resize"
          : hit
            ? hit.part === "body"
              ? "pointer"
              : hit.part === "left" || hit.part === "right"
                ? "ew-resize"
                : hit.part === "top" || hit.part === "bottom"
                  ? "ns-resize"
                  : "move"
            : "";
  };

  private readonly onLeave = () => {
    this.tradeBoxLayer.setHot(null);
    this.ghost.set(null);
    this.indicators.paint.setPointer(null);
    this.callbacks.onPointer?.(null, null);
    if (this.drag || this.lineDrag || this.moving) return;
    this.setHovered(null);
    if (this.ringAt || this.gapPreview || (this.readout && !this.draft)) {
      this.ringAt = null;
      this.readout = null;
      this.gapPreview = null;
      this.refreshDrawings();
    }
    this.boxLayer.setActive(null);
    this.lineLayer.setHot(null, null);
    this.container.style.cursor = "";
  };

  /** An × let go: it counts only when let go on the × it was pressed on */
  private readonly onCloseUp = (event: PointerEvent) => {
    const pressed = this.closePress;
    this.closePress = null;
    const at = this.paneXY(event);
    if (pressed && at && this.lineLayer.closeAt(at.x, at.y) === pressed) this.callbacks.onOrderClose?.(pressed);
  };

  // ── Acting at a price: right-click, long press, or the + by the price scale ──

  private ask(clientX: number, clientY: number, price: number | null): void {
    if (price === null || !this.callbacks.onPriceMenu) return;
    const tick = this.info.tickSize;
    const rect = this.container.getBoundingClientRect();
    const time = this.chart.timeScale().coordinateToTime(clientX - rect.left);
    const closedAt = time === null ? undefined : this.closeOf(Number(time));
    this.callbacks.onPriceMenu({ price: Number((Math.round(price / tick) * tick).toFixed(6)), x: clientX, y: clientY, ...(closedAt ? { closedAt } : {}) });
  }

  /** When the candle labelled `time` closed: a whole minute, never later than now (or the replay's moment) */
  closeOf(time: number): number {
    const end = barOpenUtc(time, this.timeframe) + timeframeSeconds(this.timeframe);
    const now = this.replayAt ?? Date.now() / 1000;
    return Math.floor(Math.min(end, now) / 60) * 60;
  }

  private picking: ((closedAt: number) => void) | null = null;

  /** The next click on a candle picks the moment it closed (a replay's start); null stops asking */
  pickMoment(onPick: ((closedAt: number) => void) | null): void {
    if (this.gone) return;
    this.picking = onPick;
    this.container.style.cursor = onPick ? "crosshair" : "";
  }

  private readonly onContextMenu = (event: MouseEvent) => {
    if (!this.callbacks.onPriceMenu) return;
    // A right-click while drawing calls the drawing off
    if (this.draft || pointsFor(this.tool) > 0) {
      event.preventDefault();
      this.escapeDrawing();
      return;
    }
    // A long press already asked; some browsers follow it with a right-click of their own
    if (Date.now() - this.askedAt < 1500) return event.preventDefault();
    const rect = this.container.getBoundingClientRect();
    const y = event.clientY - rect.top;
    if (event.clientX - rect.left > this.chart.timeScale().width() || y > this.chart.paneSize().height) return;
    event.preventDefault();
    this.ask(event.clientX, event.clientY, this.candles.coordinateToPrice(y));
  };

  /**
   * A press held still on the chart asks for the price menu. A finger or pen asks once held LONG_PRESS_MS; a press that
   * arrives as a mouse asks when let go after that long, so a click, or a press that pans, never pops it. Safari on a
   * touch-screen MacBook sends a finger as a mouse (1 Dec 2026: pointerType "mouse", no touch points), so a finger
   * there is the second kind; the ring shows when it is ready to let go.
   */
  private startLongPress(event: PointerEvent): void {
    if (!this.callbacks.onPriceMenu) return;
    this.cancelLongPress();
    const { clientX, clientY, pointerId } = event;
    const mouse = event.pointerType === "mouse";
    const timer = setTimeout(() => {
      if (!this.longPress) return;
      if (mouse) {
        this.longPress.ready = true;
        return;
      }
      this.cancelLongPress();
      this.askHere(clientX, clientY);
    }, LONG_PRESS_MS);
    this.longPress = { timer, x: clientX, y: clientY, pointerId, mouse, ready: false };
    // A mouse's ring waits a moment, so an ordinary click shows nothing
    if (mouse) this.longPress.ringTimer = setTimeout(() => this.longPress && this.showRing(clientX, clientY, LONG_PRESS_MS - RING_WAIT_MS), RING_WAIT_MS);
    else this.showRing(clientX, clientY, LONG_PRESS_MS);
    window.addEventListener("pointermove", this.onLongPressMove);
    window.addEventListener("pointerup", this.onLongPressEnd);
    window.addEventListener("pointercancel", this.onLongPressEnd);
  }

  /** The price menu where a long press was held, just past it so the finger does not cover the choices */
  private askHere(clientX: number, clientY: number): void {
    this.askedAt = Date.now();
    navigator.vibrate?.(10);
    const y = clientY - this.container.getBoundingClientRect().top;
    this.ask(clientX + 12, clientY + 12, this.candles.coordinateToPrice(y));
  }

  private readonly onLongPressMove = (event: PointerEvent) => {
    const press = this.longPress;
    if (!press || event.pointerId !== press.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP) this.cancelLongPress();
  };

  private readonly onLongPressEnd = (event: PointerEvent) => {
    const press = this.longPress;
    if (!press || event.pointerId !== press.pointerId) return;
    this.cancelLongPress();
    if (event.type === "pointerup" && press.mouse && press.ready) this.askHere(press.x, press.y);
  };

  private readonly cancelLongPress = () => {
    if (this.longPress) {
      clearTimeout(this.longPress.timer);
      if (this.longPress.ringTimer) clearTimeout(this.longPress.ringTimer);
    }
    this.longPress = null;
    if (this.ring) this.ring.style.display = "none";
    window.removeEventListener("pointermove", this.onLongPressMove);
    window.removeEventListener("pointerup", this.onLongPressEnd);
    window.removeEventListener("pointercancel", this.onLongPressEnd);
  };

  /** A ring round the finger that fills over the long press */
  private showRing(clientX: number, clientY: number, fillMs: number): void {
    if (!this.ring) {
      const ring = document.createElement("div");
      ring.setAttribute("aria-hidden", "true");
      Object.assign(ring.style, {
        position: "absolute",
        zIndex: "6",
        pointerEvents: "none",
        width: "44px",
        height: "44px",
        borderRadius: "50%",
        boxSizing: "border-box",
      });
      this.container.appendChild(ring);
      this.ring = ring;
    }
    const ring = this.ring;
    const rect = this.container.getBoundingClientRect();
    Object.assign(ring.style, {
      display: "block",
      left: `${clientX - rect.left - 22}px`,
      top: `${clientY - rect.top - 22}px`,
      border: `2px solid ${this.theme.text}`,
      opacity: "0",
      transform: "scale(0.4)",
      transition: "none",
    });
    // Next frame, so the change animates from the start
    requestAnimationFrame(() => {
      if (!this.longPress) return;
      Object.assign(ring.style, { transition: `transform ${fillMs}ms ease-out, opacity 150ms`, opacity: "0.7", transform: "scale(1)" });
    });
  }

  private makePlus(): HTMLButtonElement {
    const plus = document.createElement("button");
    plus.type = "button";
    plus.textContent = "+";
    plus.title = "Place an order at this price";
    plus.setAttribute("aria-label", "Place an order at this price");
    Object.assign(plus.style, {
      position: "absolute",
      zIndex: "5",
      display: "none",
      width: "18px",
      height: "18px",
      lineHeight: "16px",
      padding: "0",
      borderRadius: "4px",
      border: "0",
      font: "600 14px ui-monospace, monospace",
      cursor: "pointer",
    });
    plus.addEventListener("click", () => {
      const rect = plus.getBoundingClientRect();
      this.ask(rect.left, rect.bottom + 4, this.plusPrice);
    });
    plus.addEventListener("pointerleave", () => this.placePlus(null));
    // The + is placed against the chart's own box, which is positioned already wherever the page has laid it out
    if (getComputedStyle(this.container).position === "static") this.container.style.position = "relative";
    this.container.appendChild(plus);
    return plus;
  }

  /** Keeps the + at the crosshair's price, just inside the price scale; away when the pointer leaves the chart */
  private placePlus(y: number | null): void {
    const plus = this.plus;
    if (!plus) return;
    if (y === null || this.drag || this.lineDrag) {
      // Still shown while the pointer is on it: moving onto it takes the crosshair off the chart
      if (y === null && plus.matches(":hover")) return;
      plus.style.display = "none";
      return;
    }
    const price = this.candles.coordinateToPrice(y);
    if (price === null) return;
    this.plusPrice = price;
    Object.assign(plus.style, { display: "block", left: `${this.chart.timeScale().width() - 22}px`, top: `${Math.round(y) - 9}px` });
  }

  /** A finger dragging the box or a drawing, or drawing one, must not scroll the page */
  private readonly onTouchMove = (event: TouchEvent) => {
    if (this.drag || this.lineDrag || this.moving || this.draft || pointsFor(this.tool) > 0) event.preventDefault();
  };

  // ── Drawings ──

  /** How the page hears about drawings: changes to save, the selection, a tool done, words to write */
  /** The page's drawing handlers; null on a chart not being worked on, whose drawings are shown but never grabbed */
  setDrawingHandlers(handlers: DrawingHandlers | null): void {
    this.drawHandlers = handlers;
    if (!handlers) {
      this.cancelDraft();
      if (this.selected) this.select(null);
      this.setHovered(null);
    }
  }

  /** The market's drawings as saved; this chart shows those for its timeframe, placed for it */
  setDrawings(list: Drawing[]): void {
    this.saved = list;
    if (this.selected && !list.some((d) => d.id === this.selected)) this.select(null);
    this.placeDrawings();
  }

  /** The tool the rail has picked; the magnet; whether a tool stays picked after a drawing; every drawing hidden */
  setDrawingTool(tool: Tool, prefs: { magnet: Magnet; keepTool: boolean; allHidden: boolean }): void {
    if (tool !== this.tool) {
      this.cancelDraft();
      this.gapPreview = null;
      if (this.readout && !this.moving) this.readout = null;
    }
    this.tool = tool;
    this.magnet = prefs.magnet;
    this.keepTool = prefs.keepTool;
    const hide = prefs.allHidden !== this.allHidden;
    this.allHidden = prefs.allHidden;
    const drawing = pointsFor(tool) > 0;
    // A picked tool takes the press; the wheel still zooms
    this.chart.applyOptions({ handleScroll: !drawing });
    if (drawing) this.select(null);
    this.container.style.cursor = drawing ? "crosshair" : "";
    if (hide) this.placeDrawings();
  }

  /** Selects a drawing (from the list), or nothing */
  selectDrawing(id: string | null): void {
    this.select(id);
  }

  /** Esc: calls off a drawing being made, else lets go of the selection; true when it did something */
  escapeDrawing(): boolean {
    if (this.draft) {
      this.cancelDraft();
      return true;
    }
    if (this.selected) {
      this.select(null);
      return true;
    }
    return false;
  }

  /** Where a text's words sit, in the chart's own pixels, for writing them in place */
  textBoxOf(id: string): { left: number; top: number; width: number; height: number } | null {
    const d = this.onChart.find((x) => x.id === id);
    const map = this.screenMap();
    if (!d || d.kind !== "text" || !map) return null;
    const x = map.x(d.at.time);
    const y = map.y(d.at.price);
    if (x === null || y === null) return null;
    const box = textBox(d, x, y, map.measure);
    return { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
  }

  /** The bar length of the timeframe shown, in seconds */
  barSeconds(): number {
    return timeframeSeconds(this.timeframe);
  }

  // ── Following another chart ──

  /**
   * The crosshair at another chart's pointer: on this chart's own bar in effect at that moment (so a 5m chart steps a
   * 1m one minute by minute, and a quiet minute keeps the bar before), at `price` when it is this market's, else at
   * this bar's close. Nulls take it away.
   */
  followPointer(moment: number | null, price: number | null): void {
    if (this.gone) return;
    this.ghost.set(null);
    if (moment === null || !this.bars.length) return this.chart.clearCrosshairPosition();
    // Past the last candle, in the room on the right: drawn by hand on the bar the moment falls in, a bar length apart
    const last = this.bars.length - 1;
    const size = timeframeSeconds(this.timeframe);
    const lastOpen = barOpenUtc(this.bars[last].time, this.timeframe);
    if (moment >= lastOpen + size) {
      this.chart.clearCrosshairPosition();
      const ahead = Math.floor((moment - lastOpen) / size);
      return this.ghost.set({
        logical: last + ahead,
        price,
        timeText: formatBarTime(this.bars[last].time + ahead * size, this.timeframe),
        priceText: price === null ? null : formatPrice(price, this.info),
      });
    }
    const i = barAtMoment(this.bars, moment, this.timeframe, Infinity);
    if (i < 0) return this.chart.clearCrosshairPosition();
    const bar = this.bars[i];
    this.chart.setCrosshairPosition(price ?? bar.close, bar.time as Time, this.candles);
  }

  /**
   * Another chart's view: the same stretch of time on the same timeframe; on another, this chart's own zoom with the
   * same moment at its right edge, so both show the same last bar.
   */
  followView(view: ChartView): void {
    if (this.gone) return;
    const scale = this.chart.timeScale();
    const now = scale.getVisibleLogicalRange();
    if (!now || !this.bars.length) return;
    // Moved by another chart, not by the trader: never passed back
    this.handUntil = 0;
    this.focus = null;
    this.framed = !!view.framed;
    const last = this.bars.length - 1;
    let to = this.logicalOfMoment(view.right);
    // Past the last candle on another timeframe, the room there is the other chart's (its panels, in its bars): this
    // one keeps its own, so a 1m chart following a 5m one is not pushed off to the left by five times the room
    if (view.timeframe !== this.timeframe && to > last) to = Math.min(to, last + this.room());
    const from = view.timeframe === this.timeframe ? this.logicalOfMoment(view.left) : to - (now.to - now.from);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    this.setView({ from, to });
  }

  /** Each indicator for the legend, with its lines' values at the bar holding `time` (the latest when null) */
  indicatorLegend(time: number | null): { instanceId: string; name: string; summary: string; visible: boolean; own: boolean; values: { title: string; color: string; text: string }[] }[] {
    const at = time === null ? this.bars.length - 1 : this.barIndexAt(time);
    return this.indicators.entries.map((e) => ({
      instanceId: e.instanceId,
      name: e.name,
      summary: e.summary,
      visible: e.visible,
      own: e.own,
      values: e.lines.map((l) => {
        const v = at >= 0 ? l.values[at] : null;
        const text = v === null || v === undefined ? "–" : l.precision === null ? formatPrice(v, this.info) : v.toLocaleString("en-US", { minimumFractionDigits: l.precision, maximumFractionDigits: l.precision });
        return { title: l.title, color: l.color, text };
      }),
    }));
  }

  /** The index of the bar holding a moment, or -1 */
  private barIndexAt(time: number): number {
    let lo = 0;
    let hi = this.bars.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.bars[mid].time <= time) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  /** The chart's indicators, as saved for it */
  setIndicators(instances: IndicatorInstance[]): void {
    this.indicators.set(instances);
  }

  private alertLines: IPriceLine[] = [];
  private alertKey = "";

  /** The alerts on this market, each a faint dotted line with its tag on the price scale (a trend line's where it is now) */
  setAlertLines(levels: { price: number; title: string }[]): void {
    const key = JSON.stringify(levels);
    if (key === this.alertKey || this.gone) return;
    this.alertKey = key;
    for (const line of this.alertLines) this.candles.removePriceLine(line);
    this.alertLines = levels.map((l) =>
      this.candles.createPriceLine({ price: l.price, color: "#f59e0b", lineWidth: 1, lineStyle: LineStyle.SparseDotted, axisLabelVisible: true, title: l.title }),
    );
  }

  /** Which folding indicator tables are folded */
  setFoldedTables(folded: ReadonlySet<string>): void {
    this.indicators.setFolded(folded);
  }

  /** The legend's size over the chart's top left, which indicator tables there sit under */
  setLegendBox(width: number, height: number): void {
    this.indicators.paint.setLegend({ width, height });
  }

  /** The higher-timeframe panels: the timeframes to show (those longer than the chart's), or null for none */
  setHtf(chosen: Timeframe[] | null, candles = PANEL_CANDLES): void {
    const same =
      (chosen ?? []).join() === (this.htfChosen ?? []).join() && (chosen === null) === (this.htfChosen === null) && candles === this.htfLayer.candles;
    this.htfChosen = chosen;
    // How many candles each panel shows, and the room they take past the last candle
    this.htf.candles = candles;
    this.htfLayer.candles = candles;
    if (same) return;
    this.htf.show(this.bars.length || this.replay ? this.info.symbol : null, this.timeframe, chosen, this.replay ? { history: this.replayHistory } : null);
    this.settleRoom(this.roomSpacing);
    this.applyRoom();
    this.queueHtf();
  }

  /** The view asked for and not drawn yet: the chart takes it at its next frame and until then still answers with the old one */
  private asked: { from: number; to: number } | null = null;

  private setView(range: { from: number; to: number }): void {
    this.asked = range;
    this.chart.timeScale().setVisibleLogicalRange(range);
    requestAnimationFrame(() => {
      if (this.asked === range) this.asked = null;
    });
  }

  /** The bars in view, or about to be */
  private viewNow(): { from: number; to: number } | null {
    return this.asked ?? this.chart.timeScale().getVisibleLogicalRange();
  }

  private spacingNow(): number {
    const width = this.chart.paneSize().width;
    return this.asked && width > 0 ? width / (this.asked.to - this.asked.from + 1) : this.chart.timeScale().options().barSpacing;
  }

  /**
   * Room for a trade beside the last candle, kept whether one is there or not, so a box lands in space already empty and
   * the chart never moves for it. Settled as the chart is framed and never as it is zoomed or traded on.
   */
  private laneKept = false;
  /** The zoom the room past the last candle was settled at: it is so many pixels, and the chart keeps it in bars */
  private roomSpacing = 6;

  /** The pixels past the last candle: the trade lane where this chart keeps it, then the panels, clear of the indicators */
  private roomPx(lane: boolean, spacing: number): number {
    const width = this.chart.paneSize().width;
    const panels = panelsLayout(width, this.htf.count(), this.htfLayer.candles).px;
    const before = Math.max(lane ? laneWidth(width) + 2 * LANE_GAP : 0, panels ? Math.max(PANELS_LEAD, clearOf(this.htfLayer.after, spacing)) : 0);
    return Math.max(before + panels, ROOM_PAST_LAST * Math.min(spacing, FRAMED_PX) + clearOf(this.indicatorRoom, spacing));
  }

  /** The room settled at this zoom, with a trade's kept where the candles still have their share of the chart */
  private settleRoom(spacing: number): void {
    const width = this.chart.paneSize().width;
    this.roomSpacing = spacing > 0 ? spacing : this.roomSpacing;
    // A narrow chart keeps its candles instead: there a trade has the panels' place while it is on
    this.laneKept = !(width > 0) || this.roomPx(true, this.roomSpacing) <= width * (1 - (this.htf.count() ? CANDLES_SHARE : CANDLES_ALONE_SHARE));
    this.placePanels();
  }

  /** The bars kept past the last candle */
  private room(): number {
    const width = this.chart.paneSize().width;
    const px = this.roomPx(this.laneKept, this.roomSpacing);
    return Math.ceil((width > 0 ? Math.min(px, width * (1 - leastShare(width))) : px) / this.roomSpacing);
  }

  /** The trader's own zoom on this timeframe, else the width that frames the latest candles on this chart; settles the room */
  private settleZoom(): number {
    const width = this.chart.paneSize().width;
    const own = this.callbacks.zoomOf?.(this.timeframe).px;
    let spacing = own ?? FRAMED_PX;
    this.settleRoom(spacing);
    // The indicators' room is in bars, so it follows the width it helps settle
    for (let i = 0; own === undefined && width > 0 && i < 3; i++) {
      spacing = framedSpacing(Math.max(width * leastShare(width), width - this.roomPx(this.laneKept, spacing)), this.bars.length);
      this.settleRoom(spacing);
    }
    // An indicator with panels of its own, drawn in bars: smaller candles bring more of them in, while they still read
    const over = width > 0 ? this.roomPx(this.laneKept, spacing) / (width * (1 - leastShare(width))) : 0;
    if (own === undefined && over > 1 && spacing > LEAST_FRAMED_PX) {
      spacing = Math.max(LEAST_FRAMED_PX, spacing / over);
      this.settleRoom(spacing);
    }
    return spacing;
  }

  /**
   * The room past the last candle set again. The latest candles as they were framed are framed afresh where it changed
   * by much (panels put on, an indicator's first reading); otherwise a view showing the latest candle moves on by the
   * change, so the panels stay in view. One back in history stays where it is.
   */
  private applyRoom(): void {
    if (this.gone) return;
    if (this.framed && this.bars.length) {
      const before = this.roomSpacing;
      const spacing = this.settleZoom();
      if (Math.abs(spacing / before - 1) > 0.1 || Math.abs(this.room() - this.roomApplied) > ROOM_JUMP) {
        this.frameLatest(this.bars.length);
        // The charts following this one take its view again
        return this.callbacks.onResize?.();
      }
    }
    const room = this.room();
    const delta = room - this.roomApplied;
    if (!delta) return;
    const scale = this.chart.timeScale();
    const range = this.viewNow();
    this.roomApplied = room;
    scale.applyOptions({ rightOffset: room });
    if (!range || !this.bars.length) return;
    const latest = range.to >= this.bars.length - 1;
    this.setView(latest ? { from: range.from + delta, to: range.to + delta } : range);
  }

  /** The latest candles in view at this timeframe's zoom, with the room past them */
  private frameLatest(count: number): void {
    const spacing = this.settleZoom();
    const width = this.chart.paneSize().width;
    const room = this.room();
    this.roomApplied = room;
    this.chart.timeScale().applyOptions({ rightOffset: room });
    const to = count - 1 + room;
    this.framedWidth = width;
    this.framed = true;
    // The chart counts both end bars of a range, so one fewer keeps the zoom exact
    const span = width > 0 ? width / spacing - 1 : Math.min(count, MOST_FRAMED) + room;
    // A market with few candles yet starts at the left edge, the empty space after them
    const from = Math.max(-1, to - span);
    this.setView({ from, to: from + span });
  }

  /** The latest candles show as framed: not moved or zoomed by hand since, here or on the chart this one follows */
  private framed = false;
  /** The chart's width as the latest candles were last framed */
  private framedWidth = 0;

  /**
   * Another layout, the panel docked, a chart filling the space: the latest candles framed again at the new width, as
   * the room past them is kept in bars and suited the old one. A view back in history stays.
   */
  private resized(): void {
    const width = this.chart.paneSize().width;
    if (!this.bars.length || !(width > 0) || Math.abs(width - this.framedWidth) < Math.max(24, this.framedWidth * 0.05)) return;
    const range = this.viewNow();
    this.framedWidth = width;
    if (!range || range.to < this.bars.length - 1) return;
    this.frameLatest(this.bars.length);
    // The charts following this one take its new view
    this.callbacks.onResize?.();
  }

  // ── The trader's zoom, kept for the timeframe (lib/chartZoom.ts) ──

  /** The candles' width and the height of the price range as a hand came to the chart, and the wait for it to be done */
  private handSpacing: number | null = null;
  private handSpan = 0;
  private handTimer: ReturnType<typeof setTimeout> | null = null;
  /** How much of the height the candles fill, where the trader set it on this timeframe */
  private fill: number | undefined;

  private handOn(): void {
    if (this.handSpacing === null) {
      this.handSpacing = this.chart.timeScale().options().barSpacing;
      this.handSpan = this.priceSpan();
    }
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = null;
  }

  /** The height of the prices shown */
  private priceSpan(): number {
    const shown = this.chart.priceScale("right").getVisibleRange();
    return shown ? shown.to - shown.from : 0;
  }

  private handDone(): void {
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = setTimeout(() => this.keepZoom(), ZOOM_REST_MS);
  }

  /** A zoom or a price stretch made by hand is this timeframe's from now on; a pan changes neither */
  private keepZoom(): void {
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = null;
    const before = this.handSpacing;
    this.handSpacing = null;
    if (this.gone || !this.bars.length || before === null) return;
    const now = this.chart.timeScale().options().barSpacing;
    const change: { px?: number; fill?: number } = {};
    if (Math.abs(now / before - 1) > 0.02) change.px = now;
    // Only a range whose height the hand changed: panned with the scale set by hand, other candles come into view
    const span = this.priceSpan();
    if (!this.chart.priceScale("right").options().autoScale && !this.tradeFramed && span > 0 && Math.abs(span / (this.handSpan || span) - 1) > 0.02) {
      const view = this.viewRange();
      if (view && view.max > view.min) change.fill = (view.max - view.min) / span;
    }
    if (change.px !== undefined || change.fill !== undefined) this.callbacks.onZoom?.(this.timeframe, change);
  }

  /** The price fit for the timeframe shown: the trader's stretch where they set one */
  private fitPrices(): void {
    this.fill = this.callbacks.zoomOf?.(this.timeframe).fill;
    this.tradeFramed = false;
    this.chart.priceScale("right").applyOptions({ autoScale: true });
  }

  /** A double click on the time scale frames the latest candles afresh, and on the price scale fits the prices again */
  private resetZoom(part: "px" | "fill"): void {
    if (!this.bars.length) return;
    this.handSpacing = null;
    this.callbacks.onZoom?.(this.timeframe, { [part]: null });
    if (part === "fill") return this.fitPrices();
    this.frameLatest(this.bars.length);
    const view = this.view();
    if (view) requestAnimationFrame(() => !this.gone && this.callbacks.onView?.(this.view() ?? view));
  }

  /** The panels drawn again from their bars, once a frame at most */
  private queueHtf(): void {
    if (this.htfFrame || this.gone) return;
    this.htfFrame = requestAnimationFrame(() => {
      this.htfFrame = 0;
      if (!this.gone)
        this.htfLayer.set(this.htf.panels(this.replayAt ?? Date.now() / 1000, this.replay && this.replayAt !== null ? { at: this.replayAt, minutes: this.replay.minutes } : null));
    });
  }

  /** The lowest and highest price of the candles in view */
  private viewRange(): { min: number; max: number } | null {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || !this.bars.length) return null;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(this.bars.length - 1, Math.ceil(range.to));
    let min = Infinity;
    let max = -Infinity;
    for (let i = from; i <= to; i++) {
      if (this.bars[i].low < min) min = this.bars[i].low;
      if (this.bars[i].high > max) max = this.bars[i].high;
    }
    return min <= max ? { min, max } : null;
  }

  /**
   * The chart as a picture for the journal (4 Dec 2026): everything drawn on it, with a strip above saying what it is
   * ("MNQ 5m · Long 2 in at 33,305.75 · Thu 4 Dec 10:14"). WebP, as a 2x screen's chart is a few megabytes as PNG.
   */
  picture(caption: string): string | null {
    let shot: HTMLCanvasElement;
    try {
      shot = this.chart.takeScreenshot(true, false);
    } catch {
      return null;
    }
    if (!shot.width || !shot.height) return null;
    const scale = shot.width / Math.max(1, this.chart.timeScale().width() + this.scaleWidth());
    const strip = Math.round(26 * scale);
    const canvas = document.createElement("canvas");
    canvas.width = shot.width;
    canvas.height = shot.height + strip;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = this.theme.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(shot, 0, strip);
    ctx.fillStyle = this.theme.border;
    ctx.fillRect(0, strip - Math.max(1, Math.round(scale)), canvas.width, Math.max(1, Math.round(scale)));
    ctx.fillStyle = this.theme.text;
    ctx.font = `600 ${Math.round(12 * scale)}px ${this.theme.font}`;
    ctx.textBaseline = "middle";
    ctx.fillText(caption, Math.round(10 * scale), strip / 2);
    return canvas.toDataURL("image/webp", 0.9);
  }

  /** The price scale's width, so charts one above another can share the widest and line their times up */
  scaleWidth(): number {
    if (this.gone) return 0;
    return this.chart.priceScale("right").width();
  }

  /** The price scale's least width; 0 lets it fit its own prices */
  setScaleMinWidth(px: number): void {
    if (this.gone) return;
    if (px === this.scaleMin) return;
    this.scaleMin = px;
    this.chart.applyOptions({ rightPriceScale: { minimumWidth: px } });
  }

  /** The view as it stands, for a chart starting to follow this one */
  view(): ChartView | null {
    if (this.gone) return null;
    const range = this.viewNow();
    if (!range || !this.bars.length) return null;
    return { left: this.momentOfLogical(range.from), right: this.momentOfLogical(range.to), timeframe: this.timeframe, framed: this.framed };
  }

  /** The moment at a logical position: within a bar by how far across it, before the first bar and past the last at a bar length each */
  private momentOfLogical(logical: number): number {
    if (logical >= -0.5) return momentAt(this.bars, logical, this.timeframe) ?? barOpenUtc(this.bars[0].time, this.timeframe);
    return barOpenUtc(this.bars[0].time, this.timeframe) + (logical + 0.5) * timeframeSeconds(this.timeframe);
  }

  /** The logical position of a moment, the inverse of `momentOfLogical`; a moment in a gap (overnight) sits at its bar's end */
  private logicalOfMoment(moment: number): number {
    const size = timeframeSeconds(this.timeframe);
    const last = this.bars.length - 1;
    const i = Math.max(0, barAtMoment(this.bars, moment, this.timeframe, Infinity));
    const into = (moment - barOpenUtc(this.bars[i].time, this.timeframe)) / size;
    return i - 0.5 + (i === last || into < 0 ? into : Math.min(1, into));
  }

  private readonly onHand = () => {
    this.focus = null;
    this.handOn();
    this.pressing = true;
    window.addEventListener("pointerup", this.onHandUp);
    window.addEventListener("pointercancel", this.onHandUp);
  };

  private readonly onHandUp = () => {
    window.removeEventListener("pointerup", this.onHandUp);
    window.removeEventListener("pointercancel", this.onHandUp);
    this.pressing = false;
    this.handUntil = performance.now() + HAND_GLIDE_MS;
    this.handDone();
  };

  private readonly onWheelHand = () => {
    this.focus = null;
    this.handOn();
    this.handDone();
    this.handUntil = performance.now() + HAND_GLIDE_MS;
  };

  private select(id: string | null): void {
    if (id === this.selected) return;
    this.selected = id;
    this.drawHandlers?.onSelect(id);
    this.refreshDrawings();
  }

  private setHovered(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.refreshDrawings();
  }

  /** The drawings this chart shows, placed for its timeframe: worked out again when the bars or the list change */
  private placeDrawings(): void {
    const seconds = this.barSeconds();
    const tick = this.info.tickSize;
    this.onChart = this.allHidden
      ? []
      : this.saved.filter((d) => !d.hidden && shownOn(d, seconds)).map((d) => drawingOnChart(d, this.bars, this.timeframe, seconds, tick));
    this.refreshDrawings();
  }

  /** What the layer paints: the drawings, a drag or draft in place of its saved self, the readout and the ring */
  private refreshDrawings(): void {
    let drawings = this.onChart;
    const moving = this.moving;
    if (moving) drawings = drawings.map((d) => (d.id === moving.original.id ? moving.now : d));
    if (this.draft) drawings = [...drawings, this.draft.drawing];
    this.drawLayer.set({
      drawings,
      selected: this.selected,
      hovered: this.hovered,
      readout: this.readout,
      ring: this.ringAt,
      preview: this.tool === "fvg" && !this.draft ? this.gapPreview : null,
    });
  }

  private giveDrawContext(): void {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const chart = this;
    this.drawLayer.setContext(
      {
        map: () => chart.screenMap(),
        get info() {
          return chart.info;
        },
        get bars() {
          return chart.bars;
        },
        get barSeconds() {
          return chart.barSeconds();
        },
        format: (price) => formatPrice(price, chart.info),
      },
      {
        text: this.theme.text,
        background: this.theme.background,
        muted: this.theme.muted,
        gain: this.theme.gain,
        loss: this.theme.loss,
        mono: this.theme.font,
        sans: this.theme.sans,
      },
    );
  }

  /** Moments and prices to the pane's pixels, reaching past the newest candle */
  private screenMap(): ScreenMap | null {
    if (!this.bars.length) return null;
    const ts = this.chart.timeScale();
    const seconds = this.barSeconds();
    return {
      x: (time) => {
        const logical = timeToLogical(this.bars, seconds, time);
        return logical === null ? null : ts.logicalToCoordinate(logical as Logical);
      },
      y: (price) => this.candles.priceToCoordinate(price),
      width: ts.width(),
      height: this.chart.paneSize().height,
      measure: (text, px, bold, mono) => {
        this.measureCtx ??= document.createElement("canvas").getContext("2d");
        const ctx = this.measureCtx;
        if (!ctx) return text.length * px * 0.6;
        ctx.font = `${bold ? 600 : 400} ${px}px ${mono ? this.theme.font : this.theme.sans}`;
        return ctx.measureText(text).width;
      },
      filledAt: (box) => this.gapFilled(box),
      reachedAt: (line) => this.drawReached(line),
    };
  }

  /** When a gap's box was filled, kept until the bars change (a new or forming candle can fill it) */
  private gapFilled(box: Rectangle): number | null {
    const last = this.bars[this.bars.length - 1];
    const key = `${box.fvg}|${box.a.time}|${box.a.price}|${box.b.time}|${box.b.price}|${this.bars.length}|${last?.time}|${last?.high}|${last?.low}`;
    const kept = this.fillMemo.get(key);
    if (kept !== undefined) return kept;
    if (this.fillMemo.size > 500) this.fillMemo.clear();
    const at = gapFilledAt(this.bars, box);
    this.fillMemo.set(key, at);
    return at;
  }

  /** When a draw on liquidity was reached, kept until the bars change */
  private drawReached(line: HorizontalLine): number | null {
    const last = this.bars[this.bars.length - 1];
    const key = `dol|${line.price}|${line.from?.time}|${this.bars.length}|${last?.time}|${last?.high}|${last?.low}`;
    const kept = this.fillMemo.get(key);
    if (kept !== undefined) return kept;
    if (this.fillMemo.size > 500) this.fillMemo.clear();
    const at = drawReachedAt(this.bars, line);
    this.fillMemo.set(key, at);
    return at;
  }

  private shapes(): Shape[] {
    const map = this.screenMap();
    if (!map) return [];
    const out: Shape[] = [];
    for (const d of this.onChart) {
      const shape = shapeOf(d, map);
      if (shape) out.push(shape);
    }
    return out;
  }

  private drawingAt(x: number, y: number, touch: boolean): { id: string; part: Part } | null {
    if (!this.onChart.length || !this.drawHandlers) return null;
    return hitTest(this.shapes(), x, y, touch ? REACH.touch : REACH.mouse, this.selected);
  }

  /**
   * The point under the pointer: on the candle under it (past the last, a bar length at a time), at its price on the
   * tick, or on the candle price the magnet catches (⌘ or Ctrl flips the magnet while held). Also where to ring.
   */
  private pointAt(
    x: number,
    y: number,
    event: { metaKey: boolean; ctrlKey: boolean; pointerType?: string },
    /** A drawing being reshaped, whose own levels it must not catch */
    exclude?: string,
  ): { point: Point; ring: { x: number; y: number } | null } | null {
    if (!this.bars.length) return null;
    const ts = this.chart.timeScale();
    const logical = ts.coordinateToLogical(x);
    const raw = this.candles.coordinateToPrice(y);
    if (logical === null || raw === null) return null;
    const seconds = this.barSeconds();
    const index = Math.round(logical);
    const time = logicalToTime(this.bars, seconds, index);
    if (time === null) return null;
    const tick = this.info.tickSize;
    const price = Number((Math.round(raw / tick) * tick).toFixed(6));
    let mode = this.magnet;
    if (event.metaKey || event.ctrlKey) mode = mode === "off" ? "near" : "off";
    const touch = event.pointerType === "touch";
    // The trader's own levels catch a point as a candle's price does, the nearer of the two winning
    const level = mode === "off" ? null : levelSnap(this.levelsOnScreen(exclude), y, touch ? LEVEL_REACH.touch : LEVEL_REACH.mouse);
    const onLevel = () => ({ point: { time, price: Number(level!.price.toFixed(6)), span: seconds }, ring: { x, y: level!.y } });
    if (mode !== "off" && index >= 0 && index < this.bars.length) {
      const xOf = (i: number) => ts.logicalToCoordinate(i as Logical);
      const here = xOf(index);
      const next = xOf(index + 1);
      const spacing = here !== null && next !== null ? Math.max(1, next - here) : 6;
      const caught = candleSnap({
        bars: this.bars,
        x,
        y,
        index,
        spacing,
        xOf,
        yOf: (p) => this.candles.priceToCoordinate(p),
        reach: mode === "near" ? (touch ? CANDLE_REACH.touch : CANDLE_REACH.mouse) : null,
      });
      if (caught) {
        const cx = xOf(caught.index);
        const cy = this.candles.priceToCoordinate(caught.price);
        if (level && cx !== null && cy !== null && Math.abs(level.y - y) < Math.hypot(cx - x, cy - y)) return onLevel();
        return {
          point: { time: this.bars[caught.index].time, price: caught.price, span: seconds, on: caught.part },
          ring: cx !== null && cy !== null ? { x: cx, y: cy } : null,
        };
      }
    }
    if (level) return onLevel();
    return { point: { time, price, span: seconds }, ring: null };
  }

  /** Where the trader's levels sit on screen: each level, each box's top, bottom and middle, each Fibonacci level */
  private levelsOnScreen(exclude?: string): { y: number; price: number }[] {
    const out: { y: number; price: number }[] = [];
    const add = (price: number) => {
      const y = this.candles.priceToCoordinate(price);
      if (y !== null) out.push({ y, price });
    };
    for (const d of this.onChart) {
      if (d.id === exclude) continue;
      if (d.kind === "hline") add(d.price);
      else if (d.kind === "rect") {
        add(d.a.price);
        add(d.b.price);
        if (d.mid) add((d.a.price + d.b.price) / 2);
      } else if (d.kind === "fib") for (const l of d.levels) if (l.on) add(fibPrice(d, l.value));
    }
    return out;
  }

  /** A two-point drawing's moving end: level or vertical with Shift, level near its start's level */
  private endAt(
    start: Point,
    x: number,
    y: number,
    event: PointerEvent,
  ): { point: Point; ring: { x: number; y: number } | null; snap: "level" | "vertical" | null } | null {
    const got = this.pointAt(x, y, event, this.moving?.original.id);
    const map = this.screenMap();
    if (!got || !map) return got && { ...got, snap: null };
    const sx = map.x(start.time);
    const sy = map.y(start.price);
    if (sx === null || sy === null) return { ...got, snap: null };
    const touch = event.pointerType === "touch";
    const snap = snapEnd({
      start: { x: sx, y: sy },
      pointer: { x, y },
      straight: event.shiftKey,
      reach: touch ? LEVEL_REACH.touch : LEVEL_REACH.mouse,
      magnetY: got.ring?.y ?? null,
    });
    if (snap === "level") return { point: { time: got.point.time, price: start.price, span: got.point.span }, ring: null, snap };
    if (snap === "vertical") return { point: { time: start.time, price: got.point.price, span: got.point.span }, ring: null, snap };
    return { ...got, snap: null };
  }

  /** A new drawing from the tool, its points both at `p` until the second is placed */
  private newDrawing(tool: Tool, p: Point): Drawing | null {
    const kind = kindOf(tool);
    if (!kind || !this.drawHandlers) return null;
    const base = { id: newId(), style: this.drawHandlers.styleFor(kind), created: Date.now() };
    switch (tool) {
      case "trend":
      case "ray":
      case "extended":
        return { ...base, kind: "trend", a: p, b: p, extend: tool === "ray" ? "right" : tool === "extended" ? "both" : "none" };
      case "arrow":
        return { ...base, kind: "arrow", a: p, b: p };
      case "hline":
        return { ...base, kind: "hline", price: p.price };
      case "hray":
        return { ...base, kind: "hline", price: p.price, from: p };
      case "dol":
        return { ...base, style: { ...base.style, dash: "dashed" }, kind: "hline", price: p.price, from: p, draw: true };
      case "vline":
        return { ...base, kind: "vline", time: p.time };
      case "rect": {
        const look = boxLook();
        return { ...base, kind: "rect", a: p, b: p, fill: look.fill, border: look.border, extend: look.extend, mid: look.mid };
      }
      case "fvg": {
        const look = gapLook();
        return {
          ...base,
          style: { color: look.bull, width: 1, dash: "solid" },
          kind: "rect",
          a: p,
          b: p,
          fill: look.fill,
          border: look.border,
          extend: look.extend,
          mid: look.mid,
          fvg: "bull",
          ...(look.named && { label: "FVG", labelAlign: { h: "right", v: "middle" } as const }),
        };
      }
      case "half":
        return { ...base, kind: "half", a: p, b: p };
      case "fib":
        return { ...base, kind: "fib", a: p, b: p, levels: FIB_LEVELS.map((l) => ({ ...l })), extend: false };
      case "range":
        return { ...base, kind: "range", a: p, b: p };
      case "text":
        return { ...base, kind: "text", at: p, text: "", ...textLook() };
      case "callout":
        return { ...base, kind: "text", at: p, to: p, text: "", ...textLook() };
      default:
        return null;
    }
  }

  /** A press with a tool picked: one-point drawings are made at once; two-point ones start, or finish one following the pointer */
  private pressDraw(event: PointerEvent, at: { x: number; y: number }): void {
    event.preventDefault();
    event.stopPropagation();
    this.cancelLongPress();
    if (this.draft?.follow) {
      const end = this.endAt(this.firstPoint(this.draft.drawing), at.x, at.y, event);
      if (end) this.draft.drawing = this.withEnd(this.draft.drawing, end.point);
      return this.finishDraft();
    }
    const got = this.pointAt(at.x, at.y, event);
    if (!got) return;
    const drawing = this.newDrawing(this.tool, got.point);
    if (!drawing) return;
    if (pointsFor(this.tool) === 1) {
      this.commitNew(drawing);
      return;
    }
    this.draft = {
      drawing,
      tool: this.tool,
      follow: false,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      gap: this.tool === "fvg" ? this.gapUnder(at.x, at.y) : undefined,
    };
    this.gapPreview = null;
    this.ringAt = got.ring;
    this.refreshDrawings();
    window.addEventListener("pointermove", this.onDraftMove);
    window.addEventListener("pointerup", this.onDraftUp);
  }

  /** The point a two-point drawing started from (a callout starts at what it points to) */
  private firstPoint(d: Drawing): Point {
    if (d.kind === "text") return d.to ?? d.at;
    if (d.kind === "hline") return d.from ?? { time: 0, price: d.price };
    if (d.kind === "vline") return { time: d.time, price: 0 };
    return d.a;
  }

  private withEnd(d: Drawing, end: Point): Drawing {
    if (d.kind === "text") return { ...d, at: end };
    if (d.kind === "hline" || d.kind === "vline") return d;
    return { ...d, b: end };
  }

  private readonly onDraftMove = (event: PointerEvent) => {
    const draft = this.draft;
    if (!draft || event.pointerId !== draft.pointerId || draft.follow) return;
    const rect = this.container.getBoundingClientRect();
    this.followDraft(event, event.clientX - rect.left, event.clientY - rect.top);
  };

  private followDraft(event: PointerEvent, x: number, y: number): void {
    const draft = this.draft;
    if (!draft) return;
    const start = this.firstPoint(draft.drawing);
    const end = this.endAt(start, x, y, event);
    if (!end) return;
    draft.drawing = this.withEnd(draft.drawing, end.point);
    this.ringAt = end.ring;
    this.readout = this.readoutFor(draft.drawing, end.snap, x, y);
    this.refreshDrawings();
  }

  /** Let go: a drag finishes the drawing there; a click leaves it following the pointer to a second click */
  private readonly onDraftUp = (event: PointerEvent) => {
    const draft = this.draft;
    if (!draft || event.pointerId !== draft.pointerId) return;
    window.removeEventListener("pointermove", this.onDraftMove);
    window.removeEventListener("pointerup", this.onDraftUp);
    const moved = Math.hypot(event.clientX - draft.x, event.clientY - draft.y) > DRAG_THRESHOLD;
    if (moved) return this.finishDraft();
    // The FVG tool's click catches the gap there; with none, it draws one corner to corner like a box
    if (draft.gap && draft.drawing.kind === "rect") {
      draft.drawing = this.gapDrawing(draft.drawing, draft.gap);
      draft.caught = true;
      return this.finishDraft();
    }
    draft.follow = true;
  };

  /** The gap the FVG tool means at a place on the chart */
  private gapUnder(x: number, y: number): Gap | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.candles.coordinateToPrice(y);
    if (logical === null || price === null) return null;
    return findGap(this.bars, Math.round(logical), price);
  }

  /** A new gap box set on the gap caught: its candles, its prices, its direction's colour */
  private gapDrawing(drawing: Rectangle, gap: Gap): Rectangle {
    const look = gapLook();
    const { a, b } = gapBox(this.bars, gap, this.barSeconds());
    return { ...drawing, a, b, fvg: gap.dir, style: { ...drawing.style, color: gap.dir === "bull" ? look.bull : look.bear } };
  }

  /** A gap drawn by hand faces the way price left it: above it, a bullish gap (support); under it, bearish */
  private handGap(drawing: Drawing): Drawing {
    if (drawing.kind !== "rect" || !drawing.fvg) return drawing;
    const last = this.bars[this.bars.length - 1];
    const mid = (drawing.a.price + drawing.b.price) / 2;
    const dir = !last || last.close >= mid ? "bull" : "bear";
    const look = gapLook();
    return { ...drawing, fvg: dir, style: { ...drawing.style, color: dir === "bull" ? look.bull : look.bear } };
  }

  private finishDraft(): void {
    const draft = this.draft;
    if (!draft) return;
    this.draft = null;
    this.readout = null;
    this.ringAt = null;
    window.removeEventListener("pointermove", this.onDraftMove);
    window.removeEventListener("pointerup", this.onDraftUp);
    const d = draft.drawing;
    // A box with no size (a second click on the first) is not kept
    if (d.kind === "rect" && d.a.time === d.b.time && d.a.price === d.b.price) return this.refreshDrawings();
    this.commitNew(draft.tool === "fvg" && !draft.caught ? this.handGap(d) : d);
  }

  private cancelDraft(): void {
    if (!this.draft) return;
    this.draft = null;
    this.readout = null;
    this.ringAt = null;
    window.removeEventListener("pointermove", this.onDraftMove);
    window.removeEventListener("pointerup", this.onDraftUp);
    this.refreshDrawings();
  }

  private commitNew(drawing: Drawing): void {
    const handlers = this.drawHandlers;
    if (!handlers) return;
    this.saved = [...this.saved, drawing];
    handlers.onChange(this.saved);
    this.placeDrawings();
    if (!this.keepTool) handlers.onToolDone();
    this.select(drawing.id);
    if (drawing.kind === "text") handlers.onEditText(drawing.id);
  }

  /** What the pointer says while a line is drawn or moved: its move and length, or a level's price */
  private readoutFor(d: Drawing, snap: "level" | "vertical" | null, x: number, y: number): { x: number; y: number; lines: string[] } | null {
    if (d.kind === "trend" || d.kind === "arrow") return { x, y, lines: [lineStats(d.a, d.b, this.info, this.bars, this.barSeconds(), snap)] };
    if (d.kind === "hline") return { x, y, lines: [formatPrice(d.price, this.info)] };
    if (d.kind === "rect") return { x, y, lines: boxStats(d.a, d.b, this.info, this.bars, this.barSeconds()) };
    if (d.kind === "half") return { x, y, lines: [`Halfway ${formatPrice(halfLevels(d).mid, this.info)}`] };
    return null;
  }

  /** While a tool is picked, the ring shows the candle price a press would catch; a drawing waiting for its second point follows */
  private hoverDraw(event: PointerEvent): boolean {
    if (!this.draft && pointsFor(this.tool) === 0) return false;
    const at = this.paneXY(event);
    if (!at) return true;
    if (this.draft?.follow) {
      this.followDraft(event, at.x, at.y);
      return true;
    }
    // Over the selected drawing's handles and sides, a press reshapes it rather than drawing
    const own = !this.draft && this.selected ? this.drawingAt(at.x, at.y, event.pointerType === "touch") : null;
    if (own && own.id === this.selected && own.part !== "body") {
      if (this.gapPreview || this.ringAt || this.readout) {
        this.gapPreview = null;
        this.ringAt = null;
        this.readout = null;
        this.refreshDrawings();
      }
      this.container.style.cursor = own.part === "left" || own.part === "right" ? "ew-resize" : own.part === "top" || own.part === "bottom" ? "ns-resize" : "move";
      return true;
    }
    if (!this.draft && this.tool === "fvg") {
      // The gap a click would catch, drawn faintly, with what it is
      const gap = this.gapUnder(at.x, at.y);
      const base = gap ? this.newDrawing("fvg", { time: 0, price: 0 }) : null;
      this.gapPreview = gap && base?.kind === "rect" ? { ...this.gapDrawing(base, gap), id: "gap-preview" } : null;
      this.ringAt = null;
      this.readout =
        gap && this.gapPreview?.kind === "rect"
          ? {
              x: at.x,
              y: at.y,
              lines: [
                `${gap.dir === "bull" ? "Bullish" : "Bearish"} FVG · click to mark`,
                boxStats(this.gapPreview.a, this.gapPreview.b, this.info, this.bars, this.barSeconds())[1],
              ],
            }
          : { x: at.x, y: at.y, lines: ["No gap here · drag to draw one"] };
      this.refreshDrawings();
    } else if (!this.draft) {
      const got = this.pointAt(at.x, at.y, event);
      const ring = got?.ring ?? null;
      if (ring?.x !== this.ringAt?.x || ring?.y !== this.ringAt?.y) {
        this.ringAt = ring;
        this.refreshDrawings();
      }
    }
    this.container.style.cursor = "crosshair";
    return true;
  }

  /** A press on a drawing selects it; one not locked moves once the pointer goes past the drag threshold */
  private startMoving(event: PointerEvent, at: { x: number; y: number }, hit: { id: string; part: Part }): void {
    const original = this.onChart.find((d) => d.id === hit.id);
    if (!original) return;
    event.preventDefault();
    event.stopPropagation();
    this.cancelLongPress();
    this.select(hit.id);
    const from = hit.part === "body" ? this.rawPointAt(at.x, at.y) : this.handlePoint(original, hit.part);
    if (!from) return;
    this.moving = {
      original,
      part: hit.part,
      from,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      now: original,
      locked: !!original.locked,
    };
    this.chart.applyOptions({ handleScroll: false, handleScale: false });
    window.addEventListener("pointermove", this.onMoveDrawing);
    window.addEventListener("pointerup", this.onMoveDrawingEnd);
    window.addEventListener("pointercancel", this.onMoveDrawingEnd);
  }

  /** The pointer as a moment and a price, nothing caught: a whole drawing moves by the pointer's own move */
  private rawPointAt(x: number, y: number): Point | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.candles.coordinateToPrice(y);
    if (logical === null || price === null) return null;
    const time = logicalToTime(this.bars, this.barSeconds(), logical);
    return time === null ? null : { time, price };
  }

  private handlePoint(d: Drawing, part: Part): Point | null {
    if (d.kind === "hline") return d.from ? { time: d.from.time, price: d.price } : null;
    if (d.kind === "vline") return null;
    if (d.kind === "text") return part === "to" ? (d.to ?? null) : d.at;
    if (part === "a") return d.a;
    if (part === "b") return d.b;
    if (part === "c") return { time: d.a.time, price: d.b.price };
    if (part === "d") return { time: d.b.time, price: d.a.price };
    if (isSide(part)) return d.a;
    return null;
  }

  private readonly onMoveDrawing = (event: PointerEvent) => {
    const moving = this.moving;
    if (!moving || event.pointerId !== moving.pointerId || moving.locked) return;
    if (!moving.moved && Math.hypot(event.clientX - moving.x, event.clientY - moving.y) <= DRAG_THRESHOLD) return;
    moving.moved = true;
    const rect = this.container.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const d = moving.original;
    let snap: "level" | "vertical" | null = null;
    let to: Point | null;
    if (moving.part === "body") {
      to = this.rawPointAt(x, y);
      if (!to) return;
      // A whole drawing moves a whole number of bars, so its points stay on candles; Shift keeps it to one axis
      const seconds = this.barSeconds();
      const dt = Math.round((to.time - moving.from.time) / seconds) * seconds;
      const tick = this.info.tickSize;
      const dp = Math.round((to.price - moving.from.price) / tick) * tick;
      const locked = event.shiftKey ? (Math.abs(event.clientX - moving.x) >= Math.abs(event.clientY - moving.y) ? { dt, dp: 0 } : { dt: 0, dp }) : { dt, dp };
      to = { time: moving.from.time + locked.dt, price: moving.from.price + locked.dp };
      this.ringAt = null;
    } else if (d.kind === "rect" && isSide(moving.part)) {
      const got = this.sidePoint(d, moving.part, x, y, event);
      if (!got) return;
      to = got.point;
      this.ringAt = got.ring;
    } else {
      const other = this.otherPoint(d, moving.part);
      const got =
        other && (d.kind === "trend" || d.kind === "arrow" || d.kind === "fib" || d.kind === "range") ? this.endAt(other, x, y, event) : this.pointAt(x, y, event, d.id);
      if (!got) return;
      to = got.point;
      snap = "snap" in got ? (got.snap as "level" | "vertical" | null) : null;
      this.ringAt = got.ring;
    }
    moving.now = dragDrawing(d, moving.part, moving.from, to);
    this.readout = this.readoutFor(moving.now, snap, x, y);
    this.chart.setCrosshairPosition(to.price, this.chart.timeScale().coordinateToTime(x) ?? (this.bars[this.bars.length - 1]?.time as Time), this.candles);
    this.refreshDrawings();
  };

  /**
   * Where a box's side goes: a left or right side on the candle under the pointer; a top or bottom at the pointer's
   * price, catching the wick or body edge it lines up with among the candles the box spans, or one of the trader's
   * levels, whichever is nearer (the magnet off, or ⌘ held, the tick under the pointer)
   */
  private sidePoint(box: Rectangle, part: Part, x: number, y: number, event: PointerEvent): { point: Point; ring: { x: number; y: number } | null } | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const raw = this.candles.coordinateToPrice(y);
    if (logical === null || raw === null || !this.bars.length) return null;
    const seconds = this.barSeconds();
    const time = logicalToTime(this.bars, seconds, Math.round(logical));
    if (time === null) return null;
    const tick = this.info.tickSize;
    const price = Number((Math.round(raw / tick) * tick).toFixed(6));
    if (part === "left" || part === "right") return { point: { time, price, span: seconds }, ring: null };
    let mode = this.magnet;
    if (event.metaKey || event.ctrlKey) mode = mode === "off" ? "near" : "off";
    if (mode === "off") return { point: { time, price }, ring: null };
    const touch = event.pointerType === "touch";
    const reach = (touch ? CANDLE_REACH.touch : CANDLE_REACH.mouse) * (mode === "strong" ? 2.5 : 1);
    const from = timeToLogical(this.bars, seconds, Math.min(box.a.time, box.b.time)) ?? 0;
    const end = box.extend && box.extend !== "none" ? this.bars.length - 1 : (timeToLogical(this.bars, seconds, Math.max(box.a.time, box.b.time)) ?? 0);
    const yOf = (p: number) => this.candles.priceToCoordinate(p);
    const candle = sideSnap({ bars: this.bars, from: Math.floor(from), to: Math.ceil(end), y, yOf, reach });
    const level = levelSnap(this.levelsOnScreen(box.id), y, touch ? LEVEL_REACH.touch : LEVEL_REACH.mouse);
    const cy = candle ? yOf(candle.price) : null;
    if (level && (cy === null || Math.abs(level.y - y) <= Math.abs(cy - y))) return { point: { time, price: Number(level.price.toFixed(6)) }, ring: { x, y: level.y } };
    if (candle && cy !== null) {
      const cx = this.chart.timeScale().logicalToCoordinate(candle.index as Logical);
      return { point: { time, price: candle.price }, ring: cx !== null ? { x: cx, y: cy } : null };
    }
    return { point: { time, price }, ring: null };
  }

  private otherPoint(d: Drawing, part: Part): Point | null {
    if (d.kind === "hline" || d.kind === "vline" || d.kind === "text") return null;
    if (part === "a") return d.b;
    if (part === "b") return d.a;
    return null;
  }

  private readonly onMoveDrawingEnd = () => {
    const moving = this.moving;
    window.removeEventListener("pointermove", this.onMoveDrawing);
    window.removeEventListener("pointerup", this.onMoveDrawingEnd);
    window.removeEventListener("pointercancel", this.onMoveDrawingEnd);
    if (!moving) return;
    this.moving = null;
    this.readout = null;
    this.ringAt = null;
    if (!this.gone) {
      this.chart.applyOptions({ handleScroll: pointsFor(this.tool) === 0, handleScale: true });
      this.chart.clearCrosshairPosition();
    }
    if (moving.moved && !moving.locked && this.drawHandlers) {
      const next = this.saved.map((d) => (d.id === moving.original.id ? moving.now : d));
      this.saved = next;
      this.drawHandlers.onChange(next);
      this.placeDrawings();
      return;
    }
    this.refreshDrawings();
  };

  /** A press on empty chart: let go without panning, it lets go of the selection */
  private pressBlank(event: PointerEvent, at: { x: number; y: number }): void {
    if (!this.selected) return;
    this.blankPress = { x: at.x, y: at.y, pointerId: event.pointerId };
    window.addEventListener("pointerup", this.onBlankUp, { once: true });
  }

  private readonly onBlankUp = (event: PointerEvent) => {
    const press = this.blankPress;
    this.blankPress = null;
    if (!press || event.pointerId !== press.pointerId) return;
    const rect = this.container.getBoundingClientRect();
    if (Math.hypot(event.clientX - rect.left - press.x, event.clientY - rect.top - press.y) <= DRAG_THRESHOLD) this.select(null);
  };

  /** A double click on words writes them again; on an empty spot of the candles it tells the page (to fill the screen) */
  private readonly onDoubleClick = (event: MouseEvent) => {
    const rect = this.container.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = this.drawingAt(x, y, false);
    if (hit) {
      const d = this.onChart.find((one) => one.id === hit.id);
      if (d?.kind === "text") this.drawHandlers?.onEditText(d.id);
      return;
    }
    // On a scale: its zoom on this timeframe let go, after the chart's own double click
    if (x > this.chart.timeScale().width() !== y > this.chart.paneSize().height) return void setTimeout(() => !this.gone && this.resetZoom(y > this.chart.paneSize().height ? "px" : "fill"));
    // Only on the candles themselves, with nothing being drawn and nothing of the trader's under the pointer
    if (x > this.chart.timeScale().width() || y > this.chart.paneSize().height) return;
    if (this.draft || this.tool !== "cursor") return;
    // A double click is a mouse's, read as a press of it (no pointerType, so a mouse's reach)
    const press = event as PointerEvent;
    const at = this.paneXY(press);
    if (at && this.lineLayer.closeAt(at.x, at.y)) return;
    // On the box or one of the trade's lines: the prices framed on the trade (again puts the fit back)
    if (this.partUnder(press) || this.lineUnder(press)) return void this.frameTrade();
    if (at && this.indicators.paint.foldAt(at.x, at.y)) return;
    this.callbacks.onBlankDoubleClick?.();
  };

  // ── Candles ──

  /** A candle from the feed: the forming one again, or the next */
  private update(bar: Bar): void {
    const last = this.bars[this.bars.length - 1];
    if (last && bar.time < last.time) return;
    if (last && bar.time === last.time) this.bars[this.bars.length - 1] = bar;
    else this.bars.push(bar);
    this.queueCandle(bar);
    this.indicators.tick();
    this.tell();
  }

  /**
   * Draws a candle from the feed on the next frame, not at once (10 Dec 2026, the trader: the live price laggy at the
   * open): the chart library builds the whole series again on every update, about 1-2 ms on 20,000 1m candles, and the
   * open brings hundreds of trades a second a market, so the page fell behind. Trades in one frame are one update.
   */
  private queueCandle(bar: Bar): void {
    const last = this.pending[this.pending.length - 1];
    if (last && last.time === bar.time) this.pending[this.pending.length - 1] = bar;
    else this.pending.push(bar);
    if (!this.candleFrame) this.candleFrame = requestAnimationFrame(() => this.flushCandles());
  }

  private flushCandles(): void {
    this.candleFrame = 0;
    const queued = this.pending;
    this.pending = [];
    if (this.gone) return;
    for (const bar of queued) this.candles.update(this.seriesCandle(bar));
  }

  /** Every candle at once: any waiting from the feed are in `bars` already, so they are dropped */
  private setCandles(data: Parameters<ISeriesApi<"Candlestick">["setData"]>[0]): void {
    this.pending = [];
    this.candles.setData(data);
  }

  /** Tells the page of the last bar at most every LIVE_UI_MS, on a frame: each telling renders the trade page again */
  private tell(): void {
    if (this.frame || this.tellTimer) return;
    const go = () => {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        if (this.gone) return;
        this.told = performance.now();
        this.callbacks.onLast(this.bars[this.bars.length - 1] ?? null, sessionChange(this.bars, this.timeframe, null));
      });
    };
    const wait = LIVE_UI_MS - (performance.now() - this.told);
    if (wait <= 0) return go();
    this.tellTimer = setTimeout(() => {
      this.tellTimer = null;
      go();
    }, wait);
  }

  /** The time of the bar holding a moment: the last bar to open at or before it; null before the first */
  private barHolding(time: number): number | null {
    let lo = 0;
    let hi = this.bars.length - 1;
    let found: number | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.bars[mid].time <= time) {
        found = this.bars[mid].time;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  private barAt(time: number): Bar | null {
    let lo = 0;
    let hi = this.bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = this.bars[mid].time;
      if (t === time) return this.bars[mid];
      if (t < time) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  /** Dates hidden (a backtest in Honest mode): the time axis and crosshair say the weekday instead */
  private blind = false;

  setBlind(on: boolean): void {
    if (this.gone) return;
    if (this.blind === on) return;
    this.blind = on;
    // Formatters are read as the axis is drawn: nudging an option draws it again
    this.chart.applyOptions({ timeScale: { tickMarkFormatter: (time: Time, type: TickMarkType) => this.tick(Number(time), type) } });
  }

  private tick(time: number, type: TickMarkType): string {
    const clock = barWallClock(time, this.timeframe);
    if (this.blind && (type === TickMarkType.Year || type === TickMarkType.Month || type === TickMarkType.DayOfMonth)) return weekdayOf(clock);
    switch (type) {
      case TickMarkType.Year:
        return String(clock.year);
      case TickMarkType.Month:
        return monthName(clock.month);
      case TickMarkType.DayOfMonth:
        return `${clock.day} ${monthName(clock.month)}`;
      default:
        return formatClock(clock);
    }
  }
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "Tue" for a wall-clock date (its month counted from 0, as barWallClock gives it) */
function weekdayOf(clock: { year: number; month: number; day: number }): string {
  return WEEKDAY_SHORT[new Date(Date.UTC(clock.year, clock.month, clock.day)).getUTCDay()];
}
