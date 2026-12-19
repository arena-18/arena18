import { describe, expect, it } from "vitest";
import { engagedRead, swingTests } from "@/lib/levels/reactions";
import type { RelevantSwing } from "@/lib/levels/relevantSwings";
import type { Bar } from "@/lib/market/types";

const high: RelevantSwing = { side: 1, price: 100, day: 1 };

// 5m bars on one trading day (14 Oct 2026, from 10:00 ET)
const T0 = Date.UTC(2026, 9, 14, 14, 0) / 1000;
const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: T0 + i * 300, open: o, high: h, low: l, close: c, volume: 0 });

describe("today's tests of a relevant swing", () => {
  it("reads a failure to manipulate: through, opposing candles back to it, straight back through", () => {
    const bars = [
      bar(0, 97, 98, 96.5, 97.8),
      bar(1, 97.8, 99, 97.5, 98.8),
      bar(2, 98.8, 101, 98.6, 100.8), // through 100
      bar(3, 100.8, 100.9, 100.3, 100.4), // opposing
      bar(4, 100.4, 100.5, 99.9, 100.1), // back to the swing
      bar(5, 100.1, 101.6, 100.0, 101.5), // back through the pullback's CISD (100.8)
      bar(6, 101.5, 102, 101.2, 101.8), // forming
    ];
    const tests = swingTests(bars, 300, 6, [high], 20);
    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatchObject({ kind: "ftm", dir: 1, at: T0 + 6 * 300 });
  });

  it("reads a manipulation: through, then a close back inside through the run's CISD", () => {
    const bars = [
      bar(0, 97, 98, 96.5, 97.8),
      bar(1, 97.8, 100.6, 97.6, 100.4), // through 100
      bar(2, 100.4, 101.5, 100.2, 101.2),
      bar(3, 101.2, 101.4, 99.0, 99.2), // back inside, still over the up run's lowest open (97)
      bar(4, 99.2, 99.4, 96.5, 96.8), // under it
      bar(5, 97.2, 97.5, 96.8, 97.0),
    ];
    const tests = swingTests(bars, 300, 5, [high], 20);
    expect(tests[0]).toMatchObject({ kind: "manip", dir: -1 });
  });

  it("keeps the newest when a manipulation fails", () => {
    const bars = [
      bar(0, 99, 99.5, 98.8, 99.4),
      bar(1, 99.4, 100.8, 99.3, 100.6), // through
      bar(2, 100.6, 100.7, 99.5, 99.6), // back inside, under the run's CISD (99.4): a manipulation
      bar(3, 99.6, 99.8, 99.2, 99.3), // the pullback, opposing
      bar(4, 99.3, 101.5, 99.3, 101.4), // straight back through
      bar(5, 101.4, 101.8, 101.2, 101.6),
    ];
    const tests = swingTests(bars, 300, 5, [high], 20);
    expect(tests[0]).toMatchObject({ kind: "ftm", dir: 1 });
  });

  it("ignores a pullback that went deep back inside", () => {
    const bars = [
      bar(0, 99, 99.5, 98.8, 99.4),
      bar(1, 99.4, 100.8, 99.3, 100.6),
      bar(2, 100.6, 100.7, 92, 92.5), // 8 points back inside, past a quarter of the usual day
      bar(3, 92.5, 101.5, 92.4, 101.4),
      bar(4, 101.4, 101.8, 101.2, 101.6),
    ];
    expect(swingTests(bars, 300, 4, [high], 20).some((t) => t.kind === "ftm")).toBe(false);
  });

  it("reads nothing on charts over 15 minutes", () => {
    expect(swingTests([bar(0, 1, 2, 0, 1), bar(1, 1, 2, 0, 1), bar(2, 1, 2, 0, 1), bar(3, 1, 2, 0, 1)], 3600, 3, [high], 20)).toEqual([]);
  });
});

describe("an engaged swing's read on the chart", () => {
  const swing = { side: -1 as const, price: 100, day: 20_000 };
  const test = (kind: "ftm" | "manip", dir: 1 | -1, price = 100) => ({
    swing: { side: -1 as const, price, day: 20_000 },
    kind,
    dir,
    engagedAt: 0,
    at: 60,
    minutes: 5,
    extreme: 99,
  });

  it("is watching until a test at it confirms, then the newest test", () => {
    expect(engagedRead(swing, [])).toEqual({ label: "watching", test: null });
    expect(engagedRead(swing, [test("manip", 1, 120)]).label).toBe("watching");
    expect(engagedRead(swing, [test("ftm", -1), test("manip", 1)]).label).toBe("FTM ↓");
    expect(engagedRead(swing, [test("manip", 1)]).label).toBe("Manip ↑");
  });
});
