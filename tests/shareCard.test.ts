import { describe, expect, it } from "vitest";
import { ideasFromRuns } from "@/lib/journal/ideas";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import {
  beforeCard,
  bodyWidth,
  cardBars,
  cardCandles,
  partsOf,
  planText,
  storyCards,
  storyTimeframes,
  cardGeometry,
  cardView,
  fitRange,
  showsTool,
  withParts,
  paneBoxes,
  paneY,
  priceTicks,
  scaledRange,
  shiftedRange,
  stretchedRange,
  defaultCards,
  entryTimeframe,
  halfPrice,
  hitMark,
  howItEnded,
  indexAt,
  measureText,
  moveMark,
  newCard,
  nextStep,
  panWindow,
  pointAt,
  rayEnd,
  resultText,
  straightened,
  timeAt,
  tradeFits,
  tradeOutcome,
  windowFor,
  xAt,
  xOf,
  yOf,
  zoomWindow,
  type Mark,
  type ShareTrade,
} from "@/lib/share/card";

// The Share Studio's card model (8 Dec 2026): a finished trade on one timeframe, with marks kept by time and price so
// they stay on their candles however the card is windowed

const MNQ = getSymbol("MNQ");
// Tue 8 Dec 2026 14:30 UTC, 09:30 in New York
const OPEN = Date.UTC(2026, 11, 8, 14, 30) / 1000;

/** Minutes rising a point a minute from 25,000, each a point tall either side */
function minutes(count: number, from = OPEN - 120 * 60): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const open = 25_000 + i;
    return { time: from + i * 60, open, high: open + 2, low: open - 1, close: open + 1, volume: 100 };
  });
}

const trade: ShareTrade = { id: "t1", symbol: "MNQ", side: "long", entryTime: OPEN + 17 * 60, exitTime: OPEN + 43 * 60, entry: 25_137.5, exit: 25_163, stop: 25_125, target: 25_162.5, contracts: 4, pnl: 204, r: 2.04 };

describe("a trade's result on a card", () => {
  it("is said in R, in ticks or in dollars", () => {
    expect(resultText(trade, MNQ, "r")).toBe("+2.04R");
    expect(resultText(trade, MNQ, "ticks")).toBe("+102 ticks");
    expect(resultText(trade, MNQ, "usd")).toBe("+$204");
    expect(resultText({ ...trade, exit: 25_125, r: -1, pnl: -100 }, MNQ, "r")).toBe("−1.00R");
  });
  it("falls back to ticks where the trade had no stop to count R against", () => {
    expect(resultText({ ...trade, stop: null, r: null }, MNQ, "r")).toBe("+102 ticks");
  });
  it("counts up from a share of it", () => {
    expect(resultText(trade, MNQ, "r", 0.5)).toBe("+1.02R");
  });
  it("says how it ended", () => {
    expect(howItEnded(trade, MNQ)).toBe("Target hit");
    expect(howItEnded({ ...trade, exit: 25_125, r: -1 }, MNQ)).toBe("Stopped out");
    expect(howItEnded({ ...trade, exit: 25_150, r: 1 }, MNQ)).toBe("Closed by hand");
    expect(tradeOutcome({ ...trade, r: 0.02 }, MNQ)).toBe("flat");
  });
});

describe("a card's window", () => {
  it("starts on a timeframe that holds the whole trade", () => {
    expect(entryTimeframe(trade)).toBe("1m");
    expect(entryTimeframe({ ...trade, exitTime: trade.entryTime + 3 * 3600 })).toBe("5m");
    expect(entryTimeframe({ ...trade, exitTime: trade.entryTime + 8 * 3600 })).toBe("15m");
  });
  it("shows the run into the trade and a little after it", () => {
    const w = windowFor(trade, "1m");
    expect(w.from).toBeLessThan(trade.entryTime - 25 * 60);
    expect(w.to).toBeGreaterThan(trade.exitTime);
    expect(w.to).toBeLessThanOrEqual(trade.exitTime + 14 * 60);
  });
  it("begins as the entry card alone", () => {
    const cards = defaultCards(trade);
    expect(cards).toHaveLength(1);
    expect(cards[0].timeframe).toBe("1m");
    expect(cards[0].marks).toEqual([]);
  });
  it("builds its candles from the minutes, on its timeframe", () => {
    const all = minutes(240);
    const one = cardBars(all, { timeframe: "1m", from: OPEN, to: OPEN + 59 * 60 });
    expect(one).toHaveLength(60);
    const five = cardBars(all, { timeframe: "5m", from: OPEN, to: OPEN + 55 * 60 });
    expect(five).toHaveLength(12);
    expect(five[0].time).toBe(OPEN);
    expect(five[0].open).toBe(one[0].open);
    expect(five[0].close).toBe(one[4].close);
    expect(five[0].high).toBe(one[4].high);
  });
  it("zooms about a moment and pans by candles, within limits", () => {
    const card = { timeframe: "1m" as const, from: OPEN, to: OPEN + 60 * 60 };
    const closer = zoomWindow(card, OPEN + 30 * 60, 0.5);
    expect(closer).toEqual({ from: OPEN + 15 * 60, to: OPEN + 45 * 60 });
    // Never under a dozen candles
    expect(zoomWindow({ ...card, to: OPEN + 14 * 60 }, OPEN + 7 * 60, 0.5)).toEqual({ from: OPEN, to: OPEN + 14 * 60 });
    expect(panWindow(card, -10)).toEqual({ from: OPEN - 600, to: OPEN + 3000 });
  });
});

describe("places among the candles", () => {
  // Two stretches of minutes with an hour shut between them
  const bars = [...minutes(10, OPEN), ...minutes(10, OPEN + 70 * 60)];
  it("gives closed hours no room", () => {
    expect(indexAt(bars, "1m", OPEN)).toBe(0);
    expect(indexAt(bars, "1m", OPEN + 30)).toBeCloseTo(0.5);
    expect(indexAt(bars, "1m", OPEN + 70 * 60)).toBe(10);
    // A moment inside the gap sits at the end of the candle before it
    expect(indexAt(bars, "1m", OPEN + 40 * 60)).toBeLessThan(10);
    expect(indexAt(bars, "1m", OPEN + 40 * 60)).toBeGreaterThan(9.9);
  });
  it("goes back from a place to its moment", () => {
    for (const t of [OPEN + 30, OPEN + 5 * 60 + 12, OPEN + 72 * 60 + 45]) expect(timeAt(bars, "1m", indexAt(bars, "1m", t))).toBe(t);
  });
  it("runs on past either end at the timeframe's pace", () => {
    expect(indexAt(bars, "1m", OPEN - 120)).toBe(-2);
    expect(timeAt(bars, "1m", -2)).toBe(OPEN - 120);
  });
});

describe("the card put together", () => {
  const all = minutes(240);
  const card = newCard(trade, "1m", "MNQ long");
  const bars = cardBars(all, card);
  const line: Mark = { id: "m1", type: "line", a: { t: trade.entryTime - 600 + 30, p: bars[5].low }, b: { t: trade.entryTime + 30, p: bars[20].high } };
  const view = cardView({ ...card, marks: [line] }, bars, trade, MNQ, { handle: " @me " }, true);
  const g = cardGeometry(view, 1080, 1350);

  it("places the trade on its candles", () => {
    expect(view.trade).not.toBeNull();
    expect(bars[view.trade!.entryIdx].time).toBe(trade.entryTime);
    expect(bars[view.trade!.exitIdx].time).toBe(trade.exitTime);
    expect(view.trade!.outcome).toBe("win");
    expect(view.trade!.meta).toBe("LONG · 26 MIN");
    expect(view.handle).toBe("@me");
    expect(view.tf).toBe("1m");
    expect(view.simulated).toBe(true);
  });
  it("dates it in New York time", () => {
    expect(view.date).toBe("Tue 8 Dec · 09:47 ET");
  });
  it("leaves the trade off a card whose window misses it", () => {
    const early = cardBars(all, { timeframe: "1m", from: OPEN - 100 * 60, to: OPEN - 60 * 60 });
    expect(cardView({ ...card, from: OPEN - 100 * 60, to: OPEN - 60 * 60 }, early, trade, MNQ, { handle: "" }, false).trade).toBeNull();
  });
  it("keeps the stop and the target inside the plot", () => {
    expect(yOf(g, trade.stop!)).toBeLessThan(g.plot.y + g.plot.h);
    expect(yOf(g, trade.target!)).toBeGreaterThan(g.plot.y);
  });
  it("puts a mark's ends at the middle of the candles they were set on", () => {
    const m = view.marks[0];
    expect(xAt(g, m.i1)).toBeCloseTo(xOf(g, Math.floor(m.i1)), 5);
    expect(m.p1).toBe(line.a.p);
  });
  it("catches a candle's high under the pointer, and leaves it alone when asked", () => {
    const k = 12;
    const caught = pointAt(view, g, xOf(g, k), yOf(g, bars[k].high) + 6, "1m", MNQ.tickSize);
    expect(caught.caught).toBe(true);
    expect(caught.anchor.p).toBe(bars[k].high);
    expect(caught.anchor.t).toBe(bars[k].time + 30);
    const free = pointAt(view, g, xOf(g, k), yOf(g, bars[k].high) + 6, "1m", MNQ.tickSize, true);
    expect(free.caught).toBe(false);
    expect(free.anchor.p % MNQ.tickSize).toBe(0);
  });
  it("finds a mark under the pointer: its body, and its ends once selected", () => {
    const m = view.marks[0];
    const mid = { x: (xAt(g, m.i1) + xAt(g, m.i2)) / 2, y: (yOf(g, m.p1) + yOf(g, m.p2)) / 2 };
    expect(hitMark(view.marks, g, mid.x, mid.y, null)).toEqual({ id: "m1", part: "body" });
    expect(hitMark(view.marks, g, xAt(g, m.i2), yOf(g, m.p2), "m1")).toEqual({ id: "m1", part: "b" });
    expect(hitMark(view.marks, g, mid.x, mid.y - 200, null)).toBeNull();
  });
  it("moves a mark whole or by one end", () => {
    const whole = moveMark(line, "body", { t: 120, p: 5 }, { t: 0, p: 0 });
    expect(whole.a).toEqual({ t: line.a.t + 120, p: line.a.p + 5 });
    expect("b" in whole && whole.b).toEqual({ t: line.b.t + 120, p: line.b.p + 5 });
    const end = moveMark(line, "b", { t: 1, p: 2 }, { t: 0, p: 0 });
    expect(end.a).toEqual(line.a);
    expect("b" in end && end.b).toEqual({ t: 1, p: 2 });
  });
  it("numbers the next step after the highest on the card", () => {
    expect(nextStep([])).toBe(1);
    expect(nextStep([line, { id: "s", type: "step", a: line.a, n: 3 }])).toBe(4);
  });
});

describe("the tools' rules", () => {
  const all = minutes(240);
  const card = newCard(trade, "1m");
  const bars = cardBars(all, card);
  const zone: Mark = { id: "z", type: "zone", a: { t: bars[10].time + 30, p: bars[10].low }, b: { t: bars[20].time + 30, p: bars[20].high } };
  const view = cardView({ ...card, marks: [zone] }, bars, trade, MNQ, { handle: "" }, false);
  const g = cardGeometry(view, 1080, 1350);
  const m = view.marks[0];
  const [ax, ay, bx, by] = [xAt(g, m.i1), yOf(g, m.p1), xAt(g, m.i2), yOf(g, m.p2)];

  it("holds a line level or upright with Shift, whichever the pointer is nearer", () => {
    const fixed = { t: 1000, p: 50 };
    expect(straightened(fixed, { t: 1600, p: 53 }, 200, -30, true, 9)).toEqual({ t: 1600, p: 50 });
    expect(straightened(fixed, { t: 1060, p: 70 }, 20, -200, true, 9)).toEqual({ t: 1000, p: 70 });
  });
  it("levels a nearly level line by itself, and leaves any other alone", () => {
    const fixed = { t: 1000, p: 50 };
    expect(straightened(fixed, { t: 1600, p: 50.5 }, 200, 6, false, 9)).toEqual({ t: 1600, p: 50 });
    expect(straightened(fixed, { t: 1600, p: 53 }, 200, 30, false, 9)).toEqual({ t: 1600, p: 53 });
    // A short stub is not levelled: it has not gone far enough to say
    expect(straightened(fixed, { t: 1010, p: 50.5 }, 10, 6, false, 9)).toEqual({ t: 1010, p: 50.5 });
    // Placed freely, nothing levels it
    expect(straightened(fixed, { t: 1600, p: 50.5 }, 200, 6, false, 0)).toEqual({ t: 1600, p: 50.5 });
  });
  it("grabs a selected zone by any corner or side, and its inside otherwise", () => {
    expect(hitMark(view.marks, g, bx, (ay + by) / 2, "z")).toEqual({ id: "z", part: "bt" });
    expect(hitMark(view.marks, g, ax, (ay + by) / 2, "z")).toEqual({ id: "z", part: "at" });
    expect(hitMark(view.marks, g, (ax + bx) / 2, ay, "z")).toEqual({ id: "z", part: "ap" });
    expect(hitMark(view.marks, g, (ax + bx) / 2, by, "z")).toEqual({ id: "z", part: "bp" });
    expect(hitMark(view.marks, g, ax, by, "z")).toEqual({ id: "z", part: "ab" });
    expect(hitMark(view.marks, g, bx, ay, "z")).toEqual({ id: "z", part: "ba" });
    expect(hitMark(view.marks, g, (ax + bx) / 2, (ay + by) / 2, "z")).toEqual({ id: "z", part: "body" });
    // Not selected: its side is just part of it
    expect(hitMark(view.marks, g, bx, (ay + by) / 2, null)).toEqual({ id: "z", part: "body" });
  });
  it("gives the selected zone's side the press even with a line lying over it", () => {
    const over: Mark = { id: "over", type: "line", a: zone.a, b: { t: zone.b.t, p: (zone.a.p + zone.b.p) / 2 } };
    const both = cardView({ ...card, marks: [zone, over] }, bars, trade, MNQ, { handle: "" }, false);
    expect(hitMark(both.marks, g, bx, (ay + by) / 2, "z")).toEqual({ id: "z", part: "bt" });
    // With nothing selected the line, on top, is what is picked
    expect(hitMark(both.marks, g, bx, (ay + by) / 2, null)).toEqual({ id: "over", part: "body" });
  });
  it("widens a zone by its side without moving its height, and the reverse", () => {
    const wider = moveMark(zone, "bt", { t: 9999, p: 1 }, { t: 0, p: 0 });
    expect(wider).toMatchObject({ a: zone.a, b: { t: 9999, p: zone.b.p } });
    const taller = moveMark(zone, "ap", { t: 9999, p: 1 }, { t: 0, p: 0 });
    expect(taller).toMatchObject({ a: { t: zone.a.t, p: 1 }, b: zone.b });
    const corner = moveMark(zone, "ab", { t: 7, p: 3 }, { t: 0, p: 0 });
    expect(corner).toMatchObject({ a: { t: 7, p: zone.a.p }, b: { t: zone.b.t, p: 3 } });
  });
  it("has no right side to drag on a zone carried to the edge", () => {
    const carried = cardView({ ...card, marks: [{ ...zone, extend: true }] }, bars, trade, MNQ, { handle: "" }, false);
    expect(hitMark(carried.marks, g, bx, (ay + by) / 2, "z")?.part).toBe("body");
  });
  it("lays the bench out with no room for a header or a result, at the scale given", () => {
    const bench = cardGeometry(view, 2200, 620, 1.2);
    expect(bench.s).toBe(1.2);
    expect(bench.plot.y).toBeLessThan(60);
    expect(bench.plot.y + bench.plot.h).toBeGreaterThan(620 - 60);
    // The same candles in the same order, so a mark lands on the same candle as on the card
    expect(bench.n).toBe(g.n);
  });
  it("halves a range on the tick", () => {
    expect(halfPrice({ a: { t: 0, p: 25_100 }, b: { t: 0, p: 25_110.25 } }, MNQ.tickSize)).toBe(25_105.25);
  });
  it("measures a move in points, ticks and R of the trade's stop", () => {
    expect(measureText(25_100, 25_138.25, MNQ, null)).toBe("38.25 pts · 153 ticks");
    expect(measureText(25_138.25, 25_100, MNQ, 12.5)).toBe("38.25 pts · 153 ticks · 3.06R");
  });
  it("runs a line on to the right edge along its slope", () => {
    expect(rayEnd(0, 100, 50, 90, 200)).toEqual([200, 60]);
    // One drawn right to left, or already at the edge, is left as it is
    expect(rayEnd(50, 100, 0, 90, 200)).toEqual([0, 90]);
  });
});

describe("candles that do not hold the trade", () => {
  const all = minutes(240);
  it("are told from those that do", () => {
    expect(tradeFits(all, trade, MNQ.tickSize)).toBe(true);
    // The same trade against prices a thousand points away: taken on simulated prices, read back from a live feed
    expect(tradeFits(all, { ...trade, entry: 26_200 }, MNQ.tickSize)).toBe(false);
    expect(tradeFits([], trade, MNQ.tickSize)).toBe(false);
  });
});

describe("a backtest trade as the journal hands it to a card", () => {
  it("carries its stop, its target counted from the fill, and where its prices came from", () => {
    const order = { id: "o1", symbol: "MNQ", side: "long", entry: { kind: "market" }, stop: 24_990, target: 25_010, placement: [1 / 3, 2 / 3], targetR: 1.5, at: OPEN };
    const result = { id: "o1", side: "long", contracts: 2, fillTime: OPEN + 60, exitTime: OPEN + 600, fill: 25_000, exit: 25_015, pnl: 60, r: 1.5 };
    const run = { id: "r", symbol: "MNQ", prices: "simulated", mornings: [{ date: "2026-12-08", orders: [order], results: [result] }] };
    const [idea] = ideasFromRuns([run as never], () => "Run");
    expect(idea.stop).toBe(24_990);
    // 1.5R of the 10 points from the fill to the stop, not the box's own target
    expect(idea.target).toBe(25_015);
    expect(idea.history).toBe("feed");
    expect(idea.simulated).toBe(true);
  });
});

const MINUTES = minutes(240);

describe("the story: higher timeframes first", () => {
  it("opens a one minute trade on the 4H, the 1H and the 15m, and longer entries on longer charts", () => {
    expect(storyTimeframes("1m")).toEqual(["4h", "1h", "15m"]);
    expect(storyTimeframes("5m")).toEqual(["1D", "4h", "30m"]);
    expect(storyTimeframes("15m")).toEqual(["1D", "4h"]);
    expect(storyTimeframes("1h")).toEqual(["1D"]);
    expect(storyTimeframes("1D")).toEqual([]);
  });
  it("adds the missing timeframes, keeps the cards there with their marks, and ends on the trade", () => {
    const own = { ...newCard(trade, "1m"), marks: [{ id: "m1", type: "level", a: { t: trade.entryTime, p: trade.entry } }] as Mark[] };
    const hour = { ...newCard(trade, "1h", "The hour"), marks: [{ id: "m2", type: "level", a: { t: trade.entryTime, p: trade.entry } }] as Mark[] };
    const five = newCard(trade, "5m");
    const before = beforeCard(trade, own);
    const story = storyCards(trade, [five, before, hour, own]);
    expect(story.map((c) => c.timeframe)).toEqual(["4h", "1h", "15m", "5m", "1m", "1m"]);
    expect(story[1]).toBe(hour);
    expect(story[3]).toBe(five);
    expect(story[4]).toBe(before);
    expect(story[5]).toBe(own);
    // Built again it changes nothing
    expect(storyCards(trade, story)).toEqual(story);
  });
});

describe("a before card", () => {
  const own = newCard(trade, "1m");
  const at = (minute: number, p = trade.entry): { t: number; p: number } => ({ t: OPEN + minute * 60 + 30, p });
  it("takes the marks that were there by the entry and leaves the rest to the after", () => {
    const marked = { ...own, marks: [{ id: "early", type: "level", a: at(5) }, { id: "across", type: "line", a: at(5), b: at(30) }, { id: "late", type: "step", n: 1, a: at(30) }] as Mark[] };
    const before = beforeCard(trade, marked);
    expect(before.before).toBe(true);
    expect([before.timeframe, before.from, before.to]).toEqual([own.timeframe, own.from, own.to]);
    expect(before.marks).toHaveLength(1);
    expect(before.marks[0]).toMatchObject({ type: "level", a: at(5) });
    expect(before.marks[0].id).not.toBe("early");
  });
  it("stops its candles at the entry, its last candle as it stood at the fill, and keeps the room after", () => {
    const before = beforeCard(trade, own);
    const whole = cardBars(MINUTES, own);
    const { bars, room } = cardCandles(MINUTES, before, trade);
    const last = bars[bars.length - 1];
    expect(last.time).toBe(trade.entryTime - (trade.entryTime % 60));
    expect(last.close).toBe(trade.entry);
    expect(last.high).toBeGreaterThanOrEqual(trade.entry);
    expect(last.low).toBeLessThanOrEqual(trade.entry);
    expect(bars.length + room).toBe(whole.length);
    expect(bars.slice(0, -1)).toEqual(whole.slice(0, bars.length - 1));
    // A card that is not a before card has all its candles and no room
    expect(cardCandles(MINUTES, own, trade)).toEqual({ bars: whole, room: 0 });
  });
  it("on a longer timeframe builds its last candle from the minutes before the fill alone", () => {
    const five = { ...newCard(trade, "5m"), before: true };
    const { bars } = cardCandles(MINUTES, five, trade);
    const last = bars[bars.length - 1];
    expect(last.time).toBeLessThanOrEqual(trade.entryTime);
    expect(last.time + 300).toBeGreaterThan(trade.entryTime);
    expect(last.close).toBe(trade.entry);
  });
  it("draws the plan alone: its box to the right edge, no exit, and the reward planned where the result goes", () => {
    const before = beforeCard(trade, own);
    const { bars, room } = cardCandles(MINUTES, before, trade);
    const view = cardView(before, bars, trade, MNQ, { handle: "" }, false, room);
    expect(view.before).toBe(true);
    expect(view.trade).toMatchObject({ plan: true, exit: trade.entry, outcome: "flat", how: "Before the entry", entryIdx: bars.length - 1, exitIdx: bars.length + room - 1 });
    expect(planText(trade)).toEqual({ text: "2.00R", meta: "LONG · THE PLAN" });
    expect(planText({ ...trade, target: null })).toEqual({ text: "LONG", meta: "THE PLAN" });
    // The empty room is part of the card's width
    const g = cardGeometry(view, 1080, 1350);
    expect(g.n).toBe(bars.length + room);
    expect(xOf(g, bars.length - 1)).toBeLessThan(g.plot.x + g.plot.w - g.slot * (room - 1));
  });
});

describe("marks shown on every card", () => {
  const own = newCard(trade, "1m");
  const hour = newCard(trade, "15m");
  const level = { id: "pdh", type: "level", a: { t: trade.entryTime - 3 * 3600, p: trade.entry + 5 }, label: "PDH", everywhere: true } as Mark;
  const zone = { id: "fvg", type: "zone", a: { t: trade.entryTime - 600, p: trade.entry - 4 }, b: { t: trade.entryTime - 300, p: trade.entry + 2 }, everywhere: true } as Mark;
  const far = { id: "far", type: "level", a: { t: trade.entryTime, p: trade.entry + 5000 }, everywhere: true } as Mark;
  const mine = { id: "mine", type: "level", a: { t: trade.entryTime, p: trade.entry } } as Mark;
  const step = { id: "s1", type: "step", n: 1, a: { t: trade.entryTime, p: trade.entry }, everywhere: true } as Mark;
  const cards = [{ ...hour, marks: [level, zone, far, mine, step] }, own];
  const view = (card: (typeof cards)[number]) => cardView(card, cardBars(MINUTES, card), trade, MNQ, { handle: "" }, false, 0, cards);
  it("are placed on the other cards by their time and price, apart from each card's own marks", () => {
    const onOwn = view(cards[1]);
    expect(onOwn.marks).toEqual([]);
    expect(onOwn.carried.map((m) => m.id)).toEqual(["pdh", "fvg"]);
    // A level from before the card's first candle starts at its left edge
    expect(onOwn.carried[0].i1).toBe(0);
    const placed = onOwn.carried[1];
    expect(placed.i1).toBeCloseTo(indexAt(onOwn.bars, "1m", zone.a.t));
    // On its own card it is a mark like any other, and nothing is carried there twice
    const onHour = view(cards[0]);
    expect(onHour.marks.map((m) => m.id)).toEqual(["pdh", "fvg", "far", "mine", "s1"]);
    expect(onHour.carried).toEqual([]);
  });
  it("leave out what falls off the card's prices, each card's steps, and marks not switched on", () => {
    const ids = view(cards[1]).carried.map((m) => m.id);
    expect(ids).not.toContain("far");
    expect(ids).not.toContain("mine");
    expect(ids).not.toContain("s1");
  });
});

describe("the position tool on each card", () => {
  const card = newCard(trade, "1m");
  it("follows the look until the card is given its own", () => {
    expect(partsOf(card, {})).toEqual({ box: true, tags: true, path: true });
    expect(partsOf(card, { box: false, path: false })).toEqual({ box: false, tags: true, path: false });
    expect(partsOf({ parts: { box: true } }, { box: false, tags: false })).toEqual({ box: true, tags: false, path: true });
  });
  it("is off by default away from the trade's entry timeframe, until the card switches it on (21 Dec 2026)", () => {
    const entry = entryTimeframe(trade);
    expect(showsTool(entry, trade)).toBe(true);
    expect(showsTool("4h", trade)).toBe(false);
    expect(showsTool("1D", trade)).toBe(false);
    const higher = newCard(trade, "4h");
    const bars = cardBars(MINUTES, higher);
    expect(cardView(higher, bars, trade, MNQ, { handle: "" }, false).parts).toEqual({ box: false, tags: false, path: false });
    // The card's own choice wins, a part at a time
    expect(cardView({ ...higher, parts: { box: true } }, bars, trade, MNQ, { handle: "" }, false).parts).toEqual({ box: true, tags: false, path: false });
    // On the entry timeframe it is all there, and a choice to hide a part still holds
    const own = newCard(trade, entry);
    expect(cardView(own, cardBars(MINUTES, own), trade, MNQ, { handle: "" }, false).parts).toEqual({ box: true, tags: true, path: true });
    expect(partsOf({ parts: { tags: false } }, {}, false)).toEqual({ box: true, tags: false, path: true });
    // A trade held for hours starts on 5m: its 1m card, finer, shows the tool too
    const long = { ...trade, exitTime: trade.entryTime + 3 * 3600 };
    expect(entryTimeframe(long)).toBe("5m");
    expect(showsTool("1m", long)).toBe(true);
    expect(showsTool("15m", long)).toBe(false);
  });
  it("keeps only the choices that differ from what the card shows anyway", () => {
    // Switched on away from the entry timeframe, then off again: nothing is left to hide it back on the entry one
    const on = withParts({}, { box: true }, {}, true);
    expect(on).toEqual({ box: true });
    expect(withParts({ parts: on }, { box: false }, {}, true)).toBeUndefined();
    // Hidden on the entry timeframe is a choice, and stays one
    expect(withParts({}, { tags: false }, {}, false)).toEqual({ tags: false });
    expect(withParts({ parts: { tags: false } }, { tags: true }, {}, false)).toBeUndefined();
    // Other choices on the card are left as they are
    expect(withParts({ parts: { path: false } }, { box: false }, {}, false)).toEqual({ path: false, box: false });
  });
  it("is shown or hidden on one card without touching another", () => {
    const bars = cardBars(MINUTES, card);
    const hidden = cardView({ ...card, parts: { box: false } }, bars, trade, MNQ, { handle: "" }, false);
    const other = cardView(newCard(trade, "1m"), bars, trade, MNQ, { handle: "" }, false);
    expect(hidden.parts.box).toBe(false);
    expect(other.parts.box).toBe(true);
  });
});

describe("a candle's width on a card", () => {
  it("is the chart's own share of its slot, however far the card is zoomed in (21 Dec 2026)", () => {
    // Zoomed in: four fifths of the slot, where a fixed widest body once left gaps as wide as the candles
    expect(bodyWidth({ slot: 108, s: 1 }) / 108).toBeCloseTo(0.8, 1);
    expect(bodyWidth({ slot: 300, s: 1 }) / 300).toBeCloseTo(0.8, 2);
    // The share only falls as the candles spread, as the chart's does, and small candles keep a gap
    const shares = [3, 6, 12, 24, 60, 120].map((slot) => bodyWidth({ slot, s: 1 }) / slot);
    for (let i = 1; i < shares.length; i++) expect(shares[i]).toBeLessThanOrEqual(shares[i - 1]);
    expect(shares[0]).toBeCloseTo(0.86, 2);
    // The same share at any scale of the canvas, and never thinner than can be seen
    expect(bodyWidth({ slot: 216, s: 2 })).toBeCloseTo(bodyWidth({ slot: 108, s: 1 }) * 2, 6);
    expect(bodyWidth({ slot: 1, s: 1 })).toBe(2);
  });
});

describe("a market's price scale in the bench, set by hand", () => {
  const bars = [
    { high: 110, low: 100 },
    { high: 120, low: 104 },
  ];
  it("fits its candles until then", () => {
    expect(fitRange(bars)).toEqual({ lo: 100, hi: 120 });
    expect(fitRange([])).toBeNull();
    // A flat stretch still has a range to draw in
    expect(fitRange([{ high: 5, low: 5 }])).toEqual({ lo: 5, hi: 6 });
  });
  it("stretches as the chart's own price scale does: up for taller candles, about the middle (21 Dec 2026)", () => {
    const start = { lo: 100, hi: 120 };
    // Dragged up from the middle of a 400 tall pane: fewer prices shown, so every candle is taller
    const taller = stretchedRange(start, 400, 200, 100);
    expect(taller.hi - taller.lo).toBeLessThan(20);
    expect((taller.lo + taller.hi) / 2).toBeCloseTo(110, 9);
    // The library's rule: (400 - 200 + 79.8) / (400 - 100 + 79.8) of the range
    expect(taller.hi - taller.lo).toBeCloseTo((20 * 279.8) / 379.8, 6);
    // Down shows more, and letting go where it began changes nothing
    const shorter = stretchedRange(start, 400, 200, 300);
    expect(shorter.hi - shorter.lo).toBeGreaterThan(20);
    expect(stretchedRange(start, 400, 200, 200)).toEqual(start);
    // Never more than ten times taller in one drag, however far up it goes
    const most = stretchedRange(start, 400, 399, -5000);
    expect(most.hi - most.lo).toBeGreaterThanOrEqual(2 - 1e-9);
  });
  it("moves with its candles and zooms about the price under the pointer", () => {
    expect(shiftedRange({ lo: 100, hi: 120 }, 5)).toEqual({ lo: 105, hi: 125 });
    const zoomed = scaledRange({ lo: 100, hi: 120 }, 105, 0.5);
    expect(zoomed).toEqual({ lo: 102.5, hi: 112.5 });
    // The price under the pointer keeps its place: a quarter of the way up, before and after
    expect((105 - zoomed.lo) / (zoomed.hi - zoomed.lo)).toBeCloseTo(0.25, 9);
  });
  it("is what the bench's geometry shows, in place of the fit", () => {
    const view = { bars: [{ time: 0, open: 101, high: 110, low: 100, close: 108, volume: 1 }], trade: null };
    const fitted = cardGeometry(view, 2000, 600, 1);
    expect(fitted.lo).toBeLessThan(100);
    const byHand = cardGeometry(view, 2000, 600, 1, { lo: 104, hi: 106 });
    expect([byHand.lo, byHand.hi]).toEqual([104, 106]);
    // The same candles in the same columns, so a mark stays on its candle
    expect(byHand.slot).toBe(fitted.slot);
    // A candle's high is now off the top of the pane, and its 105 in the middle of it
    expect(yOf(byHand, 110)).toBeLessThan(byHand.plot.y);
    expect(yOf(byHand, 105)).toBeCloseTo(byHand.plot.y + byHand.plot.h / 2, 6);
    // A range with nothing in it is not taken
    expect(cardGeometry(view, 2000, 600, 1, { lo: 5, hi: 5 }).lo).toBe(fitted.lo);
  });
  it("gives each market under the card a pane of its own, fitted until its scale is set", () => {
    const others = [
      { symbol: "MNQ", bars },
      { symbol: "MYM", bars: [{ high: 50, low: 40 }] },
      { symbol: "M2K", bars: [] },
    ];
    const boxes = paneBoxes(900, 1, others, { MYM: { lo: 44, hi: 46 } });
    // A market with no candles has no pane, and the rest keep their thirds
    expect(boxes.map((b) => b.symbol)).toEqual(["MNQ", "MYM"]);
    expect(boxes.map((b) => b.top)).toEqual([0, 300]);
    expect(boxes[0].byHand).toBe(false);
    expect(boxes[0].range).toEqual({ lo: 100, hi: 120 });
    expect(boxes[1].byHand).toBe(true);
    expect(boxes[1].range).toEqual({ lo: 44, hi: 46 });
    // A fitted pane's high and low sit at the ends of its candles' part
    expect(paneY(boxes[0], 120)).toBe(boxes[0].y);
    expect(paneY(boxes[0], 100)).toBe(boxes[0].y + boxes[0].h);
    // Stretched, a price outside what is shown lies past the pane
    expect(paneY(boxes[1], 50)).toBeLessThan(boxes[1].top);
  });
  it("names round prices down the scale, on the tick", () => {
    expect(priceTicks({ lo: 7391, hi: 7425 }, 0.25)).toEqual([7400, 7410, 7420]);
    expect(priceTicks({ lo: 100.1, hi: 101.9 }, 0.25)).toEqual([100.5, 101, 101.5]);
    // Never finer than the tick, and nothing for a range with no height
    expect(priceTicks({ lo: 10, hi: 10.5 }, 0.25)).toEqual([10, 10.25, 10.5]);
    expect(priceTicks({ lo: 10, hi: 10 }, 0.25)).toEqual([]);
  });
});
