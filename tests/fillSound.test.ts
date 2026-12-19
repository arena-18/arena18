import { describe, expect, it } from "vitest";
import { soundFor } from "@/lib/trading/fillSound";

const tick = 0.25;

describe("soundFor", () => {
  it("is silent when the position did not change", () => {
    expect(soundFor(null, null, 100, tick)).toBeNull();
    expect(soundFor({ qty: 2, avg: 100 }, { qty: 2, avg: 100 }, 101, tick)).toBeNull();
  });

  it("sounds an entry when a position opens or grows", () => {
    expect(soundFor(null, { qty: 2, avg: 100 }, 100, tick)).toBe("entry");
    expect(soundFor({ qty: -1, avg: 100 }, { qty: -3, avg: 100.5 }, 101, tick)).toBe("entry");
  });

  it("judges an exit against the average held", () => {
    // A long out above its average, a short out above its average
    expect(soundFor({ qty: 2, avg: 100 }, null, 101, tick)).toBe("win");
    expect(soundFor({ qty: -2, avg: 100 }, null, 101, tick)).toBe("loss");
    // Out at the average, or within half a tick of it
    expect(soundFor({ qty: 2, avg: 100 }, null, 100.1, tick)).toBe("flat");
    // Half the position closed at a gain
    expect(soundFor({ qty: 4, avg: 100 }, { qty: 2, avg: 100 }, 102, tick)).toBe("win");
  });

  it("sounds a reverse as its exit, and an exit with no price as even", () => {
    expect(soundFor({ qty: 2, avg: 100 }, { qty: -2, avg: 99 }, 99, tick)).toBe("loss");
    expect(soundFor({ qty: 2, avg: 100 }, null, null, tick)).toBe("flat");
  });
});
