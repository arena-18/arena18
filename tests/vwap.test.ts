import { describe, expect, it } from "vitest";
import { vwapIndicator, vwapShownOn } from "@/lib/indicators/vwap";
import type { IndicatorContext } from "@/lib/indicators/types";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { palette } from "./helpers";

// TradingView's VWAP bands (24 Oct 2026): the volume-weighted standard deviation of hlc3 since the session's start

// Monday 20 Oct 2026, from 10:00 New York
const at = (minute: number) => Date.UTC(2026, 9, 20, 14, minute) / 1000;
const bar = (minute: number, price: number, volume: number): Bar => ({ time: at(minute), open: price, high: price, low: price, close: price, volume });
const ctx = (bars: Bar[]): IndicatorContext => ({ bars, timeframe: "1m", symbol: getSymbol("MES"), palette });
const line = (out: ReturnType<typeof vwapIndicator.compute>, id: string) => out.lines?.find((l) => l.id === id)?.values;

describe("VWAP's bands", () => {
  // Prices 100, 104 and 102 on volumes 1, 3 and 4: VWAP 102.5 after the third; the variance by volume
  // (1·100² + 3·104² + 4·102²)/8 − 102.5² = 1.75
  const bars = [bar(0, 100, 1), bar(1, 104, 3), bar(2, 102, 4)];

  it("draw the first band one standard deviation either side, on by default", () => {
    const out = vwapIndicator.compute(ctx(bars), vwapIndicator.defaults);
    expect(line(out, "vwap")![2]).toBeCloseTo(102.5, 10);
    expect(line(out, "upper1")![2]).toBeCloseTo(102.5 + Math.sqrt(1.75), 10);
    expect(line(out, "lower1")![2]).toBeCloseTo(102.5 - Math.sqrt(1.75), 10);
    // After one bar the price is the VWAP and the bands sit on it
    expect(line(out, "upper1")![0]).toBe(100);
    expect(line(out, "upper2")).toBeUndefined();
  });

  it("draw #2 and #3 at their multipliers when turned on, in TradingView's colours", () => {
    const out = vwapIndicator.compute(ctx(bars), { ...vwapIndicator.defaults, band2: true, band3: true, mult3: 2.5 });
    expect(line(out, "upper2")![2]).toBeCloseTo(102.5 + 2 * Math.sqrt(1.75), 10);
    expect(line(out, "lower3")![2]).toBeCloseTo(102.5 - 2.5 * Math.sqrt(1.75), 10);
    expect(out.lines?.map((l) => l.color)).toEqual(["#d97706", "#4caf50", "#4caf50", "#808000", "#808000", "#00897b", "#00897b"]);
  });

  it("start again with the VWAP at the 18:00 open", () => {
    const evening = Date.UTC(2026, 9, 20, 22, 0) / 1000;
    const out = vwapIndicator.compute(ctx([...bars, { ...bar(0, 90, 2), time: evening }]), vwapIndicator.defaults);
    expect(line(out, "vwap")![3]).toBe(90);
    expect(line(out, "upper1")![3]).toBe(90);
    expect(out.lines?.find((l) => l.id === "upper1")?.breaks).toEqual([0, 3]);
  });
});

describe("VWAP's timeframes", () => {
  it("show up to 5m by default, and on longer timeframes only when asked", () => {
    expect(vwapIndicator.defaults.showUpTo).toBe("5m");
    expect(["1m", "3m", "5m"].every((tf) => vwapShownOn(tf as never, "5m"))).toBe(true);
    expect(["15m", "1h", "4h", "1D"].some((tf) => vwapShownOn(tf as never, "5m"))).toBe(false);
    expect(vwapShownOn("4h", "all")).toBe(true);
    expect(vwapShownOn("1D", "all")).toBe(false);
    expect(vwapShownOn("3m", "1m")).toBe(false);
  });

  it("draw nothing on a timeframe past the setting", () => {
    const bars = [bar(0, 100, 1), bar(15, 104, 3)];
    expect(vwapIndicator.compute({ ...ctx(bars), timeframe: "15m" }, vwapIndicator.defaults)).toEqual({});
    expect(line(vwapIndicator.compute({ ...ctx(bars), timeframe: "15m" }, { ...vwapIndicator.defaults, showUpTo: "15m" }), "vwap")).toHaveLength(2);
  });
});
