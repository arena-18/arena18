import { describe, expect, it } from "vitest";
import { fitExits, oversized } from "@/lib/trading/exitFit";
import type { LiveOrder, LiveResult, LiveState } from "@/lib/trading/live";
import type { AccountHandle } from "@/server/trading";
import { holdExitsToSize, scaleOut, splitExit } from "@/server/trading/scaleOut";

// Scaling out on a real account (16 Dec 2026), on a stand-in broker that treats a stop and target as TopstepX and
// Tradovate do: a pair cancels each other, and neither follows the position's size.

const o = (id: string, type: "stop" | "limit", qty: number, price: number, side: "buy" | "sell" = "sell"): LiveOrder => ({ id, side, qty, type, price, waiting: false });

describe("a position's exits held to its size", () => {
  it("cuts a stop and target that are larger than what is left", () => {
    expect(fitExits([o("s", "stop", 4, 90), o("t", "limit", 4, 120)], 2)).toEqual({
      changes: [
        { orderId: "s", price: 90, qty: 2 },
        { orderId: "t", price: 120, qty: 2 },
      ],
      missing: null,
    });
  });
  it("leaves exits that fit alone", () => {
    expect(fitExits([o("s", "stop", 2, 90), o("t", "limit", 1, 120)], 2)).toEqual({ changes: [], missing: null });
    expect(oversized([o("s", "stop", 2, 90)], 2)).toBe(false);
  });
  it("takes a split target's nearer half first, and down only when nothing can be made smaller", () => {
    expect(fitExits([o("s", "stop", 3, 90), o("near", "limit", 2, 110), o("far", "limit", 2, 130)], 3).changes).toEqual([{ orderId: "near", price: 110, qty: 1 }]);
    expect(fitExits([o("s", "stop", 1, 90), o("near", "limit", 1, 110), o("far", "limit", 1, 130)], 1).changes).toEqual([{ orderId: "near", price: 110, qty: 0 }]);
  });
  it("reads a short's exits on the buy side", () => {
    expect(fitExits([o("s", "stop", 3, 110, "buy"), o("x", "stop", 9, 80, "sell")], -1).changes).toEqual([{ orderId: "s", price: 110, qty: 1 }]);
  });
  it("asks for a stop where contracts have none, never inventing one for a position that had none", () => {
    expect(fitExits([], 2, 90).missing).toEqual({ qty: 2, price: 90 });
    expect(fitExits([], 2).missing).toBeNull();
  });
});

type Held = LiveOrder & { pair?: string };

function broker(qty: number, orders: Held[], options: { noResize?: boolean; slow?: number; stopFirst?: boolean } = {}) {
  let position = { qty, avgPrice: 100 };
  let book = orders.map((x) => ({ ...x }));
  let next = 1;
  const sent: string[] = [];
  let showAfter = 0;
  let shown = { ...position };
  const ok: LiveResult = { ok: true };
  const handle = {
    account: { key: "topstepx:1" },
    async state(): Promise<LiveState> {
      if (showAfter > 0) showAfter -= 1;
      else shown = { ...position };
      return { position: shown.qty === 0 ? null : { ...shown }, orders: book.map(({ pair: _pair, ...x }) => x), contract: "MESZ6" };
    },
    async closeSome(_symbol: string, n: number) {
      sent.push(`close ${n}`);
      if (options.stopFirst) {
        position = { ...position, qty: 0 };
        book = [];
      }
      position = { ...position, qty: position.qty - Math.sign(qty) * n };
      showAfter = options.slow ?? 0;
      return ok;
    },
    async modify(id: string, price: number, _symbol: string, n?: number) {
      sent.push(`modify ${id} ${price} ${n}`);
      if (options.noResize && n !== undefined) return { ok: false as const, error: "size cannot be changed" };
      const order = book.find((x) => x.id === id)!;
      order.price = price;
      if (n !== undefined) order.qty = n;
      return ok;
    },
    async place(r: { side: "buy" | "sell"; qty: number; type: "stop" | "limit"; price: number }) {
      sent.push(`place ${r.type} ${r.qty} ${r.price}`);
      book.push({ id: `n${next++}`, side: r.side, qty: r.qty, type: r.type, price: r.price, waiting: false });
      return ok;
    },
    async cancel(id: string) {
      sent.push(`cancel ${id}`);
      const pair = book.find((x) => x.id === id)?.pair;
      book = book.filter((x) => x.id !== id && (!pair || x.pair !== pair));
      return ok;
    },
    async flatten() {
      sent.push("flatten");
      position = { ...position, qty: 0 };
      book = [];
      return ok;
    },
  } as unknown as AccountHandle;
  const sizes = (type: string) => book.filter((x) => x.type === type).map((x) => `${x.qty}@${x.price}`);
  return { handle, sent, stops: () => sizes("stop"), targets: () => sizes("limit"), qty: () => position.qty };
}
const now = async () => {};
const pair = (qty: number): Held[] => [
  { ...o("s", "stop", qty, 90), pair: "p" },
  { ...o("t", "limit", qty, 120), pair: "p" },
];

describe("taking contracts off a real position", () => {
  it("closes them, then cuts the stop and target to what is left", async () => {
    const b = broker(4, pair(4));
    expect(await scaleOut(b.handle, "MES", 2, now)).toEqual({ ok: true });
    expect([b.qty(), b.stops(), b.targets()]).toEqual([2, ["2@90"], ["2@120"]]);
    expect(b.sent[0]).toBe("close 2");
  });
  it("waits for the fill to show before cutting anything", async () => {
    const b = broker(4, pair(4), { slow: 3 });
    expect(await scaleOut(b.handle, "MES", 1, now)).toEqual({ ok: true });
    expect([b.stops(), b.targets()]).toEqual([["3@90"], ["3@120"]]);
  });
  it("puts a smaller stop in before taking the old one down where the broker will not resize it", async () => {
    const b = broker(3, pair(3), { noResize: true });
    expect(await scaleOut(b.handle, "MES", 1, now)).toEqual({ ok: true });
    expect(b.stops()).toEqual(["2@90"]);
    expect(b.sent.indexOf("place stop 2 90")).toBeLessThan(b.sent.indexOf("cancel s"));
  });
  it("puts the stop back when taking a target down took it too", async () => {
    const b = broker(1, [...pair(1), o("near", "limit", 1, 110)]);
    // Only the paired target left to take down
    expect(await holdExitsToSize(b.handle, "MES", 90, now)).toBeNull();
    expect([b.stops(), b.targets()]).toEqual([["1@90"], ["1@120"]]);
    const c = broker(1, [{ ...o("s", "stop", 1, 90), pair: "p" }, { ...o("t", "limit", 1, 110), pair: "p" }, o("far", "limit", 1, 120)]);
    expect(await holdExitsToSize(c.handle, "MES", null, now)).toBeNull();
    expect([c.stops(), c.targets()]).toEqual([["1@90"], ["1@120"]]);
  });
  it("closes flat when the stop filled in the same moment and the order turned the account", async () => {
    const b = broker(2, pair(2), { stopFirst: true });
    expect(await scaleOut(b.handle, "MES", 1, now)).toMatchObject({ ok: false, error: expect.stringContaining("closed flat") });
    expect(b.qty()).toBe(0);
  });
  it("refuses all of it, none of it, and a flat account", async () => {
    const b = broker(2, pair(2));
    expect((await scaleOut(b.handle, "MES", 2, now)).ok).toBe(false);
    expect((await scaleOut(b.handle, "MES", 0, now)).ok).toBe(false);
    expect((await scaleOut(broker(0, []).handle, "MES", 1, now)).ok).toBe(false);
    expect(b.sent).toEqual([]);
  });
});

describe("splitting a real trade's target", () => {
  it("keeps the target paired with the stop for the runner, so the first target filling leaves the stop working", async () => {
    const b = broker(4, pair(4));
    expect(await splitExit(b.handle, "MES", { qty: 2, price: 110 }, { qty: 2, price: 130 })).toEqual({ ok: true });
    expect(b.sent).toEqual(["modify t 130 2", "place limit 2 110"]);
    expect(b.stops()).toEqual(["4@90"]);
  });
  it("changes nothing when the broker will not resize the target", async () => {
    const b = broker(4, pair(4), { noResize: true });
    expect((await splitExit(b.handle, "MES", { qty: 2, price: 110 }, { qty: 2, price: 130 })).ok).toBe(false);
    expect([b.stops(), b.targets()]).toEqual([["4@90"], ["4@120"]]);
  });
});
