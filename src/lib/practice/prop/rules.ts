// A prop firm plan as data, so one engine (account.ts) runs every firm's
// rules. Each firm's numbers live in firms.ts, read from the firm's own pages
// on the date given there; rules change often, so the app shows that date.

/** How the maximum loss floor follows the account */
export type Trail =
  /** Follows the highest end-of-day balance */
  | "eod"
  /** Follows the highest equity reached, open trades included, as it happens */
  | "intraday"
  /** Never moves: fixed below the starting balance */
  | "static";

export interface Drawdown {
  /** Dollars below the high mark (or the start) */
  amount: number;
  trail: Trail;
  /** The floor stops rising once it reaches this, measured from the stage's starting balance (0 = the start itself); null: it keeps rising */
  lockAt: number | null;
}

export interface Stage {
  /** The balance shown at the start (a funded stage may start at $0) */
  start: number;
  /** Profit to pass, for an evaluation; null for a funded stage */
  target: number | null;
  drawdown: Drawdown;
  /**
   * A day's loss that ends the account ("fail") or only that day's trading
   * ("stop"), or ends the account only when the balance after it is under the
   * stage's start and else only the day ("fail-under-start", Take Profit
   * Trader's hard and soft breach); null without. `raised` sets a larger limit once the profit has
   * reached a level (from the next day): a new amount, or a share of the best
   * end-of-day profit (Lucid's LucidScale), never below the first
   */
  dailyLoss: { amount: number; breach: "fail" | "stop" | "fail-under-start"; raised?: { profit: number; amount?: number; share?: number } } | null;
  /** To pass, the best day may be at most this share of the profit; null without */
  consistency: number | null;
  /** Days traded before it can pass */
  minDays: number;
  /** Mini lots allowed (micros count 10 to a lot), by profit above the start: the first step whose `below` is above the profit */
  lots: { below: number | null; lots: number }[];
  /** Whether the lots follow the end-of-day profit ("balance") or the best it has reached, a tier once reached being kept ("best") */
  scaleBy: "balance" | "best";
}

export interface PayoutRules {
  /** Days traded since the start (or the last payout) */
  minDays: number;
  /** Winning days needed since the start (or the last payout), and the least a winning day makes */
  winningDays: number;
  winningDay: number;
  /** Profit above the start the balance must have to ask (e.g. a $53,000 balance on a $50,000 account) */
  minProfit: number;
  /** Profit needed in the cycle (since the start, then since the last payout), by payout number (the last repeating); null without */
  cycleProfit: number[] | null;
  /** The most taken each time: a share of the profit above `keep`, and a cap by payout number (the last repeating) */
  share: number;
  caps: number[] | null;
  /** Profit that must stay in the account above the start after a payout */
  keep: number;
  /** The least that can be asked for */
  min: number;
  /** For a payout, the best day may be at most this share of the profit since the last, by payout number (the last repeating); null without */
  consistency: number[] | null;
  /** The trader's share of what is paid */
  split: number;
  /** Where the maximum loss floor goes after a payout: stays, or straight to its lock */
  floorAfter: "same" | "lock";
  /** Payouts allowed before the account moves on (to live, or ends); null without a limit */
  count: number | null;
}

export interface PropPlan {
  id: string;
  /** The firm's name: one of `FIRMS`, or whatever the trader called their own plan's firm */
  firm: string;
  name: string;
  /** The trader's own plan (customPlan.ts): its rules are as they typed them, read from no page */
  custom?: boolean;
  /** When the rules were read from the firm's pages, YYYY-MM-DD */
  checked: string;
  sources: string[];
  /** The evaluation; null for an account funded straight away */
  evaluation: Stage | null;
  funded: Stage;
  payout: PayoutRules;
  /** Commission and fees per contract round turn, by symbol; a symbol not listed counts none (said in the app) */
  commissions: Record<string, number>;
  /** Where this app had to read between the lines, said in the app */
  notes: string[];
}

/** A day's commissions at a plan's rates */
export function commissionOf(plan: Pick<PropPlan, "commissions">, turns: Readonly<Record<string, number>>): number {
  return Object.entries(turns).reduce((sum, [symbol, n]) => sum + (plan.commissions[symbol] ?? 0) * n, 0);
}

/** The nth (0 the first) of a list that repeats its last */
export const nth = <T,>(list: readonly T[], index: number): T => list[Math.min(index, list.length - 1)];

/** Mini lots allowed at a profit above the stage's start */
export function lotsAt(stage: Stage, profit: number): number {
  return (stage.lots.find((step) => step.below === null || profit < step.below) ?? stage.lots[stage.lots.length - 1]).lots;
}
