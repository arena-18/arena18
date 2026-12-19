import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import { betterContract, sizeOne } from "@/lib/trading/oneSize";

// The One account order card sized as Risk-Sync sizes an account (8 Dec 2026): closest to the risk within the buffer,
// held to the firm limit, and the micro or mini that fits better named
const MES = getSymbol("MES");
const ES = getSymbol("ES");
const long = (points: number) => ({ side: "long" as const, entry: 7000, stop: 7000 - points, target: 7000 + points });

describe("sizeOne", () => {
  it("takes the count closest to the risk, never past risk + buffer", () => {
    // 9.6 points, $48 a MES: 4 ($192) is nearer $200 than 5 ($240)
    expect(sizeOne(MES, long(9.6), 200, 50, null)).toEqual({ qty: 4, capped: false });
    // 4.5 points, $22.50: 9 ($202.50)
    expect(sizeOne(MES, long(4.5), 200, 50, null)).toEqual({ qty: 9, capped: false });
    // No buffer: never over
    expect(sizeOne(MES, long(4.5), 200, 0, null)).toEqual({ qty: 8, capped: false });
  });

  it("holds to the firm limit", () => {
    expect(sizeOne(MES, long(1), 200, 50, 30)).toEqual({ qty: 30, capped: true });
  });
});

describe("betterContract", () => {
  it("names the mini when it fits the risk and saves fees", () => {
    // 4.5 points on MES: 1 ES ($225) within the $50 buffer
    expect(betterContract(MES, long(4.5), 200, 50, null)).toEqual({ symbol: "ES", qty: 1, risk: 225 });
  });

  it("names the micro on a mini chart when the mini does not fit", () => {
    // 6 points on ES: one ES is $300, past $250; 7 MES ($210)
    expect(betterContract(ES, long(6), 200, 50, null)).toEqual({ symbol: "MES", qty: 7, risk: 210 });
  });

  it("says nothing when the chart's contract is the pick, or the market has no pair", () => {
    expect(betterContract(ES, long(4.5), 200, 50, null)).toBeNull();
    expect(betterContract(MES, long(6), 200, 50, null)).toBeNull();
    expect(betterContract(getSymbol("RB"), long(0.01), 200, 50, null)).toBeNull();
  });

  it("holds the mini to a tenth of the firm's micros", () => {
    // 1 point: ES 4 would be $200 but a 20-micro limit holds it to 2 ES, the same as 20 MES
    expect(betterContract(MES, long(1), 200, 50, 20)).toEqual({ symbol: "ES", qty: 2, risk: 100 });
  });
});
