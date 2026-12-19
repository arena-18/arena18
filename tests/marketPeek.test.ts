import { describe, expect, it } from "vitest";
import { HOLD_TO_LOOK_MS, peekDown, peekUp } from "@/components/trade/marketPeek";

describe("a market key held is a look", () => {
  it("a quick press stays on the market it switched to", () => {
    const peek = peekDown(null, "Digit2", "MNQ", 1000, null);
    expect(peekUp(peek, "Digit2", 1000 + HOLD_TO_LOOK_MS - 1)).toEqual({ peek: null, back: null });
  });

  it("a held press goes back, with what the market held", () => {
    const peek = peekDown(null, "Digit2", "MNQ", 1000, "box");
    const { peek: after, back } = peekUp(peek, "Digit2", 1000 + HOLD_TO_LOOK_MS);
    expect(after).toBeNull();
    expect(back).toMatchObject({ from: "MNQ", kept: "box" });
  });

  it("keys rolled without letting go are one look back to where it began", () => {
    let peek = peekDown<string | null>(null, "Digit2", "MNQ", 1000, null);
    peek = peekDown(peek, "Digit3", "MES", 1200, "not this");
    expect(peek).toMatchObject({ from: "MNQ", kept: null, keys: ["Digit2", "Digit3"] });
    const first = peekUp(peek, "Digit2", 1250);
    expect(first.back).toBeNull();
    expect(first.peek?.keys).toEqual(["Digit3"]);
    expect(peekUp(first.peek, "Digit3", 1400).back?.from).toBe("MNQ");
  });

  it("ignores a key that was never part of it, and a repeat of one that is", () => {
    const peek = peekDown(null, "Digit2", "MNQ", 1000, null);
    expect(peekUp(peek, "KeyQ", 5000)).toEqual({ peek, back: null });
    expect(peekUp(null, "Digit2", 5000)).toEqual({ peek: null, back: null });
    expect(peekDown(peek, "Digit2", "MES", 1100, null)).toBe(peek);
  });
});
