import { describe, expect, it } from "vitest";
import { partCandles, readDayCandle } from "@/lib/market/dayCandle";
import { periodOf } from "@/lib/market/periods";
import type { Bar } from "@/lib/market/types";

// Wed 25 Nov 2026's trading day opens Tue 24 Nov 18:00 New York (23:00 UTC)
const OPEN = Date.UTC(2026, 10, 24, 23, 0) / 1000;
const bar = (minutes: number, open: number, high: number, low: number, close: number): Bar => ({ time: OPEN + minutes * 60, open, high, low, close, volume: 1 });

describe("the daily candle on a key's 4H candles", () => {
  // 5m bars from 18:00 to 11:40: up to 03:10, down to 10:15
  const bars: Bar[] = [];
  for (let m = 0; m <= 1060; m += 5) {
    const mid = m <= 550 ? 100 + m / 10 : m <= 975 ? 155 - (m - 550) / 5 : 70 + (m - 975) / 10;
    bars.push(bar(m, mid, mid + 1, mid - 1, mid + 0.5));
  }
  const fourH = partCandles(bars, 300, 14_400, (t) => periodOf(t, "4h"));

  it("counts them from 18:00, the 10:00 one forming", () => {
    expect(fourH).not.toBeNull();
    const hours = fourH!.map((c) => new Date(c.start * 1000).toLocaleTimeString("en-US", { hour: "2-digit", hour12: false, timeZone: "America/New_York" }));
    expect(hours).toEqual(["18", "22", "02", "06", "10"]);
    expect(fourH!.map((c) => c.forming)).toEqual([false, false, false, false, true]);
  });

  it("puts the day's high in the 02:00 and its low in the 10:00", () => {
    const day = readDayCandle(bars)!;
    expect(fourH![2].high).toBe(day.high);
    expect(fourH![4].low).toBe(day.low);
    expect(fourH![0].open).toBe(day.open);
    expect(fourH![4].close).toBe(day.close);
  });

  it("makes none from bars that do not fit a 4H whole", () => {
    expect(partCandles(bars, 3 * 3600, 14_400, (t) => periodOf(t, "4h"))).toBeNull();
    expect(partCandles(bars, 6 * 3600, 14_400, (t) => periodOf(t, "4h"))).toBeNull();
  });
});
