"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { TradeChart, type ChartCallbacks, type ChartPhase, type ChartView } from "@/components/chart/tradeChart";
import type { ChartHint } from "@/components/chart/indicatorPaint";
import { levelAt } from "@/lib/alerts/alerts";
import { removeAlerts, saveAlert, useAlerts } from "@/lib/alerts/client";
import { alertable, lineMoved, lineTarget } from "@/lib/alerts/fromDrawing";
import { drawingsKey, useDrawingPrefs, useDrawings } from "@/lib/drawings/store";
import { useOlderBars, useReplayMinutes, type HistorySource } from "@/lib/market/replayHistory";
import {
  changeIndicator,
  indicatorsOf,
  indicatorStore,
  removeIndicator,
  requestIndicatorEdit,
  toggleFolded,
  useIndicatorSettings,
} from "@/lib/indicators/chartIndicators";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import type { Pane } from "@/lib/market/workspace";
import { getRuntime } from "@/lib/runtime";
import { chartZoom, withZoom, zoomOf } from "@/lib/chartZoom";
import { chartLook, lookStyle, newsLinesOn, newsPrefsOf } from "@/lib/chartLook";
import { useNewsMoments, useWallClock } from "@/components/chart/newsStore";
import { newsInView } from "@/components/chart/newsLayer";
import { NewsCallouts, NewsChip } from "@/components/chart/NewsParts";
import { panelCandlesOf } from "@/lib/htf/panels";
import { BOOM_ID } from "@/lib/indicators/boom";
import { usePersistentStore } from "@/lib/persistentStore";
import { onThemeChange } from "@/lib/theme";
import { useFinishedTrades } from "./finishedTrades";
import { markupBoxes, markupStage, useMarkup } from "@/components/share/markupSession";

// One chart of the Trade screen. Each shows its market on its timeframe with its drawings; only the chart worked on
// trades (its box, order lines and fills) and edits drawings. A press on another makes it the one worked on.

/** What the page hears from its charts: the trading ones only from the chart worked on */
export interface PaneHooks extends Pick<ChartCallbacks, "onBox" | "orderDragTitle" | "orderDragOthers" | "onOrderMove" | "onOrderClose" | "onPriceMenu"> {
  onPhase(phase: ChartPhase): void;
  onLast(bar: Bar | null, change: number | null): void;
  /** The trader's pointer on a chart, for the others to follow */
  onPointer(slot: number, moment: number | null, price: number | null): void;
  /** The trader moved a chart's view, for the others to follow */
  onView(slot: number, view: ChartView): void;
  /** A chart's candles are in, or its size changed: one not worked on takes the view of the one that is */
  onReady(slot: number): void;
}

interface Props {
  slot: number;
  pane: Pane;
  active: boolean;
  /** More than one chart on screen: the one worked on is outlined, its legend fuller */
  several: boolean;
  hooks: RefObject<PaneHooks>;
  onChart(slot: number, chart: TradeChart | null): void;
  /** The box the selected drawing's bar and written words go over, while this chart is worked on */
  onOverlay(slot: number, element: HTMLElement | null): void;
  onActivate(slot: number): void;
  /** The higher-timeframe panels' timeframes, or null for none */
  htf: Timeframe[] | null;
  /** Candles each higher-timeframe panel shows */
  htfCandles?: number;
  /** The rewind's moment while the Trade page replays the past (every chart at it), else null */
  replayAt: number | null;
  /** A chart's own 1-minute history, for the rewind's earliest moment: told once its minutes are in */
  onMinutes?(slot: number, symbol: string, minutes: Bar[] | null): void;
  /** Fills the charts' space (others kept running behind it), or put back; absent with one chart on screen */
  onFill?(slot: number): void;
  /** This chart fills the charts' space now */
  filled?: boolean;
  /** Where a replay's minutes come from: the feed's, the kept ones, or either (replayHistory.ts); the feed's when absent */
  history?: HistorySource;
  /** Whose drawings it shows: "live" on the Trade page, a backtest run's own (`bt:<id>`); alerts only on live charts */
  drawingsScope?: string;
  className?: string;
}

export function ChartPane({
  slot,
  pane,
  active,
  several,
  hooks,
  onChart,
  onOverlay,
  onActivate,
  htf,
  htfCandles,
  replayAt,
  onMinutes,
  history = "feed",
  drawingsScope = "live",
  onFill,
  filled = false,
  className = "",
}: Props) {
  const { symbol, timeframe } = pane;
  const info = getSymbol(symbol);
  const holder = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<TradeChart | null>(null);
  const [phase, setPhase] = useState<ChartPhase>({ state: "loading" });
  const [last, setLast] = useState<{ bar: Bar | null; change: number | null }>({ bar: null, change: null });
  const [hover, setHover] = useState<Bar | null>(null);
  const [again, setAgain] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const fillRef = useRef(onFill);
  fillRef.current = onFill;
  const drawings = useDrawings(drawingsKey(symbol, drawingsScope));
  const liveCharts = drawingsScope === "live";
  const prefs = useDrawingPrefs();
  const indicatorSettings = useIndicatorSettings();
  const legend = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<ChartHint | null>(null);
  const [failing, setFailing] = useState<{ name: string; message: string } | null>(null);
  // Bumped each time the indicators are worked out, so the legend reads their values again
  const [computed, setComputed] = useState(0);

  useEffect(() => {
    if (!holder.current) return;
    const hook = () => hooks.current;
    const mine = () => activeRef.current;
    const made = new TradeChart(holder.current, getRuntime().feed, {
      onPhase: (p) => {
        setPhase(p);
        if (mine()) hook().onPhase(p);
        if (p.state === "ready") hook().onReady(slot);
      },
      onLast: (bar, change) => {
        setLast({ bar, change });
        if (mine()) hook().onLast(bar, change);
      },
      onHover: setHover,
      onBox: (box) => mine() && hook().onBox(box),
      orderDragTitle: (key, at, snap) => hook().orderDragTitle(key, at, snap),
      orderDragOthers: (key, at) => hook().orderDragOthers?.(key, at) ?? [],
      onOrderMove: (key, at) => mine() && hook().onOrderMove(key, at),
      onOrderClose: (key) => mine() && hook().onOrderClose?.(key),
      // A finished trade put away from its header's × (only the day's own on the Trade page have one)
      onTradeBoxClose: (key: string) => doneRef.current.putAway(key),
      onPriceMenu: (ask) => mine() && hook().onPriceMenu?.(ask),
      onPointer: (moment, price) => hook().onPointer(slot, moment, price),
      onView: (view) => hook().onView(slot, view),
      onResize: () => hook().onReady(slot),
      onHint: setHint,
      onIndicatorError: setFailing,
      onFoldTable: (key) => indicatorStore.set((s) => ({ ...s, folded: toggleFolded(s.folded, key) })),
      onIndicators: () => setComputed((n) => n + 1),
      onBlankDoubleClick: () => fillRef.current?.(slot),
      zoomOf: (tf) => zoomOf(chartZoom.get(), tf, slot),
      onZoom: (tf, change) => chartZoom.set((s) => withZoom(s, tf, slot, change)),
    });
    setChart(made);
    onChart(slot, made);
    onOverlay(slot, box.current);
    const stop = onThemeChange(() => made.applyTheme());
    return () => {
      stop();
      onChart(slot, null);
      onOverlay(slot, null);
      setChart(null);
      made.destroy();
    };
    // Made once for the slot; the hooks are read through their ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot]);

  // The grid behind the candles, as picked in the Charts menu
  const look = usePersistentStore(chartLook);
  useEffect(() => {
    chart?.setGrid(look.grid);
  }, [chart, look.grid]);
  // The chart's style (Chart style in the Charts menu): candles, price line, background, grid, crosshair, text
  const style = lookStyle(look);
  const styleKey = JSON.stringify(style);
  useEffect(() => {
    chart?.setStyle(style);
    // By what it says, not the object's identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, styleKey]);

  // Boom° draws its own higher-timeframe panels: the chart's step aside while they show, so the two never stack
  const boomPanels = indicatorsOf(indicatorSettings, slot).some((i) => i.definitionId === BOOM_ID && i.visible && i.params.hidePanels !== true);
  const panels = boomPanels ? null : htf;
  const htfKey = `${panels ? panels.join(",") : "off"}:${htfCandles ?? ""}`;
  useEffect(() => {
    chart?.setHtf(panels, panelCandlesOf(htfCandles));
    // By its timeframes, not the list's identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, htfKey]);

  // Live, or in the rewind each chart is built from its market's 1-minute history up to the moment
  const replaying = replayAt !== null;
  // The day's finished trades in this market stay up on a live chart (finishedTrades.ts); the rewind and a backtest
  // draw their own
  const done = useFinishedTrades(info, liveCharts && !replaying);
  const doneRef = useRef(done);
  doneRef.current = done;
  // A trade being marked up for its share cards (markupSession.ts) is drawn on its market's charts as the replay stands
  const marking = useMarkup();
  const markStage = marking && replayAt !== null && symbol === marking.trade.symbol ? markupStage(marking.trade, replayAt) : null;
  const markedTrade = markStage ? marking!.trade : null;
  const marked = useMemo(() => (markedTrade && markStage ? markupBoxes(markedTrade, info, markStage) : null), [markedTrade, markStage, info]);
  useEffect(() => {
    if (marked) chart?.setDoneBoxes(marked, false);
    else chart?.setDoneBoxes(done.boxes);
  }, [chart, done.boxes, marked]);
  // The feed's minutes while they reach the moment, else the kept window around its day (an old day of a backtest)
  const { minutes, error: minutesError } = useReplayMinutes(replaying ? symbol : null, replayAt, history);
  // A daily or hourly chart's bars from before those minutes, joined on (null while they load)
  const older = useOlderBars(replaying ? symbol : null, timeframe, minutes?.[0]?.time ?? null, history);
  const replayRef = useRef(replayAt);
  replayRef.current = replayAt;
  useEffect(() => {
    onMinutes?.(slot, symbol, replaying ? minutes : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot, symbol, replaying, minutes]);
  useEffect(() => {
    setLast({ bar: null, change: null });
    if (activeRef.current) hooks.current.onLast(null, null);
    if (!replaying) chart?.show(symbol, timeframe);
    else if (minutes && older && replayRef.current !== null) chart?.showReplay(symbol, timeframe, minutes, replayRef.current, history, older);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, symbol, timeframe, again, replaying, minutes, older]);
  useEffect(() => {
    if (replayAt !== null) chart?.replayTo(replayAt);
  }, [chart, replayAt]);

  // The page hears this chart's state as soon as it is the one worked on
  useEffect(() => {
    if (!active) return;
    hooks.current.onPhase(phase);
    hooks.current.onLast(last.bar, last.change);
    // Only on becoming the one worked on; after that its callbacks report
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Its drawings, shown whether worked on or not; a chart not worked on has no tool and edits nothing
  useEffect(() => {
    chart?.setDrawings(drawings);
  }, [chart, drawings]);
  useEffect(() => {
    if (chart && !active) chart.setDrawingTool("cursor", { ...prefs, keepTool: false });
  }, [chart, active, prefs]);

  // Its market's alerts on the chart; a trend line's where it is this minute
  const alertsState = useAlerts();
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((m) => m + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!chart) return;
    const now = Date.now() / 1000;
    const levels = alertsState.alerts.flatMap((a) => {
      if (!liveCharts || !a.active || a.symbol !== symbol) return [];
      const price = levelAt(a.target, now);
      return price === null ? [] : [{ price, title: "Alert" }];
    });
    chart.setAlertLines(levels);
  }, [chart, alertsState.alerts, symbol, minute, liveCharts]);

  // A line's alert follows the line: moved with it, deleted with it. From the chart worked on only, so it is sent once
  const ownKey = drawingsKey(symbol, drawingsScope);
  useEffect(() => {
    if (!liveCharts || !active || !alertsState.loaded) return;
    const timer = setTimeout(() => {
      const gone: string[] = [];
      for (const a of alertsState.alerts) {
        const target = a.target;
        if (target.kind !== "line" || target.drawingsKey !== ownKey) continue;
        const d = drawings.find((x) => x.id === target.drawingId);
        if (!d || !alertable(d)) gone.push(a.id);
        else if (lineMoved(target, d)) {
          const moved = lineTarget(d, ownKey);
          if (moved) void saveAlert({ ...a, target: moved });
        }
      }
      if (gone.length) void removeAlerts(gone);
    }, 400);
    return () => clearTimeout(timer);
  }, [active, drawings, alertsState.alerts, alertsState.loaded, ownKey, liveCharts]);

  // Its indicators and which of their tables are folded
  // (while a trade is marked up for its share cards the charts are clean unless its Indicators switch is on: each
  // indicator kept as it is and only not drawn, so the legend and the settings stay as they were)
  const own = indicatorsOf(indicatorSettings, slot);
  const bare = !!marking?.clean && replayAt !== null;
  const indicators = useMemo(() => (bare ? own.map((i) => ({ ...i, visible: false })) : own), [bare, own]);
  const indicatorsKey = JSON.stringify(indicators);
  useEffect(() => {
    chart?.setIndicators(indicators);
    // By what they are, not the list's identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, indicatorsKey]);
  const foldedKey = indicatorSettings.folded.join("|");
  useEffect(() => {
    chart?.setFoldedTables(new Set(indicatorSettings.folded));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, foldedKey]);

  // Indicator tables at the top left sit under the legend
  useEffect(() => {
    const node = legend.current;
    if (!chart || !node) return;
    const tell = () => chart.setLegendBox(node.offsetLeft + node.offsetWidth, node.offsetTop + node.offsetHeight);
    tell();
    const watch = new ResizeObserver(tell);
    watch.observe(node);
    return () => watch.disconnect();
  }, [chart]);

  // US red news: by the replay's moment in one, else the wall clock
  const news = newsPrefsOf(look);
  const allNews = useNewsMoments();
  const wall = useWallClock();
  const newsNow = replayAt ?? wall;
  // The year's around the chart's moment, re-picked once a day of moving through it
  const newsDay = Math.floor(newsNow / 86_400);
  const nearNews = useMemo(() => (newsDay ? newsInView(allNews, newsDay * 86_400) : []), [allNews, newsDay]);
  const linesOn = news.lines !== "off" && newsLinesOn(news.lines, timeframeSeconds(timeframe));
  useEffect(() => {
    chart?.setNews(linesOn ? nearNews : [], newsNow || null);
  }, [chart, linesOn, nearNews, newsNow]);

  const shown = hover ?? last.bar;
  const price = (value: number) => formatPrice(value, info);
  // Read again as the indicators are worked out (`computed`) and as the pointer moves (`hover`)
  void computed;
  const legendRows = chart ? chart.indicatorLegend(hover ? hover.time : null) : [];
  const editIndicator = (instanceId: string) => {
    if (!active) onActivate(slot);
    // After the Indicators menu has moved to this chart
    setTimeout(() => requestIndicatorEdit(slot, instanceId), 0);
  };

  return (
    <div
      ref={box}
      className={`group/pane min-h-0 min-w-0 bg-surface ${filled ? "absolute inset-0 z-30" : `relative ${className}`}`}
      onPointerDownCapture={() => !active && onActivate(slot)}
      data-chart-slot={slot}
    >
      <div ref={holder} className="absolute inset-0" />
      {several && active && !filled && <div className="pointer-events-none absolute inset-0 z-10 border border-accent/70" aria-hidden />}
      {onFill && (
        <button
          type="button"
          onClick={() => onFill(slot)}
          title={filled ? "Put the charts back (M, or double-click the chart)" : "Fill the space with this chart (M, or double-click the chart)"}
          aria-label={filled ? "Put the charts back" : "Fill the space with this chart"}
          aria-pressed={filled}
          className={`absolute top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded border border-line bg-surface/90 text-muted hover:text-text ${
            filled ? "" : "opacity-0 group-hover/pane:opacity-100 focus-visible:opacity-100"
          }`}
          style={{ right: (chart?.scaleWidth() ?? 56) + 6 }}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            {filled ? <path d="M6.5 2.5v4h-4M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 13.5v-4h4" /> : <path d="M2.5 6V2.5H6M10 2.5h3.5V6M2.5 10v3.5H6M13.5 10v3.5H10" />}
          </svg>
        </button>
      )}
      <div ref={legend} className="pointer-events-none absolute left-3 top-2 z-10 flex max-w-[calc(100%-5rem)] flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[11px]">
        <span className={`font-semibold ${several && !active ? "text-muted" : ""}`}>
          {symbol} <span className="font-normal text-muted">{several ? `· ${timeframe}` : `· ${info.name} · ${timeframe}`}</span>
        </span>
        {shown && (
          <span className="tabular font-mono text-muted">
            O <b className="font-medium text-text">{price(shown.open)}</b> H <b className="font-medium text-text">{price(shown.high)}</b> L{" "}
            <b className="font-medium text-text">{price(shown.low)}</b> C <b className="font-medium text-text">{price(shown.close)}</b>
          </span>
        )}
        {last.change !== null && (
          <span className={`tabular font-mono ${last.change >= 0 ? "text-gain" : "text-loss"}`} title="Since the 18:00 ET open">
            {last.change >= 0 ? "+" : "−"}
            {Math.abs(last.change * 100).toFixed(2)}%
          </span>
        )}
        {news.chip && (active || !several) && <NewsChip moments={nearNews} now={newsNow} replay={replayAt !== null} />}
        {done.hidden && (
          <button
            type="button"
            onClick={done.show}
            title="Today's finished trades in this market are not all shown. Press to show them again (X shows and hides them all)"
            className="pointer-events-auto rounded border border-line bg-surface/90 px-1.5 text-muted hover:text-text"
          >
            {done.hidden} · Show
          </button>
        )}
        {legendRows.length > 0 && (
          <ul className="flex basis-full flex-col items-start gap-px">
            {legendRows.map((row) => (
              <IndicatorRow
                key={row.instanceId}
                row={row}
                brief={several && !active}
                onVisible={() => indicatorStore.set((s) => ({ ...s, charts: changeIndicator(s.charts, slot, row.instanceId, { visible: !row.visible }) }))}
                onEdit={() => editIndicator(row.instanceId)}
                onRemove={() => indicatorStore.set((s) => ({ ...s, charts: removeIndicator(s.charts, slot, row.instanceId) }))}
              />
            ))}
          </ul>
        )}
      </div>
      {failing && (
        <p
          className="pointer-events-none absolute bottom-2 left-3 z-10 max-w-[80%] truncate rounded bg-surface/90 px-1.5 py-0.5 text-[11px] text-loss"
          title={failing.message}
        >
          {failing.name} could not be worked out: {failing.message}
        </p>
      )}
      {hint && <HintCard hint={hint} />}
      {news.callout && active && <NewsCallouts moments={nearNews} now={newsNow} replay={replayAt !== null} sound={news.sound} />}
      {replaying && !minutes && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-surface/70 text-xs text-muted">
          {minutesError ?? `Loading ${symbol}'s minutes for the replay…`}
        </div>
      )}
      {phase.state === "loading" && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-xs text-muted">
          Loading {symbol} · {timeframe}…
        </div>
      )}
      {phase.state === "error" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-surface px-4 text-center">
          <p className="max-w-sm text-sm">{phase.message}</p>
          <button type="button" onClick={() => setAgain((n) => n + 1)} className="rounded-md border border-line px-3 py-1 text-xs font-medium">
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

type LegendRow = ReturnType<TradeChart["indicatorLegend"]>[number];

/** One indicator in the legend: its name and settings, its values at the bar under the pointer, and on hover its eye,
 * settings and ×. On a chart not worked on among several, its name only. */
function IndicatorRow({ row, brief, onVisible, onEdit, onRemove }: { row: LegendRow; brief: boolean; onVisible(): void; onEdit(): void; onRemove(): void }) {
  const button = "flex h-4 w-4 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text";
  return (
    <li className="group pointer-events-auto -mx-1 flex max-w-full items-center gap-1.5 rounded bg-surface/70 px-1 leading-4 hover:bg-surface">
      <span className={`shrink-0 ${row.visible ? "" : "text-muted line-through decoration-muted/60"}`}>{row.name}</span>
      {!brief && row.summary && <span className="truncate text-muted">{row.summary}</span>}
      {!brief && row.visible && row.values.length > 0 && (
        <span className="tabular flex shrink-0 gap-1.5 font-mono">
          {row.values.map((v, i) => (
            <span key={i} style={{ color: v.color }} title={v.title}>
              {v.text}
            </span>
          ))}
        </span>
      )}
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
        <button type="button" className={button} title={row.visible ? "Hide" : "Show"} aria-label={`${row.visible ? "Hide" : "Show"} ${row.name}`} onClick={onVisible}>
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
            <circle cx="8" cy="8" r="2" />
            {!row.visible && <path d="M2.5 13.5 13.5 2.5" />}
          </svg>
        </button>
        <button type="button" className={button} title="Settings" aria-label={`Settings for ${row.name}`} onClick={onEdit}>
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
            <path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" />
            <circle cx="10.5" cy="4.5" r="1.5" />
            <circle cx="5.5" cy="11.5" r="1.5" />
          </svg>
        </button>
        <button type="button" className={`${button} hover:text-loss`} title="Remove" aria-label={`Remove ${row.name}`} onClick={onRemove}>
          ×
        </button>
      </span>
    </li>
  );
}

/** An indicator label's hint, beside the label and kept on the chart */
function HintCard({ hint }: { hint: ChartHint }) {
  const [title, ...rest] = hint.lines;
  const width = 280;
  const left = Math.max(4, Math.min(hint.right + 8, hint.paneWidth - width - 4));
  const below = hint.bottom + 8;
  const top = below + 160 > hint.paneHeight ? Math.max(4, hint.top - 8 - Math.min(160, 16 * hint.lines.length + 16)) : below;
  return (
    <div
      className="pointer-events-none absolute z-20 rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] leading-snug shadow-md"
      style={{ left, top, width }}
    >
      <p className="font-semibold">{title}</p>
      {rest.map((line, i) => (
        <p key={i} className="text-muted">
          {line}
        </p>
      ))}
    </div>
  );
}
