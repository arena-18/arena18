"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { TradeChart } from "@/components/chart/tradeChart";
import type { ClosedTrade, Position } from "@/lib/broker/types";
import { putScreenshots } from "@/lib/journal/screenshots";
import { entryPicture, exitPicture, paperPictures } from "@/lib/journal/tradePictures";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { barWallClock, etOffsetSeconds, formatClock, formatMonthDay } from "@/lib/market/time";
import { getRuntime } from "@/lib/runtime";

// The journal's pictures of paper trades (4 Dec 2026): the chart showing the market as a position opens, and again as
// it closes, kept under the trade's picture key (tradePictures.ts). Taken a moment after the fill so its marks are
// drawn. Only from a chart showing that market (the one worked on first); none while the Trade page replays the past,
// where practice trades are kept nowhere.

/** After the fill, for the chart to draw it */
const SETTLE_MS = 600;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Thu 4 Dec 10:14", New York time, from unix seconds */
export function pictureWhen(seconds: number): string {
  const d = new Date((seconds + etOffsetSeconds(seconds)) * 1000);
  return `${WEEKDAYS[d.getUTCDay()]} ${formatMonthDay(barWallClock(seconds, "1m"))} ${formatClock(barWallClock(seconds, "1m"))}`;
}

/** A chart's picture a moment from now, once the fill is drawn, kept under `id` */
export function snapLater(chart: TradeChart, id: string, caption: (tf: string) => string): void {
  setTimeout(() => {
    const image = chart.picture(caption(chart.shownTimeframe()));
    if (image) void putScreenshots([{ id, image }]);
  }, SETTLE_MS);
}

function snap(charts: readonly (TradeChart | null)[], active: number, symbol: string, caption: (tf: string) => string): string | null {
  const chart = charts[active]?.shownSymbol() === symbol ? charts[active] : charts.find((c) => c?.shownSymbol() === symbol);
  if (!chart) return null;
  return chart.picture(caption(chart.shownTimeframe()));
}

export function useTradePictures(charts: RefObject<(TradeChart | null)[]>, active: number, replaying: boolean): void {
  const live = useRef({ active, replaying });
  live.current = { active, replaying };

  useEffect(() => {
    const { broker } = getRuntime();
    let open = new Map<string, Position>(Object.entries(broker.getState().positions));
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (work: () => void) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        work();
      }, SETTLE_MS);
      timers.add(timer);
    };
    const keep = (id: string, image: string | null) => {
      if (image) void putScreenshots([{ id, image }]);
    };

    // A position that was not open before (or reopened since) is a trade going in
    const offState = broker.subscribe(() => {
      const now = new Map<string, Position>(Object.entries(broker.getState().positions));
      for (const [symbol, position] of now) {
        if (open.get(symbol)?.openedAt === position.openedAt || live.current.replaying) continue;
        const info = getSymbol(symbol);
        later(() =>
          keep(
            entryPicture(paperPictures(symbol, position.openedAt)),
            snap(
              charts.current ?? [],
              live.current.active,
              symbol,
              (tf) =>
                `${symbol} ${tf} · ${position.qty > 0 ? "Long" : "Short"} ${Math.abs(position.qty)} in at ${formatPrice(position.avgPrice, info)} · ${pictureWhen(Math.floor(position.openedAt / 1000))}`,
            ),
          ),
        );
      }
      open = now;
    });

    const offClosed = broker.onTradeClosed((trade: ClosedTrade) => {
      if (live.current.replaying) return;
      const info = getSymbol(trade.symbol);
      const sign = trade.pnl > 0 ? "+" : trade.pnl < 0 ? "−" : "";
      later(() =>
        keep(
          exitPicture(paperPictures(trade.symbol, trade.entryTime)),
          snap(
            charts.current ?? [],
            live.current.active,
            trade.symbol,
            (tf) =>
              `${trade.symbol} ${tf} · ${trade.side === "long" ? "Long" : "Short"} ${trade.qty} out at ${formatPrice(trade.exitPrice, info)} · ${sign}$${Math.abs(trade.pnl).toFixed(2)} · ${pictureWhen(Math.floor(trade.exitTime / 1000))}`,
          ),
        ),
      );
    });

    return () => {
      offState();
      offClosed();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [charts]);
}
