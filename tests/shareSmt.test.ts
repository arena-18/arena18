import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market/types";
import { closeSplits, closeWay, compareMarkets, extremeNear, findPsps, findSmts, moveWords, pspBox, pspWords, readLine, smtWords, swings } from "@/lib/share/smt";

// The share studio's SMT check (8 Dec 2026): two swings on a card where one market went past its earlier swing and
// another did not, found on the card's own candles and read off any line drawn between two highs or lows

const T0 = Date.UTC(2026, 11, 8, 14, 30) / 1000;

/** Flat minutes, 90 high and 80 low, with the highs and lows given by index */
function bars(peaks: Record<number, number>, troughs: Record<number, number> = {}, count = 24): Bar[] {
  return Array.from({ length: count }, (_, i) => ({ time: T0 + i * 60, open: 85, high: peaks[i] ?? 90, low: troughs[i] ?? 80, close: 85, volume: 10 }));
}

describe("the markets a card is checked against", () => {
  it("are the index triad, the Russell with the Dow alone, and the others of their group", () => {
    // The triad is MES, MNQ and MYM; the Russell pairs with the Dow alone
    expect(compareMarkets("MNQ")).toEqual(["MES", "MYM"]);
    expect(compareMarkets("MES")).toEqual(["MNQ", "MYM"]);
    expect(compareMarkets("MYM")).toEqual(["MES", "MNQ", "M2K"]);
    expect(compareMarkets("M2K")).toEqual(["MYM"]);
    expect(compareMarkets("ES")).toEqual(["NQ", "YM"]);
    expect(compareMarkets("RTY")).toEqual(["YM"]);
    expect(compareMarkets("MGC")).toEqual(["SI"]);
  });
});

describe("swings", () => {
  it("stand past two bars either side, the last of equal highs", () => {
    expect(swings(bars({ 5: 100, 15: 105 }), "high")).toEqual([
      { index: 5, price: 100 },
      { index: 15, price: 105 },
    ]);
    // Two equal highs side by side are one swing, the later
    expect(swings(bars({ 5: 100, 6: 100 }), "high")).toEqual([{ index: 6, price: 100 }]);
    // Too near the card's edge to be read
    expect(swings(bars({ 1: 100, 22: 100 }), "high")).toEqual([]);
    expect(swings(bars({}, { 8: 70 }), "low")).toEqual([{ index: 8, price: 70 }]);
  });
  it("finds another market's own high a candle either side of a moment", () => {
    const other = bars({ 6: 95 });
    expect(extremeNear(other, T0 + 5 * 60, "1m", "high")).toEqual({ time: T0 + 6 * 60, price: 95 });
    expect(extremeNear(other, T0 + 9 * 60, "1m", "high")?.price).toBe(90);
    expect(extremeNear([], T0, "1m", "high")).toBeNull();
  });
});

describe("SMTs found on a card", () => {
  const mine = bars({ 5: 100, 15: 105 });
  it("is two swing highs where this market made a higher high and another did not", () => {
    const held = { symbol: "MES", bars: bars({ 5: 100, 15: 97 }) };
    const took = { symbol: "MYM", bars: bars({ 5: 100, 16: 108 }) };
    const [find, ...rest] = findSmts(mine, "1m", [held, took]);
    expect(rest).toEqual([]);
    expect(find.side).toBe("high");
    expect(find.took).toBe(true);
    expect(find.a).toEqual({ t: T0 + 5 * 60 + 30, p: 100 });
    expect(find.b).toEqual({ t: T0 + 15 * 60 + 30, p: 105 });
    expect(find.against.map((r) => r.symbol)).toEqual(["MES"]);
    // The market that did the same took its own high a candle later, which still counts as the same swing
    expect(find.same.map((r) => r.symbol)).toEqual(["MYM"]);
    expect(find.same[0].b).toEqual({ t: T0 + 16 * 60 + 30, p: 108 });
  });
  it("is also this market holding where another took its swing, and the same at the lows", () => {
    const [atHighs] = findSmts(bars({ 5: 100, 15: 97 }), "1m", [{ symbol: "MES", bars: bars({ 5: 100, 15: 104 }) }]);
    expect(atHighs.took).toBe(false);
    expect(atHighs.against[0].took).toBe(true);
    const [atLows] = findSmts(bars({}, { 6: 70, 14: 66 }), "1m", [{ symbol: "MES", bars: bars({}, { 6: 70, 14: 72 }) }]);
    expect(atLows.side).toBe("low");
    expect(atLows.took).toBe(true);
    expect(atLows.against[0].took).toBe(false);
  });
  it("is nothing where every market did the same, or with no market to check", () => {
    expect(findSmts(mine, "1m", [{ symbol: "MES", bars: bars({ 5: 100, 15: 106 }) }])).toEqual([]);
    expect(findSmts(mine, "1m", [])).toEqual([]);
  });
  it("leaves out an earlier swing a candle between has already run", () => {
    // A higher candle between the two swings: the first no longer stood when the second was made
    const run = bars({ 5: 100, 10: 110, 15: 105 });
    const finds = findSmts(run, "1m", [{ symbol: "MES", bars: bars({ 5: 100, 10: 110, 15: 97 }) }]);
    expect(finds.some((f) => f.a.p === 100 && f.b.p === 105)).toBe(false);
  });
  it("leaves out a market with no candles at one of the swings", () => {
    const short = { symbol: "MES", bars: bars({ 5: 100 }, {}, 10) };
    expect(findSmts(mine, "1m", [short])).toEqual([]);
  });
});

describe("a line read as an SMT check", () => {
  const mine = bars({ 5: 100, 15: 105 }, { 5: 78, 15: 74 });
  const other = { symbol: "MES", bars: bars({ 5: 100, 15: 97 }, { 5: 78, 15: 73 }) };
  it("reads the highs of the two candles it joins, whichever way it was drawn", () => {
    const read = readLine({ a: { t: T0 + 15 * 60 + 30, p: 105 }, b: { t: T0 + 5 * 60 + 30, p: 100 } }, mine, "1m", [other])!;
    expect(read.side).toBe("high");
    expect(read.took).toBe(true);
    expect(read.smt).toBe(true);
    expect(read.rows[0]).toMatchObject({ symbol: "MES", took: false });
  });
  it("reads the lows when its ends sit at the lows", () => {
    const read = readLine({ a: { t: T0 + 5 * 60 + 10, p: 78.5 }, b: { t: T0 + 15 * 60 + 10, p: 74 } }, mine, "1m", [other])!;
    expect(read.side).toBe("low");
    // Both made a lower low: no SMT at the lows
    expect(read.smt).toBe(false);
  });
  it("is nothing for a line on one candle", () => {
    expect(readLine({ a: { t: T0 + 5 * 60, p: 100 }, b: { t: T0 + 5 * 60 + 40, p: 90 } }, mine, "1m", [other])).toBeNull();
  });
});

describe("PSPs: candles the markets closed opposite ways on", () => {
  /** The flat minutes, with candle `i` closing up or down by a point */
  const closing = (ways: Record<number, 1 | -1>, peaks: Record<number, number> = {}) => bars(peaks).map((b, i) => (ways[i] ? { ...b, open: 85, close: 85 + ways[i] } : b));

  it("reads which way a candle closed", () => {
    expect(closeWay({ open: 10, close: 11 })).toBe(1);
    expect(closeWay({ open: 10, close: 9 })).toBe(-1);
    expect(closeWay({ open: 10, close: 10 })).toBe(0);
  });
  it("names, candle by candle, the markets that closed the other way", () => {
    const mine = closing({ 4: 1, 5: -1, 6: 1 });
    const splits = closeSplits(mine, [
      { symbol: "MES", bars: closing({ 4: 1, 5: 1, 6: -1 }) },
      { symbol: "MYM", bars: closing({ 4: 1, 5: 1 }) },
    ]);
    expect(splits[4]).toEqual([]);
    expect(splits[5]).toEqual(["MES", "MYM"]);
    // MYM closed on its open at 6: level parts from nothing
    expect(splits[6]).toEqual(["MES"]);
    // This market closed on its open everywhere else
    expect(splits[7]).toEqual([]);
  });
  it("matches candles by their time, not their place", () => {
    const mine = closing({ 5: 1 });
    // The other market is missing its first three minutes
    const other = closing({ 5: -1 }).slice(3);
    expect(closeSplits(mine, [{ symbol: "MES", bars: other }])[5]).toEqual(["MES"]);
  });
  it("finds the swings whose candle the markets split on", () => {
    const mine = closing({ 5: 1, 15: -1 }, { 5: 100, 15: 105 });
    const psps = findPsps(mine, [{ symbol: "MES", bars: closing({ 5: -1, 15: -1 }) }]);
    expect(psps).toHaveLength(1);
    expect(psps[0]).toMatchObject({ index: 5, side: "high", up: true, high: 100, against: ["MES"], time: T0 + 5 * 60 });
    expect(findPsps(mine, [])).toEqual([]);
  });
  it("says it in words", () => {
    expect(pspWords("MNQ", true, ["MES", "MYM"])).toBe("MNQ closed up, MES and MYM closed down");
  });
});

describe("the words", () => {
  it("say which market moved and which did not", () => {
    expect(smtWords("MNQ", "high", true, ["MES", "MYM"])).toBe("MNQ made a higher high, MES and MYM did not");
    expect(smtWords("MNQ", "low", false, ["MES"])).toBe("MES made a lower low, MNQ did not");
    expect(moveWords("high", false)).toBe("lower high");
    expect(moveWords("low", false)).toBe("higher low");
  });
});

describe("a PSP marked by hand", () => {
  it("boxes the candle from its high to its low, amber, named with the markets that closed the other way", () => {
    const bar = { time: T0 + 300, high: 92.5, low: 81.25 };
    expect(pspBox("p1", bar, "5m", ["MES", "MYM"])).toEqual({ id: "p1", type: "zone", a: { t: T0 + 300, p: 92.5 }, b: { t: T0 + 599, p: 81.25 }, tone: "amber", label: "PSP · MES · MYM" });
    // With no other market known it is named PSP, for the trader to name
    expect(pspBox("p2", bar, "1m").label).toBe("PSP");
  });
});
