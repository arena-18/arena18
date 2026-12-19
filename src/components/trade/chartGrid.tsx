"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ChartView, TradeChart } from "@/components/chart/tradeChart";
import { sharesPrice, type Layout, type Pane } from "@/lib/market/workspace";
import type { Timeframe } from "@/lib/market/types";
import type { HistorySource } from "@/lib/market/replayHistory";
import { ChartPane, type PaneHooks } from "./ChartPane";

// The charts of a workspace as a grid: one to three, each its own market and timeframe, following each other's
// crosshair and view. The Trade page and the Backtest page both lay their charts out with it.

/** The grid each layout sits in, and the first chart's cell in one large and two stacked */
export const GRID: Record<Layout, string> = {
  "1": "grid-cols-1",
  "2": "grid-cols-2",
  "3": "grid-cols-3",
  "2r": "grid-rows-2",
  "3r": "grid-rows-3",
  "1+2": "grid-cols-2 grid-rows-2",
};

/**
 * The charts whose price scales share one width: those one above another, so a moment sits at the same place on each.
 * Charts side by side keep their own (4 Dec 2026: every scale was as wide as MNQ's, about 20px more than MYM's needs).
 */
export function alignedSlots(layout: Layout, shown: readonly number[]): number[] {
  if (layout === "2r" || layout === "3r") return [...shown];
  if (layout === "1+2") return shown.filter((slot) => slot !== 0);
  return [];
}

/** A screen wide enough for several charts; a phone shows the one worked on */
export function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)");
    const read = () => setWide(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return wide;
}

/** What the charts tell each other: the pointer and view of one followed by the rest */
export type Following = Pick<PaneHooks, "onPointer" | "onView" | "onReady">;

/**
 * The charts made for each slot and the boxes they sit in, and how they follow each other: the trader's pointer and
 * view carried to the others (a price only to the same market), and a chart whose candles came in, or whose size
 * changed, taking the view of the one worked on, with every price scale as wide as the widest.
 */
export function useChartGrid(o: { panes: Pane[]; slots: number[]; active: number; sync: boolean; layout: Layout }) {
  const [charts, setCharts] = useState<(TradeChart | null)[]>([null, null, null]);
  const [overlays, setOverlays] = useState<(HTMLElement | null)[]>([null, null, null]);
  const chartsRef = useRef(charts);
  chartsRef.current = charts;
  const live = useRef({ ...o, charts });
  live.current = { ...o, charts };
  const onChart = useCallback((slot: number, made: TradeChart | null) => setCharts((all) => (all[slot] === made ? all : all.map((c, i) => (i === slot ? made : c)))), []);
  const onOverlay = useCallback((slot: number, el: HTMLElement | null) => setOverlays((all) => (all[slot] === el ? all : all.map((e, i) => (i === slot ? el : e)))), []);

  const follow: Following = {
    onPointer: (from: number, moment: number | null, price: number | null) => {
      const { sync, slots, charts: all, panes } = live.current;
      if (!sync || slots.length < 2) return;
      for (const i of slots) if (i !== from) all[i]?.followPointer(moment, price !== null && sharesPrice(panes[from].symbol, panes[i].symbol) ? price : null);
    },
    onView: (from: number, view: ChartView) => {
      const { sync, slots, charts: all } = live.current;
      if (!sync || slots.length < 2) return;
      for (const i of slots) if (i !== from) all[i]?.followView(view);
    },
    // A frame later, once the layout has settled the charts' sizes
    onReady: (slot: number) => {
      const { sync, slots } = live.current;
      if (!sync || slots.length < 2) return;
      requestAnimationFrame(() => {
        const { charts: all, active: on, slots: shown } = live.current;
        const view = all[on]?.view();
        if (!view) return;
        for (const i of slot === on ? shown : [slot]) if (i !== on) all[i]?.followView(view);
        // The price scales of charts one above another as wide as the widest, so a moment sits at the same place on each
        const stacked = alignedSlots(live.current.layout, shown);
        if (stacked.length < 2) return;
        const widest = Math.max(...stacked.map((i) => all[i]?.scaleWidth() ?? 0));
        for (const i of stacked) all[i]?.setScaleMinWidth(widest);
      });
    },
  };

  // Another layout or market: each price scale fits its own prices again, then the widest is shared as the charts settle
  const panesKey = o.slots.map((i) => `${o.panes[i].symbol}:${o.panes[i].timeframe}`).join(",");
  useEffect(() => {
    for (const c of chartsRef.current) c?.setScaleMinWidth(0);
  }, [panesKey, o.layout]);

  return { charts, chartsRef, overlays, onChart, onOverlay, follow };
}

/** The charts themselves, laid out by the layout */
export function ChartGrid(props: {
  panes: Pane[];
  slots: number[];
  active: number;
  layout: Layout;
  wide: boolean;
  hooks: RefObject<PaneHooks>;
  onChart(slot: number, chart: TradeChart | null): void;
  onOverlay(slot: number, el: HTMLElement | null): void;
  onActivate(slot: number): void;
  htf: Timeframe[] | null;
  /** Candles each higher-timeframe panel shows */
  htfCandles?: number;
  replayAt: number | null;
  /** Where a replay's minutes come from (replayHistory.ts) */
  history?: HistorySource;
  /** Whose drawings the charts show: "live" on the Trade page, a run's own in a backtest */
  drawingsScope?: string;
}) {
  const { panes, slots, active, layout, wide } = props;
  const several = wide && slots.length > 1;
  const { filled, fill } = useFilled(several ? slots : [], active, props.onActivate);
  // `isolate`: a chart filling the space lies over the other charts only, never over what the page lays on them
  // (14 Dec 2026: End morning's summary came up under a filled chart, and only a reload, which unfills it, showed it)
  return (
    <div className={`absolute inset-0 isolate grid gap-px bg-line ${wide ? GRID[layout] : "grid-cols-1"}`}>
      {slots.map((slot) => {
        const cell = wide && layout === "1+2" && slot === 0 ? "row-span-2" : "";
        return (
          <Fragment key={slot}>
            {/* The filled chart lies over the others; its cell is kept so the others keep their places and sizes */}
            {filled === slot && <div key="cell" className={`bg-surface ${cell}`} aria-hidden />}
            <ChartPane
              key="chart"
              slot={slot}
              pane={panes[slot]}
              active={slot === active}
              several={slots.length > 1}
              hooks={props.hooks}
              onChart={props.onChart}
              onOverlay={props.onOverlay}
              onActivate={props.onActivate}
              htf={props.htf}
              htfCandles={props.htfCandles}
              replayAt={props.replayAt}
              history={props.history}
              drawingsScope={props.drawingsScope}
              onFill={several ? fill : undefined}
              filled={filled === slot}
              className={cell}
            />
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * One chart filling the charts' space, the others kept running behind it so they come back as they were: a double click
 * on an empty spot of a chart, its corner button, or M (the chart worked on) fills it, and again, M or Esc puts them
 * back. Not saved: a reload shows the layout. Gone when the layout no longer has that chart.
 */
function useFilled(slots: number[], active: number, onActivate: (slot: number) => void) {
  const [filled, setFilled] = useState<number | null>(null);
  const shown = filled !== null && slots.includes(filled) ? filled : null;
  const live = useRef({ shown, active, slots, onActivate });
  live.current = { shown, active, slots, onActivate };
  const fill = useCallback((slot: number) => {
    const { shown: now, slots: on, onActivate: activate } = live.current;
    if (!on.includes(slot)) return;
    if (now === slot) return setFilled(null);
    activate(slot);
    setFilled(slot);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const el = event.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      const { shown: now, active: on, slots: all } = live.current;
      if (event.code === "KeyM" && all.length > 1) {
        event.preventDefault();
        return setFilled(now === null ? on : null);
      }
      if (event.key === "Escape" && now !== null) setFilled(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { filled: shown, fill };
}
