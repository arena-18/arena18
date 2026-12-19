import { describe, expect, it } from "vitest";
import { barsAt, priceAt, replayBars, stepAt, withOlder } from "@/lib/market/replay";
import { minutePath, partialMinute, quartersOf } from "@/lib/market/subMinute";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { simulate, type PracticeOrder } from "@/lib/practice/simulate";
import { et } from "./helpers";

// The replay inside the minute (13 Dec 2026): each minute played in four 15-second steps along a guessed path, the
// charts part-built and 15s / 30s candles built from it, while fills and results stay on whole minutes

const T = et(14, 9, 30);
const bar = (i: number, open: number, high: number, low: number, close: number): Bar => ({ time: T + i * 60, open, high, low, close, volume: 40 });

describe("a minute's path", () => {
  it("goes to the extreme nearer the open first", () => {
    // Open near the low: down to it, across, up to the high, then the close
    expect(minutePath({ open: 101, high: 110, low: 100, close: 108 })).toEqual([101, 100, 105, 110, 108]);
    // Open near the high: up first
    expect(minutePath({ open: 109, high: 110, low: 100, close: 102 })).toEqual([109, 110, 105, 100, 102]);
    // Equal reach: an up candle goes to its low first, a down one to its high
    expect(minutePath({ open: 105, high: 110, low: 100, close: 106 })[1]).toBe(100);
    expect(minutePath({ open: 105, high: 110, low: 100, close: 104 })[1]).toBe(110);
  });

  it("splits into four 15-second bars that make the minute again", () => {
    const m = bar(0, 101, 110, 100, 108);
    const q = quartersOf(m);
    expect(q.map((b) => b.time)).toEqual([T, T + 15, T + 30, T + 45]);
    expect(q[0]).toMatchObject({ open: 101, close: 100, high: 101, low: 100 });
    expect(Math.max(...q.map((b) => b.high))).toBe(110);
    expect(Math.min(...q.map((b) => b.low))).toBe(100);
    expect(q[3].close).toBe(108);
    expect(q.reduce((s, b) => s + b.volume, 0)).toBe(40);
  });

  it("stands part-built inside the minute, whole at its end", () => {
    const m = bar(0, 101, 110, 100, 108);
    expect(partialMinute(m, 1)).toMatchObject({ open: 101, high: 101, low: 100, close: 100 });
    expect(partialMinute(m, 3)).toMatchObject({ high: 110, low: 100, close: 110 });
    expect(partialMinute(m, 4)).toBe(m);
  });
});

describe("a replay inside the minute", () => {
  const minutes = [bar(0, 100, 104, 99, 103), bar(1, 103, 109, 102, 108), bar(2, 108, 110, 101, 102)];

  it("shows the minute under way part-built on a 1m chart, and nothing of it on a whole minute before it", () => {
    expect(barsAt(minutes, "1m", T + 60, minutes).map((b) => b.time)).toEqual([T]);
    const at = barsAt(minutes, "1m", T + 60 + 30, minutes);
    expect(at.map((b) => b.time)).toEqual([T, T + 60]);
    // Minute 1's path: 103 → 102 → 105.5 → 109 → 108; two steps in it has been to 102 and stands at 105.5
    expect(at[1]).toMatchObject({ open: 103, low: 102, high: 105.5, close: 105.5 });
  });

  it("grows a 5m candle inside the minute", () => {
    const five = replayBars(minutes, "5m");
    const shown = barsAt(five, "5m", T + 60 + 45, minutes);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ time: T, open: 100, high: 109, low: 99, close: 109 });
  });

  it("builds 15s and 30s candles from the path", () => {
    const fifteen = barsAt(replayBars(minutes, "15s"), "15s", T + 60 + 15, minutes);
    expect(fifteen).toHaveLength(5);
    expect(fifteen[4]).toMatchObject({ time: T + 60, open: 103, close: 102 });
    // A 30s candle half way through: its first 15 seconds
    const thirty = barsAt(replayBars(minutes, "30s"), "30s", T + 60 + 15, minutes);
    expect(thirty.at(-1)).toMatchObject({ time: T + 60, open: 103, close: 102 });
  });

  it("reads the price where the path stands", () => {
    expect(priceAt(minutes, T + 60)).toBe(103);
    expect(priceAt(minutes, T + 60 + 45)).toBe(109);
    expect(priceAt(minutes, T + 120)).toBe(108);
  });

  it("steps 15 seconds at a time through a trading minute", () => {
    expect(stepAt(T + 60, 15, 1)).toBe(T + 75);
    expect(stepAt(T + 75, 15, 1)).toBe(T + 90);
    expect(stepAt(T + 90, 15, -1)).toBe(T + 75);
  });
});

describe("fills and results on whole minutes", () => {
  const info = getSymbol("MNQ");
  // Long at market, stop 95, target 112. Minute 1 reaches 109; minute 2 runs to the target
  const minutes = [bar(0, 100, 101, 99, 100), bar(1, 100, 109, 99, 108), bar(2, 108, 113, 107, 112)];
  const order = (at: number, extra: Partial<PracticeOrder> = {}): PracticeOrder =>
    ({ id: "o", symbol: "MNQ", side: "long", entry: { kind: "market" }, stop: 95, target: 112, at, contracts: 1, ...extra }) as PracticeOrder;

  it("never reads the minute under way", () => {
    // Taken at the open of minute 1, looked at 45 seconds into minute 2 (past the target on the path): still open,
    // standing at minute 1's close, as minute 2's high is not known yet
    const out = simulate(order(T + 60), minutes, T + 120 + 45, info.tickSize);
    expect(out.status).toBe("open");
    expect(out.price).toBe(108);
    expect(simulate(order(T + 60), minutes, T + 180, info.tickSize).exitReason).toBe("target");
  });

  it("fills an order placed inside a minute at the next minute's open", () => {
    const out = simulate(order(T + 60 + 30), minutes, T + 180, info.tickSize);
    expect(out.legs[0].fill).toBe(108);
    expect(out.legs[0].fillTime).toBe(T + 120);
  });

  it("closes a trade closed inside a minute at that minute's close", () => {
    const out = simulate(order(T + 60, { flattenedAt: T + 60 + 15 }), minutes, T + 180, info.tickSize);
    expect(out.exitReason).toBe("flat");
    expect(out.legs[0].exit).toBe(108);
  });
});

describe("older bars before a replay's own", () => {
  const b = (time: number, open: number, high: number, low: number, close: number, volume = 10): Bar => ({ time, open, high, low, close, volume });

  it("puts them first and joins the bar they share", () => {
    const older = [b(1, 10, 12, 9, 11), b(2, 11, 13, 10, 12), b(3, 12, 14, 11, 13)];
    // The replay's minutes start inside bar 3
    const own = [b(3, 13, 16, 12, 15, 5), b(4, 15, 17, 14, 16)];
    expect(withOlder(older, own)).toEqual([b(1, 10, 12, 9, 11), b(2, 11, 13, 10, 12), b(3, 12, 16, 11, 15, 15), b(4, 15, 17, 14, 16)]);
  });

  it("leaves the replay's bars as they are with none", () => {
    const own = [b(3, 13, 16, 12, 15)];
    expect(withOlder([], own)).toBe(own);
  });
});
