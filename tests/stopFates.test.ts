import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { cancelledByStop, clockET, fateRows, fatesShort, ideaStanding, keepLegsStop, movedNote, stopFates } from "@/lib/risksync/stopFates";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

const MES = getSymbol("MES");

const leg = (slot: number, status: IdeaLeg["status"], entry: number, more: Partial<IdeaLeg> = {}): IdeaLeg =>
  ({ id: `leg-${slot}-${status}`, slot, account: `a${slot}`, accountName: `A${slot}`, role: "primary", entry, contracts: 1, status, orderId: null, placedAt: null, fillPrice: status === "filled" ? entry : null, error: null, ...more }) as IdeaLeg;

/** A long in equal division as it stood: leg 1 in at 7,404 with its stop at leg 2's entry, leg 2 resting at 7,395, the last stop 7,386 */
const long = (legs: IdeaLeg[], more: Partial<Idea> = {}): Idea => ({ id: "i", symbol: "MES", side: "long", stop: 7386, target: 7422, status: "active", legs, ...more }) as Idea;
const asItStood = long([leg(1, "filled", 7404, { stop: 7395 }), leg(2, "resting", 7395)]);

describe("what a moved stop does to the legs not in yet", () => {
  it("cancels a resting leg the stop is at or past, and keeps one it is short of", () => {
    expect(stopFates(asItStood, 7400.75)).toEqual([{ slot: 2, entry: 7395, fate: "cancelled" }]);
    // At its entry exactly the legs in are stopped as it would fill: cancelled, as the engine has it
    expect(stopFates(asItStood, 7395)[0].fate).toBe("cancelled");
    expect(stopFates(asItStood, 7394.75)[0].fate).toBe("stays");
    expect(stopFates(asItStood, 7390)[0].fate).toBe("stays");
  });
  it("reads a short the other way up", () => {
    const short = { ...long([leg(1, "filled", 7404), leg(2, "resting", 7410)]), side: "short" as const, stop: 7416 };
    expect(stopFates(short, 7408)[0].fate).toBe("cancelled");
    expect(stopFates(short, 7412)[0].fate).toBe("stays");
  });
  it("counts a leg waiting on leg 1 only once leg 1 is in, a leg once however many accounts hold it, and no leg that is in or done", () => {
    const waiting = [leg(1, "resting", 7404), leg(2, "waiting", 7395), leg(3, "waiting", 7390)];
    // Armed, leg 1 itself still resting: it is a leg not in yet, and the waiting ones are placed later from its fill
    expect(stopFates(long(waiting, { status: "armed" }), 7396).map((f) => f.slot)).toEqual([1]);
    expect(stopFates(long([leg(1, "filled", 7404), leg(2, "waiting", 7395), leg(3, "waiting", 7390)]), 7392)).toEqual([
      { slot: 2, entry: 7395, fate: "stays" },
      { slot: 3, entry: 7390, fate: "cancelled" },
    ]);
    expect(stopFates(long([leg(1, "filled", 7404), leg(2, "resting", 7395), leg(2, "resting", 7395, { account: "b" })]), 7400)).toHaveLength(1);
    expect(stopFates(long([leg(1, "filled", 7404), leg(2, "cancelled", 7395)]), 7400)).toEqual([]);
  });
  it("gives the stop that keeps them all: a tick short of the nearest entry", () => {
    expect(keepLegsStop(asItStood, MES.tickSize)).toEqual({ price: 7394.75, slot: 2 });
    expect(keepLegsStop(long([leg(1, "filled", 7404), leg(2, "resting", 7395), leg(3, "resting", 7390)]), MES.tickSize)).toEqual({ price: 7394.75, slot: 2 });
    expect(keepLegsStop(long([leg(1, "filled", 7404)]), MES.tickSize)).toBeNull();
    // Kept there, nothing is cancelled
    expect(stopFates(asItStood, 7394.75).every((f) => f.fate === "stays")).toBe(true);
  });
});

describe("saying it", () => {
  it("in a few words on the dragged tag", () => {
    expect(fatesShort(stopFates(asItStood, 7400.75))).toBe("cancels L2");
    expect(fatesShort(stopFates(asItStood, 7390))).toBe("L2 stays");
    expect(fatesShort([{ slot: 2, entry: 1, fate: "stays" }, { slot: 3, entry: 1, fate: "cancelled" }])).toBe("cancels L3 · L2 stays");
    expect(fatesShort([{ slot: 2, entry: 1, fate: "stays" }, { slot: 3, entry: 1, fate: "stays" }])).toBe("L2 and L3 stay");
    expect(fatesShort([])).toBeNull();
  });
  it("in a row a leg before a real stop is moved", () => {
    expect(fateRows(asItStood, stopFates(asItStood, 7400.75), MES)).toEqual([["L2", "Its buy at 7,395.00 is cancelled: the stop would be past it"]]);
    expect(fateRows(asItStood, stopFates(asItStood, 7390), MES)).toEqual([["L2", "Stays resting at 7,395.00, sized again for the new stop"]]);
  });
  it("in a line once it is done, only when a leg went", () => {
    expect(movedNote(stopFates(asItStood, 7400.75), 7400.75, MES)).toBe("Stop moved to 7,400.75. L2's entry was cancelled: the stop is past it.");
    expect(movedNote(stopFates(asItStood, 7390), 7390, MES)).toBeNull();
  });
});

describe("where the trade stands", () => {
  // 21 Dec 2026 10:39:24 New York time (UTC−5), the move that cancelled leg 2 that morning
  const at = Date.UTC(2026, 11, 21, 15, 39, 24);
  it("names each leg and the stop, before the move", () => {
    const now = ideaStanding(asItStood, MES)!;
    expect(now.text).toBe("L1 in · L2 resting 7,395.00 · stop 7,395.00, then 7,386.00");
    expect(now.cancelled).toBe(false);
  });
  it("says when a leg was cancelled by a stop moved past it", () => {
    expect(clockET(at)).toBe("10:39");
    const after = long([leg(1, "filled", 7404), leg(2, "cancelled", 7395)], { stop: 7400.75, moves: [{ at, stop: 7400.75, by: "hand" }] });
    expect(cancelledByStop(after, after.legs[1])).toEqual({ at, stop: 7400.75 });
    const now = ideaStanding(after, MES)!;
    expect(now.text).toBe("L1 in · L2 cancelled 10:39 · stop 7,400.75");
    expect(now.cancelled).toBe(true);
    expect(now.detail).toContain("was cancelled at 10:39, when the stop moved to 7,400.75, past it");
  });
  it("does not blame the stop for a leg cancelled another way", () => {
    const byHand = long([leg(1, "filled", 7404), leg(2, "cancelled", 7395)], { moves: [{ at, stop: 7390, by: "hand" }] });
    expect(cancelledByStop(byHand, byHand.legs[1])).toBeNull();
    expect(ideaStanding(byHand, MES)!.text).toBe("L1 in · L2 cancelled · stop 7,386.00");
  });
  it("covers a leg waiting, one out, and has nothing to say for a trade with one leg", () => {
    expect(ideaStanding(long([leg(1, "resting", 7404), leg(2, "waiting", 7395)], { status: "armed" }), MES)!.text).toBe("L1 resting 7,404.00 · L2 waits for L1 · stop 7,386.00");
    expect(ideaStanding(long([leg(1, "closed", 7404), leg(2, "filled", 7395)]), MES)!.text).toBe("L1 out · L2 in · stop 7,386.00");
    expect(ideaStanding(long([leg(1, "filled", 7404), leg(1, "filled", 7404, { account: "b" })]), MES)).toBeNull();
  });
});
