import { describe, expect, it } from "vitest";
import {
  autoBeName,
  autoBreakEvenDue,
  breakEvenStop,
  dayStartFor,
  lossLimitBlock,
  rAt,
  stopBlock,
  targetAt,
  targetBlock,
  type OpenTrade,
  type TradePlan,
} from "@/lib/trading/manageTrade";

const TICK = 0.25;
const long: OpenTrade = { side: "long", qty: 3, avg: 100, stop: 95, target: 107.5, firstStop: 95 };
const short: OpenTrade = { side: "short", qty: 2, avg: 100, stop: 104, target: 96, firstStop: 104 };
const plan: TradePlan = { side: "long", firstStop: 95, autoBe: { at: 1, ticks: 0 }, beDone: false, placedAt: 0 };

describe("managing one trade", () => {
  it("measures R against the first stop, however the stop has moved since", () => {
    expect(rAt(long, 105)).toBe(1);
    expect(rAt({ ...long, stop: 100 }, 102.5)).toBe(0.5);
    expect(rAt(short, 96)).toBe(1);
    expect(rAt({ ...long, firstStop: null }, 105)).toBeNull();
  });

  it("puts break-even on the fill, or a tick past it, rounding an average toward the trade", () => {
    expect(breakEvenStop(long, TICK)).toBe(100);
    expect(breakEvenStop(long, TICK, 1)).toBe(100.25);
    expect(breakEvenStop(short, TICK, 2)).toBe(99.5);
    expect(breakEvenStop({ ...long, avg: 100.1 }, TICK)).toBe(100.25);
    expect(breakEvenStop({ ...short, avg: 100.1 }, TICK)).toBe(100);
  });

  it("refuses a stop the price is not past, or one already there", () => {
    expect(stopBlock(long, 100, 99)).toMatch(/below/);
    expect(stopBlock(long, 100, 101)).toBeNull();
    expect(stopBlock({ ...long, stop: 100 }, 100, 101)).toMatch(/already/);
    expect(stopBlock(short, 100, 101)).toMatch(/above/);
    expect(stopBlock(long, 100, null)).toMatch(/No price/);
  });

  it("sets the target at 1R or 2R of the first stop, unless price is past it", () => {
    expect(targetAt(long, 1, TICK)).toBe(105);
    expect(targetAt(short, 2, TICK)).toBe(92);
    expect(targetBlock(long, 105, 103)).toBeNull();
    expect(targetBlock(long, 105, 106)).toMatch(/past/);
    expect(targetBlock({ ...long, target: 105 }, 105, 103)).toMatch(/already/);
    expect(targetBlock(long, null, 103)).toMatch(/not placed/);
  });

  it("moves break-even by itself once, at the R asked for", () => {
    expect(autoBreakEvenDue(long, plan, 104.75, TICK)).toBeNull();
    expect(autoBreakEvenDue(long, plan, 105, TICK)).toBe(100);
    expect(autoBreakEvenDue(long, { ...plan, autoBe: { at: 0.5, ticks: 1 } }, 102.5, TICK)).toBe(100.25);
    expect(autoBreakEvenDue(long, { ...plan, beDone: true }, 106, TICK)).toBeNull();
    expect(autoBreakEvenDue({ ...long, stop: 101 }, plan, 106, TICK)).toBeNull();
    expect(autoBreakEvenDue(long, { ...plan, autoBe: null }, 106, TICK)).toBeNull();
    expect(autoBeName({ at: 1, ticks: 1 })).toBe("at 1R +1t");
  });
});

describe("the loss limit for the day", () => {
  it("keeps the day's start until the trading day changes", () => {
    const start = dayStartFor(null, 20_000, 50_000);
    expect(start).toEqual({ day: 20_000, balance: 50_000 });
    expect(dayStartFor(start, 20_000, 49_600)).toBe(start);
    expect(dayStartFor(start, 20_001, 49_600)).toEqual({ day: 20_001, balance: 49_600 });
  });

  it("stops new trades once the day is down the limit", () => {
    expect(lossLimitBlock(-449, 450)).toBeNull();
    expect(lossLimitBlock(-450, 450)).toMatch(/down \$450, at your \$450 loss limit/);
    expect(lossLimitBlock(-900, 0)).toBeNull();
  });
});
