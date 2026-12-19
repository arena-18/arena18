// TradeDay's $50K plans (10 Dec 2026, added with Take Profit Trader's so the backtest covers more firms than the
// three the trader holds accounts at).
//
// Read on 10 Dec 2026 from TradeDay's own pages only: tradeday.com (the pricing
// cards, "Eval Rules" and "Funded Rules" of each 50k card) and its help centre,
// tradeday.freshdesk.com (every article of every folder was read; Freshdesk
// shows no year on articles changed this year, so "2 Dec" below is 2 Dec 2026).
//
// What TradeDay sells at $50K on 10 Dec 2026 (tradeday.com pricing, Tradovate or
// Rithmic, same numbers on both):
//   Quick Pay, Intraday     list $124 ($49 at the 60% sale)   one-time fee, no activation fee
//   Quick Pay, End of Day   list $174 ($69)
//   Fast Pass (End of Day)  list $248 ($99)
// (the help centre's size table, changed 1 Sep 2026, still says $125 / $175 / $180.)
// NOT SOLD NOW: a static drawdown option. Neither tradeday.com nor any help
// article mentions one, and the help centre's search for "static" finds nothing
// (a search engine's copy of the drawdown article still described a $500 static
// 50K; the article as it stands today does not). So no static plan is encoded.
// NO DAILY LOSS LIMIT at any stage: none is named on the pricing cards or in the
// rules articles ("TradeDay has just one rule - Don't break the Maximum Drawdown
// Limit!"); a trader may set their own in Tradovate, which is not a firm rule.
//
// Not modelled anywhere (as for the other firms): tier 1 news (flat 2 minutes
// either side), flat 10 minutes before the close, the 2%-of-price-limit rule,
// the 30-day inactivity closure, prohibited practices, hedging across accounts,
// TradeDay's review before a new evaluation after a lost funded account, and
// the Funded Live stage (real money, 90/10, its own buffer and lots).

import type { PayoutRules, PropPlan, Stage } from "./rules";

const TRADEDAY_CHECKED = "2026-12-10";
const TRADEDAY_HC = "https://tradeday.freshdesk.com/en/support/solutions/articles/";
const TRADEDAY_SITE = "https://www.tradeday.com/";

// ── Commissions ──
// "Prices are per lot traded (per side), and include brokerage fee, NFA fee,
// Clearing fee and Exchange fee" · "All Evaluation, Funded Sim and Funded Live
// Commissions" (TRADEDAY_HC + 103000008893-how-much-are-trading-commissions-,
// changed 20 Aug 2026). The page gives one table, not one per platform, so it
// is taken for Tradovate and Rithmic alike. Per side there: ES, NQ, RTY, YM
// $2.88; MES, MNQ, M2K, MYM $0.95; GC $3.10; MGC $1.20; CL $3.00; MCL $1.10;
// SI $3.10. This app counts a round turn, so each is doubled here.
// RB and HO are not in TradeDay's commissions table (nor read as permitted).
const TRADEDAY_FEES: Record<string, number> = {
  ES: 5.76,
  NQ: 5.76,
  RTY: 5.76,
  YM: 5.76,
  MES: 1.9,
  MNQ: 1.9,
  M2K: 1.9,
  MYM: 1.9,
  GC: 6.2,
  MGC: 2.4,
  CL: 6,
  MCL: 2.2,
  SI: 6.2,
};

// The accounts held at once: 5 funded, 10 in all
// "Traders can have up to 10 accounts at any one time." · "The maximum number of
// active Funded Sim accounts is 5" (TRADEDAY_HC + 103000354796-multiple-accounts,
// changed 8 Sep 2026). The 10 counts evaluations, Funded Sim and Funded Live
// together ("max of 10 evaluation accounts, 5 Funded Sim accounts and 5 Funded
// live accounts", TRADEDAY_HC + 103000008833-can-i-have-multiple-accounts-can-i-use-copy-trader-).
// Passed evaluations beyond 5 wait in a queue; with an active Funded Live account
// no new account can be bought; all accounts must be on one broker; one user a
// household. None of the queue or the Funded Live block is modelled.

export const TRADEDAY_LIMITS = { funded: 5, total: 10 };

const TRADEDAY_NOTES = [
  "TradeDay sets no daily loss limit; a trader may set their own in Tradovate, which is not modelled.",
  "TradeDay's commissions are published per side, in one table for every account; they are doubled here for a round turn.",
  "The maximum drawdown is enforced in real time on every account, end-of-day ones too; only where the floor moves differs.",
  "TradeDay tells the trader they passed at 17:30 CT on the day; the target is counted at the end of the day.",
  "After passing early TradeDay asks for the remaining minimum days to be traded in the same style and may extend the evaluation; not modelled.",
  "A lost funded account is taken as a new evaluation bought (TradeDay has no funded resets and reviews the trader first; that review is not modelled).",
  "Tier 1 news, the flat-by-the-close rule, inactivity (30 days) and the Funded Live stage are not modelled.",
];

/** The evaluation: the same $50K numbers on every option; only the trail, the consistency and the days differ */
function tradedayEvaluation(trail: "intraday" | "eod", pass: "quick" | "fast"): Stage {
  return {
    // "the balance starts at $50,000, and the profit target is $3,000"
    // (TRADEDAY_HC + 103000008848-what-is-the-profit-target-objective-)
    start: 50_000,
    // "Profit Target $3,000" on each 50k card (TRADEDAY_SITE); net of the simulated commissions
    target: 3_000,
    drawdown: {
      // "Trailing Max Drawdown $2,000 (calculated Intraday)" / "(calculated End of Day)" (TRADEDAY_SITE);
      // Fast Pass: "all drawdowns calculated at End of Day" (TRADEDAY_HC + 103000405229-what-is-fast-pass-)
      amount: 2_000,
      trail,
      // "continues to trail your account growth until they reach the starting account balance"
      // (TRADEDAY_HC + 103000008855-what-is-the-maximum-drawdown-rule-)
      lockAt: 0,
    },
    // None: "TradeDay has just one rule - Don't break the Maximum Drawdown Limit!"
    // (TRADEDAY_HC + 103000008847-what-are-the-objectives-and-rules-of-the-quick-pay-and-fast-pass-evaluation-)
    dailyLoss: null,
    // Quick Pay: "No day greater than 30% of your total profits." Fast Pass: "No day greater than 45%
    // of your total profits." (same article). An over-large day does not fail: the target becomes
    // "Best days profit / 30%" (TRADEDAY_HC + 103000008849-what-is-the-consistency-objective-)
    consistency: pass === "quick" ? 0.3 : 0.45,
    // Quick Pay: "Trade for a minimum of 5 trading days." Fast Pass: "3 Minimum Trading days" (same article)
    minDays: pass === "quick" ? 5 : 3,
    // "Position Limits - 5 Contracts (50 Micros)" (TRADEDAY_SITE); "if your maximum position limit is 5
    // lots contracts, you will be able to trade up to 50 lots Micro"
    // (TRADEDAY_HC + 103000008891-what-are-the-position-limits-guidelines-and-contracts-vs-micros-)
    lots: [{ below: null, lots: 5 }],
    scaleBy: "balance",
  };
}

// ── Quick Pay (evaluation with an intraday or end-of-day trail; the Funded Sim is always intraday) ──

const QUICK_PAY_FUNDED: Stage = {
  // The payout policy's example starts "Day 0 | $0 | $50,000 | $48,000"
  // (TRADEDAY_HC + 103000335937-quick-pay-funded-sim-payout-policy)
  start: 50_000,
  target: null,
  drawdown: {
    // "Trailing Max Drawdown: $2,000 (calculated intraday)" under Funded Rules of both Quick Pay 50k cards (TRADEDAY_SITE)
    amount: 2_000,
    // "an intraday drawdown, regardless of the drawdown had on the evaluation"
    // (TRADEDAY_HC + 103000405228-what-is-quick-pay-)
    trail: "intraday",
    // "the Trailing Max Drawdown will trail until they reach the starting account balance"
    // (TRADEDAY_HC + 103000250682-funded-accounts-withdrawals-and-the-impact-of-drawdowns)
    lockAt: 0,
  },
  dailyLoss: null,
  consistency: null,
  minDays: 0,
  // "Position Limit: 5 Contracts (50 Micros)" under Funded Rules (TRADEDAY_SITE); no scaling plan
  lots: [{ below: null, lots: 5 }],
  scaleBy: "balance",
};

/**
 * Quick Pay's split does not fit `PayoutRules.split`, which is one number:
 * "Below the $4,000 current profit level, payouts are split 50/50. Above $4,000,
 * the split improves to 80/20" (what-is-quick-pay), the part of a request above
 * $4,000 of current profit paid at 80% and the part below at 50%.
 * Two readings are given, each exact for a trader who takes payouts that way:
 *  - "day-one": everything above the start as soon as allowed, at 50/50 (profit
 *    in the account then never reaches $4,000, bar one day making over $4,000,
 *    whose part above would have been paid at 80%: understated here).
 *  - "above-4k": $4,000 of profit left in the account and only the profit above
 *    it taken, at 80/20 (the $4,000 itself is never paid here; at TradeDay it
 *    would go to Funded Live at 50/50).
 */
function quickPayPayout(way: "day-one" | "above-4k"): PayoutRules {
  return {
    // "Min Days to Payout: 1" (TRADEDAY_SITE); "request your first payout after just one day of trading" (what-is-quick-pay)
    minDays: 1,
    // No winning-day rule: "no milestones, no consistency requirement, and no payout buffer" (what-is-quick-pay)
    winningDays: 0,
    winningDay: 0,
    // "A trader can request a payout as soon as the account has any positive profit."
    // (TRADEDAY_HC + 103000008897-how-often-can-i-withdraw-profits-from-funded-sim-account-)
    // above-4k: "more than $4000 profit in the Quick Pay account" for 80/20 (payout policy)
    minProfit: way === "day-one" ? 0 : 4_000.01,
    cycleProfit: null,
    // All of it: the policy's example pays the whole $500 of a $50,500 balance
    share: 1,
    // No cap per payout is published
    caps: null,
    // "You cannot withdraw below the starting account balance at any time." (how-often-can-i-withdraw);
    // above-4k: "the payout leaves more than $4000 profit" (payout policy)
    keep: way === "day-one" ? 0 : 4_000,
    // "The minimum payout request is $250." (payout policy)
    min: 250,
    consistency: null,
    // "A 50/50 payout profit split occurs if: There is less than $4000 profit" · "A full 80/20 payout profit split" above it (payout policy)
    split: way === "day-one" ? 0.5 : 0.8,
    // "the TMD will continue to trail, even if users take payouts" (payout policy): the floor is not
    // moved by a payout (it trails gross profit, so it stays where it was and goes on to its lock)
    floorAfter: "same",
    // UNCONFIRMED as a count: there is no number of payouts. The account is "reviewed for a move to
    // Funded Live when it reaches $10,000 in gross profit" (profit in the account plus payouts taken;
    // TRADEDAY_HC + 103000353468-quick-pay-funded-sim-path-to-live-trading), which this field cannot say.
    count: null,
  };
}

function tradedayQuickPay(trail: "intraday" | "eod", way: "day-one" | "above-4k"): PropPlan {
  return {
    id: `tradeday-50k-quickpay-${trail}${way === "above-4k" ? "-above-4k" : ""}`,
    firm: "Tradeday",
    name: `50K Quick Pay, ${trail === "eod" ? "end-of-day" : "intraday"} evaluation, ${way === "day-one" ? "payouts from day one (50/50)" : "payouts above $4,000 (80/20)"}`,
    checked: TRADEDAY_CHECKED,
    sources: [
      TRADEDAY_SITE,
      `${TRADEDAY_HC}103000405228-what-is-quick-pay-`,
      `${TRADEDAY_HC}103000008847-what-are-the-objectives-and-rules-of-the-quick-pay-and-fast-pass-evaluation-`,
      `${TRADEDAY_HC}103000008848-what-is-the-profit-target-objective-`,
      `${TRADEDAY_HC}103000008849-what-is-the-consistency-objective-`,
      `${TRADEDAY_HC}103000008850-what-is-the-trade-for-a-minimum-number-of-days-objective-`,
      `${TRADEDAY_HC}103000008855-what-is-the-maximum-drawdown-rule-`,
      `${TRADEDAY_HC}103000335948-definition-and-differences-between-end-of-day-trailing-max-drawdown-and-intraday-trailing-maximum-dr`,
      `${TRADEDAY_HC}103000008891-what-are-the-position-limits-guidelines-and-contracts-vs-micros-`,
      `${TRADEDAY_HC}103000304248-what-are-the-differences-between-each-account-size-`,
      `${TRADEDAY_HC}103000008889-what-are-the-rules-for-funded-funded-sim-and-funded-live-traders-`,
      `${TRADEDAY_HC}103000335937-quick-pay-funded-sim-payout-policy`,
      `${TRADEDAY_HC}103000008897-how-often-can-i-withdraw-profits-from-funded-sim-account-`,
      `${TRADEDAY_HC}103000250682-funded-accounts-withdrawals-and-the-impact-of-drawdowns`,
      `${TRADEDAY_HC}103000353468-quick-pay-funded-sim-path-to-live-trading`,
      `${TRADEDAY_HC}103000008893-how-much-are-trading-commissions-`,
      `${TRADEDAY_HC}103000354796-multiple-accounts`,
    ],
    evaluation: tradedayEvaluation(trail, "quick"),
    funded: QUICK_PAY_FUNDED,
    payout: quickPayPayout(way),
    commissions: TRADEDAY_FEES,
    notes: [
      ...TRADEDAY_NOTES,
      "The Funded Sim account's floor is intraday whichever evaluation was bought.",
      "An intraday trailing floor is checked against the morning's floor and raised by the day's highest equity after (which came first in the day is not kept).",
      way === "day-one"
        ? "TradeDay splits a payout 50/50 while under $4,000 of profit is in the account and 80/20 above it; here every payout is taken as soon as allowed, so at 50/50 (a single day making over $4,000 would have part of it paid at 80%, not counted)."
        : "TradeDay splits a payout 50/50 while under $4,000 of profit is in the account and 80/20 above it; here $4,000 is left in the account and only the profit above it is taken, at 80/20 (TradeDay would pay that $4,000 at 50/50 on the move to Funded Live; not counted).",
      "The floor trails gross profit (profit in the account plus payouts), so a payout neither lowers it nor sends it to its lock; once it has locked at the starting balance, a payout of everything leaves the account at its floor.",
      "TradeDay may see frequent or large withdrawals that leave an account near its floor as mismanaging it, and not offer a new evaluation; not modelled.",
      "At $10,000 of gross profit (profit in the account plus payouts) TradeDay pauses the account, removes profit above $10,000 and usually moves it to Funded Live; the run keeps it in Funded Sim, so what it shows past $10,000 is not TradeDay's rule.",
      "The site's 50k Quick Pay cards and the help centre agree; the help centre's price table is older than the site's.",
    ],
  };
}

// ── Fast Pass (end-of-day throughout) ──

const FAST_PASS_FUNDED: Stage = {
  // The payout policy's example reads a $6,000 profit as "$56k"
  // (TRADEDAY_HC + 103000404096-fast-pass-funded-sim-payout-policy)
  start: 50_000,
  target: null,
  drawdown: {
    // "Trailing Max Drawdown: $2,000 (calculated EOD)" under Funded Rules of the Fast Pass 50k card (TRADEDAY_SITE)
    amount: 2_000,
    // "a Funded Sim account with the same End of Day drawdown as your evaluation" (what-is-fast-pass)
    trail: "eod",
    // "it will automatically move up to the starting balance and stay fixed there" (what-is-fast-pass)
    lockAt: 0,
  },
  dailyLoss: null,
  // The Funded Sim's 45% is a payout condition, not a stage one: see the payout below
  consistency: null,
  minDays: 0,
  // "2 contracts on a 50K account" · "scales up by 1 contract for every $2,000 of profit, calculated
  // at End of Day" (what-is-fast-pass); "2 contracts (or 20 Micros), scales +1 contract per $2k
  // profit at EOD" (TRADEDAY_SITE)
  // UNCONFIRMED: the most a 50K scales to. Only the 25k card states one ("max 2 minis", its
  // evaluation's limit); the 50K is stopped here at its evaluation's 5 contracts by the same reading.
  lots: [
    { below: 2_000, lots: 2 },
    { below: 4_000, lots: 3 },
    { below: 6_000, lots: 4 },
    { below: null, lots: 5 },
  ],
  // UNCONFIRMED: whether a step once reached is kept after a loss or a payout, and whether "profit"
  // counts payouts taken. Taken as the profit in the account at each day's end (the lower reading).
  scaleBy: "balance",
};

/** Accounts opened on or after 26 Jul 2026 (earlier ones: $2,000 cap, no consistency) */
const FAST_PASS_PAYOUT: PayoutRules = {
  // "Min Days to Payout: 5" (TRADEDAY_SITE)
  minDays: 5,
  // "at least 5 individual profitable trading days (they don't need to be consecutive)" (what-is-fast-pass)
  winningDays: 5,
  // "$150 per day on a 50K" (what-is-fast-pass); "5 days with at least $150 profit per day" (payout policy)
  winningDay: 150,
  // "The account balance must be above the starting account balance" (payout policy); no buffer
  minProfit: 0,
  // "The account must show a net profit since the previous payout request" (payout policy)
  cycleProfit: [0, 0.01],
  // "Payouts are capped at 50% of your account balance" (what-is-fast-pass); the example takes 50% of
  // the $6,000 profit, so the balance meant is the profit above the start
  share: 0.5,
  // "$1,500 on a 50K" for accounts opened on and after July 26 2026 (payout policy); "Max Payout
  // Request Per Cycle: $1,500" (TRADEDAY_SITE)
  caps: [1_500],
  keep: 0,
  // "The minimum payout request amount is $250" (payout policy)
  min: 250,
  // "no single day can make up more than 45% of your total gross profits" (payout policy), gross
  // being the profit in the account plus payouts taken, over the account's whole life
  consistency: [0.45],
  // "All Funded Sim payouts are made at an 80/20 profit split." (what-is-fast-pass)
  split: 0.8,
  // "On the first payout request ... move up to the starting account balance and remain fixed there" (payout policy)
  floorAfter: "lock",
  // "You will be moved to funded live on your fifth payout request." (what-is-fast-pass)
  count: 5,
};

const TRADEDAY_FAST_PASS: PropPlan = {
  id: "tradeday-50k-fastpass",
  firm: "Tradeday",
  name: "50K Fast Pass (end-of-day)",
  checked: TRADEDAY_CHECKED,
  sources: [
    TRADEDAY_SITE,
    `${TRADEDAY_HC}103000405229-what-is-fast-pass-`,
    `${TRADEDAY_HC}103000008847-what-are-the-objectives-and-rules-of-the-quick-pay-and-fast-pass-evaluation-`,
    `${TRADEDAY_HC}103000008848-what-is-the-profit-target-objective-`,
    `${TRADEDAY_HC}103000008849-what-is-the-consistency-objective-`,
    `${TRADEDAY_HC}103000008850-what-is-the-trade-for-a-minimum-number-of-days-objective-`,
    `${TRADEDAY_HC}103000008855-what-is-the-maximum-drawdown-rule-`,
    `${TRADEDAY_HC}103000008891-what-are-the-position-limits-guidelines-and-contracts-vs-micros-`,
    `${TRADEDAY_HC}103000304248-what-are-the-differences-between-each-account-size-`,
    `${TRADEDAY_HC}103000008889-what-are-the-rules-for-funded-funded-sim-and-funded-live-traders-`,
    `${TRADEDAY_HC}103000404096-fast-pass-funded-sim-payout-policy`,
    `${TRADEDAY_HC}103000404097-fast-pass-funded-sim-route-to-funded-live`,
    `${TRADEDAY_HC}103000008893-how-much-are-trading-commissions-`,
    `${TRADEDAY_HC}103000354796-multiple-accounts`,
  ],
  evaluation: tradedayEvaluation("eod", "fast"),
  funded: FAST_PASS_FUNDED,
  payout: FAST_PASS_PAYOUT,
  commissions: TRADEDAY_FEES,
  notes: [
    ...TRADEDAY_NOTES,
    "The payout rules are those for accounts opened on or after 26 Jul 2026 ($1,500 cap, 45% consistency); accounts opened before have a $2,000 cap and no consistency rule.",
    "\"50% of your account balance\" is read as 50% of the profit above the starting balance, as TradeDay's own example works it.",
    "TradeDay measures the 45% against gross profit over the account's whole life (profit in the account plus payouts taken, the best day of any cycle); this app measures the best day against the profit since the last payout, which is usually stricter.",
    "TradeDay does not say how far a 50K's contracts scale; they stop here at the evaluation's 5 (2 to start, one more for each $2,000 of profit at the day's end).",
    "TradeDay does not say whether a contract step is kept once reached or whether payouts count toward it; here the steps follow the profit in the account at each day's end.",
    "After a payout request TradeDay asks for no trading until it is paid, the next cycle's first day being the following session; not modelled.",
    "On the fifth payout request the account closes and a Funded Live account opens at $0 (TradeDay may move a consistent trader sooner); the run marks it finished there.",
  ],
};

/** TradeDay's $50K plans on 10 Dec 2026 */
export const TRADEDAY_PLANS: PropPlan[] = [
  tradedayQuickPay("intraday", "day-one"),
  tradedayQuickPay("intraday", "above-4k"),
  tradedayQuickPay("eod", "day-one"),
  tradedayQuickPay("eod", "above-4k"),
  TRADEDAY_FAST_PASS,
];
