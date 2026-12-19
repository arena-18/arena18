import { describe, expect, it } from "vitest";
import { bucketStart, etMinuteOfDay, etOffsetSeconds, formatBarTime, tradeDay } from "@/lib/market/time";

const utc = (iso: string) => Date.parse(iso) / 1000;

describe("New York time", () => {
  it("switches offset on the US daylight-saving dates", () => {
    expect(etOffsetSeconds(utc("2026-03-08T06:59:00Z"))).toBe(-5 * 3600);
    expect(etOffsetSeconds(utc("2026-03-08T07:00:00Z"))).toBe(-4 * 3600);
    expect(etOffsetSeconds(utc("2026-11-01T05:59:00Z"))).toBe(-4 * 3600);
    expect(etOffsetSeconds(utc("2026-11-01T06:00:00Z"))).toBe(-5 * 3600);
  });

  it("reads the New York clock", () => {
    // 13:30 UTC in September is 09:30 EDT
    expect(etMinuteOfDay(utc("2026-09-29T13:30:00Z"))).toBe(9 * 60 + 30);
    // 14:30 UTC in January is 09:30 EST
    expect(etMinuteOfDay(utc("2026-01-15T14:30:00Z"))).toBe(9 * 60 + 30);
  });

  it("rolls the trade date at 18:00 New York", () => {
    const before = tradeDay(utc("2026-09-29T21:59:00Z")); // 17:59 ET Tuesday
    const after = tradeDay(utc("2026-09-29T22:00:00Z")); // 18:00 ET Tuesday
    expect(after).toBe(before + 1);
    expect(formatBarTime(bucketStart(utc("2026-09-29T22:00:00Z"), "1D"), "1D")).toBe("30 Sep 2026");
  });

  it("anchors 4h bars to the 18:00 session open", () => {
    // 09:45 ET falls in the 06:00-10:00 bar
    const bar = bucketStart(utc("2026-09-29T13:45:00Z"), "4h");
    expect(formatBarTime(bar, "4h")).toBe("29 Sep 2026 06:00 ET");
  });

  it("floors intraday bars to their interval", () => {
    expect(bucketStart(utc("2026-09-29T13:47:31Z"), "15m")).toBe(utc("2026-09-29T13:45:00Z"));
    expect(bucketStart(utc("2026-09-29T13:47:31Z"), "1h")).toBe(utc("2026-09-29T13:00:00Z"));
  });
});
