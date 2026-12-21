import { describe, expect, it } from "vitest";
import type { Drawing } from "@/lib/drawings/model";
import type { Bar } from "@/lib/market/types";
import { cardCandles, cardView, defaultCards, withCard, type ShareCard, type ShareTrade } from "@/lib/share/card";
import { afterMoment, entryMoment, markupCard, marksFromDrawings, markupWindow, toneOf } from "@/lib/share/markup";
import { getSymbol } from "@/lib/market/symbols";

// 14:00 UTC on a Wednesday: 09:00 or 10:00 in New York, a whole hour either way
const T0 = Date.UTC(2026, 10, 18, 14, 0) / 1000;
const minutes = (count: number, from = T0, base = 100): Bar[] =>
  Array.from({ length: count }, (_, i) => ({ time: from + i * 60, open: base + i * 0.25, high: base + i * 0.25 + 1, low: base + i * 0.25 - 1, close: base + i * 0.25 + 0.5, volume: 10 }));
const fives = (count: number): Bar[] => Array.from({ length: count }, (_, i) => ({ time: T0 + i * 300, open: 100, high: 102, low: 99, close: 101, volume: 50 }));

const trade: ShareTrade = {
  id: "t1",
  symbol: "MES",
  side: "long",
  entryTime: T0 + 60 * 60 + 20,
  exitTime: T0 + 90 * 60 + 5,
  entry: 115,
  exit: 119,
  stop: 113,
  target: 119,
  contracts: 2,
  pnl: 40,
  r: 2,
} as ShareTrade;

const style = { color: "#f23645", width: 2 as const, dash: "solid" as const };

describe("the candles a chart shows, as a card's window", () => {
  it("takes the first and last candle in view", () => {
    const bars = fives(40);
    expect(markupWindow({ left: T0 + 5 * 300 + 10, right: T0 + 20 * 300 + 10 }, bars, "5m")).toEqual({ from: T0 + 5 * 300, to: T0 + 20 * 300 });
  });
  it("holds no more than the newest 320", () => {
    const bars = Array.from({ length: 500 }, (_, i) => ({ time: T0 + i * 60, open: 1, high: 2, low: 0, close: 1, volume: 1 }));
    const w = markupWindow({ left: T0, right: T0 + 499 * 60 }, bars, "1m")!;
    expect(w.to).toBe(T0 + 499 * 60);
    expect((w.to - w.from) / 60 + 1).toBe(320);
  });
  it("is nothing when no candle is in view", () => {
    expect(markupWindow({ left: T0 - 5000, right: T0 - 4000 }, fives(10), "5m")).toBeNull();
  });
});

describe("a drawing's colour on a card", () => {
  it("reads the chart's text colour and near black or white as ink, a grey as grey", () => {
    expect(toneOf("auto")).toBe("ink");
    expect(toneOf("#111111")).toBe("ink");
    expect(toneOf("#787b86")).toBe("muted");
  });
  it("takes the nearest of the card's colours", () => {
    expect(toneOf("#2962ff")).toBe("blue");
    expect(toneOf("#089981")).toBe("green");
    expect(toneOf("#f23645")).toBe("red");
    expect(toneOf("#ff9800")).toBe("amber");
  });
});

describe("what is drawn on the chart, as a card's marks", () => {
  const bars = fives(40);
  const on = { bars, timeframe: "5m" as const, tick: 0.25, from: T0, to: T0 + 39 * 300 };
  const at = (i: number, price: number) => ({ time: T0 + i * 300, price });

  it("turns each kind a card has a shape for into its mark, in the card's colours and weights", () => {
    const drawings: Drawing[] = [
      { id: "a", kind: "trend", a: at(2, 101), b: at(10, 104), extend: "right", style, label: "SMT" },
      { id: "b", kind: "arrow", a: at(3, 101), b: at(6, 103), style: { ...style, width: 4, dash: "dashed" } },
      { id: "c", kind: "hline", price: 105.5, style: { ...style, color: "#2962ff" }, draw: { at: T0 } },
      { id: "d", kind: "rect", a: at(4, 100), b: at(8, 102), extend: "none", fvg: true, style },
      { id: "e", kind: "half", a: at(5, 100), b: at(9, 104), shade: "b", style },
      { id: "f", kind: "text", at: at(7, 103), text: "Swept the low\nthen held", size: "m", style },
    ] as unknown as Drawing[];
    const { marks, left } = marksFromDrawings(drawings, on);
    expect(left).toBe(0);
    expect(marks.map((m) => m.type)).toEqual(["line", "arrow", "level", "zone", "half", "text"]);
    expect(marks[0]).toMatchObject({ a: { t: T0 + 600, p: 101 }, b: { t: T0 + 3000, p: 104 }, extend: true, tone: "red", weight: 2, label: "SMT" });
    expect(marks[1]).toMatchObject({ weight: 3, dash: true });
    expect(marks[2]).toMatchObject({ a: { t: T0, p: 105.5 }, tone: "blue", dash: true, label: "DOL" });
    expect(marks[3]).toMatchObject({ label: "FVG" });
    expect(marks[4]).toMatchObject({ flip: true });
    expect(marks[5]).toMatchObject({ label: "Swept the low then held" });
  });

  it("leaves out hidden drawings, those kept to other timeframes and those outside the window", () => {
    const drawings = [
      { id: "a", kind: "trend", a: at(2, 101), b: at(10, 104), extend: "none", style, hidden: true },
      { id: "b", kind: "trend", a: at(2, 101), b: at(10, 104), extend: "none", style, shown: { min: 3600, max: 86400 } },
      { id: "c", kind: "trend", a: { time: T0 - 9000, price: 101 }, b: { time: T0 - 6000, price: 102 }, extend: "none", style },
      { id: "d", kind: "trend", a: { time: T0 - 9000, price: 101 }, b: { time: T0 - 6000, price: 102 }, extend: "right", style },
    ] as unknown as Drawing[];
    const { marks } = marksFromDrawings(drawings, on);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ type: "line", extend: true });
  });

  it("counts the kinds a card has no shape for", () => {
    const drawings = [
      { id: "a", kind: "vline", time: T0 + 600, style },
      { id: "b", kind: "fib", a: at(1, 100), b: at(5, 104), style },
    ] as unknown as Drawing[];
    expect(marksFromDrawings(drawings, on)).toEqual({ marks: [], left: 2 });
  });
});

describe("the card for what a chart shows", () => {
  const window = { from: T0, to: T0 + 100 * 60 };
  it("is a plain card of the trade's market with the whole trade on screen", () => {
    const card = markupCard(trade, { symbol: "MES", timeframe: "1m", window, at: afterMoment(trade), marks: [] });
    expect(card).toMatchObject({ timeframe: "1m", from: T0, to: window.to });
    expect(card.symbol).toBeUndefined();
    expect(card.before).toBeUndefined();
    expect(card.until).toBeUndefined();
  });
  it("is the trade's before card when saved as it stood at the entry, with room after its candles", () => {
    const card = markupCard(trade, { symbol: "MES", timeframe: "1m", window: { from: T0, to: T0 + 60 * 60 }, at: entryMoment(trade), marks: [] });
    expect(card.before).toBe(true);
    expect(card.to).toBe(T0 + 68 * 60);
  });
  it("names another market and stops at the moment shown", () => {
    const at = entryMoment(trade);
    const card = markupCard(trade, { symbol: "MNQ", timeframe: "5m", window: { from: T0, to: T0 + 55 * 60 }, at, marks: [] });
    expect(card).toMatchObject({ symbol: "MNQ", until: at });
    expect(card.before).toBeUndefined();
  });
  it("another market's card with the whole trade played is not cut", () => {
    const card = markupCard(trade, { symbol: "MNQ", timeframe: "5m", window, at: afterMoment(trade), marks: [] });
    expect(card.symbol).toBe("MNQ");
    expect(card.until).toBeUndefined();
    expect(card.to).toBe(window.to);
  });
});

describe("a saved card among the trade's cards", () => {
  const cards = defaultCards(trade);
  const own = cards[cards.length - 1];
  const make = (timeframe: ShareCard["timeframe"], extra: Partial<ShareCard> = {}): ShareCard => ({ id: `new-${timeframe}`, timeframe, from: T0, to: T0 + 6000, title: "", sub: "", marks: [], ...extra });
  it("keeps the trade's own card last", () => {
    const next = withCard(cards, make("1h"));
    expect(next[next.length - 1].id).toBe(own.id);
    expect(next).toHaveLength(cards.length + 1);
  });
  it("runs from the longest timeframe to the shortest, after those already on its timeframe", () => {
    const first = withCard([own], make("15m"));
    const second = withCard(first, make("4h"));
    const third = withCard(second, { ...make("15m"), id: "again" });
    expect(third.map((c) => c.id)).toEqual(["new-4h", "new-15m", "again", own.id]);
  });
  it("puts a before card just ahead of the trade's own", () => {
    const next = withCard(withCard([own], make("4h")), make("1m", { before: true }));
    expect(next.map((c) => c.id)).toEqual(["new-4h", "new-1m", own.id]);
  });
});

describe("another market's card in the studio", () => {
  const look = { style: "clean", format: "square", measure: "r", date: true, handle: "" } as never;
  it("is drawn from its own market, with nothing of the trade on it", () => {
    const card: ShareCard = { id: "o", timeframe: "5m", from: T0, to: T0 + 119 * 60, title: "", sub: "", marks: [], symbol: "MNQ" };
    const { bars, room } = cardCandles(minutes(120, T0, 20000), card, trade);
    const view = cardView(card, bars, trade, getSymbol("MNQ"), look, false, room, [card]);
    expect(view.symbol).toBe("MNQ");
    expect(view.other).toBe(true);
    expect(view.trade).toBeNull();
    expect(view.before).toBe(false);
  });
  it("stops its candles at its moment and leaves the room empty", () => {
    const until = T0 + 60 * 60;
    const card: ShareCard = { id: "o", timeframe: "5m", from: T0, to: T0 + 115 * 60, title: "", sub: "", marks: [], symbol: "MNQ", until };
    const whole = cardCandles(minutes(120, T0, 20000), { ...card, until: undefined }, trade);
    const cut = cardCandles(minutes(120, T0, 20000), card, trade);
    expect(cut.bars.length).toBe(12);
    expect(cut.bars[cut.bars.length - 1].time).toBeLessThan(until);
    expect(cut.room).toBe(whole.bars.length - 12);
  });
  it("carries marks only between cards of one market", () => {
    const mark = { id: "m", type: "level" as const, a: { t: T0, p: 20010 }, everywhere: true };
    const mnq: ShareCard = { id: "a", timeframe: "5m", from: T0, to: T0 + 119 * 60, title: "", sub: "", marks: [mark], symbol: "MNQ" };
    const mes: ShareCard = { id: "b", timeframe: "5m", from: T0, to: T0 + 119 * 60, title: "", sub: "", marks: [] };
    const bars = cardCandles(minutes(120), mes, trade).bars;
    expect(cardView(mes, bars, trade, getSymbol("MES"), look, false, 0, [mnq, mes]).carried).toHaveLength(0);
    const again: ShareCard = { ...mnq, id: "c", marks: [] };
    const others = cardCandles(minutes(120, T0, 20000), again, trade).bars;
    expect(cardView(again, others, trade, getSymbol("MNQ"), look, false, 0, [mnq, again]).carried).toHaveLength(1);
  });
});
