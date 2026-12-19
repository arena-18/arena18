import { describe, expect, it } from "vitest";
import type { LiveOrderRequest, LiveState } from "@/lib/trading/live";
import type { AccountHandle } from "@/server/trading";
import { checkProtect, planFrom } from "@/server/trading/orderChecks";

const handle = (position: LiveState["position"]) =>
  ({ state: async () => ({ position, orders: [], contract: "MESZ6" }) }) as unknown as AccountHandle;

const stop = (over: Partial<LiveOrderRequest> = {}): LiveOrderRequest => ({
  account: "topstepx:7",
  symbol: "MES",
  side: "sell",
  qty: 2,
  type: "stop",
  price: 7700,
  reference: 7700,
  ...over,
});

describe("a real account's order, checked on the server", () => {
  it("takes the plan the keeper acts on field by field, leaving anything else out", () => {
    const plan = planFrom({ side: "long", firstStop: 7700, autoBe: { at: 1, ticks: 1 }, trail: "swing", timeframe: "3m", seenOpen: true, exits: ["x"] }, "topstepx:7", "MES");
    expect(plan).toMatchObject({ account: "topstepx:7", symbol: "MES", side: "long", firstStop: 7700, autoBe: { at: 1, ticks: 1 }, trail: "swing", timeframe: "3m", seenOpen: false, exits: [] });
    expect(planFrom({ side: "long", autoBe: { at: 3, ticks: 9 }, trail: "wild", timeframe: "x" }, "a", "MES")).toMatchObject({ autoBe: null, trail: "off", timeframe: "5m", firstStop: null });
    expect(planFrom({ side: "up" }, "a", "MES")).toBeNull();
    expect(planFrom(undefined, "a", "MES")).toBeNull();
  });

  it("lets a stop or target onto a position only on its exit side and no larger than it", async () => {
    await expect(checkProtect(handle({ qty: 2, avgPrice: 7720 }), stop())).resolves.toBeUndefined();
    await expect(checkProtect(handle(null), stop())).rejects.toThrow("no position");
    await expect(checkProtect(handle({ qty: 2, avgPrice: 7720 }), stop({ side: "buy" }))).rejects.toThrow("sells");
    await expect(checkProtect(handle({ qty: 2, avgPrice: 7720 }), stop({ qty: 3 }))).rejects.toThrow("cannot be larger");
    await expect(checkProtect(handle({ qty: 2, avgPrice: 7720 }), stop({ type: "market" }))).rejects.toThrow("one stop or limit");
    await expect(checkProtect(handle({ qty: -2, avgPrice: 7720 }), stop({ side: "buy", price: 7740 }))).resolves.toBeUndefined();
  });
});
