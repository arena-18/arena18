import type { ChartPalette, IndicatorContext } from "@/lib/indicators/types";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar, Timeframe } from "@/lib/market/types";

export const palette: ChartPalette = {
  text: "#111111",
  muted: "#777777",
  background: "#ffffff",
  candleUpBody: "#ffffff",
  candleUpBorder: "#111111",
  candleDownBody: "#111111",
  candleDownBorder: "#111111",
};

/** Unix seconds for a New York wall-clock time in September 2026 (UTC-4). */
export function et(day: number, hour: number, minute = 0): number {
  return Date.UTC(2026, 8, day, hour + 4, minute) / 1000;
}

/**
 * Flat 5-minute bars at `base` for whole New York days, with chosen bars
 * overridden. Keys are "day hh:mm" in New York time.
 */
export function flatBars(
  days: number[],
  base: number,
  overrides: Record<string, Partial<Bar>> = {},
): Bar[] {
  const bars: Bar[] = [];
  for (const day of days) {
    for (let minute = 0; minute < 1440; minute += 5) {
      const hour = Math.floor(minute / 60);
      const key = `${day} ${String(hour).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
      bars.push({
        time: et(day, hour, minute % 60),
        open: base,
        high: base,
        low: base,
        close: base,
        volume: 100,
        ...overrides[key],
      });
    }
  }
  return bars;
}

export function context(bars: Bar[], symbol = "NQ", timeframe: Timeframe = "5m"): IndicatorContext {
  return { bars, timeframe, symbol: getSymbol(symbol), palette };
}
