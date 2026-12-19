import { describe, expect, it } from "vitest";
import { barAtMoment, momentAt } from "@/lib/market/crosshairTime";
import { sharesPrice } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";

const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
// 5m bars at 14:00, 14:05, 14:10 UTC on a Tuesday
const T = Date.UTC(2026, 8, 29, 14, 0) / 1000;
const fives = [bar(T), bar(T + 300), bar(T + 600)];

describe("synced crosshairs", () => {
  it("reads the moment under the pointer, not just the bar", () => {
    // The middle of the 14:05 bar is 14:07:30
    expect(momentAt(fives, 1, "5m")).toBe(T + 450);
    // A fifth of the way across it
    expect(momentAt(fives, 0.7, "5m")).toBe(T + 300 + 0.2 * 300);
    // Right of the last bar the time runs on
    expect(momentAt(fives, 4, "5m")).toBe(T + 600 + 2.5 * 300);
    expect(momentAt(fives, -1, "5m")).toBeNull();
  });

  it("moves a 1m chart minute by minute under a 5m chart", () => {
    const ones = Array.from({ length: 15 }, (_, i) => bar(T + i * 60));
    const at = (logical: number) => barAtMoment(ones, momentAt(fives, logical, "5m")!, "1m", T + 3600);
    expect([0.6, 0.8, 1, 1.2, 1.4].map(at)).toEqual([5, 6, 7, 8, 9]);
  });

  it("keeps the last bar through a quiet minute instead of dropping out", () => {
    // No trade at 14:02 or 14:03
    const gappy = [bar(T), bar(T + 60), bar(T + 240)];
    expect(barAtMoment(gappy, T + 150, "1m", T + 3600)).toBe(1);
    expect(barAtMoment(gappy, T + 200, "1m", T + 3600)).toBe(1);
    expect(barAtMoment(gappy, T + 250, "1m", T + 3600)).toBe(2);
    expect(barAtMoment(gappy, T - 10, "1m", T + 3600)).toBe(-1);
  });

  it("holds the latest bar up to now, and nothing beyond it", () => {
    const now = T + 900;
    // 14:12 is before now: the 14:10 bar is still the one in effect
    expect(barAtMoment(fives, T + 720, "5m", now)).toBe(2);
    // 14:20 is in the future
    expect(barAtMoment(fives, T + 1200, "5m", now)).toBe(-1);
  });

  it("carries the price line only between charts of the same market", () => {
    expect(sharesPrice("MNQ", "MNQ")).toBe(true);
    expect(sharesPrice("NQ", "MNQ")).toBe(true);
    expect(sharesPrice("MES", "ES")).toBe(true);
    expect(sharesPrice("MES", "MNQ")).toBe(false);
    expect(sharesPrice("YM", "M2K")).toBe(false);
  });

  it("follows a daily chart through the trade day, which opens at 18:00 New York the evening before", () => {
    // Trade date 29 Sep 2026 opens 28 Sep 18:00 ET (22:00 UTC); halfway across is 29 Sep 10:00 UTC
    const daily = [bar(Date.UTC(2026, 8, 29) / 1000)];
    expect(momentAt(daily, 0, "1D")).toBe(Date.UTC(2026, 8, 28, 22) / 1000 + 43200);
  });
});
