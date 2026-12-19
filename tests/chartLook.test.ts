import { describe, expect, it } from "vitest";
import { gridLines } from "@/lib/chartLook";

// The grid behind the candles: both lines, one way or none

describe("the grid", () => {
  it("shows the lines picked, and both for anything it does not know", () => {
    expect(gridLines("both")).toEqual({ vert: true, horz: true });
    expect(gridLines("horz")).toEqual({ vert: false, horz: true });
    expect(gridLines("vert")).toEqual({ vert: true, horz: false });
    expect(gridLines("none")).toEqual({ vert: false, horz: false });
    expect(gridLines(undefined)).toEqual({ vert: true, horz: true });
  });
});
