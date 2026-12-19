import { describe, expect, it } from "vitest";
import { AccountBook, RESYNC_MS, unwrap, type FeedOrder } from "@/server/projectx/userHub";

const MES = "CON.F.US.MES.Z26";
const order = (id: number, status: number, extra: Partial<FeedOrder> = {}): FeedOrder => ({
  id,
  accountId: 7,
  contractId: MES,
  type: 1,
  side: 0,
  size: 2,
  limitPrice: 7700,
  stopPrice: null,
  status,
  ...extra,
});
const long = (size: number) => ({ accountId: 7, contractId: MES, type: 1, size, averagePrice: 7700 });

function watched() {
  const book = new AccountBook();
  book.add(7);
  book.beginSync(7);
  book.finishSync(7, { orders: [], positions: [] }, 0);
  return book;
}

describe("ProjectX's pushed account picture", () => {
  it("is not trusted until the account has been read from ProjectX", () => {
    const book = new AccountBook();
    book.add(7);
    book.order(order(1, 1));
    expect(book.picture(7, 0)).toBeNull();
    book.beginSync(7);
    book.finishSync(7, { orders: [order(1, 1)], positions: [long(2)] }, 0);
    expect(book.picture(7, 0)).toEqual({ orders: [order(1, 1)], positions: [long(2)] });
  });

  it("keeps working orders, and drops ones that filled, were cancelled, expired or were rejected", () => {
    const book = watched();
    book.order(order(1, 1));
    book.order(order(2, 6));
    book.order(order(3, 1));
    expect(book.picture(7, 0)!.orders.map((o) => o.id)).toEqual([1, 2, 3]);
    book.order(order(1, 2));
    book.order(order(2, 3));
    book.order(order(3, 1, { limitPrice: 7705 }));
    expect(book.picture(7, 0)!.orders).toEqual([order(3, 1, { limitPrice: 7705 })]);
    book.order(order(3, 5));
    expect(book.picture(7, 0)!.orders).toEqual([]);
  });

  it("follows a position until it is flat", () => {
    const book = watched();
    book.position(long(2));
    book.position(long(3));
    expect(book.picture(7, 0)!.positions).toEqual([long(3)]);
    book.position(long(0));
    expect(book.picture(7, 0)!.positions).toEqual([]);
  });

  it("puts what was pushed during a read on top of what the read returned", () => {
    const book = watched();
    book.beginSync(7);
    // The entry fills while ProjectX is being asked; the answer still lists it as working
    book.order(order(1, 2));
    book.position(long(2));
    book.finishSync(7, { orders: [order(1, 1)], positions: [] }, 5);
    expect(book.picture(7, 5)).toEqual({ orders: [], positions: [long(2)] });
  });

  it("ignores accounts it is not watching, and reports the ones a change touched", () => {
    const book = watched();
    expect(book.order(order(1, 1, { accountId: 99 }))).toEqual([]);
    expect(book.order([order(1, 1), order(2, 1)])).toEqual([7]);
  });

  it("reads events one at a time, in batches, or wrapped with an action", () => {
    expect(unwrap(order(1, 1))).toEqual([order(1, 1)]);
    expect(unwrap([order(1, 1), order(2, 1)])).toHaveLength(2);
    expect(unwrap({ action: 1, data: order(1, 1) })).toEqual([order(1, 1)]);
    expect(unwrap([{ action: 1, data: order(1, 1) }, null, 3])).toEqual([order(1, 1)]);
    const book = watched();
    book.order({ action: 1, data: order(4, 1) });
    expect(book.picture(7, 0)!.orders.map((o) => o.id)).toEqual([4]);
  });

  it("stops being trusted when the connection drops, until the account is read again", () => {
    const book = watched();
    book.distrustAll();
    expect(book.picture(7, 0)).toBeNull();
    book.beginSync(7);
    book.finishSync(7, { orders: [], positions: [] }, 1);
    expect(book.picture(7, 1)).not.toBeNull();
  });

  it("stops being trusted when the minute checks against ProjectX keep failing", () => {
    const book = watched();
    expect(book.picture(7, 2 * RESYNC_MS)).not.toBeNull();
    book.beginSync(7);
    book.failSync(7);
    expect(book.picture(7, 2.6 * RESYNC_MS)).toBeNull();
  });

  it("counts fills, so a cached list of them knows when it is out of date", () => {
    const book = watched();
    expect(book.trades(7)).toBe(0);
    expect(book.trade({ id: 1, accountId: 7, price: 7700, size: 2, side: 0 })).toEqual([7]);
    expect(book.trades(7)).toBe(1);
  });
});
