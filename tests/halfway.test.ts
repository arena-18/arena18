import { describe, expect, it } from "vitest";
import { dragDrawing, hitTest, shapeOf, type ScreenMap } from "@/lib/drawings/geometry";
import { drawingName, halfLevels, kindOf, pointsFor, type Halfway } from "@/lib/drawings/model";

// The Halfway tool (5 Dec 2026, brought over from the private app this edition came from): a line at the middle of two points, one half shaded

const T0 = 1_700_000_000;
// 30 seconds a pixel; 5 pixels a point, price 0 at y 1000
const map: ScreenMap = { x: (t) => (t - T0) / 30, y: (p) => 1000 - p * 5, width: 400, height: 600, measure: (text, px) => text.length * px * 0.6 };
const half = (change: Partial<Halfway> = {}): Halfway => ({
  id: "h",
  kind: "half",
  // From x 100, y 500 (price 100) to x 200, y 400 (price 120)
  a: { time: T0 + 3000, price: 100 },
  b: { time: T0 + 6000, price: 120 },
  style: { color: "auto", width: 1, dash: "solid" },
  created: 0,
  ...change,
});

describe("the Halfway tool", () => {
  it("is drawn point to point", () => {
    expect(pointsFor("half")).toBe(2);
    expect(kindOf("half")).toBe("half");
    expect(drawingName(half())).toBe("Halfway");
  });

  it("puts its line halfway and shades the half at its first point, or the other once flipped", () => {
    expect(halfLevels(half())).toEqual({ mid: 110, from: 100, to: 110 });
    expect(halfLevels(half({ shade: "b" }))).toEqual({ mid: 110, from: 120, to: 110 });
    // Drawn downward the same: halfway between them, the first point's half shaded
    expect(halfLevels(half({ a: { time: T0, price: 120 }, b: { time: T0 + 3000, price: 100 } }))).toEqual({ mid: 110, from: 120, to: 110 });
  });

  it("is grabbed by its line alone until selected, then by its corners, sides and inside", () => {
    const shape = shapeOf(half(), map)!;
    // The middle line at y 450, from x 100 to 200
    expect(shape.segments).toEqual([[100, 450, 200, 450]]);
    expect(hitTest([shape], 150, 451, 6, null)).toEqual({ id: "h", part: "body" });
    // Its top edge and inside pass through to the chart until it is selected
    expect(hitTest([shape], 150, 400, 6, null)).toBeNull();
    expect(hitTest([shape], 150, 420, 6, null)).toBeNull();
    expect(hitTest([shape], 150, 400, 6, "h")?.part).toBe("top");
    expect(hitTest([shape], 100, 500, 6, "h")?.part).toBe("a");
    expect(hitTest([shape], 150, 420, 6, "h")).toEqual({ id: "h", part: "body" });
  });

  it("runs to the chart's right edge when asked, and stops running there once its right side is moved", () => {
    const shape = shapeOf(half({ extend: true }), map)!;
    expect(shape.segments).toEqual([[100, 450, 400, 450]]);
    const moved = dragDrawing(half({ extend: true }), "b", { time: T0 + 6000, price: 120 }, { time: T0 + 7500, price: 130 });
    expect(moved.kind === "half" && moved.extend).toBeFalsy();
    expect(halfLevels(moved as Halfway).mid).toBe(115);
    // Moving its left point keeps it running
    const left = dragDrawing(half({ extend: true }), "a", { time: T0 + 3000, price: 100 }, { time: T0 + 1500, price: 90 });
    expect(left.kind === "half" && left.extend).toBe(true);
  });
});
