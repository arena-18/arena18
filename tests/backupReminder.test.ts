import { describe, expect, it } from "vitest";
import { backupState, BACKUP_EVERY_DAYS, daysAgo, recordsIn } from "@/lib/backupReminder";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 15);

describe("the backup reminder", () => {
  it("counts what a saved value holds", () => {
    expect(recordsIn(null)).toBe(0);
    expect(recordsIn("not json")).toBe(0);
    expect(recordsIn("[1,2,3]")).toBe(3);
    expect(recordsIn(JSON.stringify({ runs: [{}, {}], drills: [{}], open: "x" }))).toBe(3);
    expect(recordsIn(JSON.stringify({ runs: [] }))).toBe(0);
  });

  it("asks for nothing until there is something to lose", () => {
    expect(backupState(null, 0, NOW)).toBe("nothing");
    expect(backupState(NOW - 100 * DAY, 0, NOW)).toBe("nothing");
  });

  it("is due when never taken, or older than the interval", () => {
    expect(backupState(null, 4, NOW)).toBe("never");
    expect(backupState(NOW - DAY, 4, NOW)).toBe("fresh");
    expect(backupState(NOW - BACKUP_EVERY_DAYS * DAY, 4, NOW)).toBe("fresh");
    expect(backupState(NOW - (BACKUP_EVERY_DAYS + 1) * DAY, 4, NOW)).toBe("due");
  });

  it("says how long ago in days", () => {
    expect(daysAgo(NOW - 3_600_000, NOW)).toBe("today");
    expect(daysAgo(NOW - DAY - 1, NOW)).toBe("yesterday");
    expect(daysAgo(NOW - 12 * DAY, NOW)).toBe("12 days ago");
  });
});
