import { describe, expect, it } from "vitest";
import { dragBox, newBox, withPinnedTarget } from "@/lib/trading/boxDrag";
import { getSymbol } from "@/lib/market/symbols";

const MNQ = getSymbol("MNQ");

describe("the position tool's box", () => {
  it("starts with the stop the given distance away and the target at its R", () => {
    const box = newBox(MNQ, "long", 21_000.1, 10, 1000, 1.5);
    expect(box).toMatchObject({ entry: 21_000, stop: 20_990, target: 21_015, targetR: 1.5, market: false });
    const short = newBox(MNQ, "short", 21_000, 10, 1000, 2);
    expect(short).toMatchObject({ stop: 21_010, target: 20_980 });
  });

  it("never puts the stop closer than four ticks", () => {
    expect(newBox(MNQ, "long", 21_000, 0.1, 0, 1).stop).toBe(20_999);
  });

  it("keeps a pinned target at its R as the stop is dragged", () => {
    const box = newBox(MNQ, "long", 21_000, 10, 0, 2);
    const moved = dragBox(MNQ, box, "stop", 20_990, 20_985);
    expect(moved).toMatchObject({ stop: 20_985, target: 21_030, targetR: 2 });
  });

  it("unpins the target when it is dragged, and pins it again on an R it is let go on", () => {
    const box = newBox(MNQ, "long", 21_000, 10, 0, 1);
    const free = dragBox(MNQ, box, "target", 21_010, 21_023.3);
    expect(free).toMatchObject({ target: 21_023.25, targetR: null });
    const caught = dragBox(MNQ, box, "target", 21_010, 21_019, 2);
    expect(caught).toMatchObject({ target: 21_020, targetR: 2 });
  });

  it("keeps the stop on its own side of the entry", () => {
    const box = newBox(MNQ, "long", 21_000, 10, 0, 1);
    expect(dragBox(MNQ, box, "stop", 20_990, 21_050).stop).toBe(20_999.75);
  });

  it("takes a market box off the market when its entry or the whole box is moved", () => {
    const box = { ...newBox(MNQ, "short", 21_000, 10, 0, 1), market: true };
    expect(dragBox(MNQ, box, "stop", 21_010, 21_012).market).toBe(true);
    expect(dragBox(MNQ, box, "entry", 21_000, 21_003).market).toBe(false);
    const shifted = dragBox(MNQ, box, "body", 21_000, 21_005);
    expect(shifted).toMatchObject({ entry: 21_005, stop: 21_015, target: 20_995, market: false });
  });

  it("leaves an unpinned target where it is", () => {
    const box = { ...newBox(MNQ, "long", 21_000, 10, 0, 1), targetR: null, target: 21_040 };
    expect(withPinnedTarget(MNQ, { ...box, stop: 20_980 }).target).toBe(21_040);
  });
});
