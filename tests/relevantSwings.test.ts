import { describe, expect, it } from "vitest";
import { explainRelevant, FIRST_RULES, swingBodyOf, nearestEachSide, readRelevant, relevantOf, SEPARATION, type DayCandle } from "@/lib/levels/relevantSwings";
import { before, ES_DAYS, NQ_DAYS } from "./amTradesWeek";

// AMTrades' daily relevant swings: failure swings and price separation, the 30-day look back, yesterday's high and low,
// the bias from the reaction at a relevant swing; his picture, and his own week of NQ and ES (12-16 Oct 2026)

/** Days of 20 points each (a usual day's range of 20, so separation needs more than 9), closing at their middle unless given */
const days = (rows: [number, number, number?][]): DayCandle[] =>
  rows.map(([low, high, close], i) => ({ day: 20_000 + i, open: (low + high) / 2, high, low, close: close ?? (low + high) / 2 }));

// A low at 100, a deep run back to 104 (a failure swing), up to a high of 150, a deep run back to 148 (a failure swing),
// a pullback low at 120 and one at 118 (one extreme, 118), and yesterday's low at 122
const base = days([
  [100, 120],
  [110, 130],
  [104, 124],
  [115, 135],
  [125, 145],
  [130, 150],
  [120, 140],
  [128, 148],
  [118, 138],
  [122, 142],
]);

describe("relevant swings", () => {
  it("keeps the extremes: failure swings and lows too close to a lower one are left out", () => {
    expect(relevantOf(base, -1).map((s) => s.price)).toEqual([100, 118]);
    expect(relevantOf(base, 1).map((s) => s.price)).toEqual([150]);
  });

  it("counts a low far enough from the next as its own (valid separation), and drops one taken since", () => {
    // Yesterday's low 135 is clear of 120, the nearest low under it, by more than 9
    const higher = [
      ...base,
      ...days([
        [140, 160],
        [135, 155],
      ]),
    ].map((d, i) => ({ ...d, day: 20_000 + i }));
    expect(relevantOf(higher, -1).map((s) => s.price)).toEqual([100, 118, 135]);
    // Today trading under 118 takes it out
    expect(relevantOf(base, -1, { day: 20_010, open: 125, high: 126, low: 117, close: 125 }).map((s) => s.price)).toEqual([100]);
  });

  it("looks back 30 daily candles only", () => {
    const long = [...days([[50, 70]]), ...Array.from({ length: 30 }, () => base[1])].map((d, i) => ({ ...d, day: 20_000 + i }));
    expect(relevantOf(long, -1).map((s) => s.price)).not.toContain(50);
  });
});

describe("the reaction at a relevant swing", () => {
  // A range narrowing inside its first day: the relevant low 100 and high 140 stand, nothing has engaged them
  const range = days([
    [100, 140],
    [104, 136],
    [108, 132],
  ]);
  const day = (low: number, high: number, close: number) => ({ day: 20_003, open: (low + high) / 2, high, low, close });

  it("is a range with no reaction yet: hands off", () => {
    expect(readRelevant(range, null)).toMatchObject({ bias: 0, reaction: null, draw: null });
  });

  it("reads a manipulation of a relevant low as bullish, drawing to the nearest relevant high", () => {
    const read = readRelevant([...range, day(96, 120, 115)], null);
    expect(read.bias).toBe(1);
    expect(read.reaction).toMatchObject({ kind: "manipulation", swing: { price: 100 } });
    // The reaction day's own high, relevant as the next day opens (clear of 140 by 20), as his Friday's was
    expect(read.draw?.price).toBe(120);
    expect(readRelevant([...range, day(96, 132, 115)], null).draw?.price).toBe(140);
  });

  it("reads a close through a relevant high as bullish, and through a relevant low as bearish", () => {
    expect(readRelevant([...range, day(120, 146, 144)], null).reaction).toMatchObject({ kind: "breakout", dir: 1, swing: { price: 140 } });
    expect(readRelevant([...range, day(95, 110, 97)], null).reaction).toMatchObject({ kind: "breakout", dir: -1, swing: { price: 100 } });
  });

  it("ends the bias once its draw is reached, and says what today did at a relevant swing", () => {
    const run = readRelevant([...range, day(96, 120, 115)], { day: 20_004, open: 118, high: 141, low: 117, close: 139 });
    expect([run.bias, run.reached?.kind]).toEqual([0, "manipulation"]);
    expect(readRelevant(range, { day: 20_003, open: 106, high: 110, low: 99, close: 104 }).today).toMatchObject({ swing: { price: 100 }, back: true });
  });
});

describe("relevant swings taken lately", () => {
  // A relevant high at 150, then a day sweeping it and closing back under (a manipulation), then today
  const run = days([
    [100, 120],
    [130, 150],
    [110, 130],
    [112, 132],
  ]);
  const sweep = { day: 20_004, open: 140, high: 152, low: 138, close: 141 };

  it("keeps a swing a day swept, marked as the manipulation setting the bias, after it stops standing", () => {
    const read = readRelevant([...run, sweep], null);
    expect(read.highs.map((s) => s.price)).not.toContain(150);
    expect(read.taken.filter((t) => t.swing.price === 150)).toEqual([
      { swing: { side: 1, price: 150, day: 20_001 }, day: 20_004, kind: "manipulation", back: true, holds: true },
    ]);
  });

  it("keeps a swing today is taking, as it forms", () => {
    const read = readRelevant(run, sweep);
    expect(read.taken.filter((t) => t.swing.price === 150)).toMatchObject([{ swing: { price: 150 }, kind: null, back: true, holds: false }]);
  });

  it("lets a swing taken more than five days back go, unless its reaction still sets the bias", () => {
    // Quiet days over the sweep day's low (138), which is relevant too as the day after it opens
    const quiet = Array.from({ length: 6 }, (_, i) => ({ day: 20_005 + i, open: 141, high: 143, low: 139, close: 141 }));
    const read = readRelevant([...run, sweep, ...quiet], null);
    expect(read.bias).toBe(-1);
    expect(read.taken.map((t) => t.swing.price)).toEqual([150]);
  });
});

describe("his picture", () => {
  // The frame "daily relevant swings", read off in pixels (price = 1200 - y): RH from candle 2's high, RL from candle 3's
  // low (swept by candle 7, which closes back up), and RL from candle 8's low (swept by candle 9); candle 10 sweeps the RH
  const picture: DayCandle[] = [
    [550, 747, 402, 684],
    [684, 889, 372, 483],
    [486, 637, 133, 304],
    [304, 805, 202, 572],
    [572, 747, 402, 472],
    [471, 603, 152, 193],
    [193, 593, 72, 530],
    [530, 686, 395, 455],
    [455, 857, 345, 746],
    [747, 987, 653, 793],
    [793, 831, 462, 519],
  ].map(([open, high, low, close], i) => ({ day: 20_000 + i, open, high, low, close }));
  const upTo = (candle: number) => picture.slice(0, candle);

  it("marks the RH and the first RL, and nothing near them", () => {
    expect(relevantOf(upTo(6), 1).map((s) => s.price)).toEqual([889]);
    expect(relevantOf(upTo(6), -1).map((s) => s.price)).toEqual([133]);
  });

  it("marks candle 8's low as the day after it opens, though it is no swing point (the rules until 26 Oct 2026 did not)", () => {
    expect(relevantOf(upTo(8), -1).map((s) => s.price)).toEqual([72, 395]);
    expect(relevantOf(upTo(8), -1, null, 30, FIRST_RULES).map((s) => s.price)).not.toContain(395);
  });

  it("reads each sweep as he does: the lows swept and closed back up, then the high swept and closed back down", () => {
    expect(readRelevant(upTo(9), null)).toMatchObject({ bias: 1, reaction: { kind: "manipulation", swing: { price: 395 } }, draw: { price: 889 } });
    const read = readRelevant(upTo(10), null);
    expect(read).toMatchObject({ bias: -1, reaction: { kind: "manipulation", swing: { price: 889 } } });
    expect(read.taken.map((t) => [t.swing.price, t.kind])).toEqual(
      expect.arrayContaining([
        [133, "manipulation"],
        [395, "manipulation"],
        [889, "manipulation"],
      ]),
    );
  });
});

describe("his week of NQ and ES, 12-16 Oct 2026", () => {
  const prices = (days: DayCandle[], date: string, side: 1 | -1) => relevantOf(before(days, date), side).map((s) => s.price);
  /** The next relevant swing beyond `price` on its side, as he reads "our next relevant low" */
  const nextBeyond = (days: DayCandle[], date: string, side: 1 | -1, price: number) => {
    const list = prices(days, date, side).filter((p) => (side === 1 ? p > price : p < price));
    return side === 1 ? Math.min(...list) : Math.max(...list);
  };

  it("Monday: Friday's high is relevant, with Thursday's low and 28 Sep's under it", () => {
    expect(prices(NQ_DAYS, "10-12", 1)).toContain(31266.5);
    expect(prices(NQ_DAYS, "10-12", -1)).toContain(30792);
    expect(nextBeyond(NQ_DAYS, "10-12", -1, 30792)).toBe(30356.75);
    // Model mode's rules miss Friday's high: it made no new high over Thursday's
    expect(relevantOf(before(NQ_DAYS, "10-12"), 1, null, 30, FIRST_RULES).map((s) => s.price)).not.toContain(31266.5);
  });

  it("Tuesday: Monday manipulated that high, so the bias is down to Thursday's low", () => {
    expect(readRelevant(before(NQ_DAYS, "10-13"), null)).toMatchObject({
      bias: -1,
      reaction: { kind: "manipulation", swing: { price: 31266.5 } },
      draw: { price: 30792 },
    });
  });

  it("Wednesday: the previous day's low is relevant on both, over the next relevant low", () => {
    expect(prices(NQ_DAYS, "10-14", -1)).toContain(30591.25);
    expect(nextBeyond(NQ_DAYS, "10-14", -1, 30591.25)).toBe(30356.75);
    // ES held 8 Oct's low; its 9 Oct low, a small-wick candle, is not relevant
    expect(prices(ES_DAYS, "10-14", -1)).toContain(7834.5);
    expect(nextBeyond(ES_DAYS, "10-14", -1, 7834.5)).toBe(7783);
    expect(prices(ES_DAYS, "10-14", -1)).not.toContain(7817);
  });

  it("Thursday: the previous day's low, with the old leg's small-wick lows left out", () => {
    expect(prices(NQ_DAYS, "10-15", -1)).toContain(30078);
    // Far below (he aimed by the ADR instead)
    expect(nextBeyond(NQ_DAYS, "10-15", -1, 30078)).toBe(29040.5);
    expect(prices(ES_DAYS, "10-15", -1)).toContain(7741);
    expect(nextBeyond(ES_DAYS, "10-15", -1, 7741)).toBe(7672.75);
    expect(prices(ES_DAYS, "10-15", -1)).not.toContain(7723.25);
  });

  it("Friday: the previous day's high is relevant, and Thursday's close back over Wednesday's low leans up", () => {
    expect(prices(NQ_DAYS, "10-16", 1)).toContain(30196.75);
    expect(prices(ES_DAYS, "10-16", 1)).toContain(7801.75);
    expect(readRelevant(before(NQ_DAYS, "10-16"), null)).toMatchObject({ bias: 1, reaction: { kind: "manipulation", swing: { price: 30078 } } });
  });
});

describe("the nearest each side, for the chart's style", () => {
  it("is the lowest relevant high above price and the highest relevant low under it", () => {
    const swings = [
      { side: 1 as const, price: 150, day: 1 },
      { side: 1 as const, price: 130, day: 2 },
      { side: -1 as const, price: 100, day: 3 },
      { side: -1 as const, price: 115, day: 4 },
    ];
    expect(nearestEachSide(swings, 120).map((s) => s.price)).toEqual([130, 115]);
    expect(
      nearestEachSide(
        swings.filter((s) => s.side === 1),
        120,
      ).map((s) => s.price),
    ).toEqual([130]);
  });
});

describe("why each swing is relevant or not (explainRelevant)", () => {
  it("says why ES's 9 Oct low is left out: 0.44 of a day from the 7,783 low further out", () => {
    const why = explainRelevant(before(ES_DAYS, "10-10"), null);
    const nine = why.candidates.find((c) => c.side === -1 && c.price === 7817)!;
    expect(nine).toMatchObject({ relevant: false, why: "close", against: { price: 7783 }, yesterday: true });
    expect(nine.gap!).toBeCloseTo(0.437, 2);
    expect(nine.gap!).toBeLessThan(SEPARATION);
  });

  it("agrees with the read: the relevant ones are exactly the ones kept, every day of his week", () => {
    for (const days of [ES_DAYS, NQ_DAYS]) {
      for (const date of ["10-10", "10-13", "10-14", "10-15", "10-16"]) {
        const why = explainRelevant(before(days, date), null);
        for (const side of [1, -1] as const) {
          const kept = relevantOf(before(days, date), side).map((s) => s.price);
          expect(why.candidates.filter((c) => c.side === side && c.relevant).map((c) => c.price)).toEqual(kept);
        }
      }
    }
  });

  it("names the furthest out as the extreme, and those today traded through", () => {
    const why = explainRelevant(base, { day: 20_010, open: 125, high: 126, low: 117, close: 125 });
    expect(why.candidates.find((c) => c.side === -1 && c.price === 100)).toMatchObject({ relevant: true, why: "extreme", against: null });
    expect(why.candidates.find((c) => c.side === -1 && c.price === 118)).toMatchObject({ relevant: false, why: "today" });
  });
});

describe("the body a relevant swing is targeted at (swingBodyOf)", () => {
  const q = (time: number, open: number, high: number, low: number, close: number) => ({ time, open, high, low, close });
  // 09:00-10:00 as four 15m candles: a slow drift down, a flush to 95, then back up to close 105
  const H = 9 * 3600;
  const flushed = [q(H, 108, 109, 104, 105), q(H + 900, 105, 106, 103, 104), q(H + 1800, 104, 104, 95, 100), q(H + 2700, 100, 106, 99, 105)];
  it("takes the 1H body while the hour is not mostly wick", () => {
    const tidy = [q(H, 108, 109, 101, 102), q(H + 900, 102, 103, 96, 97), q(H + 1800, 97, 99, 95, 98), q(H + 2700, 98, 99, 97, 98)];
    const body = swingBodyOf({ side: -1, price: 95, day: 0 }, tidy, 0.25)!;
    expect(body.tf).toBe("1h");
    expect(body.price).toBe(98);
  });
  it("steps down to the 30m when the 1H candle is mostly wick", () => {
    // The hour: open 108, low 95, close 105, a 10-point wick of a 14-point range; its second half hour opens 104, closes 105
    const body = swingBodyOf({ side: -1, price: 95, day: 0 }, flushed, 0.25)!;
    expect(body.read.map((r) => r.tf)).toEqual(["1h", "30m", "15m"]);
    expect(body.read[0].wick).toBeCloseTo(10 / 14);
    expect(body.read[1].wick).toBeCloseTo(9 / 11);
    // The 30m is mostly wick too (open 104, low 95, close 105): the 15m that made the low, its body at 100
    expect(body.tf).toBe("15m");
    expect(body.price).toBe(100);
    expect(body.time).toBe(H + 1800);
  });
  it("takes the first timeframe down that is not mostly wick", () => {
    const candles = [q(H, 108, 109, 104, 105), q(H + 900, 105, 106, 103, 104), q(H + 1800, 104, 104, 95, 97), q(H + 2700, 97, 106, 96, 105)];
    // 1H: open 108, low 95, close 105, wick 10 of 14. 30m: open 104, low 95, close 105, wick 9 of 11. 15m: open 104, close 97, wick 2 of 9
    expect(swingBodyOf({ side: -1, price: 95, day: 0 }, candles, 0.25)!.tf).toBe("15m");
    // The low in the first half hour, then a rally: 1H open 104, low 95, close 107, wick 9 of 13; its first 30m open 104,
    // low 95, close 96, wick 1 of 9
    const half = [q(H, 104, 104, 95, 97), q(H + 900, 97, 98, 95.5, 96), q(H + 1800, 96, 104, 96, 103), q(H + 2700, 103, 108, 102, 107)];
    const body = swingBodyOf({ side: -1, price: 95, day: 0 }, half, 0.25)!;
    expect(body.tf).toBe("30m");
    expect(body.price).toBe(96);
  });
  it("takes the timeframe picked, and a high's body top", () => {
    expect(swingBodyOf({ side: -1, price: 95, day: 0 }, flushed, 0.25, "1h")!.price).toBe(105);
    const up = [q(H, 100, 104, 99, 103), q(H + 900, 103, 110, 102, 106), q(H + 1800, 106, 108, 105, 107), q(H + 2700, 107, 107, 101, 102)];
    const body = swingBodyOf({ side: 1, price: 110, day: 0 }, up, 0.25, "15m")!;
    expect(body).toMatchObject({ tf: "15m", price: 106, time: H + 900 });
  });
  it("draws nothing with no wick, or when the candles never reach the swing", () => {
    expect(swingBodyOf({ side: 1, price: 104, day: 0 }, [q(H, 100, 104, 99, 104)], 0.25)).toBeNull();
    expect(swingBodyOf({ side: 1, price: 112, day: 0 }, flushed, 0.25)).toBeNull();
    expect(swingBodyOf({ side: 1, price: 112, day: 0 }, [], 0.25)).toBeNull();
  });
});
