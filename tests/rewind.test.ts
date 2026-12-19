import { describe, expect, it } from "vitest";
import { rewindCost, rewindOrders } from "@/lib/practice/rewind";
import { THIRDS } from "@/lib/risksync/sizing";
import type { PracticeOrder } from "@/lib/practice/simulate";

const order = (id: string, at: number, patch: Partial<PracticeOrder> = {}): PracticeOrder => ({
  id,
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  stop: 90,
  target: 110,
  placement: THIRDS,
  at,
  ...patch,
});

describe("rewinding past trades", () => {
  it("takes back trades taken after the moment, and what was done to the others after it", () => {
    const orders = [
      order("a", 600, {
        moves: [
          { at: 660, stop: 95 },
          { at: 900, stop: 100 },
        ],
        flattenedAt: 960,
      }),
      order("b", 1200),
    ];
    const back = rewindOrders(orders, 720);
    expect(back.map((o) => o.id)).toEqual(["a"]);
    expect(back[0].moves).toEqual([{ at: 660, stop: 95 }]);
    expect(back[0].flattenedAt).toBeUndefined();
    expect(rewindCost(orders, 720)).toEqual({ trades: 1, changes: 2 });
    // At the very minute a trade was taken it stays
    expect(rewindOrders(orders, 600).map((o) => o.id)).toEqual(["a"]);
    expect(rewindOrders(orders, 600)[0].moves).toBeUndefined();
    expect(rewindCost(orders, 2000)).toEqual({ trades: 0, changes: 0 });
  });
});
