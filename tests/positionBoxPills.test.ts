import { describe, expect, it } from "vitest";
import { partAt, pillRows, PILL_HEIGHT } from "@/components/chart/positionBox";

describe("the position box's labels on any timeframe", () => {
  it("sit on their lines where there is room", () => {
    expect(pillRows({ target: 100, entry: 200, stop: 300 })).toEqual({ target: 100, entry: 200, stop: 300 });
  });

  it("keep clear of each other on a box a few pixels tall, the entry's on its line", () => {
    // A long on a daily chart: target 3px over the entry, stop 2px under it
    const rows = pillRows({ target: 197, entry: 200, stop: 202 });
    expect(rows.entry).toBe(200);
    expect(rows.entry - rows.target).toBeGreaterThanOrEqual(PILL_HEIGHT);
    expect(rows.stop - rows.entry).toBeGreaterThanOrEqual(PILL_HEIGHT);
    // A short the other way up
    const short = pillRows({ target: 203, entry: 200, stop: 198 });
    expect(short.target - short.entry).toBeGreaterThanOrEqual(PILL_HEIGHT);
    expect(short.entry - short.stop).toBeGreaterThanOrEqual(PILL_HEIGHT);
  });

  it("lets a press on a label grab its level, even off its line", () => {
    const geometry = { left: 100, right: 600, target: 197, entry: 200, stop: 202 };
    const pills = [{ part: "target" as const, x: 106, y: 179, w: 80 }];
    expect(partAt(geometry, 120, 179, 4, pills)).toBe("target");
    // Away from every label, the nearest line as before
    expect(partAt(geometry, 400, 202, 4, pills)).toBe("stop");
  });
});
