import { describe, expect, it } from "vitest";
import { historyOf } from "@/lib/backtest/run";
import { minutesFor, windowOf } from "@/lib/market/replayHistory";
import { tradeDay } from "@/lib/market/time";
import type { Bar } from "@/lib/market/types";

// A replay's minutes at any moment: the feed's where they reach, else the kept window around the day

const DAY = 86_400;
const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
// Tuesday 15 Sep 2026, 09:30 New York (EDT)
const bell = Date.UTC(2026, 8, 15, 13, 30) / 1000;

describe("which minutes serve a replay's moment", () => {
  const feed = [bar(bell - 30 * DAY), bar(bell + 3600)];

  it("takes the feed's where they reach a week before the moment, else the kept minutes", () => {
    expect(minutesFor("any", bell, feed, false)).toBe("feed");
    expect(minutesFor("any", bell - 25 * DAY, feed, false)).toBe("kept");
    expect(minutesFor("any", bell - 400 * DAY, feed, false)).toBe("kept");
  });

  it("waits for the feed's before choosing, and takes the kept ones when the feed has none", () => {
    expect(minutesFor("any", bell, null, false)).toBe("wait");
    expect(minutesFor("any", bell, null, true)).toBe("kept");
    expect(minutesFor("any", null, feed, false)).toBe("feed");
  });

  it("never mixes: simulated runs read the feed's alone, kept runs the kept alone", () => {
    expect(minutesFor("feed", bell - 400 * DAY, feed, false)).toBe("feed");
    expect(minutesFor("kept", bell, feed, false)).toBe("kept");
    expect(minutesFor("kept", null, feed, false)).toBe("wait");
    expect(historyOf({})).toBe("feed");
    expect(historyOf({ prices: "simulated" })).toBe("feed");
    expect(historyOf({ prices: "kept" })).toBe("kept");
    expect(historyOf({ prices: "real" })).toBe("any");
  });
});

describe("a kept window", () => {
  it("holds three weeks before the trading day's 18:00 open, to the day's end", () => {
    const w = windowOf(bell);
    // Monday 14 Sep 2026, 18:00 EDT
    const open = Date.UTC(2026, 8, 14, 22) / 1000;
    expect(w.day).toBe(tradeDay(bell));
    expect(w.from).toBe(open - 21 * DAY);
    expect(w.end).toBe(open + DAY);
  });

  it("is the same window all day, from the 18:00 open to the 17:00 close", () => {
    const open = Date.UTC(2026, 8, 14, 22) / 1000;
    const close = Date.UTC(2026, 8, 15, 21) / 1000;
    expect(windowOf(open)).toEqual(windowOf(bell));
    expect(windowOf(close - 60)).toEqual(windowOf(bell));
    expect(windowOf(open + DAY).day).toBe(windowOf(bell).day + 1);
  });
});
