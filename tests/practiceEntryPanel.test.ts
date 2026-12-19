import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { actionText, boxOrderLabel, fillsAtOnce, orderLine, setLevel, targetWords } from "@/lib/practice/entryPanel";

// The practice entry panel's words and typed levels: the order said in one line, the box's tag on the chart as the
// order will rest, and levels typed in the panel kept on their side as a drag keeps them

const MNQ = getSymbol("MNQ");
const MES = getSymbol("MES");

describe("practice entry panel", () => {
  it("says the order in one line", () => {
    expect(orderLine(MES, { side: "long", type: "limit", contracts: 4, entry: 4742.75, stop: 4737.75, target: 4747.75, targetR: 1, risk: 200 })).toBe(
      "Buy 4 MES limit 4,742.75 · risk $200 · 1R target",
    );
    expect(orderLine(MNQ, { side: "short", type: "market", contracts: 3, entry: 27431.75, stop: 27450, target: 27400, risk: 187.5 })).toBe(
      "Sell 3 MNQ market · risk $188 · 1.74R target",
    );
    expect(orderLine(MNQ, { side: "short", type: "stop", contracts: 1, entry: 27400, stop: 27410, target: null, risk: 20 })).toBe(
      "Sell 1 MNQ stop 27,400.00 · risk $20 · no target",
    );
    // Held to the account's limit: it risks less than planned, and says why
    expect(orderLine(MNQ, { side: "short", type: "limit", contracts: 20, entry: 27240, stop: 27250, target: 27230, targetR: 1, risk: 130, capped: true })).toBe(
      "Sell 20 MNQ (max) limit 27,240.00 · risk $130 · 1R target",
    );
  });

  it("names the button and the box's tag by the order type", () => {
    expect(actionText(MES, "long", "limit", 4742.75)).toBe("Buy limit 4,742.75");
    expect(actionText(MES, "short", "market", 4742.75)).toBe("Sell market");
    expect(boxOrderLabel(MES, "long", "limit", 4, 4742.75)).toBe("BUY LMT 4 · 4,742.75");
    expect(boxOrderLabel(MES, "short", "stop", 2, 4730)).toBe("SELL STP 2 · 4,730.00");
    expect(boxOrderLabel(MES, "long", "market", 4, 4742.75)).toBe("BUY MKT 4");
  });

  it("says when a resting order would fill at once", () => {
    // A buy limit rests below the price; above it, it is marketable
    expect(fillsAtOnce("long", "limit", 4740, 4745)).toBeNull();
    expect(fillsAtOnce("long", "limit", 4750, 4745)).toBe("Above the price: this buy limit fills at once");
    expect(fillsAtOnce("long", "stop", 4750, 4745)).toBeNull();
    expect(fillsAtOnce("long", "stop", 4740, 4745)).toBe("Below the price: this buy stop fills at once");
    expect(fillsAtOnce("short", "limit", 4750, 4745)).toBeNull();
    expect(fillsAtOnce("short", "limit", 4740, 4745)).toBe("Below the price: this sell limit fills at once");
    expect(fillsAtOnce("long", "limit", 4745, 4745)).toBeNull();
    expect(fillsAtOnce("long", "market", 4750, 4745)).toBeNull();
  });

  it("reads a target by its pin, else by what it pays", () => {
    expect(targetWords({ entry: 100, stop: 90, target: 110, targetR: 1 })).toBe("1R target");
    expect(targetWords({ entry: 100, stop: 90, target: 125 })).toBe("2.5R target");
  });

  it("keeps typed levels on their side, a pinned target following", () => {
    const box = { side: "long" as const, entry: 4740, stop: 4735, target: 4745, targetR: 1 };
    // The stop moved down: the pinned target follows at 1R
    expect(setLevel(MES, box, "stop", 4730)).toEqual({ ...box, stop: 4730, target: 4750 });
    // A stop above the entry is refused
    expect(setLevel(MES, box, "stop", 4741)).toEqual(box);
    // The entry moved: the pin follows it
    expect(setLevel(MES, box, "entry", 4738)).toEqual({ ...box, entry: 4738, target: 4741 });
    // Typing the target unpins it, never past the entry
    expect(setLevel(MES, box, "target", 4752.3)).toEqual({ side: "long", entry: 4740, stop: 4735, target: 4752.25 });
    expect(setLevel(MES, box, "target", 4700).target).toBe(4740.25);
    // Pinning puts it back on 1R
    const loose = { side: "short" as const, entry: 4740, stop: 4746, target: 4720 };
    expect(setLevel(MES, loose, "pin")).toEqual({ ...loose, target: 4734, targetR: 1 });
    // Or on another R, picked
    expect(setLevel(MES, loose, "pin", 2.5)).toEqual({ ...loose, target: 4725, targetR: 2.5 });
    // Unpinned, the entry stays between the stop and the target
    expect(setLevel(MES, loose, "entry", 4719).entry).toBe(4720.25);
    expect(setLevel(MES, loose, "entry", Number.NaN)).toEqual(loose);
  });
});
