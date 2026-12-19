import type {
  AutoscaleInfo,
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
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { tailBars, watchTail } from "@/lib/market/barBook";
import { aggregateBars } from "@/lib/market/aggregate";
import { minutesAround, type HistorySource } from "@/lib/market/replayHistory";
import { tradeDay } from "@/lib/market/time";
import { buildPanel, pairsOf, panelTimeframes, PANEL_CANDLES, type Panel } from "@/lib/htf/panels";
import { barsAt } from "@/lib/market/replay";
import { candleRadius } from "@/lib/chartStyle";
import type { Bar, MarketDataFeed, Timeframe } from "@/lib/market/types";

// The higher-timeframe panels past the last candle, drawn at their real prices and laid out in bars as GXV's HTF
// Profiler lays them out: each candle's body two units wide with a unit between candles and 10 units between panels. A
// unit was the chart's own bar until 17 Dec 2026, so four panels took 91 bars of room: half of a chart, or past its edge
// once zoomed in. It is now a size in pixels that suits the chart's width, the same at every zoom. Drawn on
// whole device pixels, every candle the same width a fixed step apart and its wick on its middle pixel; anchored on the
// last candle, they sit at the same place on every chart of a timeframe.

/** In units, GXV's defaults: a candle's body and the space after it, between panels */
const BODY_BARS = 2;
const GAP_BARS = 1;
const BETWEEN_BARS = 10;
/** Past the last panel: room for its 50% and O names (GXV keeps the distance between panels and 4 bars more) */
const TAIL_BARS = BETWEEN_BARS + 4;

/** A panel's width in units, from its first candle's left edge to its last's right */
const panelBars = (count: number) => (count - 1) * (BODY_BARS + GAP_BARS) + BODY_BARS;

/** Before the first panel, pixels: room for the names the chart's levels carry past the last candle */
export const PANELS_LEAD = 56;
/**
 * Pixels the indicators' room takes before the panels, given in the chart's bars. A few bars are the names at the ends of
 * their levels, which stay one size however wide the candles are; a strip drawn out in bars is kept clear of whole.
 */
export function clearOf(bars: number, spacing: number): number {
  return bars <= NAMES_BARS ? Math.min(bars * spacing, NAMES_PX) : bars * spacing;
}
const NAMES_BARS = 16;
const NAMES_PX = 92;
/** The share of the chart the panels aim to take, and the least and most a unit is */
const PANELS_SHARE = 0.36;
const LEAST_UNIT = 2;
const MOST_UNIT = 4;

/** How the panels sit on a chart `width` pixels wide: a unit in pixels, and what they take after the lead */
export function panelsLayout(width: number, panels: number, count = PANEL_CANDLES): { unit: number; px: number } {
  if (!panels) return { unit: LEAST_UNIT, px: 0 };
  const units = panels * panelBars(count) + (panels - 1) * BETWEEN_BARS + TAIL_BARS;
  const unit = Math.min(MOST_UNIT, Math.max(LEAST_UNIT, (width * PANELS_SHARE - PANELS_LEAD) / units));
  return { unit, px: units * unit };
}

/**
 * A panel's prices join the price fit only while it stays within this many times the candles in view: the candles keep
 * four fifths of the height (3 until 15 Dec 2026, then 1.75, which still left them a little over half)
 */
export const FIT_SPAN = 1.25;

/** GXV's colours: SMT lines, the PSP glow, gaps */
/** SMT lines in one soft cyan, thin and unnamed, as the main chart's (4 Dec 2026, the trader: clean, no SMT or PSP words) */
const SMT_LINE = "#56c1dc";
/** The PSP: its wick in red with a soft light along it (4 Dec 2026, the trader's pick "C · Wick glow" of nine prototypes) */
const PSP_WICK = "#f23645";
const PSP_GLOW = "rgba(242, 54, 69, 0.7)";
const GAP_BULL = "0, 150, 255";
const GAP_BEAR = "247, 82, 95";

export interface HtfColors {
  upBody: string;
  upBorder: string;
  downBody: string;
  downBorder: string;
  text: string;
  muted: string;
  font: string;
  /** The chart style's roundness, 0-100, so the panels' bodies match the chart's */
  roundness?: number;
}

/** A box with its corners rounded by r device pixels */
function bodyPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  if (r > 0.5 && typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/** A box on the canvas, device pixels */
interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

const overlaps = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/** A word to place: where it wants to sit, and which way it steps when that spot is taken */
interface Word {
  /** Several words that sit and step together as one, C1-C3 */
  parts?: { text: string; x: number }[];
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  /** -1 steps up, 1 steps down */
  away: -1 | 1;
  /** Where it goes, stepping the other way, when its own side has no room left on the chart */
  alt?: number;
  color: string;
  alpha: number;
  weight: 400 | 600;
  size: number;
  /** Room kept either side, CSS pixels */
  pad: number;
  /** Steps away from candles as well as words (C1-C3 sit on their own row and step only from words) */
  candles: boolean;
}

class HtfRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly layer: HtfLayer) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { chart, series, panels, colors } = this.layer;
    const last = this.layer.lastIndex();
    if (!chart || !series || !colors || last === null || !panels.length) return;
    const anchor = chart.timeScale().logicalToCoordinate(last as Logical);
    if (anchor === null) return;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const y = (price: number) => {
        const v = series.priceToCoordinate(price);
        return v === null ? null : Math.round(v * vr);
      };
      // A unit in device pixels. Whole device pixels: the step between candles rounded once, so every candle
      // sits the same distance from the next; the wick as wide as a line and the body a width whose difference from it is
      // even, so the wick sits exactly on the body's middle
      const spacing = chart.timeScale().options().barSpacing * hr;
      const bar = panelsLayout(bitmapSize.width / hr, this.layer.planned || panels.length, this.layer.candles).unit * hr;
      const wick = Math.max(1, Math.floor(hr));
      const slot = Math.max(2, Math.round((BODY_BARS + GAP_BARS) * bar));
      let body = Math.max(wick, Math.round(BODY_BARS * bar));
      if ((body - wick) % 2) body = body > wick ? body - 1 : body + 1;
      // Past the trade lane too, where it is in use (half a bar more: it starts at the last candle's right edge)
      const lead = Math.round(Math.max(PANELS_LEAD * hr, clearOf(this.layer.after, spacing / hr) * hr, this.layer.lane ? this.layer.lane * hr + spacing / 2 : 0));
      const between = Math.round(BETWEEN_BARS * bar);
      const span = (this.layer.candles - 1) * slot + body;
      const x0 = Math.round(anchor * hr) + lead;
      const font = (size: number, weight = 400) => `${weight} ${Math.round(size * hr)}px ${colors.font}`;
      const line = Math.max(1, Math.round(hr));

      const bodies: Box[] = [];
      const placed: Box[] = [];
      const words: Word[] = [];

      panels.forEach((panel, k) => {
        const count = panel.candles.length;
        const start = x0 + k * (span + between);
        const left = (j: number) => start + j * slot;
        const mid = (j: number) => left(j) + (body - wick) / 2 + wick / 2;
        const right = start + (count - 1) * slot + body;
        if (right < 0 || start > bitmapSize.width) return;

        // A faint rule before each panel
        ctx.save();
        ctx.strokeStyle = colors.muted;
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = line;
        ctx.setLineDash([2 * hr, 3 * hr]);
        const rule = start - Math.round((k === 0 ? lead : between) / 2) + 0.5;
        ctx.beginPath();
        ctx.moveTo(rule, 0);
        ctx.lineTo(rule, bitmapSize.height);
        ctx.stroke();
        ctx.restore();

        // Gaps still open, from the candle that left them to the panel's end, their middle dashed
        for (const gap of panel.gaps) {
          const top = y(gap.top);
          const bottom = y(gap.bottom);
          if (top === null || bottom === null) continue;
          const x = left(gap.from);
          const rgb = gap.bull ? GAP_BULL : GAP_BEAR;
          ctx.fillStyle = `rgba(${rgb}, 0.15)`;
          ctx.fillRect(x, top, right - x, Math.max(1, bottom - top));
          ctx.save();
          ctx.strokeStyle = `rgba(${rgb}, 0.5)`;
          ctx.lineWidth = line;
          ctx.setLineDash([3 * hr, 3 * hr]);
          const m = Math.round((top + bottom) / 2) + 0.5;
          ctx.beginPath();
          ctx.moveTo(x, m);
          ctx.lineTo(right, m);
          ctx.stroke();
          ctx.restore();
        }

        // The last closed candle's 50% (dashed) and the forming candle's open (dotted), named past the panel
        // Room past the panel for the level names: up to the next panel, or the room kept after the last
        const after = (k === panels.length - 1 ? Math.round(TAIL_BARS * bar) : between) - 5 * hr;
        ctx.font = font(9);
        const fits = (name: string) => ctx.measureText(name).width + 4 * hr <= after;
        const level = (from: number, price: number, dash: number[], name: string) => {
          const ly = y(price);
          if (ly === null) return;
          ctx.save();
          ctx.strokeStyle = colors.muted;
          ctx.globalAlpha = 0.85;
          ctx.lineWidth = line;
          ctx.setLineDash(dash.map((d) => d * hr));
          ctx.beginPath();
          ctx.moveTo(left(from), ly + 0.5);
          ctx.lineTo(right + 3 * hr, ly + 0.5);
          ctx.stroke();
          ctx.restore();
          if (fits(name))
            words.push({ text: name, x: right + 5 * hr, y: ly, align: "left", away: 1, color: colors.muted, alpha: 0.9, weight: 400, size: 9, pad: 1, candles: false });
        };
        if (panel.mid) level(panel.mid.from, panel.mid.price, [4, 3], "50%");
        if (panel.open) level(panel.open.from, panel.open.price, [1, 2], "O");

        // The candles, each kept clear of the words
        panel.candles.forEach((c, j) => {
          const hi = y(c.h);
          const lo = y(c.l);
          const op = y(c.o);
          const cl = y(c.c);
          if (hi === null || lo === null || op === null || cl === null) return;
          const up = c.c >= c.o;
          const x = left(j);
          const top = Math.min(op, cl);
          const height = Math.max(line, Math.abs(cl - op));
          const r = candleRadius(body, height, colors.roundness ?? 0);
          ctx.save();
          const f = panel.flags[j];
          const psp = !!(f?.pspBull || f?.pspBear);
          ctx.fillStyle = psp ? PSP_WICK : up ? colors.upBorder : colors.downBorder;
          if (psp) {
            ctx.shadowColor = PSP_GLOW;
            ctx.shadowBlur = 3 * hr;
          }
          // The wick above and below the body, so a rounded or hollow body never shows it through
          const wx = x + (body - wick) / 2;
          if (top > hi) ctx.fillRect(wx, hi, wick, top - hi);
          if (lo > top + height) ctx.fillRect(wx, top + height, wick, lo - top - height);
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.fillStyle = up ? colors.upBorder : colors.downBorder;
          if (body > 2 * line && height > 2 * line) {
            const half = line / 2;
            bodyPath(ctx, x + half, top + half, body - line, height - line, Math.max(0, r - half));
            ctx.fillStyle = up ? colors.upBody : colors.downBody;
            ctx.fill();
            ctx.lineWidth = line;
            ctx.strokeStyle = up ? colors.upBorder : colors.downBorder;
            ctx.stroke();
          } else {
            bodyPath(ctx, x, top, body, height, r);
            ctx.fill();
          }
          ctx.restore();
          bodies.push({ l: x, t: top, r: x + body, b: top + height });
        });

        // SMT: a thin line from the candle before's low (high) to this candle's, unnamed
        panel.candles.forEach((c, j) => {
          const f = panel.flags[j];
          const before = panel.candles[j - 1];
          if (!f || !before) return;
          for (const bull of [true, false]) {
            if (bull ? !f.smtBull : !f.smtBear) continue;
            const y1 = y(bull ? before.l : before.h);
            const y2 = y(bull ? c.l : c.h);
            if (y1 === null || y2 === null) continue;
            ctx.save();
            ctx.strokeStyle = SMT_LINE;
            ctx.lineWidth = Math.max(1, Math.round(hr));
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(mid(j - 1), y1);
            ctx.lineTo(mid(j), y2);
            ctx.stroke();
            ctx.restore();
          }
        });

        // GXV's C1-C3 on one row: under the lowest of its candles for a bullish sequence, over the highest for a bearish
        const seq = panel.c123;
        if (seq) {
          const names = ["C1", "C2", ...(seq.c3 ? ["C3"] : [])];
          const ends = names
            .map((_, n) => panel.candles[seq.c1 + n])
            .filter(Boolean)
            .map((c) => y(seq.bull ? c.l : c.h))
            .filter((v) => v !== null) as number[];
          if (ends.length === names.length) {
            const all = names.map((_, n) => panel.candles[seq.c1 + n]);
            const row = seq.bull ? Math.max(...ends) + 9 * vr : Math.min(...ends) - 9 * vr;
            const far = all.map((c) => y(seq.bull ? c.h : c.l)).filter((v) => v !== null) as number[];
            const alt = seq.bull ? Math.min(...far) - 9 * vr : Math.max(...far) + 9 * vr;
            const alpha = seq.state === "live" ? 0.9 : 0.35;
            // Each name over its own candle while they fit; zoomed out, one word over the sequence
            ctx.font = font(8, 600);
            const apart = ctx.measureText("C2").width + 3 * hr <= slot;
            const parts = apart ? names.map((name, n) => ({ text: name, x: mid(seq.c1 + n) })) : undefined;
            words.push({
              parts,
              text: apart ? "" : names.join(" "),
              x: (mid(seq.c1) + mid(seq.c1 + names.length - 1)) / 2,
              y: row,
              alt,
              align: "center",
              away: seq.bull ? 1 : -1,
              color: colors.text,
              alpha,
              weight: 600,
              size: 8,
              pad: 0.5,
              candles: false,
            });
          }
        }

        // The panel's name and the time left in its candle as one, over its highest candle, else under its lowest,
        // always on the chart
        const highs = panel.candles.map((c) => y(c.h)).filter((v) => v !== null) as number[];
        const lows = panel.candles.map((c) => y(c.l)).filter((v) => v !== null) as number[];
        const edge = 30 * vr;
        const above = Math.min(...highs) - 26 * vr;
        const below = Math.max(...lows) + 26 * vr;
        const up = above >= edge || bitmapSize.height - below < above;
        const nameY = Math.min(bitmapSize.height - edge, Math.max(edge, up ? above : below));
        const text = panel.left ? `${panel.label} ${panel.left}` : panel.label;
        words.push({
          text,
          x: (start + right) / 2,
          y: nameY,
          alt: up ? below : above,
          align: "center",
          away: up ? -1 : 1,
          color: colors.muted,
          alpha: 1,
          weight: 600,
          size: 9,
          pad: 2,
          candles: true,
        });
      });

      // The words last, each stepping away from what it would cover (candles, words already placed)
      ctx.textBaseline = "middle";
      for (const w of words) {
        ctx.font = font(w.size, w.weight);
        const height = Math.round((w.size + 3) * vr);
        const items = (w.parts ?? [{ text: w.text, x: w.x }]).map((p) => {
          const width = ctx.measureText(p.text).width;
          const l = w.align === "center" ? p.x - width / 2 : w.align === "right" ? p.x - width : p.x;
          return { text: p.text, l, width };
        });
        const boxesAt = (at: number): Box[] => items.map((i) => ({ l: i.l - w.pad * hr, t: at - height / 2, r: i.l + i.width + w.pad * hr, b: at + height / 2 }));
        const taken = (boxes: Box[]) => boxes.some((box) => placed.some((p) => overlaps(p, box)) || (w.candles && bodies.some((p) => overlaps(p, box))));
        // Its own spot, stepping away; then the other side, stepping the other way; never off the chart or into the legend
        const top = 30 * vr + height / 2;
        const bottom = bitmapSize.height - 6 * vr - height / 2;
        let cy: number | null = null;
        const inside = (at: number) => Math.min(bottom, Math.max(top, at));
        for (const [from, dir] of [[w.y, w.away], ...(w.alt !== undefined ? [[w.alt, -w.away]] : [])] as [number, number][]) {
          for (let n = 0; n < 9 && cy === null; n++) {
            const at = inside(from) + dir * n * height;
            if (at < top || at > bottom) break;
            if (!taken(boxesAt(at))) cy = at;
          }
          if (cy !== null) break;
        }
        // Still nowhere: the free spot nearest where it wanted to be, anywhere up or down the chart
        for (let n = 1; cy === null && n < 40; n++) {
          for (const at of [inside(w.y) - n * height, inside(w.y) + n * height]) {
            if (cy === null && at >= top && at <= bottom && !taken(boxesAt(at))) cy = at;
          }
        }
        if (cy === null) cy = inside(w.y);
        placed.push(...boxesAt(cy));
        ctx.save();
        ctx.globalAlpha = w.alpha;
        ctx.fillStyle = w.color;
        ctx.textAlign = "left";
        for (const i of items) ctx.fillText(i.text, i.l, cy);
        ctx.restore();
      }
    });
  }
}

class HtfView implements IPrimitivePaneView {
  private readonly painter: HtfRenderer;
  constructor(layer: HtfLayer) {
    this.painter = new HtfRenderer(layer);
  }
  zOrder(): "normal" {
    return "normal";
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

export class HtfLayer implements ISeriesPrimitive<Time> {
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  panels: Panel[] = [];
  colors: HtfColors | null = null;
  /** Candles each panel shows */
  candles = PANEL_CANDLES;
  /** How many panels are coming, some perhaps still loading, so those in are not resized by the rest */
  planned = 0;
  /**
   * Where the panels may start, in the chart's bars past the last candle, to clear what the indicators draw there
   * (10 Dec 2026: 7h°'s strip sat on them); 0 with nothing there
   */
  after = 0;
  /** The trade lane's width in pixels where its room is kept or a trade is in it (tradeLane.ts): the panels start past it */
  lane = 0;
  private requestUpdate: (() => void) | null = null;
  private readonly views = [new HtfView(this)];

  constructor(
    /** The last candle's position, the panels' anchor; null with none */
    readonly lastIndex: () => number | null,
    /** The lowest and highest price of the candles in view, for the price fit */
    private readonly inView: () => { min: number; max: number } | null,
  ) {}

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

  set(panels: Panel[]): void {
    this.panels = panels;
    this.requestUpdate?.();
  }

  setColors(colors: HtfColors): void {
    this.colors = colors;
    this.requestUpdate?.();
  }

  setLane(lane: number): void {
    if (lane === this.lane) return;
    this.lane = lane;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** The panels in view join the price fit, each only while it does not flatten the candles in view */
  autoscaleInfo(): AutoscaleInfo | null {
    const view = this.inView();
    if (!view || !this.panels.length) return null;
    const span = Math.max(view.max - view.min, 1e-9);
    let min = view.min;
    let max = view.max;
    for (const panel of this.panels) {
      const lo = Math.min(...panel.candles.map((c) => c.l));
      const hi = Math.max(...panel.candles.map((c) => c.h));
      if (Math.max(max, hi) - Math.min(min, lo) > FIT_SPAN * span) continue;
      min = Math.min(min, lo);
      max = Math.max(max, hi);
    }
    return { priceRange: { minValue: min, maxValue: max } };
  }
}

/** Candles each panel's timeframe asks for: the five shown and the forty read for gaps, with a few to spare */
export const PANEL_TAIL = 60;

/** A replay's minutes, each timeframe built from them once: the panels redraw every step and a window holds ~30,000 */
const builtFrom = new WeakMap<readonly Bar[], Map<Timeframe, Bar[]>>();
export function builtOn(minutes: readonly Bar[], tf: Timeframe): Bar[] {
  let byTf = builtFrom.get(minutes);
  if (!byTf) builtFrom.set(minutes, (byTf = new Map()));
  let bars = byTf.get(tf);
  if (!bars) byTf.set(tf, (bars = aggregateBars(minutes as Bar[], tf)));
  return bars;
}

/**
 * Each panel's bars, this market's and its correlated ones' on each timeframe. Live, only the latest candles are held,
 * shared through the bar book (3 Dec 2026: whole histories, loaded behind the background queue, kept a market's panels
 * waiting a minute or two): this market's first, so its candles come in with the chart, the correlated markets' once
 * they are in, for the SMT lines. In a replay the panels are built from minutes around the moment
 * instead (the chart's own, and the correlated markets' loaded alongside), so a day years back shows whole panels.
 */
export class HtfFeed {
  private held = new Map<string, () => void>();
  private symbol: string | null = null;
  private tfs: Timeframe[] = [];
  /** Candles each panel shows */
  candles = PANEL_CANDLES;
  /** In a replay: where its minutes come from, and the correlated markets' around the moment, by window */
  private replay: { history: HistorySource; key: string; pairs: Map<string, Bar[]> } | null = null;

  constructor(
    private readonly feed: MarketDataFeed,
    private readonly onChange: () => void,
  ) {}

  /** Panels for a market on a chart timeframe from the chosen timeframes; null puts them away. `replay` builds them from minutes */
  show(symbol: string | null, chart: Timeframe, chosen: readonly Timeframe[] | null, replay: { history: HistorySource } | null = null): void {
    this.symbol = symbol;
    this.tfs = symbol && chosen ? panelTimeframes(chosen, chart) : [];
    if (replay) {
      if (this.replay?.history !== replay.history) this.replay = { history: replay.history, key: "", pairs: new Map() };
    } else this.replay = null;
    this.hold();
  }

  /**
   * Live, the tails held: this market's at once, and the correlated markets' once its own are in. Each is one small
   * request, so they go at a chart's priority (the background share of ProjectX's limit, taken by preloads, kept each
   * waiting half a minute), but after this market's candles, never in front of them or of a chart's own load.
   */
  private hold(): void {
    const symbol = this.symbol;
    const want = new Set<string>();
    if (symbol && !this.replay) {
      for (const tf of this.tfs) want.add(`${symbol}|${tf}`);
      if (this.tfs.every((tf) => tailBars(this.feed, symbol, tf, PANEL_TAIL)?.length)) for (const s of pairsOf(symbol)) for (const tf of this.tfs) want.add(`${s}|${tf}`);
    }
    for (const [key, stop] of this.held) {
      if (!want.has(key)) {
        stop();
        this.held.delete(key);
      }
    }
    for (const key of want) {
      if (this.held.has(key)) continue;
      const [s, tf] = key.split("|");
      this.held.set(key, watchTail(this.feed, s, tf as Timeframe, PANEL_TAIL, s === symbol ? this.ownChanged : this.onChange));
    }
  }

  /** This market's tails came in or moved on: the correlated markets' are asked for once all its own are in */
  private readonly ownChanged = () => {
    if (this.held.size === this.tfs.length) this.hold();
    this.onChange();
  };

  /** How many panels will show once their bars are in */
  count(): number {
    return this.tfs.length;
  }

  /** In a replay, the correlated markets' minutes around `at`, loaded once a trading day */
  private pairMinutes(symbol: string, at: number): Map<string, Bar[]> {
    const replay = this.replay!;
    const key = `${symbol}:${tradeDay(at)}`;
    if (replay.key !== key) {
      replay.key = key;
      replay.pairs = new Map();
      for (const s of pairsOf(symbol))
        void minutesAround(s, at, replay.history).then(
          (minutes) => {
            if (this.replay !== replay || replay.key !== key) return;
            replay.pairs.set(s, minutes);
            this.onChange();
          },
          () => undefined,
        );
    }
    return replay.pairs;
  }

  /**
   * The panels at `now`. In a replay (`cut`) every timeframe is built from the minutes and cut at the moment as the
   * chart is: candles closed by then and the one forming, for this market and the correlated ones.
   */
  panels(now: number, cut: { at: number; minutes: Bar[] } | null = null): Panel[] {
    const symbol = this.symbol;
    if (!symbol) return [];
    if (this.replay && cut) {
      const pairMinutes = this.pairMinutes(symbol, cut.at);
      return this.tfs.flatMap((tf) => {
        const own = barsAt(builtOn(cut.minutes, tf), tf, cut.at, cut.minutes);
        if (!own.length) return [];
        const pairs = pairsOf(symbol).map((s) => {
          const minutes = pairMinutes.get(s);
          return minutes ? barsAt(builtOn(minutes, tf), tf, cut.at, minutes) : [];
        });
        const panel = buildPanel(tf, own, pairs, now, this.candles);
        return panel ? [panel] : [];
      });
    }
    return this.tfs.flatMap((tf) => {
      const own = tailBars(this.feed, symbol, tf, PANEL_TAIL);
      if (!own?.length) return [];
      const pairs = pairsOf(symbol).map((s) => tailBars(this.feed, s, tf, PANEL_TAIL) ?? []);
      const panel = buildPanel(tf, own, pairs, now, this.candles);
      return panel ? [panel] : [];
    });
  }
  close(): void {
    for (const stop of this.held.values()) stop();
    this.held.clear();
    this.replay = null;
  }
}
