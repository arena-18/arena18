import { describe, expect, it } from "vitest";
import { fadeColor } from "@/lib/indicators/types";

// Each indicator's opacity (26 Oct 2026): its plotted lines' colours are made fainter by it, its drawings painted at it

describe("a colour made fainter", () => {
  it("fades hex colours, with or without their own alpha, and short ones", () => {
    expect(fadeColor("#e040fb", 0.5)).toBe("rgba(224, 64, 251, 0.5)");
    expect(fadeColor("#e040fb80", 0.5)).toBe("rgba(224, 64, 251, 0.251)");
    expect(fadeColor("#fff", 0.25)).toBe("rgba(255, 255, 255, 0.25)");
  });

  it("fades rgb() and rgba() colours, keeping their own alpha in the product", () => {
    expect(fadeColor("rgb(10, 20, 30)", 0.4)).toBe("rgba(10, 20, 30, 0.4)");
    expect(fadeColor("rgba(10, 20, 30, 0.5)", 0.4)).toBe("rgba(10, 20, 30, 0.2)");
  });

  it("leaves a colour as it is at full strength, and one it cannot read", () => {
    expect(fadeColor("#e040fb", 1)).toBe("#e040fb");
    expect(fadeColor("transparent", 0.5)).toBe("transparent");
  });
});
