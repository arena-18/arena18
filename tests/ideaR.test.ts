import { describe, expect, it } from "vitest";
import { oneTradeR, practiceIdeaR, replayIdeaR } from "@/lib/risksync/ideaR";
import type { PracticeLeg } from "@/lib/practice/simulate";

// The idea as one trade (25 Oct 2026): a stopped idea is −1R whatever its legs, from leg 1's fill to where it ended

const leg = (slot: 1 | 2 | 3, fill: number | null, exit: number | null): PracticeLeg => ({
  slot,
  price: fill,
  fill,
  fillTime: fill === null ? null : 1,
  exit,
  exitTime: exit === null ? null : 2,
  r: null,
  stopAtFill: 90,
  cancelled: false,
});

describe("an idea as one trade", () => {
  it("is −1R stopped with every leg in, and +1R at a 1:1 target", () => {
    // Long at 100, stop 90: legs 2 and 3 at 96.67 and 93.33, all stopped at 90
    expect(practiceIdeaR({ legs: [leg(1, 100, 90), leg(2, 96.67, 90), leg(3, 93.33, 90)], price: 90 }, { side: "long", stop: 90 })).toBeCloseTo(-1, 5);
    expect(practiceIdeaR({ legs: [leg(1, 100, 110), leg(2, null, null), leg(3, null, null)], price: 110 }, { side: "long", stop: 90 })).toBeCloseTo(1, 5);
    expect(oneTradeR("short", 100, 95, 110)).toBeCloseTo(0.5, 5);
  });

  it("stands at the price while a leg is open, and is nothing before leg 1 fills", () => {
    expect(practiceIdeaR({ legs: [leg(1, 100, null)], price: 104 }, { side: "long", stop: 90 })).toBeCloseTo(0.4, 5);
    expect(practiceIdeaR({ legs: [leg(1, null, null)], price: 104 }, { side: "long", stop: 90 })).toBeNull();
  });

  it("reads a live idea from its legs, out at the deepest filled leg's exit", () => {
    const legs = [
      { slot: 1, filled: true, entry: 100, exit: 95 },
      { slot: 2, filled: true, entry: 95, exit: 90 },
      { slot: 3, filled: false, entry: 93, exit: null },
    ];
    expect(replayIdeaR({ side: "long", stop: 90, legs } as never)).toBeCloseTo(-1, 5);
  });
});
