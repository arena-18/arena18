import { describe, expect, it } from "vitest";
import { candleCloseAt, formatCountdown, marketOpen, periodOf, tfLabel, tfSeconds } from "@/lib/market/periods";
import { et } from "./helpers";

describe("higher-timeframe periods", () => {
  it("counts intraday bars from the 18:00 session open", () => {
    expect(periodOf(et(29, 9, 45), "4h")).toEqual({ start: et(29, 6), close: et(29, 10) });
    expect(periodOf(et(29, 9, 45), "90m")).toEqual({ start: et(29, 9), close: et(29, 10, 30) });
    expect(periodOf(et(29, 9, 45), "6h")).toEqual({ start: et(29, 6), close: et(29, 12) });
    expect(periodOf(et(29, 9, 45), "15m")).toEqual({ start: et(29, 9, 45), close: et(29, 10) });
  });

  it("restarts odd-length bars at each session open", () => {
    // 7h bars: 18:00, 01:00, 08:00, 15:00, then the next session at 18:00
    expect(periodOf(et(29, 9, 45), "7h")).toEqual({ start: et(29, 8), close: et(29, 15) });
    // The last bar of the day is cut short by the 17:00 close
    expect(periodOf(et(29, 16), "7h")).toEqual({ start: et(29, 15), close: et(29, 17) });
    expect(periodOf(et(29, 18, 5), "7h")).toEqual({ start: et(29, 18), close: et(30, 1) });
  });

  it("closes periods at 17:00, when trading stops, not at the 18:00 reopen", () => {
    // Matches TradingView: at 14:01 both the daily and the 4h candle had 2h 58m left
    expect(periodOf(et(29, 14, 1), "D")?.close).toBe(et(29, 17));
    expect(periodOf(et(29, 14, 1), "4h")).toEqual({ start: et(29, 14), close: et(29, 17) });
    expect(periodOf(et(29, 14, 1), "1h")).toEqual({ start: et(29, 14), close: et(29, 15) });
    expect(periodOf(et(29, 9, 45), "W")?.close).toBe(et(34, 17));
  });

  it("opens the day at 18:00 the evening before, or at midnight when asked", () => {
    expect(periodOf(et(29, 9, 45), "D")).toEqual({ start: et(28, 18), close: et(29, 17) });
    expect(periodOf(et(29, 19), "D")).toEqual({ start: et(29, 18), close: et(30, 17) });
    expect(periodOf(et(29, 19), "D", "midnight")).toEqual({ start: et(29, 0), close: et(30, 0) });
  });

  it("opens the week on Sunday evening", () => {
    // 29 Sep 2026 is a Tuesday
    expect(periodOf(et(29, 9, 45), "W")?.start).toBe(et(27, 18));
    expect(periodOf(et(27, 18), "W")?.start).toBe(et(27, 18));
    expect(periodOf(et(27, 17, 55), "W")?.start).toBe(et(20, 18));
  });

  it("opens the month with its first trade date", () => {
    const september = periodOf(et(29, 9, 45), "M")!;
    expect(september.start).toBe(Date.UTC(2026, 7, 31, 22) / 1000); // 31 Aug 18:00 ET
    expect(periodOf(et(29, 9, 45), "3M")!.start).toBe(Date.UTC(2026, 5, 30, 22) / 1000);
  });

  it("labels and measures timeframes", () => {
    expect(["15m", "90m", "1h", "240m", "D", "W", "3M"].map(tfLabel)).toEqual(
      ["15m", "90m", "1H", "4H", "1D", "1W", "3M"],
    );
    expect(tfSeconds("90m")).toBe(5400);
    expect(tfSeconds("4h")).toBe(14_400);
    expect(tfSeconds("nonsense")).toBeNull();
    expect(periodOf(et(29, 9), "nonsense")).toBeNull();
  });
});

describe("the countdown to the candle's close", () => {
  // September 2026: the 25th is a Friday, the 29th a Tuesday
  it("counts to the close of the candle trading now", () => {
    expect(candleCloseAt(et(29, 9, 42) + 30, "5m")).toBe(et(29, 9, 45));
    expect(candleCloseAt(et(29, 9, 42), "1m")).toBe(et(29, 9, 43));
    expect(candleCloseAt(et(29, 16, 30), "1h")).toBe(et(29, 17));
  });

  it("ends the day's last candle at 17:00, when trading stops, not at the 18:00 reopen", () => {
    expect(candleCloseAt(et(29, 15), "4h")).toBe(et(29, 17));
    expect(candleCloseAt(et(29, 10), "1D")).toBe(et(29, 17));
    // After the 18:00 open the daily candle is the next trade date's
    expect(candleCloseAt(et(29, 19), "1D")).toBe(et(30, 17));
  });

  it("shows nothing while the market is shut", () => {
    expect(marketOpen(et(29, 17, 30))).toBe(false);
    expect(candleCloseAt(et(29, 17, 30), "5m")).toBeNull();
    expect(marketOpen(et(25, 17, 1))).toBe(false);
    expect(marketOpen(et(26, 12))).toBe(false);
    expect(marketOpen(et(27, 17, 59))).toBe(false);
    expect(candleCloseAt(et(27, 18), "5m")).toBe(et(27, 18, 5));
    expect(marketOpen(et(25, 16, 59))).toBe(true);
  });

  it("reads the time left the way a chart shows it", () => {
    expect(formatCountdown(42)).toBe("0:42");
    expect(formatCountdown(245)).toBe("4:05");
    expect(formatCountdown(3845)).toBe("1:04:05");
    expect(formatCountdown(0.2)).toBe("0:01");
    expect(formatCountdown(-3)).toBe("0:00");
  });
});
