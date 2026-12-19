import { describe, expect, it } from "vitest";
import { payoutWait, runAccount } from "@/lib/practice/prop/account";
import type { AccountDay } from "@/lib/practice/prop/day";
import { propPlan } from "@/lib/practice/prop/firms";

const day = (pnl: number): AccountDay => ({ pnl, r: 0, low: Math.min(0, pnl), high: Math.max(0, pnl), trades: 1, lowAt: null, turns: {} });
const days = (...pnls: number[]) => pnls.map((p, i) => ({ date: `2025-11-${String(i + 1).padStart(2, "0")}`, day: day(p) }));
const TOPSTEP = propPlan("topstep-50k-standard")!;
const LUCID = propPlan("lucid-50k-flex")!;
// Eight full losses at $200, the cushion new backtests start with
const CUSHION = 1_600;
const rules = (w: ReturnType<typeof payoutWait>) => w?.waits.map((x) => x.rule);

describe("what a funded account's next payout waits on", () => {
  it("names the winning days still to come and the cushion it is short of", () => {
    const run = runAccount(TOPSTEP, "funded", days(500, 500, 500, -100, -100));
    expect(run.balance).toBe(1_300);
    const wait = payoutWait(TOPSTEP, run, CUSHION)!;
    expect(rules(wait)).toEqual(["winning", "cushion"]);
    expect(wait.waits[0].text).toBe("3 of 5 winning days");
    // Express funded starts at $0 and its floor locks there after a payout: $1,600 above it and the $125 least make $1,725
    expect(wait.waits[1].text).toBe("$425 short of the cushion");
    expect(wait.amount).toBeNull();
  });

  it("with no cushion waits only on the firm's rules, and says what it would take", () => {
    const wait = payoutWait(TOPSTEP, runAccount(TOPSTEP, "funded", days(500, 500, 500, -100, -100)), 0)!;
    expect(rules(wait)).toEqual(["winning"]);
    // Half the $1,300 profit
    expect(wait.amount).toBe(650);
  });

  it("after a payout asks for the cycle to be up again", () => {
    const run = runAccount(TOPSTEP, "funded", days(400, 400, 400, 400, 400, -100));
    expect(run.payouts).toHaveLength(1);
    const wait = payoutWait(TOPSTEP, run, 0)!;
    expect(rules(wait)).toEqual(["winning", "cycle"]);
    expect(wait.waits[0].text).toBe("0 of 5 winning days");
    expect(wait.waits[1].text).toBe("cycle −$100, not up");
  });

  it("counts LucidFlex's $500 least against the cushion and the floor's lock at $50,100", () => {
    const run = runAccount(LUCID, "funded", days(800, 700, 600, 500, -300, -27.25));
    const wait = payoutWait(LUCID, run, CUSHION)!;
    expect(run.winningDays).toBe(4);
    expect(rules(wait)).toEqual(["winning"]);
    // $2,272.75 above $50,000 leaves $572.75 over the locked floor and the cushion: past the $500 least
    expect(wait.amount).toBeCloseTo(572.75, 2);
    expect(payoutWait(LUCID, run, 2_000)!.waits.map((w) => w.text)).toEqual(["4 of 5 winning days", "$327 short of the cushion"]);
  });

  it("says nothing for an evaluation, and that a finished account has taken them all", () => {
    expect(payoutWait(LUCID, runAccount(LUCID, "evaluation", days(500)), CUSHION)).toBeNull();
    const done = runAccount(LUCID, "funded", days(...Array.from({ length: 40 }, () => 600)));
    expect(done.stage).toBe("done");
    expect(payoutWait(LUCID, done, 0)!.waits[0].rule).toBe("done");
  });
});
