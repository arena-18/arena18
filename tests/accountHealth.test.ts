import { describe, expect, it } from "vitest";
import { propPlan } from "@/lib/practice/prop/firms";
import { accountHealth, estimateFloor, guessSetup, healthDot, systemHealth, type HealthTrade } from "@/lib/trading/health";
import type { LiveAccount } from "@/lib/trading/live";
import { et } from "./helpers";

// Account health: each account's floor (estimated from its plan and closed
// trades, or typed in), the full Risk-Sync losses it can still take, and the
// system's runway as its weakest account's

const NOW = et(30, 14) * 1000;
const trade = (day: number, pnl: number, fees = 0): HealthTrade => ({ pnl, fees, exitTime: et(day, 10) * 1000 });
const account = (change: Partial<LiveAccount> = {}): LiveAccount => ({ key: "topstepx:1", venue: "topstepx", name: "50KTC-SKU-V2-DLL-1", platform: "TopstepX", balance: 51_000, canTrade: true, ...change });

describe("an account's floor", () => {
  const combine = propPlan("topstep-50k-standard")!.evaluation!;

  it("trails the highest end-of-day balance, read back from today's", () => {
    // 50,000 → +1,500 (28th) → −500 (29th) → +0 so far today: closes 51,500 then 51,000
    const trades = [trade(28, 1500), trade(29, -500)];
    expect(estimateFloor(combine, 51_000, trades, NOW)).toBe(49_500);
  });

  it("stops rising at its lock, and today's trades do not move it until the day closes", () => {
    const trades = [trade(27, 3000), trade(30, 800)];
    // 53,000 closed on the 27th: the floor would be 51,000 but Topstep locks it at the start
    expect(estimateFloor(combine, 53_800, trades, NOW)).toBe(50_000);
    expect(estimateFloor(combine, 50_800, [trade(30, 800)], NOW)).toBe(48_000);
  });
});

describe("an account's health", () => {
  const setup = guessSetup(account())!;

  it("guesses a TopstepX account's plan from its name", () => {
    expect(setup).toEqual({ plan: "topstep-50k-standard-dll", stage: "evaluation", floor: null });
    expect(guessSetup(account({ name: "EXPRESS-V2-CT-DLL-2" }))!.stage).toBe("funded");
    // Lucid's names: LFF a LucidFlex funded account, LFE its evaluation; Tradeify's FTDFYSLX a funded Select Flex, TDFYG a
    // Growth evaluation (19 Oct 2026); any other Tradovate account is not guessed
    expect(guessSetup(account({ venue: "tradovate", name: "LFE0506" }))).toEqual({ plan: "lucid-50k-flex", stage: "evaluation", floor: null });
    expect(guessSetup(account({ venue: "tradovate", name: "LFF0506" }))!.stage).toBe("funded");
    expect(guessSetup(account({ venue: "tradovate", name: "FTDFYSLX5093" }))).toEqual({ plan: "tradeify-50k-select-flex", stage: "funded", floor: null });
    expect(guessSetup(account({ venue: "tradovate", name: "TDFYG5095" }))).toEqual({ plan: "tradeify-50k-growth", stage: "evaluation", floor: null });
    expect(guessSetup(account({ venue: "tradovate", name: "XYZ123" }))).toBeNull();
  });

  it("counts the full losses it can take, and what is left of today's limit", () => {
    // 50,000 → 51,500 (28th) → 51,000 (29th) → −310 so far today: 50,690
    const health = accountHealth({ account: account({ balance: 50_690 }), setup, trades: [trade(28, 1500), trade(29, -500), trade(30, -300, 10)], perLoss: 250, now: NOW });
    // Floor 49,500 from the 28th's close; 1,190 above it is 4 losses of $250
    expect([health.floor, health.floorFrom, health.room, health.lives]).toEqual([49_500, "estimated", 1_190, 4]);
    expect([health.today, health.dayLimit, health.dayLeft]).toEqual([-310, 1000, 690]);
    expect(health.line).toBe("Eval · $2,310 to pass");
    expect(health.tone).toBe("ok");
  });

  it("counts to the pass balance the firm's dashboard shows, when typed and above the plan's own (15 Dec 2026)", () => {
    const flex = { plan: "lucid-50k-flex-dll", stage: "evaluation" as const, floor: null };
    const lucid = account({ venue: "tradovate", name: "LFE0500000000001", balance: 54_044 });
    // Past the plain $53,000, which read as passed
    expect(accountHealth({ account: lucid, setup: flex, trades: [], perLoss: 250, now: NOW }).goal).toEqual({ at: 53_000, label: "pass" });
    const typed = accountHealth({ account: lucid, setup: { ...flex, passAt: 54_558 }, trades: [], perLoss: 250, now: NOW });
    expect(typed.goal).toEqual({ at: 54_558, label: "pass" });
    expect(typed.line).toContain("$514 to pass");
    // One typed under the plan's goal is not used
    expect(accountHealth({ account: lucid, setup: { ...flex, passAt: 52_000 }, trades: [], perLoss: 250, now: NOW }).goal?.at).toBe(53_000);
  });

  it("takes the floor the trader typed over its estimate, and says when it is low or critical", () => {
    const typed = accountHealth({ account: account(), setup: { ...setup, floor: 50_400 }, trades: [], perLoss: 250, now: NOW });
    expect([typed.floorFrom, typed.lives, typed.tone]).toEqual(["typed", 2, "low"]);
    const last = accountHealth({ account: account(), setup: { ...setup, floor: 50_800 }, trades: [], perLoss: 250, now: NOW });
    expect([last.lives, last.tone]).toEqual([0, "critical"]);
  });

  it("needs a plan and a balance", () => {
    expect(accountHealth({ account: account(), setup: null, trades: [], perLoss: 250, now: NOW }).tone).toBe("unknown");
  });
});

describe("the system's health", () => {
  const health = (name: string, floor: number) =>
    accountHealth({ account: account({ name }), setup: { plan: "topstep-50k-standard", stage: "evaluation", floor }, trades: [], perLoss: 250, now: NOW });

  it("is as strong as its weakest Risk-Sync account", () => {
    const system = systemHealth([
      { health: health("A", 49_000), leg: 1 },
      { health: health("B", 50_250), leg: 3 },
      // Not in Risk-Sync: not counted
      { health: health("C", 50_900), leg: null },
    ]);
    expect([system.tone, system.runway, system.weakest]).toEqual(["low", 3, { name: "B", leg: 3 }]);
    expect(system.detail).toBe("The system can take 3 full losses before an account fails: L3 · B is the limit.");
    expect(systemHealth([{ health: health("A", 49_000), leg: 1 }]).tone).toBe("ok");
  });

  it("names no leg with every account on one (every account on leg 1, 29 Oct 2026)", () => {
    const system = systemHealth([
      { health: health("A", 49_000), leg: 1 },
      { health: health("B", 50_250), leg: 1 },
    ]);
    expect(system.weakest).toEqual({ name: "B", leg: null });
    expect(system.detail).toBe("The system can take 3 full losses before an account fails: B is the limit.");
  });
});

describe("the menu's Health dot", () => {
  const steady = { tone: "low" as const, detail: "The system can take 2 full losses before an account fails" };
  it("stays off for a thin runway with every order and position in order", () => {
    expect(healthDot(steady, { check: 0, danger: 0 })).toBeNull();
    expect(healthDot({ tone: "ok", detail: "" }, { check: 0, danger: 0 })).toBeNull();
  });
  it("is red for a position with no stop or an account at its last loss, amber for a stray order, and says why", () => {
    expect(healthDot(steady, { check: 0, danger: 2 })).toEqual({ level: "danger", why: "2 positions have no stop" });
    expect(healthDot({ tone: "critical", detail: "L2 can take 1 full loss before its floor" }, { check: 0, danger: 0 })).toEqual({
      level: "danger",
      why: "L2 can take 1 full loss before its floor",
    });
    expect(healthDot(steady, { check: 1, danger: 0 })).toEqual({ level: "warn", why: "1 order has nothing behind it and could open a position with no stop" });
  });
});
