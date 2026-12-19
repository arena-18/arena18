import { describe, expect, it } from "vitest";
import { inSize, SETUPS, setupShown, sizeOf } from "@/lib/market/setups";

describe("the setups", () => {
  it("flips a market to the other contract, keeping those with one size", () => {
    expect(inSize("MES", "mini")).toBe("ES");
    expect(inSize("RTY", "micro")).toBe("M2K");
    expect(inSize("MES", "micro")).toBe("MES");
    expect(["RB", "HO", "SI"].map((s) => inSize(s, "mini"))).toEqual(["RB", "HO", "SI"]);
  });

  it("reads the size on screen, and none from markets with one size", () => {
    expect(sizeOf(["MNQ", "MES", "MYM"])).toBe("micro");
    expect(sizeOf(["CL", "RB", "HO"])).toBe("mini");
    expect(sizeOf(["RB", "HO"])).toBeNull();
  });

  it("knows the setup on screen in either size and any order, and nothing else", () => {
    expect(setupShown(["MES", "MYM", "MNQ"])).toMatchObject({ setup: { key: "index" }, size: "micro" });
    expect(setupShown(["YM", "RTY"])).toMatchObject({ setup: { key: "dow" }, size: "mini" });
    expect(setupShown(["MGC", "SI"])).toMatchObject({ setup: { key: "metals" }, size: "micro" });
    expect(setupShown(["MYM", "MES"])).toBeNull();
    expect(setupShown(["MNQ"])).toBeNull();
  });

  it("names each setup by markets that exist in both sizes", () => {
    for (const setup of SETUPS) {
      expect(setup.micro.length).toBe(setup.mini.length);
      setup.micro.forEach((symbol, i) => expect(inSize(symbol, "mini")).toBe(setup.mini[i]));
    }
  });
});
