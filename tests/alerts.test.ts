import { describe, expect, it } from "vitest";
import { afterFiring, alertText, cleanAlert, crossed, levelAt, newWatcher, tradingSeconds, watch, type Alert, type AlertTarget } from "@/lib/alerts/alerts";
import { et } from "./helpers";

const alert = (target: AlertTarget, patch: Partial<Alert> = {}): Alert => ({
  id: "a1",
  symbol: "MNQ",
  target,
  condition: "cross",
  repeat: false,
  note: "",
  created: 0,
  active: true,
  fired: 0,
  ...patch,
});

describe("price alerts", () => {
  it("reads a cross from the price before: up, down or either, never sitting on the level", () => {
    expect(crossed("up", 99, 100, 100)).toBe(true);
    expect(crossed("up", 101, 100, 100)).toBe(false);
    expect(crossed("down", 101, 100, 100)).toBe(true);
    expect(crossed("cross", 101, 99, 100)).toBe(true);
    expect(crossed("cross", 100, 101, 100)).toBe(false);
    expect(crossed("cross", 99, 99.5, 100)).toBe(false);
  });

  it("counts trading time only: the 17:00 halt and the weekend left out", () => {
    // A weekday, 16:00 to 19:00, is three hours less the halt
    expect(tradingSeconds(et(1, 16, 0), et(1, 19, 0))).toBe(2 * 3600);
    // Friday 16:00 to Sunday 19:00: Friday's last hour and Sunday's first
    const friday = et(4, 16, 0); // 4 Sep 2026 is a Friday
    expect(tradingSeconds(friday, friday + 51 * 3600)).toBe(2 * 3600);
    expect(tradingSeconds(et(1, 19, 0), et(1, 16, 0))).toBe(-2 * 3600);
  });

  it("runs a trend line on in trading time, between its points only for a segment", () => {
    const line = (extend: "none" | "right" | "both"): AlertTarget => ({
      kind: "line",
      drawingId: "d",
      drawingsKey: "k",
      name: "Trend line",
      a: { time: et(1, 10, 0), price: 100 },
      b: { time: et(1, 12, 0), price: 110 },
      extend,
    });
    expect(levelAt(line("none"), et(1, 11, 0))).toBeCloseTo(105, 9);
    expect(levelAt(line("none"), et(1, 13, 0))).toBeNull();
    expect(levelAt(line("right"), et(1, 13, 0))).toBeCloseTo(115, 9);
    // Through the halt it does not climb: 16:30 and 18:00 are a half hour of trading apart
    expect(levelAt(line("right"), et(1, 18, 0))! - levelAt(line("right"), et(1, 16, 30))!).toBeCloseTo(2.5, 9);
    expect(levelAt(line("right"), et(1, 9, 0))).toBeNull();
    expect(levelAt(line("both"), et(1, 9, 0))).toBeCloseTo(95, 9);
    expect(levelAt({ kind: "price", price: 7 }, 0)).toBe(7);
  });

  it("goes off on the price crossing, from the second price it sees, once unless every time", () => {
    const w = newWatcher();
    const a = alert({ kind: "price", price: 100 }, { condition: "up" });
    expect(watch(w, [a], "MNQ", 101, 0)).toEqual([]);
    expect(watch(w, [a], "MNQ", 99, 1000)).toEqual([]);
    expect(watch(w, [a], "MNQ", 100.25, 2000)).toEqual([{ alert: a, level: 100 }]);
    expect(watch(w, [a], "MES", 99, 3000)).toEqual([]);
    const once = afterFiring(a, 2000);
    expect(once).toMatchObject({ active: false, fired: 1, firedAt: 2000 });
    expect(afterFiring({ ...a, repeat: true }, 2000).active).toBe(true);
  });

  it("says what went off", () => {
    expect(alertText(alert({ kind: "price", price: 100 }, { condition: "up" }), (p) => p.toFixed(2))).toBe("MNQ crossing up 100.00");
    expect(
      alertText(
        alert({ kind: "line", drawingId: "d", drawingsKey: "k", name: "Trend line", a: { time: 0, price: 1 }, b: { time: 1, price: 2 }, extend: "none" }),
        String,
      ),
    ).toBe("MNQ crossing the trend line");
  });

  it("keeps only alerts it can watch from what a page sends", () => {
    expect(cleanAlert({ id: "x", symbol: "MNQ", target: { kind: "price", price: 5 }, condition: "sideways", note: "n".repeat(500) })).toMatchObject({
      condition: "cross",
      active: true,
      fired: 0,
    });
    expect(cleanAlert({ id: "x", symbol: "MNQ", target: { kind: "price", price: 5 }, note: "n".repeat(500) })!.note).toHaveLength(120);
    expect(cleanAlert({ id: "x", symbol: "mnq; drop", target: { kind: "price", price: 5 } })).toBeNull();
    expect(cleanAlert({ id: "x", symbol: "MNQ", target: { kind: "line", a: { time: 1, price: 2 } } })).toBeNull();
  });
});
