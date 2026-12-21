import { describe, expect, it } from "vitest";
import { TradeBoxPrimitive } from "@/components/chart/tradeBox";
import { dayIdeas, finishedBoxes, hiddenText, shownBoxes, withoutBoxed } from "@/components/trade/finishedTrades";
import { ideaFromSink, ideasFromJournal } from "@/lib/journal/ideas";
import type { SinkTrade } from "@/lib/journal/sink";
import type { JournalTrade } from "@/lib/journal/store";
import { getSymbol } from "@/lib/market/symbols";

const MES = getSymbol("MES");
const at = (clock: string) => Date.parse(`2026-12-21T${clock}Z`);

// A long in equal division: leg 1 in at 7,404, leg 2 resting at 7,395 until the stop was trailed past it at 10:39 ET,
// then the stop to the entry, and out at the target
const sink = (over: Partial<SinkTrade> = {}): SinkTrade =>
  ({
    id: "engine-rs-9",
    origin: "engine",
    paper: false,
    date: "2026-12-21",
    entryTime: at("15:14:10"),
    exitTime: at("15:48:02"),
    symbol: "MES",
    side: "long",
    riskPerEntry: 200,
    firstStop: 7386,
    stop: 7404,
    target: 7422,
    style: "equal",
    pnlBasis: "fills",
    moves: [
      { at: at("15:39:24"), stop: 7400.75, by: "hand" },
      { at: at("15:44:00"), stop: 7404, by: "be" },
    ],
    legs: [
      { slot: 1, account: "A", accountSource: "engine", venue: "topstepx", triggered: true, result: "W", pnl: 360, contracts: 4, entry: 7404, exit: 7422, entryTime: at("15:14:10"), exitTime: at("15:48:02") },
      { slot: 2, account: "B", accountSource: "engine", venue: "topstepx", triggered: false, result: null, pnl: 0, contracts: 4, planned: 7395 },
    ],
    setup: "",
    tags: [],
    notes: "",
    rating: null,
    ...over,
  }) as SinkTrade;

const paper = (over: Partial<JournalTrade> = {}): JournalTrade => ({
  id: "p1",
  source: "paper",
  symbol: "MES",
  side: "short",
  qty: 2,
  entryTime: at("14:40:00"),
  exitTime: at("14:52:30"),
  entryPrice: 7410,
  exitPrice: 7420,
  pnl: -100,
  setup: "",
  tags: [],
  notes: "",
  rating: null,
  fills: [],
  stop: 7420,
  target: 7395,
  ...over,
});

describe("a finished trade stays on the live chart (21 Dec 2026)", () => {
  it("draws a Risk-Sync idea as one trade in R, its risk as armed, with where the stop ended and why leg 2 never went in", () => {
    const [box] = finishedBoxes(MES, [ideaFromSink(sink())!], [sink()]);
    expect(box).toMatchObject({
      key: "done:engine-rs-9",
      side: "long",
      status: "closed",
      from: at("15:14:10") / 1000,
      to: at("15:48:02") / 1000,
      entry: 7404,
      price: 7422,
      // R is measured to the stop it went in with; the stop as it went out is marked apart
      stop: 7386,
      stopMoved: 7404,
      target: 7422,
      title: "LONG · Target",
      // In R alone; its dollars are said under the pointer
      pnl: null,
      dollars: 360,
    });
    expect(box.r).toBeCloseTo(1, 6);
    expect(box.legs).toEqual([{ slot: 2, price: 7395, filled: false, r: null, note: "cancelled 10:39" }]);
    expect(box.leadR).not.toBeUndefined();
  });

  it("says no more than no fill for a leg no stop move went past, and nothing of a stop that never moved", () => {
    const plain = sink({ firstStop: undefined, stop: 7386, moves: undefined });
    const [box] = finishedBoxes(MES, [ideaFromSink(plain)!], [plain]);
    expect(box.stopMoved).toBeUndefined();
    expect(box.legs).toEqual([{ slot: 2, price: 7395, filled: false, r: null }]);
  });

  it("names how each trade ended", () => {
    const ideas = ideasFromJournal([
      paper(),
      paper({ id: "p2", exitPrice: 7395, pnl: 150 }),
      paper({ id: "p3", exitPrice: 7410.25, pnl: -2.5 }),
      paper({ id: "p4", exitPrice: 7403, pnl: 70 }),
      // No stop: nothing to measure R against, so it reads in dollars
      paper({ id: "p5", stop: undefined, target: undefined, exitPrice: 7403, pnl: 70 }),
    ]);
    const boxes = finishedBoxes(MES, ideas, []);
    expect(boxes.map((b) => [b.key, b.title])).toEqual([
      ["done:p1", "SHORT · Stopped"],
      ["done:p2", "SHORT · Target"],
      ["done:p3", "SHORT · Break-even"],
      ["done:p4", "SHORT · Closed"],
      ["done:p5", "SHORT · Closed"],
    ]);
    expect(boxes[0].r).toBeCloseTo(-1, 6);
    expect(boxes[0].pnl).toBeNull();
    expect(boxes[4]).toMatchObject({ r: null, pnl: 70, stop: null, target: null });
  });

  it("reads a leg stopped at its own stop as stopped, though the trade's stop was further", () => {
    // Leg 1 stopped where leg 2 was to go in, and leg 2 never filled in time
    const out = sink({ firstStop: undefined, stop: 7386, moves: undefined, legs: sink().legs.map((l) => (l.slot === 1 ? { ...l, exit: 7395, pnl: -180, result: "L" as const } : l)) });
    const [box] = finishedBoxes(MES, [ideaFromSink(out)!], [out]);
    expect(box.title).toBe("LONG · Stopped");
    expect(box.r).toBeCloseTo(-0.5, 6);
  });

  it("keeps to the chart's market", () => {
    expect(finishedBoxes(getSymbol("MNQ"), ideasFromJournal([paper()]), [])).toEqual([]);
  });

  it("takes the trading day's trades from the venue the page trades: real accounts' or paper's", () => {
    const now = at("16:00:00");
    const live: JournalTrade = paper({ id: "t1", source: "topstepx", account: "ACC-1" });
    const yesterday = paper({ id: "old", entryTime: Date.parse("2026-12-18T14:40:00Z"), exitTime: Date.parse("2026-12-18T14:52:30Z") });
    const trades = [paper(), live, yesterday];
    const sinks = [sink(), sink({ id: "engine-rs-p", paper: true })];
    expect(dayIdeas(trades, sinks, false, "2026-12-21", now).map((i) => i.id).sort()).toEqual(["engine-rs-p", "p1"]);
    expect(dayIdeas(trades, sinks, true, "2026-12-21", now).map((i) => i.id).sort()).toEqual(["engine-rs-9", "t1"]);
    // An evening trade is the next trading day's, whatever calendar date the idea carries
    const evening = sink({ id: "engine-eve", date: "2026-12-21", entryTime: Date.parse("2026-12-22T00:30:00Z"), exitTime: Date.parse("2026-12-22T00:50:00Z") });
    expect(dayIdeas([], [evening], true, "2026-12-21", now)).toEqual([]);
    expect(dayIdeas([], [evening], true, "2026-12-22", Date.parse("2026-12-22T01:00:00Z")).map((i) => i.id)).toEqual(["engine-eve"]);
  });

  it("shows them all until X hides them or one is put away, and says how many it is not showing", () => {
    const boxes = finishedBoxes(MES, ideasFromJournal([paper(), paper({ id: "p2", entryTime: at("15:10:00"), exitTime: at("15:20:00") })]), []);
    expect(shownBoxes(boxes, false, []).length).toBe(2);
    expect(hiddenText(boxes, false, [])).toBeNull();
    expect(shownBoxes(boxes, true, [])).toEqual([]);
    expect(hiddenText(boxes, true, [])).toBe("2 trades hidden");
    expect(shownBoxes(boxes, false, ["done:p1"]).map((b) => b.key)).toEqual(["done:p2"]);
    expect(hiddenText(boxes, false, ["done:p1"])).toBe("1 trade put away");
    // One put away on another market's chart is not counted here
    expect(hiddenText(boxes, false, ["done:elsewhere"])).toBeNull();
  });

  it("leaves out the account's own entry-to-exit line for a trade its box draws", () => {
    const boxes = finishedBoxes(MES, ideasFromJournal([paper()]), []);
    const drawn = { fromTime: at("14:40:00") / 1000, fromPrice: 7410, toTime: at("14:52:30") / 1000, toPrice: 7420, won: false };
    const older = { fromTime: Date.parse("2026-12-18T14:40:00Z") / 1000, fromPrice: 7300, toTime: Date.parse("2026-12-18T14:50:00Z") / 1000, toPrice: 7310, won: true };
    expect(withoutBoxed([drawn, older], boxes)).toEqual([older]);
  });

  it("finds a header under the pointer, and its × only while it has one", () => {
    const layer = new TradeBoxPrimitive();
    layer.headers = [
      { key: "done:a", x: 100, y: 50, w: 120, h: 18, closeX: null, title: "LONG · Target", standing: "+1.00R", result: 1 },
      { key: "done:b", x: 300, y: 50, w: 140, h: 18, closeX: 422, title: "SHORT · Stopped", standing: "−$100.00 · −1.00R", result: -1 },
    ];
    expect(layer.headerAt(150, 60)).toEqual({ key: "done:a", close: false });
    expect(layer.headerAt(215, 60)).toEqual({ key: "done:a", close: false });
    expect(layer.headerAt(330, 60)).toEqual({ key: "done:b", close: false });
    expect(layer.headerAt(430, 60)).toEqual({ key: "done:b", close: true });
    expect(layer.headerAt(150, 90)).toBeNull();
  });
});
