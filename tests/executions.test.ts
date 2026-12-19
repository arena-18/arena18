import { describe, expect, it } from "vitest";
import type { Fill } from "@/lib/broker/types";
import { describeSymbol, pnlForMove } from "@/lib/market/symbols";
import { readExecutions } from "@/lib/trading/executions";

const MES = describeSymbol("MES");
let id = 0;
const fill = (side: "buy" | "sell", qty: number, price: number, minute: number): Fill => ({
  id: `f${++id}`,
  orderId: "",
  symbol: "MES",
  side,
  qty,
  price,
  time: minute * 60_000,
});

describe("execution marks", () => {
  it("gives closing fills their P&L and joins each trade's average entry to its average exit", () => {
    const { executions, trades } = readExecutions(
      [fill("buy", 2, 7700, 1), fill("buy", 2, 7698, 2), fill("sell", 3, 7704, 5), fill("sell", 1, 7706, 6)],
      MES,
    );
    // Entry average 7699: three out at 7704 (+5 each), one at 7706 (+7)
    expect(executions.map((e) => e.pnl)).toEqual([null, null, pnlForMove(MES, "long", 7699, 7704, 3), pnlForMove(MES, "long", 7699, 7706, 1)]);
    expect(trades).toEqual([
      { side: "long", qty: 4, entryTime: 60_000, entryPrice: 7699, exitTime: 360_000, exitPrice: 7704.5, pnl: 110 },
    ]);
  });

  it("splits a fill that turns a long into a short into a close and a new trade", () => {
    const { executions, trades } = readExecutions(
      [fill("buy", 1, 7700, 1), fill("sell", 3, 7702, 2), fill("buy", 2, 7695, 3)],
      MES,
    );
    expect(executions.map((e) => e.pnl)).toEqual([null, 10, 70]);
    expect(trades.map((t) => [t.side, t.qty, t.entryPrice, t.exitPrice, t.pnl])).toEqual([
      ["long", 1, 7700, 7702, 10],
      ["short", 2, 7702, 7695, 70],
    ]);
  });

  it("leaves an open position out of the completed trades, and takes fills in time order", () => {
    const { executions, trades } = readExecutions([fill("sell", 1, 7710, 9), fill("buy", 1, 7700, 8)], MES);
    expect(executions.map((e) => e.side)).toEqual(["buy", "sell"]);
    expect(trades).toHaveLength(1);
    const open = readExecutions([fill("buy", 1, 7700, 1)], MES);
    expect(open.trades).toEqual([]);
  });
});
