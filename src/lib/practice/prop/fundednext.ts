import type { PayoutRules, PropPlan, Stage } from "./rules";

// ── FundedNext Futures (helpfutures.fundednext.com and fundednext.com, read 10 Dec 2026) ──
//
// What FundedNext sells at $50K on 10 Dec 2026 (fundednext.com/futures: "Three different Challenges": Flex, Rapid,
// Direct; the help centre's "What types and sizes of challenges are available", 13 Oct 2026, lists the same):
//   Flex                    a 1-step challenge, then the Flex FundedNext Account
//   Rapid Pro               a 1-step challenge, with or without the Daily Loss Limit Add-On, then Rapid Pro funded
//   Rapid Daily             a 1-step challenge, then Rapid Daily funded
//   Direct                  funded straight away (no challenge)
// Its help pages were last changed: Flex, Rapid Pro and Rapid Daily 3 Dec 2026, Direct 23 Nov 2026, the loss limits
// 21 Nov 2026 (each page's own dateModified).
//
// Not encoded, and why:
//   Legacy   "As of October 11, Legacy Accounts are no longer available for purchase." (banner on
//            https://helpfutures.fundednext.com/en/articles/17230292-daily-loss-limit-and-maximum-loss-limit-at-fundednext-futures;
//            fundednext.com/futures/legacy redirects to /futures). Its rules are still in the help centre.
//   Bolt     https://fundednext.com/futures/bolt still answers (50K only) but is in neither the site's menu nor the help
//            centre's list of types, prices or reset fees, so it is taken as withdrawn.
//   Labs     limited releases (FNL-003 a 50K instant account, FNL-006 a 25K static-drawdown account): experiments, not the
//            standing lineup.
//
// Not modelled in any plan here (said once in FN_NOTES): positions must be flat by 3:10 PM CT; the micro-scalping
// policy; inactivity closures; a reward can only be requested on a day with no trade; 10 funded accounts issued a month.
//

const FN_CHECKED = "2026-12-10";

const FN_HC = "https://helpfutures.fundednext.com/en/articles/";
const FN_FLEX = `${FN_HC}18732222-fundednext-futures-flex`;
const FN_RAPID_PRO = `${FN_HC}18568699-fundednext-futures-rapid-pro`;
const FN_RAPID_DAILY = `${FN_HC}18568768-fundednext-futures-rapid-daily`;
const FN_DIRECT = `${FN_HC}17430065-fundednext-futures-direct-account-all-rules`;
const FN_PERPETUAL = `${FN_HC}17430319-what-is-the-perpetual-consistency-rule-and-how-does-it-work`;
const FN_LIMITS = `${FN_HC}17230292-daily-loss-limit-and-maximum-loss-limit-at-fundednext-futures`;
const FN_DLL_ADDON = `${FN_HC}17229741-how-does-the-daily-loss-limit-add-on-works-on-the-rapid-pro-challenge-and-fundednext-account`;
const FN_CONSISTENCY = `${FN_HC}17230245-is-there-any-consistency-rule-to-be-followed-in-the-fundednext-futures-challenge-fundednext-account`;
const FN_BENCHMARK = `${FN_HC}17230209-what-are-benchmark-days-at-fundednext-futures`;
const FN_CONTRACTS = `${FN_HC}17230194-contract-limits-and-contract-types-at-fundednext-futures`;
const FN_WITHDRAW = `${FN_HC}17242064-how-can-i-withdraw-my-performance-reward`;
const FN_SHARE = `${FN_HC}17242096-what-will-be-my-reward-share-from-the-futures-fundednext-account`;
const FN_BREACH = `${FN_HC}17230267-what-happens-if-my-account-is-breached-and-can-i-get-it-back`;
const FN_ACCOUNTS = `${FN_HC}17225812-how-many-accounts-can-i-hold-with-fundednext-futures-and-what-is-the-maximum-allocation-available`;
const FN_COMMISSIONS = `${FN_HC}17230203-how-do-commissions-work-in-futures-trading`;
const FN_OBJECTIVES = "https://fundednext.com/general-rules/futures/trading-objectives";
const FN_SITE_RAPID = "https://fundednext.com/futures/rapid";
const FN_SITE_DIRECT = "https://fundednext.com/futures/direct";
/** Not FundedNext's page: the platform pricing page its commissions article sends traders to */
const NINJATRADER_RATES = "https://ninjatrader.com/pricing/commissions/";

// ── Commissions, per contract round turn ──
//
// FundedNext publishes a formula and ONE rate, as an example:
//   "E-mini Nasdaq-100 (NQ), where the all-in rate is $2.88 per contract" (a side)            FN_COMMISSIONS
//   "Commission per trade = Number of Contracts × All-in Rate × 2"                             FN_COMMISSIONS
// so NQ is 2 × $2.88 = $5.76 a round turn.
//
// UNCONFIRMED: every other symbol. FundedNext lists no rate for ES, RTY, YM, MES, MNQ, M2K, MYM, GC, MGC, CL or MCL
// anywhere on helpfutures.fundednext.com or fundednext.com/general-rules/futures; it says "You can look up the fees
// and commissions ... on your platform's pricing page" and links NinjaTrader's (NINJATRADER_RATES). That page, read
// 10 Dec 2026 (one plan shown, "all-in" a side): ES, NQ, RTY, YM $2.57; MES, MNQ, M2K, MYM $0.94; GC $2.84; MGC $1.29;
// CL $2.69; MCL $1.19. Its NQ ($2.57) is $0.31 a side UNDER FundedNext's own NQ example ($2.88), so FundedNext's
// simulated accounts may charge more than that page on every symbol.
// The most conservative reading that invents no number:
//   - ES, RTY and YM at FundedNext's NQ rate (NinjaTrader's page gives the four one rate; FundedNext's is the higher);
//   - the micros, GC, MGC, CL and MCL at NinjaTrader's page × 2, which may be low by the same margin.
// Drop the unconfirmed symbols to count them at no commission, as the app does for a symbol not listed.
const FUNDEDNEXT_FEES: Record<string, number> = {
  // "the all-in rate is $2.88 per contract" × 2 — FN_COMMISSIONS
  NQ: 5.76,
  // UNCONFIRMED: taken at FundedNext's NQ rate
  ES: 5.76,
  RTY: 5.76,
  YM: 5.76,
  // UNCONFIRMED: NinjaTrader's page, $0.94 a side × 2 — NINJATRADER_RATES
  MES: 1.88,
  MNQ: 1.88,
  M2K: 1.88,
  MYM: 1.88,
  // UNCONFIRMED: NinjaTrader's page, $2.84 a side × 2
  GC: 5.68,
  // UNCONFIRMED: NinjaTrader's page, $1.29 a side × 2
  MGC: 2.58,
  // UNCONFIRMED: NinjaTrader's page, $2.69 a side × 2
  CL: 5.38,
  // UNCONFIRMED: NinjaTrader's page, $1.19 a side × 2
  MCL: 2.38,
};

// The accounts held at once: 5 funded; challenges are capped by allocation ($750,000), not by count, so left uncapped here
//   funded 5: "You can hold up to 5 active FundedNext Accounts at any given moment" · "This limit applies per user
//             and per household." — FN_ACCOUNTS. A Direct account counts
//             as one of the five ("It counts towards your 5 active FundedNext Account maximum limit." — FN_DIRECT).
//   total 20: FundedNext gives no count in all. "Challenge Accounts: Up to $750,000 in total allocation at any one
//             time." — FN_ACCOUNTS: fifteen $50K challenges, apart from the 5 funded, so 20 at $50K. This is arithmetic
//             on its rule, right only while every account is a $50K one; use `total: null` to leave challenges uncapped.
//   Not modelled: "A maximum of 10 FundedNext Accounts can be issued ... within a calendar month." — FN_ACCOUNTS;
//             a challenge passed with five funded accounts open waits ("pending") until one closes.

export const FUNDEDNEXT_LIMITS: { funded: number; total: number | null } = { funded: 5, total: null };

const FN_NOTES = [
  "FundedNext's pages say the max loss trails the end-of-day balance (\"calculated on the highest end-of-day balance\") and also that it updates \"based on your highest balance that day\"; here the end-of-day balance.",
  "The floor is read as locking when it reaches the start + $100 (a $50,100 floor), as FundedNext's table \"MLL Locks At $50,100\" and its Legacy example have it; one sentence says it locks \"once your balance reaches the lock point\".",
  "The funded account is taken to start again at $50,000 with a fresh max loss; FundedNext's examples imply it and no page says it.",
  "Commissions: FundedNext publishes one rate (NQ, $2.88 a side). ES, RTY and YM are taken at it; the micros, GC, MGC, CL and MCL at the NinjaTrader pricing page FundedNext links, which lists NQ $0.31 a side lower than FundedNext does, so they may be low.",
  "Not modelled: positions must be flat by 3:10 PM CT (4:10 PM New York), the micro-scalping policy (profit from trades under 10 seconds), inactivity closures, and that a reward can only be requested on a day with no trade.",
  "A breached funded account cannot be reset; it is taken as a new challenge bought.",
];
const FN_DLL_NOTES = [
  "The daily loss limit is soft: the day stops there and the account goes on.",
  "Each day's limit is measured from that day's starting balance, as FundedNext's example does (\"resets to $1,000 permitted loss the next day\"); its summary table says it \"trails from highest EOD balance\", which would leave less after a losing day.",
];
const FN_KEEP_NOTE = "A payout leaves at least $100 above the start, where the floor locks on the first payout (FundedNext sets no amount that must stay).";

// "Hitting the daily loss limit is a soft breach" · "Your account is not lost." — FN_LIMITS
// "Rapid Daily ($25K / $50K / $100K) | $500 / $1,000 / $1,250" · "Direct Account | $1,000 / $2,000 / $3,000" — FN_LIMITS
const fnDailyLoss = { amount: 1_000, breach: "stop" as const };

// ── Flex ──

// "$50,000 | $2,500 | $1,500 | $50,100" (Account Size, Profit Target, Maximum Loss Limit, MLL Locks At) — FN_FLEX
// "It follows a Trailing End-of-Day (EOD) system" — FN_FLEX
// "Flex: $50,100 / $100,100 / $150,100" (Where the MLL locks) — FN_LIMITS
const flexDrawdown = { amount: 1_500, trail: "eod" as const, lockAt: 100 };
// "$50,000 | 3 e-mini / 30 micro e-mini" · "does not increase with profit" · "1 e-mini = 10 micro e-mini" — FN_FLEX
const flexLots = [{ below: null, lots: 3 }];

const flexEvaluation: Stage = {
  start: 50_000,
  // "$50,000 | $2,500" (Account Size, Profit Target) — FN_FLEX
  target: 2_500,
  drawdown: flexDrawdown,
  // "The Flex Challenge has no daily loss limit at any stage" — FN_FLEX
  dailyLoss: null,
  // "Your profit on any single day cannot exceed 40% of your total profit target." — FN_FLEX
  // "Required Total Profit = Highest Daily Profit ÷ 40%" — FN_FLEX (the same as: best day at most 40% of the profit)
  consistency: 0.4,
  // UNCONFIRMED: FundedNext states no minimum days for Flex ("There is no time limit"); 1, the least. The 40% rule
  // needs three days in any case.
  minDays: 1,
  lots: flexLots,
  scaleBy: "balance",
};

const flexFunded: Stage = {
  start: 50_000,
  target: null,
  // "using the same Trailing End-of-Day (EOD) system as the Challenge" · "$50,000 | $1,500 | $50,100" — FN_FLEX
  drawdown: flexDrawdown,
  // "There is no daily loss limit on the Flex FundedNext Account." — FN_FLEX
  dailyLoss: null,
  // "there is no Consistency Rule on the Flex FundedNext Account" — FN_FLEX
  consistency: null,
  minDays: 0,
  // "Flex applies the same limits on the FundedNext Account as during the Challenge" — FN_FLEX
  lots: flexLots,
  scaleBy: "balance",
};

const flexPayout: PayoutRules = {
  minDays: 0,
  // "Benchmark Days | 5 days of $200" · "at least 5 Benchmark Days before every withdrawal" — FN_FLEX
  winningDays: 5,
  // "Flex | $50,000 | $200" (Minimum Profit for a Benchmark Day) — FN_BENCHMARK
  winningDay: 200,
  minProfit: 0,
  // "Minimum Profit (current cycle) | $500" — FN_FLEX
  cycleProfit: [500],
  // "Maximum Withdrawal | Up to 50% (max $1,500)" — FN_FLEX
  share: 0.5,
  caps: [1_500],
  keep: 0,
  // "Minimum Withdrawal | $250" — FN_FLEX
  min: 250,
  consistency: null,
  // "You receive a 95% Reward Share of the requested Performance Reward" — FN_FLEX
  split: 0.95,
  // "Your first withdrawal resets the MLL to the lock point for your size" — FN_FLEX
  floorAfter: "lock",
  // "After your 5th Performance Reward, the Flex FundedNext Account is concluded." — FN_FLEX
  count: 5,
};

const fundedNextFlex: PropPlan = {
  id: "fundednext-50k-flex",
  firm: "FundedNext",
  name: "50K Flex",
  checked: FN_CHECKED,
  sources: [FN_FLEX, FN_LIMITS, FN_BENCHMARK, FN_CONSISTENCY, FN_CONTRACTS, FN_WITHDRAW, FN_SHARE, FN_BREACH, FN_COMMISSIONS, NINJATRADER_RATES],
  evaluation: flexEvaluation,
  funded: flexFunded,
  payout: flexPayout,
  commissions: FUNDEDNEXT_FEES,
  notes: [
    ...FN_NOTES,
    "A payout is up to 50% of the profit above the start (FundedNext says \"up to 50% of your accumulated profit per cycle\", and does not say whether that is the cycle's profit alone, which would be less).",
    "A Benchmark Day's $200 is counted after commissions; FundedNext does not say.",
    "After the fifth reward the account is concluded; the run marks it finished there.",
  ],
};

// ── Rapid Pro and Rapid Daily ──

// "$50,000 | $3,000 | $2,000" (Account Size, Profit Target, Maximum Loss Limit) · "$50,000 | $2,000 | $50,100" (… MLL
// Locks At) — FN_RAPID_PRO, FN_RAPID_DAILY
// "Rapid Pro & Daily: $25,100 / $50,100 / $100,100" (Where the MLL locks) — FN_LIMITS
const rapidDrawdown = { amount: 2_000, trail: "eod" as const, lockAt: 100 };
// "$50,000 | 4 e-mini / 40 micro e-mini" · "does not increase with profit" — FN_RAPID_PRO, FN_RAPID_DAILY
const rapidLots = [{ below: null, lots: 4 }];
// "1 to 3 | $250 | $1,000" · "4 to 5 | $250 | $1,250" (Withdrawals, Minimum, Maximum; $50K) — FN_RAPID_PRO, as FN_RAPID_DAILY
const rapidCaps = [1_000, 1_000, 1_000, 1_250];

/** A Rapid stage: the challenge (a $3,000 target) or the funded account, with or without the $1,000 daily limit */
const rapidStage = (stage: "evaluation" | "funded", dll: boolean): Stage => ({
  start: 50_000,
  // "$50,000 | $3,000" (Profit Target) — FN_RAPID_PRO, FN_RAPID_DAILY
  target: stage === "evaluation" ? 3_000 : null,
  drawdown: rapidDrawdown,
  // Rapid Pro: "By default, no. The Rapid Pro Challenge has no daily loss limit" — FN_RAPID_PRO
  // Rapid Pro with the Add-On: "Daily Loss Limit (with Add-On) ... $50,000 | $1,000" — FN_RAPID_PRO;
  //   "applies from the Challenge Account through the FundedNext Account" — FN_DLL_ADDON
  // Rapid Daily: "a daily loss limit applies by default ... $50,000 | $1,000" — FN_RAPID_DAILY
  dailyLoss: dll ? fnDailyLoss : null,
  // "The Consistency Rule does not apply during the Rapid Pro Challenge Account." — FN_RAPID_PRO
  // "The Consistency Rule does not apply at any stage of the Rapid Daily path" — FN_RAPID_DAILY
  // (Rapid Pro's 40% once funded is a payout condition: see rapidProPayout)
  consistency: null,
  // "Days to Pass | 1 | 1" (Pro Plan, Daily Plan) — FN_SITE_RAPID
  minDays: stage === "evaluation" ? 1 : 0,
  lots: rapidLots,
  scaleBy: "balance",
});

const rapidProPayout: PayoutRules = {
  // "it takes at least 3 days to satisfy the rule" · "Rewards can be withdrawn every 3 days" — FN_RAPID_PRO
  minDays: 3,
  // "The Rapid Pro and Rapid Daily FundedNext Accounts do not use Benchmark Days." — FN_BENCHMARK
  winningDays: 0,
  // Unused while winningDays is 0 (the placeholder firms.ts uses for such plans); FundedNext gives Rapid no such figure
  winningDay: 150,
  minProfit: 0,
  // "Minimum Profit (current cycle) | $500" — FN_RAPID_PRO
  cycleProfit: [500],
  share: 1,
  caps: rapidCaps,
  // UNCONFIRMED: what must stay. "The Rapid Pro FundedNext Account does not use a buffer rule." — FN_RAPID_PRO, yet the
  // first payout puts the floor at $50,100, so a payout of all the profit would end the account; $100 is kept.
  keep: 100,
  // "The minimum withdrawal is $250 for every payout." — FN_RAPID_PRO
  min: 250,
  // "Once your highest profit day is 40% or less of total profit" (eligible to withdraw) — FN_RAPID_PRO
  consistency: [0.4],
  // "You receive a 90% Reward Share of the requested Performance Reward." — FN_RAPID_PRO
  split: 0.9,
  // "set to $25,100, $50,100 & $100,100 after the first withdrawal" (Rapid Pro and Daily) — FN_WITHDRAW
  floorAfter: "lock",
  // "After your 5th Performance Reward, the Rapid Pro FundedNext Account is concluded." — FN_RAPID_PRO
  count: 5,
};

const rapidDailyPayout: PayoutRules = {
  // "as often as every day, since no minimum trading days are required" — FN_RAPID_DAILY
  minDays: 0,
  winningDays: 0,
  // Unused while winningDays is 0 (see rapidProPayout)
  winningDay: 150,
  // "Buffer level = Starting Balance + Maximum Loss Limit + $100" · "$50,000 | $52,100" — FN_RAPID_DAILY
  // "your EOD balance is at or above the buffer level" — FN_RAPID_DAILY
  minProfit: 2_100,
  // "you've earned at least $500 profit in the current cycle" — FN_RAPID_DAILY
  cycleProfit: [500],
  // "Withdrawable amount: any profit above the buffer level, up to your cycle's maximum." — FN_RAPID_DAILY
  share: 1,
  // "1–3 withdrawals | $1,000 · 4–5 withdrawals | $1,250" ($50K) — FN_RAPID_DAILY
  caps: rapidCaps,
  // "Any amount above the buffer is withdrawable, while the buffer itself stays" — FN_RAPID_DAILY
  keep: 2_100,
  // "Minimum withdrawal: $250 (every payout)." — FN_RAPID_DAILY
  min: 250,
  // "The Rapid Daily path has no Consistency Rule at any stage." — FN_RAPID_DAILY
  consistency: null,
  // "You receive a 90% Reward Share of the approved Performance Reward amount." — FN_RAPID_DAILY
  split: 0.9,
  // "set to $25,100, $50,100 & $100,100 after the first withdrawal" (Rapid Pro and Daily) — FN_WITHDRAW
  floorAfter: "lock",
  // "After your 5th Performance Reward, the Rapid Daily FundedNext Account is closed" — FN_RAPID_DAILY
  count: 5,
};

function fundedNextRapidPro(dll: boolean): PropPlan {
  return {
    id: `fundednext-50k-rapid-pro${dll ? "-dll" : ""}`,
    firm: "FundedNext",
    name: `50K Rapid Pro${dll ? ", with the daily loss limit add-on" : ""}`,
    checked: FN_CHECKED,
    sources: [FN_RAPID_PRO, FN_LIMITS, ...(dll ? [FN_DLL_ADDON] : []), FN_CONSISTENCY, FN_CONTRACTS, FN_WITHDRAW, FN_BREACH, FN_SITE_RAPID, FN_OBJECTIVES, FN_COMMISSIONS, NINJATRADER_RATES],
    evaluation: rapidStage("evaluation", dll),
    funded: rapidStage("funded", dll),
    payout: rapidProPayout,
    commissions: FUNDEDNEXT_FEES,
    notes: [
      ...FN_NOTES,
      ...(dll ? FN_DLL_NOTES : []),
      FN_KEEP_NOTE,
      "\"Rewards can be withdrawn every 3 days\" is taken as 3 days traded since the start or the last reward; FundedNext does not say whether they are trading or calendar days.",
      "The 40% rule is measured on each reward cycle's own days (FundedNext says \"total profit\"; its Direct page says most models' consistency \"looks only at the cycle directly in front of it\").",
      "FundedNext's site comparison table shows Rapid Pro's consistency as \"40% - Challenge only\"; its help centre and rules page say none in the challenge and 40% once funded, taken here.",
      "After the fifth reward the account is concluded; the run marks it finished there.",
      ...(dll ? ["The add-on (a lower price for a $1,000 daily loss limit) is chosen at purchase and stays through the funded account."] : []),
    ],
  };
}

const fundedNextRapidDaily: PropPlan = {
  id: "fundednext-50k-rapid-daily",
  firm: "FundedNext",
  name: "50K Rapid Daily",
  checked: FN_CHECKED,
  sources: [FN_RAPID_DAILY, FN_LIMITS, FN_CONSISTENCY, FN_CONTRACTS, FN_WITHDRAW, FN_SHARE, FN_BREACH, FN_SITE_RAPID, FN_OBJECTIVES, FN_COMMISSIONS, NINJATRADER_RATES],
  evaluation: rapidStage("evaluation", true),
  funded: rapidStage("funded", true),
  payout: rapidDailyPayout,
  commissions: FUNDEDNEXT_FEES,
  notes: [
    ...FN_NOTES,
    ...FN_DLL_NOTES,
    "A reward is the profit above the $52,100 buffer, $250 at least, so the first needs a $52,350 close.",
    "After the fifth reward the account is concluded; the run marks it finished there.",
  ],
};

// ── Direct (funded straight away) ──

const fundedNextDirect: PropPlan = {
  id: "fundednext-50k-direct",
  firm: "FundedNext",
  name: "50K Direct (funded straight away)",
  checked: FN_CHECKED,
  sources: [FN_DIRECT, FN_PERPETUAL, FN_LIMITS, FN_CONSISTENCY, FN_CONTRACTS, FN_WITHDRAW, FN_SHARE, FN_SITE_DIRECT, FN_OBJECTIVES, FN_COMMISSIONS, NINJATRADER_RATES],
  // "is a FundedNext Account from the very start" · "No Challenge Phase" — FN_DIRECT
  evaluation: null,
  funded: {
    start: 50_000,
    target: null,
    // "$50,000 | $2,000 | $50,100" (Account Size, Maximum Loss Limit, MLL Locks At) · "Trailing End-of-Day (EOD) system" — FN_DIRECT
    drawdown: { amount: 2_000, trail: "eod", lockAt: 100 },
    // "$50,000 | $1,000" (Account Size, Daily Loss Limit) · "Hitting it is a soft breach" — FN_DIRECT
    dailyLoss: fnDailyLoss,
    // The 20% rule is a payout condition (below), not one on the account
    consistency: null,
    minDays: 0,
    // "$50,000 | 3 e-mini / 30 micro e-mini" · "does not increase with profit" — FN_DIRECT
    lots: [{ below: null, lots: 3 }],
    scaleBy: "balance",
  },
  payout: {
    // "Get Rewards In | 5 Days" · "Reward Cadence | 5 days" — FN_SITE_DIRECT (the help page gives no days; the 20% rule
    // needs five in any case)
    minDays: 5,
    winningDays: 0,
    // Unused while winningDays is 0 (see rapidProPayout)
    winningDay: 150,
    // "Buffer (must clear) | $2,100" — FN_DIRECT · "Your EOD balance reaches the buffer level ($52,100)" — FN_WITHDRAW
    minProfit: 2_100,
    // "$800 profit in the cycle, you can withdraw a maximum of 1,200." — FN_WITHDRAW
    cycleProfit: [800],
    // "Withdrawable amount: profit above your buffer, within your size's min/max." — FN_DIRECT
    share: 1,
    // "Maximum Withdrawal | $1,200" ($50K) — FN_DIRECT
    caps: [1_200],
    // "The buffer stays in the account, and profit above it ... is withdrawable." — FN_DIRECT
    keep: 2_100,
    // "Minimum Withdrawal | $800" ($50K) — FN_DIRECT
    min: 800,
    // "Perpetual Consistency Rule | Best day ≤ 20% of cycle profit" — FN_DIRECT
    // "highest single-day profit ever recorded on the account may not exceed 20%" (of the cycle's profit) — FN_DIRECT
    consistency: [0.2],
    // "You receive a 90% Reward Share of the requested Performance Reward." — FN_DIRECT
    split: 0.9,
    // "Your first withdrawal resets/locks the MLL at $50,100." — FN_DIRECT
    floorAfter: "lock",
    // "After your 5th Performance Reward, the FundedNext Futures Direct Account is closed" — FN_DIRECT
    count: 5,
  },
  commissions: FUNDEDNEXT_FEES,
  notes: [
    ...FN_NOTES.slice(0, 2),
    ...FN_NOTES.slice(3, 5),
    ...FN_DLL_NOTES,
    "The 20% rule is perpetual: from the second reward FundedNext sets the best day ever on the account against the new cycle's profit. This app sets each cycle's own best day against it, which is easier to meet after a large day in an earlier cycle.",
    "FundedNext's site shows rewards in 5 days, which its help page does not; taken as 5 days traded.",
    "A reward is the profit above the $52,100 buffer, $800 to $1,200, so the first needs a $52,900 close.",
    "A breached Direct account is taken as a new one bought (Direct has no resets).",
    "Direct is breached after a trading week (7 days) without a trade; not modelled.",
    "After the fifth reward the account is concluded; the run marks it finished there.",
  ],
};

export const FUNDEDNEXT_PLANS: PropPlan[] = [fundedNextFlex, fundedNextRapidPro(false), fundedNextRapidPro(true), fundedNextRapidDaily, fundedNextDirect];
