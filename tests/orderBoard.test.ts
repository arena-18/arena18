import { describe, expect, it } from "vitest";
import { boardProblems, boardStatus, keepKeyOf, readMarket, type BoardLeg, type BoardMarket, type BoardReply } from "@/lib/trading/board";
import type { LiveOrder } from "@/lib/trading/live";

// The orders board: every working order has a trade behind it, every
// position has a stop; anything else is pointed out (the forgotten stop order
// that opens a position while the trader is away)

const order = (o: Partial<LiveOrder> & Pick<LiveOrder, "id" | "side" | "type">): LiveOrder => ({ qty: 1, price: 100, waiting: false, ...o });
const market = (position: number | null, orders: LiveOrder[]): BoardMarket => ({
  symbol: "MNQ",
  contract: "MNQZ6",
  position: position ? { qty: position, avgPrice: 100 } : null,
  orders,
});
const NO_LEGS: BoardLeg[] = [];
const NONE = new Set<string>();

describe("the orders board", () => {
  it("points out a stop order with no trade behind it: it would open a position with no stop", () => {
    const read = readMarket("topstepx:1", market(null, [order({ id: "9", side: "sell", type: "stop", qty: 2, price: 21450.25 })]), NO_LEGS, NONE);
    expect(read.position).toBeNull();
    expect(read.orders[0]).toMatchObject({
      tone: "check",
      what: "Sell stop 2 @ 21,450.25",
      why: "No trade behind it. If price falls to 21,450.25, it opens a short position of 2 with no stop.",
    });
  });

  it("reads a position's stop and target as protecting it", () => {
    const read = readMarket(
      "topstepx:1",
      market(2, [order({ id: "s", side: "sell", type: "stop", qty: 2, price: 95 }), order({ id: "t", side: "sell", type: "limit", qty: 2, price: 110 })]),
      NO_LEGS,
      NONE,
    );
    expect(read.position).toMatchObject({ qty: 2, tone: "ok", why: "Stop at 95, target at 110" });
    expect(read.orders.map((o) => o.tone)).toEqual(["ok", "ok"]);
  });

  it("marks a position with no stop, or only part covered, as danger", () => {
    expect(readMarket("a", market(-3, []), NO_LEGS, NONE).position).toMatchObject({ tone: "danger", why: "No stop: nothing limits the loss on this position." });
    const part = readMarket("a", market(-3, [order({ id: "s", side: "buy", type: "stop", qty: 1 })]), NO_LEGS, NONE);
    expect(part.position).toMatchObject({ tone: "danger", why: "The stop covers 1 of the 3 you hold." });
  });

  it("points out stops bigger than the position: the extra would reverse it", () => {
    const read = readMarket("a", market(1, [order({ id: "s", side: "sell", type: "stop", qty: 3 })]), NO_LEGS, NONE);
    expect(read.position?.tone).toBe("ok");
    expect(read.orders[0].tone).toBe("check");
    expect(read.orders[0].why).toContain("the extra 2 opens a short position with no stop");
  });

  it("knows a Risk-Sync entry and an entry with its stop waiting", () => {
    const legs: BoardLeg[] = [{ ideaId: "i", account: "a", symbol: "MNQ", slot: 1, status: "resting", orderId: "7" }];
    const read = readMarket(
      "a",
      market(null, [
        order({ id: "7", side: "buy", type: "limit" }),
        order({ id: "8", side: "buy", type: "stop", price: 120 }),
        order({ id: "8:stop", side: "sell", type: "stop", price: 115, waiting: true }),
      ]),
      legs,
      NONE,
    );
    expect(read.orders.map((o) => [o.tone, o.why])).toEqual([
      ["ok", "Risk-Sync L1 entry, waiting to fill"],
      ["ok", "Entry, with its stop waiting"],
      ["ok", "Stop waiting for its entry to fill"],
    ]);
    // A waiting stop goes with its entry
    expect(read.orders[2].canCancel).toBe(false);
  });

  it("keeps an order the trader placed outside the app on purpose", () => {
    const kept = new Set([keepKeyOf("a", "9")]);
    const read = readMarket("a", market(null, [order({ id: "9", side: "buy", type: "limit", price: 90 })]), NO_LEGS, kept);
    expect(read.orders[0]).toMatchObject({ tone: "kept", why: "You marked this one as meant" });
  });

  it("counts what needs a look across accounts", () => {
    const reply: BoardReply = {
      at: 0,
      enabled: true,
      tradovateSignedIn: false,
      legs: [],
      accounts: [
        {
          account: { key: "a", venue: "topstepx", name: "A", platform: "TopstepX", balance: null, canTrade: true },
          markets: [market(1, []), market(null, [order({ id: "1", side: "buy", type: "stop" }), order({ id: "2", side: "sell", type: "limit" })])],
          error: null,
        },
      ],
    };
    expect(boardProblems(reply, NONE)).toEqual({ check: 2, danger: 1 });
    expect(boardProblems(reply, new Set([keepKeyOf("a", "1")]))).toEqual({ check: 1, danger: 1 });
  });
});

describe("the end-of-day check", () => {
  const read = (position: number | null, orders: LiveOrder[]) => readMarket("topstepx:1", market(position, orders), NO_LEGS, NONE);
  it("is all clear only with every account flat, nothing working and every account seen", () => {
    expect(boardStatus([{ read: [], error: null }], true).state).toBe("clear");
    expect(boardStatus([{ read: [], error: null }], false).state).toBe("unseen");
    expect(boardStatus([{ read: [], error: "timed out" }], true)).toMatchObject({ state: "unseen", failed: 1, flat: 0 });
  });

  it("counts a covered position and its orders as still working", () => {
    const covered = read(2, [order({ id: "s", side: "sell", type: "stop", qty: 2, price: 95 })]);
    expect(boardStatus([{ read: [covered], error: null }, { read: [], error: null }], true)).toMatchObject({ state: "working", positions: 1, orders: 1, flat: 1 });
  });

  it("puts a position without a stop first, then a stray order", () => {
    const naked = read(1, []);
    const stray = read(null, [order({ id: "9", side: "sell", type: "stop", qty: 1, price: 90 })]);
    expect(boardStatus([{ read: [stray, naked], error: null }], true).state).toBe("danger");
    expect(boardStatus([{ read: [stray], error: null }], true)).toMatchObject({ state: "check", check: 1 });
  });
});
