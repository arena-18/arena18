import { describe, expect, it } from "vitest";
import { KEEP_REACH_PX, readRiskSyncKey, riskSyncBoxes, riskSyncDragOthers, riskSyncDragTitle, riskSyncKey, riskSyncLines, tighterStop } from "@/components/trade/tradeLines";
import { getSymbol } from "@/lib/market/symbols";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

const MES = getSymbol("MES");

const leg = (over: Partial<IdeaLeg>): IdeaLeg => ({
  id: "l",
  slot: 1,
  account: "topstepx:1",
  accountName: "One",
  role: "primary",
  entry: 7035.5,
  contracts: 4,
  status: "filled",
  orderId: "1",
  placedAt: 1,
  fillPrice: 7033.75,
  error: null,
  ...over,
});

const idea = (over: Partial<Idea>): Idea =>
  ({
    id: "rs-1",
    symbol: "MES",
    side: "short",
    stop: 7077,
    target: 6990.5,
    status: "active",
    style: "equal",
    legs: [],
    events: [],
    warnings: [],
    ...over,
  }) as Idea;

describe("a running Risk-Sync trade's lines on the chart (11 Dec 2026)", () => {
  it("draws leg 1 in on its own stop, leg 2 resting, the trade's stop waiting and the target", () => {
    const lines = riskSyncLines(
      MES,
      [idea({ legs: [leg({ stop: 7055.5 }), leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, status: "resting", fillPrice: null })] })],
      7040,
    );
    const by = Object.fromEntries(lines.map((l) => [l.key, l]));
    expect(by[riskSyncKey("rs-1", "pos")]).toMatchObject({ price: 7033.75, tone: "text", close: "Flatten every leg" });
    expect(by[riskSyncKey("rs-1", "pos")].title).toContain("RS SHORT 4 · L1");
    // 6.25 points against a short of 4 MES at $5 a point
    expect(by[riskSyncKey("rs-1", "pos")].title).toContain("−$125");
    expect(by[riskSyncKey("rs-1", "entry", 2)]).toMatchObject({ price: 7055.5, tone: "muted" });
    expect(by[riskSyncKey("rs-1", "entry", 2)].drag).toBeUndefined();
    // Leg 1's own stop: 21.75 points on 4 MES
    expect(by[riskSyncKey("rs-1", "own", 1)]).toMatchObject({ price: 7055.5, tone: "loss" });
    expect(by[riskSyncKey("rs-1", "own", 1)].title).toContain("−$435");
    expect(by[riskSyncKey("rs-1", "sl")]).toMatchObject({ price: 7077, waiting: true });
    expect(by[riskSyncKey("rs-1", "tp")]).toMatchObject({ price: 6990.5, tone: "gain" });
    expect(by[riskSyncKey("rs-1", "tp")].title).toContain("+$865");
    // The trade's stop catches break-even, and the last place that keeps leg 2: a tick short of its entry
    expect(by[riskSyncKey("rs-1", "sl")].drag?.snaps).toEqual([
      { price: 7033.75, name: "BE" },
      { price: 7055.75, name: "keeps L2", reach: KEEP_REACH_PX },
    ]);
    // Leg 1's own stop sits on leg 2's entry, so any move of it cancels leg 2: it holds where it is
    expect(by[riskSyncKey("rs-1", "own", 1)].drag?.snaps).toContainEqual({ price: 7055.5, name: "keeps L2", reach: KEEP_REACH_PX });
  });

  it("says what a dragged stop does to the entry still resting (21 Dec 2026)", () => {
    const ideas = [idea({ legs: [leg({ stop: 7055.5 }), leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, status: "resting", fillPrice: null })] })];
    const sl = riskSyncKey("rs-1", "sl");
    const own = riskSyncKey("rs-1", "own", 1);
    const entry = riskSyncKey("rs-1", "entry", 2);
    // The trade's stop brought in but short of leg 2: it stays, and both tags say so
    expect(riskSyncDragTitle(MES, ideas, sl, 7060, null)).toContain("L2 stays");
    expect(riskSyncDragOthers(MES, ideas, sl, 7060)).toEqual([{ key: entry, title: "RS L2 SELL 4 · stays", tone: "muted" }]);
    // To or past its entry: cancelled, in red on the entry's own tag
    expect(riskSyncDragTitle(MES, ideas, sl, 7050, null)).toContain("cancels L2");
    expect(riskSyncDragOthers(MES, ideas, sl, 7050)).toEqual([{ key: entry, title: "RS L2 SELL 4 · cancels here", tone: "loss" }]);
    expect(riskSyncDragOthers(MES, ideas, sl, 7055.5)[0].tone).toBe("loss");
    // Leg 1's own stop: where it is nothing changes, and moved at all it cancels leg 2
    expect(riskSyncDragOthers(MES, ideas, own, 7055.5)[0].tone).toBe("muted");
    expect(riskSyncDragTitle(MES, ideas, own, 7055.5, "keeps L2")).not.toContain("cancels");
    expect(riskSyncDragOthers(MES, ideas, own, 7050)[0].tone).toBe("loss");
    expect(riskSyncDragTitle(MES, ideas, own, 7050, null)).toContain("cancels L2");
    // Caught at the place that keeps it, the tag says that once, and a target says nothing of the legs
    expect(riskSyncDragTitle(MES, ideas, sl, 7055.75, "keeps L2")).toBe("RS SL 7,055.75 · keeps L2 · −$440");
    expect(riskSyncDragOthers(MES, ideas, riskSyncKey("rs-1", "tp"), 7000)).toEqual([]);
    expect(riskSyncDragTitle(MES, ideas, riskSyncKey("rs-1", "tp"), 7000, null)).not.toContain("L2");
  });

  it("draws the last leg in on the trade's own stop, once leg 1 is out", () => {
    const lines = riskSyncLines(
      MES,
      [idea({ legs: [leg({ stop: 7055.5, status: "closed" }), leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, fillPrice: 7055.5 })] })],
      7053,
    );
    expect(lines.map((l) => l.key)).toEqual([riskSyncKey("rs-1", "pos"), riskSyncKey("rs-1", "sl"), riskSyncKey("rs-1", "tp")]);
    expect(lines[0].title).toContain("L2");
    expect(lines[1]).toMatchObject({ price: 7077, waiting: false });
    expect(lines[1].title).toContain("−$430");
  });

  it("leaves out other markets, finished trades, and marks paper ones", () => {
    expect(riskSyncLines(getSymbol("MNQ"), [idea({ legs: [leg({})] })], null)).toEqual([]);
    expect(riskSyncLines(MES, [idea({ status: "closed", legs: [leg({ status: "closed" })] })], null)).toEqual([]);
    expect(riskSyncLines(MES, [idea({ paper: true, legs: [leg({}), leg({ id: "l2", slot: 2, status: "waiting", fillPrice: null })] })], null)[0].title).toContain("RS PAPER");
  });

  it("names no leg on a trade every account takes as one (Risk-Sync off, 15 Dec 2026)", () => {
    const lines = riskSyncLines(MES, [idea({ style: undefined, legs: [leg({}), leg({ id: "f", account: "topstepx:2", role: "follower", contracts: 9 })] })], 7040);
    const by = Object.fromEntries(lines.map((l) => [l.key, l]));
    expect(by[riskSyncKey("rs-1", "pos")]).toMatchObject({ close: "Flatten every account" });
    expect(by[riskSyncKey("rs-1", "pos")].title).toMatch(/^SHORT 13 · −\$/);
    expect(by[riskSyncKey("rs-1", "sl")].title).toMatch(/^SL 13 · /);
    expect(lines.every((l) => !/RS|L1/.test(l.title))).toBe(true);
    const resting = riskSyncLines(MES, [idea({ status: "armed", legs: [leg({ status: "resting", fillPrice: null })] })], null);
    expect(resting[0].title).toBe("SELL 4 · resting");
  });

  it("draws the trade as its position box with the legs as rungs", () => {
    const armed = idea({
      createdAt: 1_000_000,
      status: "armed",
      legs: [leg({ status: "resting", fillPrice: null, placedAt: 2_000_000 }), leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, status: "waiting", fillPrice: null, placedAt: null })],
    });
    expect(riskSyncBoxes(MES, [armed], 7040)[0]).toMatchObject({ key: "rs:rs-1", status: "waiting", from: 2000, entry: 7035.5, stop: 7077, target: 6990.5, pnl: null, legs: [{ slot: 2, price: 7055.5, filled: false }] });

    const second = idea({
      firstStop: 7077,
      legs: [
        leg({ stop: 7055.5, status: "closed", filledAt: 3_000_000, pnl: -435 }),
        leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, fillPrice: 7055.5, filledAt: 4_000_000 }),
      ],
    });
    const box = riskSyncBoxes(MES, [second], 7045.5)[0];
    // From leg 1's fill, at leg 1's price; leg 2 in as a solid rung; leg 1's loss and leg 2's open gain together
    expect(box).toMatchObject({ status: "open", from: 3000, entry: 7033.75, price: 7045.5, legs: [{ slot: 2, price: 7055.5, filled: true }] });
    expect(box.pnl).toBe(-435 + 200);
    expect(box.title).toBe("RS SHORT 4 MES");
    expect(riskSyncBoxes(getSymbol("MNQ"), [second], 1)).toEqual([]);
  });

  it("says what a dragged stop or target would make", () => {
    const one = idea({ legs: [leg({ stop: 7055.5, status: "closed" }), leg({ id: "l2", slot: 2, account: "topstepx:2", entry: 7055.5, fillPrice: 7055.5 })] });
    expect(riskSyncDragTitle(MES, [one], riskSyncKey("rs-1", "sl"), 7055.5, "BE")).toBe("RS SL 7,055.50 · BE · $0.00");
    expect(riskSyncDragTitle(MES, [one], riskSyncKey("rs-1", "tp"), 7005.5, null)).toBe("RS TP 7,005.50 · +$1,000");
    expect(riskSyncDragTitle(MES, [one], "12345", 7000, null)).toBeNull();
  });

  it("reads its keys back, and knows a tighter stop", () => {
    expect(readRiskSyncKey(riskSyncKey("rs-1", "own", 2))).toEqual({ ideaId: "rs-1", part: "own", slot: 2 });
    expect(readRiskSyncKey(riskSyncKey("rs-1", "tp"))).toEqual({ ideaId: "rs-1", part: "tp", slot: null });
    expect(readRiskSyncKey("pass|rs-1|topstepx:1")).toBeNull();
    expect(tighterStop("short", 7055.5, 7045)).toBe(true);
    expect(tighterStop("short", 7055.5, 7060)).toBe(false);
    expect(tighterStop("long", 100, 101)).toBe(true);
  });
});
