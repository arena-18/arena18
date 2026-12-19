import { describe, expect, it } from "vitest";
import { readDayCandle } from "@/lib/market/dayCandle";
import type { Bar } from "@/lib/market/types";

const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close, volume: 1 });

describe("readDayCandle", () => {
  it("names a day that made its high first OHLC", () => {
    const read = readDayCandle([bar(0, 100, 105, 99, 104), bar(60, 104, 110, 103, 108), bar(120, 108, 108, 90, 92)]);
    expect(read).toMatchObject({ open: 100, high: 110, low: 90, close: 92, highAt: 60, lowAt: 120, profile: "OHLC" });
  });

  it("names a day that made its low first OLHC", () => {
    const read = readDayCandle([bar(0, 100, 101, 95, 96), bar(60, 96, 112, 96, 111)]);
    expect(read?.profile).toBe("OLHC");
  });

  it("reads a bar that made both by its direction", () => {
    expect(readDayCandle([bar(0, 100, 110, 90, 108)])?.profile).toBe("OLHC");
    expect(readDayCandle([bar(0, 100, 110, 90, 92)])?.profile).toBe("OHLC");
  });

  it("keeps the first time an extreme was made", () => {
    const read = readDayCandle([bar(0, 100, 110, 99, 105), bar(60, 105, 110, 98, 100)]);
    expect(read?.highAt).toBe(0);
  });

  it("reads nothing from no bars", () => {
    expect(readDayCandle([])).toBeNull();
  });
});
