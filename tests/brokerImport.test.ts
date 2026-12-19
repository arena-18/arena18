import { describe, expect, it } from "vitest";
import { buildRoundTrips, type BrokerFill } from "@/lib/journal/roundTrips";
import { computeStats, netPnl } from "@/lib/journal/stats";
import { JournalStore } from "@/lib/journal/store";
import { symbolOf, tradesFromFills, type WireHistoryOrder } from "@/server/projectx/account";

let next = 0;
const fill = (
  time: string,
  side: "buy" | "sell",
  qty: number,
  price: number,
  pnl: number | null,
  fees: number,
): BrokerFill => ({ id: String(++next).padStart(4, "0"), time: Date.parse(`${time}Z`), side, qty, price, pnl, fees });

describe("round trips from broker fills", () => {
  // Shaped like real TopstepX fills: MES at $5 a point, 36 cents a side per contract
  it("pairs an entry with its exit", () => {
    const [trip, ...rest] = buildRoundTrips([
      fill("2026-09-01T13:52:36", "buy", 3, 7645.5, null, 1.08),
      fill("2026-09-01T13:56:44", "sell", 3, 7644, -22.5, 1.08),
    ]);
    expect(rest).toHaveLength(0);
    expect(trip).toMatchObject({ side: "long", qty: 3, entryPrice: 7645.5, exitPrice: 7644, pnl: -22.5, fees: 2.16 });
    expect(trip.exitTime - trip.entryTime).toBe(248_000);
  });

  it("treats scaling out as one trade with an averaged exit", () => {
    const [trip] = buildRoundTrips([
      fill("2026-09-01T13:56:48", "buy", 4, 7645.25, null, 1.44),
      fill("2026-09-01T13:57:04", "sell", 1, 7644, -6.25, 0.36),
      fill("2026-09-01T14:16:21", "sell", 3, 7661, 236.25, 1.08),
    ]);
    expect(trip).toMatchObject({ side: "long", qty: 4, entryPrice: 7645.25, exitPrice: 7656.75, pnl: 230, fees: 2.88 });
    expect(trip.fills).toHaveLength(3);
  });

  it("treats scaling in as one trade with an averaged entry", () => {
    const [trip] = buildRoundTrips([
      fill("2026-09-02T13:00:00", "buy", 1, 100, null, 0.36),
      fill("2026-09-02T13:05:00", "buy", 3, 104, null, 1.08),
      fill("2026-09-02T13:30:00", "sell", 4, 110, 140, 1.44),
    ]);
    expect(trip).toMatchObject({ qty: 4, entryPrice: 103, exitPrice: 110, pnl: 140 });
  });

  it("recognises a short", () => {
    const [trip] = buildRoundTrips([
      fill("2026-09-08T15:12:56", "sell", 3, 7702, null, 1.08),
      fill("2026-09-08T20:10:31", "buy", 3, 7677.75, 363.75, 1.08),
    ]);
    expect(trip).toMatchObject({ side: "short", qty: 3, pnl: 363.75 });
  });

  it("splits a fill that closes one trade and opens the opposite one", () => {
    const trips = buildRoundTrips([
      fill("2026-09-08T14:00:00", "buy", 2, 100, null, 0.72),
      fill("2026-09-08T14:10:00", "sell", 5, 104, 40, 1.8),
      fill("2026-09-08T14:20:00", "buy", 3, 101, 45, 1.08),
    ]);
    expect(trips).toHaveLength(2);
    expect(trips[0]).toMatchObject({ side: "long", qty: 2, pnl: 40, fees: 1.44 });
    expect(trips[1]).toMatchObject({ side: "short", qty: 3, entryPrice: 104, exitPrice: 101, pnl: 45, fees: 2.16 });
    // Fees on the split fill are shared out by contracts, and none are lost
    expect(trips[0].fees + trips[1].fees).toBeCloseTo(0.72 + 1.8 + 1.08);
  });

  it("leaves out a position that is still open", () => {
    const trips = buildRoundTrips([
      fill("2026-09-09T14:00:00", "buy", 1, 100, null, 0.36),
      fill("2026-09-09T14:05:00", "sell", 1, 101, 5, 0.36),
      fill("2026-09-09T14:27:55", "sell", 5, 7654.75, null, 1.8),
    ]);
    expect(trips).toHaveLength(1);
  });

  it("puts fills in time order before pairing them", () => {
    const entry = fill("2026-09-01T13:52:36", "buy", 1, 100, null, 0.36);
    const exit = fill("2026-09-01T13:56:44", "sell", 1, 102, 10, 0.36);
    expect(buildRoundTrips([exit, entry])[0]).toMatchObject({ side: "long", pnl: 10 });
  });
});

describe("TopstepX trade import", () => {
  const account = { id: 7, name: "EXPRESS-TEST", balance: 50_000, canTrade: true, simulated: true };
  const wire = (id: number, contractId: string, time: string, side: number, size: number, price: number, pnl: number | null, voided = false) => ({
    id,
    contractId,
    creationTimestamp: `${time}+00:00`,
    price,
    profitAndLoss: pnl,
    fees: 0.36 * size,
    commissions: 0,
    side,
    size,
    voided,
    orderId: id + 1000,
  });

  it("reads the contract's symbol", () => {
    expect(symbolOf("CON.F.US.MNQ.U26")).toEqual({ symbol: "MNQ", contract: "MNQU6" });
    expect(symbolOf("CON.F.US.ENQ.Z26")).toEqual({ symbol: "NQ", contract: "NQZ6" });
    expect(symbolOf("CON.F.US.EP.H27")).toEqual({ symbol: "ES", contract: "ESH7" });
    expect(symbolOf("CON.F.US.RTY.Z26").symbol).toBe("RTY");
    // The NYMEX pattern (CLE for CL) for the energy markets the groups added
    expect(symbolOf("CON.F.US.MCLE.X26")).toEqual({ symbol: "MCL", contract: "MCLX6" });
    expect(symbolOf("CON.F.US.RBE.X26").symbol).toBe("RB");
    expect(symbolOf("CON.F.US.HOE.X26").symbol).toBe("HO");
    // A root that is itself a market keeps it
    expect(symbolOf("CON.F.US.MES.Z26").symbol).toBe("MES");
  });

  it("reads side 0 as a buy: a 0 then a 1 at a lower price is a losing long", () => {
    const [trade] = tradesFromFills(account, [
      wire(1, "CON.F.US.MNQ.U26", "2026-08-31T09:10:01", 0, 3, 29_492.5, null),
      wire(2, "CON.F.US.MNQ.U26", "2026-08-31T10:01:17", 1, 3, 29_443, -297),
    ]);
    expect(trade).toMatchObject({ symbol: "MNQ", side: "long", qty: 3, pnl: -297, fees: 2.16, account: "EXPRESS-TEST" });
    expect(trade.fills.map((f) => f.side)).toEqual(["buy", "sell"]);
  });

  describe("a trade's stop and target from the order history", () => {
    // The trader's MES long of 14 Dec 2026: a market entry with TopstepX's auto bracket, out at the target
    const fills = [
      wire(1, "CON.F.US.MES.H27", "2026-12-14T14:35:15.198", 0, 6, 7166, null),
      wire(2, "CON.F.US.MES.H27", "2026-12-14T14:45:14.207", 1, 6, 7189, 690),
    ];
    const order = (id: number, type: number, side: number, extra: Partial<WireHistoryOrder>): WireHistoryOrder => ({
      id,
      contractId: "CON.F.US.MES.H27",
      creationTimestamp: "2026-12-14T14:35:15.191753+00:00",
      type,
      side,
      limitPrice: null,
      stopPrice: null,
      ...extra,
    });
    const entry = order(1001, 2, 0, { filledPrice: 7166 });
    const stop = order(3, 4, 1, { stopPrice: 7154.5, parentOrderId: 1001, trailPrice: -12.5 });
    const target = order(4, 1, 1, { limitPrice: 7189, parentOrderId: 1001, trailPrice: 25.25 });

    it("takes the bracket hung from the entry order", () => {
      const [trade] = tradesFromFills(account, fills, [entry, stop, target]);
      expect(trade).toMatchObject({ stop: 7154.5, target: 7189 });
    });

    it("reads a stop moved to break-even as the bracket first set it", () => {
      const [trade] = tradesFromFills(account, fills, [entry, { ...stop, stopPrice: 7166 }, target]);
      expect(trade.stop).toBe(7153.5);
    });

    it("takes orders placed with the entry when none says it belongs to it, and none placed later", () => {
      const loose = (o: WireHistoryOrder, at: string) => ({ ...o, parentOrderId: null, creationTimestamp: at });
      expect(tradesFromFills(account, fills, [entry, loose(stop, "2026-12-14T14:35:16.5+00:00"), loose(target, "2026-12-14T14:35:16.5+00:00")])[0]).toMatchObject({ stop: 7154.5, target: 7189 });
      const [later] = tradesFromFills(account, fills, [entry, loose(stop, "2026-12-14T14:40:00+00:00")]);
      expect(later.stop).toBeUndefined();
    });

    it("leaves both out with no order history", () => {
      const [trade] = tradesFromFills(account, fills);
      expect(trade.stop).toBeUndefined();
      expect(trade.target).toBeUndefined();
    });
  });

  it("keeps contracts apart and ignores voided fills", () => {
    const trades = tradesFromFills(account, [
      wire(1, "CON.F.US.MNQ.U26", "2026-09-01T09:00:00", 0, 1, 100, null),
      wire(2, "CON.F.US.MES.U26", "2026-09-01T09:01:00", 1, 1, 50, null),
      wire(3, "CON.F.US.MNQ.U26", "2026-09-01T09:02:00", 0, 9, 1, null, true),
      wire(4, "CON.F.US.MNQ.U26", "2026-09-01T09:03:00", 1, 1, 102, 4),
      wire(5, "CON.F.US.MES.U26", "2026-09-01T09:04:00", 0, 1, 49, 5),
    ]);
    expect(trades.map((t) => [t.symbol, t.side, t.qty, t.pnl])).toEqual([
      ["MNQ", "long", 1, 4],
      ["MES", "short", 1, 5],
    ]);
  });

  it("gives each trade an id that stays the same on every sync", () => {
    const fills = [
      wire(41, "CON.F.US.MNQ.U26", "2026-09-01T09:00:00", 0, 1, 100, null),
      wire(42, "CON.F.US.MNQ.U26", "2026-09-01T09:03:00", 1, 1, 102, 4),
    ];
    expect(tradesFromFills(account, fills)[0].id).toBe("topstepx-7-41");
    expect(tradesFromFills(account, [...fills].reverse())[0].id).toBe("topstepx-7-41");
  });
});

describe("journal import", () => {
  const imported = (id: string, pnl: number, fees = 2) => ({
    id,
    source: "topstepx" as const,
    account: "EXPRESS-TEST",
    symbol: "MES",
    side: "long" as const,
    qty: 1,
    entryTime: 1_000,
    exitTime: 2_000,
    entryPrice: 100,
    exitPrice: 101,
    pnl,
    fees,
    fills: [],
  });

  it("adds new trades once, however often the sync runs", () => {
    const journal = new JournalStore();
    expect(journal.importTrades([imported("a", 10), imported("b", -5)])).toBe(2);
    expect(journal.importTrades([imported("a", 10), imported("b", -5)])).toBe(0);
    expect(journal.getTrades()).toHaveLength(2);
  });

  it("keeps the trader's notes when a trade is synced again", () => {
    const journal = new JournalStore();
    journal.importTrades([imported("a", 10)]);
    journal.update("a", { notes: "Chased the entry", tags: ["fomo"], rating: 2 });
    journal.importTrades([imported("a", 12)]);
    expect(journal.getTrades()[0]).toMatchObject({ pnl: 12, notes: "Chased the entry", tags: ["fomo"], rating: 2 });
  });

  it("counts results after fees", () => {
    const journal = new JournalStore();
    journal.importTrades([imported("a", 10, 2), imported("b", 1, 2), imported("c", -5, 2)]);
    expect(netPnl(journal.getTrades()[0])).toBe(8);
    // A one-dollar gain that cost two dollars in fees is a loss
    expect(computeStats(journal.getTrades())).toMatchObject({ netPnl: 0, wins: 1, losses: 2, best: 8, worst: -7 });
  });
});
