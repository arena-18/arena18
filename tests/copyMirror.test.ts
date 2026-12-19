import { describe, expect, it } from "vitest";
import { orderActions, positionActions, ratioOf, scaled, scaledPosition, twinQty, type CopyMarket, type Follower, type Link } from "@/lib/copy/mirror";

const f = (key: string, ratio = 1, max = 10, on = true): Follower => ({ key, ratio, max, on });
const flat: CopyMarket = { position: 0, orders: [] };

describe("copy trading: sizes", () => {
  it("scales the leader's contracts by each follower's multiplier, whole and held to its max", () => {
    expect(scaled(2, 1, 10)).toBe(2);
    expect(scaled(3, 0.5, 10)).toBe(2);
    expect(scaled(1, 0.5, 10)).toBe(1);
    expect(scaled(4, 2, 5)).toBe(5);
    expect(scaled(1, 0.3, 10)).toBe(0);
    expect(scaledPosition(-3, f("a", 2))).toBe(-6);
  });

  it("sizes a twin so the follower lands on its multiplied position", () => {
    // An entry from flat
    expect(twinQty({ side: "buy", qty: 3 }, 0, 0, f("a", 2))).toBe(6);
    // A bracket's stop and target on a long of 2, each closing all of the follower's 4
    expect(twinQty({ side: "sell", qty: 2 }, 2, 4, f("a", 2))).toBe(4);
    // Half out at 1.5x: the leader 4 -> 2, the follower 6 -> 3
    expect(twinQty({ side: "sell", qty: 2 }, 4, 6, f("a", 1.5))).toBe(3);
    // An order that turns the leader's position over is copied at its own size
    expect(twinQty({ side: "sell", qty: 4 }, 2, 2, f("a"))).toBe(4);
    // A stop or target for a follower not in the trade: nothing, as it would open a position
    expect(twinQty({ side: "sell", qty: 2 }, 2, 0, f("a"))).toBe(0);
    // Never more than the follower holds
    expect(twinQty({ side: "sell", qty: 2 }, 2, 1, f("a"))).toBe(1);
    // Held to the max
    expect(twinQty({ side: "buy", qty: 5 }, 0, 0, f("a", 3, 8))).toBe(8);
  });

  it("reads a typed multiplier within its limits", () => {
    expect(ratioOf("1.5")).toBe(1.5);
    expect(ratioOf(0.01)).toBe(0.1);
    expect(ratioOf(99)).toBe(20);
    expect(ratioOf("x")).toBeNull();
    expect(ratioOf(0)).toBeNull();
  });
});

describe("copy trading: orders", () => {
  const leader: CopyMarket = { position: 0, orders: [{ id: "L1", side: "buy", qty: 2, type: "limit", price: 100 }] };

  it("places a twin of each resting limit or stop, at the follower's size", () => {
    expect(orderActions("MNQ", leader, [{ follower: f("a", 2), market: flat }], [])).toEqual([
      { kind: "place", follower: "a", symbol: "MNQ", side: "buy", qty: 4, type: "limit", price: 100, leaderOrder: "L1" },
    ]);
  });

  it("leaves market orders and followers switched off alone", () => {
    const market: CopyMarket = { position: 0, orders: [{ id: "M", side: "buy", qty: 1, type: "market", price: null }] };
    expect(orderActions("MNQ", market, [{ follower: f("a"), market: flat }], [])).toEqual([]);
    expect(orderActions("MNQ", leader, [{ follower: f("a", 1, 10, false), market: flat }], [])).toEqual([]);
  });

  const link: Link = { symbol: "MNQ", leaderOrder: "L1", follower: "a", order: "F1" };

  it("moves a twin when the leader's order moves, and leaves it when nothing changed", () => {
    const twin: CopyMarket = { position: 0, orders: [{ id: "F1", side: "buy", qty: 2, type: "limit", price: 100 }] };
    expect(orderActions("MNQ", leader, [{ follower: f("a"), market: twin }], [link])).toEqual([]);
    const moved = { ...leader, orders: [{ ...leader.orders[0], price: 98.5 }] };
    expect(orderActions("MNQ", moved, [{ follower: f("a"), market: twin }], [link])).toEqual([
      { kind: "modify", follower: "a", symbol: "MNQ", order: "F1", price: 98.5, leaderOrder: "L1" },
    ]);
  });

  it("replaces a twin whose size no longer fits, and cancels one whose leader order is gone", () => {
    const twin: CopyMarket = { position: 0, orders: [{ id: "F1", side: "buy", qty: 1, type: "limit", price: 100 }] };
    expect(orderActions("MNQ", leader, [{ follower: f("a"), market: twin }], [link]).map((a) => a.kind)).toEqual(["cancel", "place"]);
    expect(orderActions("MNQ", flat, [{ follower: f("a"), market: twin }], [link])).toEqual([
      { kind: "cancel", follower: "a", symbol: "MNQ", order: "F1", leaderOrder: "L1", why: "gone" },
    ]);
  });

  it("never places a twin again once it filled or was cancelled by hand", () => {
    expect(orderActions("MNQ", leader, [{ follower: f("a"), market: flat }], [link])).toEqual([]);
  });

  it("copies a bracket's stop and target once the leader is in", () => {
    const inTrade: CopyMarket = {
      position: 2,
      orders: [
        { id: "S", side: "sell", qty: 2, type: "stop", price: 95 },
        { id: "T", side: "sell", qty: 2, type: "limit", price: 110 },
      ],
    };
    const actions = orderActions("MNQ", inTrade, [{ follower: f("a", 1.5), market: { position: 3, orders: [] } }], []);
    expect(actions.map((a) => a.kind === "place" && [a.type, a.side, a.qty, a.price])).toEqual([
      ["stop", "sell", 3, 95],
      ["limit", "sell", 3, 110],
    ]);
  });
});

describe("copy trading: the position", () => {
  it("copies only a change on the leader", () => {
    expect(positionActions("MNQ", 2, 2, [{ follower: f("a"), position: 0 }])).toEqual([]);
  });

  it("brings each follower to the leader's position at its multiplier", () => {
    expect(
      positionActions("MNQ", 2, 0, [
        { follower: f("a", 2), position: 0 },
        { follower: f("b", 0.5), position: 0 },
      ]),
    ).toEqual([
      { kind: "market", follower: "a", symbol: "MNQ", side: "buy", qty: 4, from: 0, to: 4 },
      { kind: "market", follower: "b", symbol: "MNQ", side: "buy", qty: 1, from: 0, to: 1 },
    ]);
  });

  it("adds nothing for a follower its own twin already filled", () => {
    expect(positionActions("MNQ", 2, 0, [{ follower: f("a"), position: 2 }])).toEqual([]);
  });

  it("closes followers when the leader closes, and turns them over when it does", () => {
    expect(positionActions("MNQ", 0, 2, [{ follower: f("a", 2), position: 4 }])).toEqual([
      { kind: "market", follower: "a", symbol: "MNQ", side: "sell", qty: 4, from: 4, to: 0 },
    ]);
    expect(positionActions("MNQ", -1, 1, [{ follower: f("a"), position: 1 }])).toEqual([
      { kind: "market", follower: "a", symbol: "MNQ", side: "sell", qty: 2, from: 1, to: -1 },
    ]);
  });
});
