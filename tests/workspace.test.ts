import { describe, expect, it } from "vitest";
import { SETUPS } from "@/lib/market/setups";
import { alignedSlots } from "@/components/trade/chartGrid";
import { changePane, countOf, layoutFor, linkPanes, panesFor, resizePanes, setupLayout, setupPanes, sharesPrice, type Pane } from "@/lib/market/workspace";

const mnq: Pane = { symbol: "MNQ", timeframe: "5m" };

describe("the Trade screen's charts", () => {
  it("counts each layout's charts", () => {
    expect([countOf("1"), countOf("2"), countOf("2r"), countOf("3"), countOf("3r"), countOf("1+2")]).toEqual([1, 2, 2, 3, 3, 3]);
  });

  it("adds the group's next markets on the first chart's timeframe", () => {
    expect(panesFor([mnq], 3)).toEqual([mnq, { symbol: "MES", timeframe: "5m" }, { symbol: "MYM", timeframe: "5m" }]);
  });

  it("adds the same market's next timeframe up when the group has none left", () => {
    expect(
      panesFor(
        [
          { symbol: "GC", timeframe: "5m" },
          { symbol: "SI", timeframe: "5m" },
        ],
        3,
      )[2],
    ).toEqual({ symbol: "GC", timeframe: "15m" });
  });

  it("keeps what was kept and cuts what is past the count", () => {
    const three = panesFor([mnq], 3);
    expect(panesFor(three, 1)).toEqual([mnq]);
  });

  it("carries a timeframe to every chart when linked by timeframe, and a market when linked by market", () => {
    const two = [mnq, { symbol: "MES", timeframe: "15m" } as Pane];
    expect(changePane(two, 0, { timeframe: "1m" }, "timeframe").map((p) => p.timeframe)).toEqual(["1m", "1m"]);
    expect(changePane(two, 0, { symbol: "NQ" }, "timeframe").map((p) => p.symbol)).toEqual(["NQ", "MES"]);
    expect(changePane(two, 1, { symbol: "MYM" }, "market").map((p) => p.symbol)).toEqual(["MYM", "MYM"]);
    expect(changePane(two, 1, { timeframe: "1h" }, "none")).toEqual([mnq, { symbol: "MES", timeframe: "1h" }]);
  });

  it("brings every chart onto the worked chart's timeframe or market when a link is switched on", () => {
    const two = [mnq, { symbol: "MES", timeframe: "15m" } as Pane];
    expect(linkPanes(two, 1, "timeframe")).toEqual([
      { symbol: "MNQ", timeframe: "15m" },
      { symbol: "MES", timeframe: "15m" },
    ]);
    expect(linkPanes(two, 0, "market")).toEqual([mnq, { symbol: "MNQ", timeframe: "15m" }]);
  });

  it("puts a setup's markets up in the size on screen", () => {
    const index = SETUPS.find((s) => s.key === "index")!;
    expect(setupPanes(index, [{ symbol: "ES", timeframe: "1m" }], 0)).toEqual({
      size: "mini",
      panes: [
        { symbol: "NQ", timeframe: "1m" },
        { symbol: "ES", timeframe: "1m" },
        { symbol: "YM", timeframe: "1m" },
      ],
    });
    expect(setupPanes(index, [{ symbol: "RB", timeframe: "5m" }], 0).size).toBe("micro");
  });

  it("switches size and keeps rows", () => {
    expect(resizePanes([mnq, { symbol: "RB", timeframe: "5m" }], "mini").map((p) => p.symbol)).toEqual(["NQ", "RB"]);
    expect(layoutFor(2, "3r")).toBe("2r");
    expect(layoutFor(3, "1+2")).toBe("1+2");
    expect(layoutFor(3, "2")).toBe("3");
  });

  it("carries a crosshair's price only between the same market's contracts", () => {
    expect(sharesPrice("MES", "ES")).toBe(true);
    expect(sharesPrice("MES", "MNQ")).toBe(false);
  });

  it("arranges a setup as it was last arranged, else a triad as one large and two stacked (4 Dec 2026)", () => {
    expect(setupLayout(3, "3")).toBe("1+2");
    expect(setupLayout(3, "3r", "3")).toBe("3");
    expect(setupLayout(2, "3")).toBe("2");
    expect(setupLayout(2, "3r")).toBe("2r");
    // One kept for another count of charts is not used
    expect(setupLayout(2, "2", "1+2")).toBe("2");
  });

  it("shares a price scale's width only between charts one above another", () => {
    expect(alignedSlots("3", [0, 1, 2])).toEqual([]);
    expect(alignedSlots("3r", [0, 1, 2])).toEqual([0, 1, 2]);
    expect(alignedSlots("1+2", [0, 1, 2])).toEqual([1, 2]);
  });
});

describe("higher-timeframe panels' candle count", () => {
  it("keeps it to 2-20, 5 when not set", async () => {
    const { panelCandlesOf } = await import("@/lib/htf/panels");
    expect(panelCandlesOf(undefined)).toBe(5);
    expect(panelCandlesOf(8)).toBe(8);
    expect(panelCandlesOf(1)).toBe(2);
    expect(panelCandlesOf(99)).toBe(20);
    expect(panelCandlesOf(6.6)).toBe(7);
  });
});

describe("stepping through the setups", () => {
  it("goes round the list, from none to the first or the last", async () => {
    const { stepSetup, SETUPS } = await import("@/lib/market/setups");
    expect(stepSetup("index", 1).key).toBe("dow");
    expect(stepSetup("dow", -1).key).toBe("index");
    expect(stepSetup(SETUPS[SETUPS.length - 1].key, 1).key).toBe("index");
    expect(stepSetup("index", -1).key).toBe(SETUPS[SETUPS.length - 1].key);
    expect(stepSetup(null, 1).key).toBe("index");
    expect(stepSetup(null, -1).key).toBe(SETUPS[SETUPS.length - 1].key);
  });
});
