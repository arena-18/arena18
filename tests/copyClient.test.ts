import { describe, expect, it } from "vitest";
import { copyRoleOf, copyTone, followerSizes, type CopyStatus } from "@/lib/copy/client";

const NOW = 1_800_000_000_000;
const base: CopyStatus = {
  on: true,
  leader: "a",
  liveTrading: true,
  problem: null,
  checkedAt: NOW,
  leaderName: "Leader",
  positions: [],
  followers: [
    { key: "b", ratio: 1.5, max: 10, on: true, name: "B", found: true, outOfStep: [] },
    { key: "c", ratio: 0.5, max: 2, on: false, name: "C", found: true, outOfStep: [] },
  ],
  log: [],
  accounts: [],
};

describe("copy trading on the page", () => {
  it("reads the chip's tone: off, copying, out of step, or an order refused lately", () => {
    expect(copyTone(null)).toBe("off");
    expect(copyTone({ ...base, on: false })).toBe("off");
    expect(copyTone(base, NOW)).toBe("on");
    expect(copyTone({ ...base, followers: [{ ...base.followers[0], outOfStep: [{ symbol: "MNQ", holds: 0, should: 3 }] }] }, NOW)).toBe("warn");
    // A follower switched off out of step is not counted
    expect(copyTone({ ...base, followers: [base.followers[0], { ...base.followers[1], found: false }] }, NOW)).toBe("on");
    expect(copyTone({ ...base, log: [{ at: NOW - 60_000, account: "b", text: "refused", ok: false }] }, NOW)).toBe("bad");
    expect(copyTone({ ...base, log: [{ at: NOW - 20 * 60_000, account: "b", text: "refused", ok: false }] }, NOW)).toBe("on");
  });

  it("knows an account's part: leading its followers that are on, following, or neither", () => {
    expect(copyRoleOf(base, "a")).toEqual({ role: "leader", followers: [base.followers[0]] });
    expect(copyRoleOf(base, "b")).toEqual({ role: "follower", leader: "Leader" });
    expect(copyRoleOf(base, "c")).toBeNull();
    expect(copyRoleOf({ ...base, on: false }, "a")).toBeNull();
  });

  it("sizes what each follower takes of an order", () => {
    expect(
      followerSizes(
        [
          { ratio: 1.5, max: 10 },
          { ratio: 0.5, max: 2 },
        ],
        3,
      ),
    ).toEqual([5, 2]);
  });
});
