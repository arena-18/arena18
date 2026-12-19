import type { PayoutRules, PropPlan, Stage } from "./rules";

// ── Take Profit Trader (takeprofittraderhelp.zendesk.com and takeprofittrader.com, read 10 Dec 2026) ──
//
// Since 23 Nov 2026 TPT sells three plans ("paths"), each in $25K, $50K and $150K: Intraday, Classic and EOD. The
// target, drawdown amount, contract limit, consistency rule and payout rules are the same on all three; they differ in
// how the $2,000 drawdown trails at each stage, and only EOD has a daily loss limit. A passed Test becomes a PRO account
// (simulated, 80/20, a $2,000 buffer before withdrawals); PRO+ (live, 90/10, no buffer, starts at $0) is by TPT's
// invitation after a review, with no published threshold, so it is NOT a stage a run can reach by rule: the PRO+ plans
// below are kept apart (TPT_PRO_PLUS_PLANS) for a run that wants to start in one.
//
// Accounts bought before 23 Nov 2026 are "legacy" (Classic's drawdown structure; a $50K legacy account has the same
// numbers as Classic). Not encoded apart.
//
// How this was read: the help centre's pages refuse automated page fetches (HTTP 403), so the articles were read
// through Zendesk's public Help Center API (/api/v2/help_center/en-us/articles.json), which serves the same article
// bodies; the URLs below are each article's own html_url. takeprofittrader.com's home page was read directly; its
// /terms and /blog pages were refused (Cloudflare) and are not a source of any number here.
//
// The comments above each number give the rule and its page. They restate the page's table cell or sentence rather than
// quote it at length (one short quotation only, on the drawdown lock).
const CHECKED = "2026-12-10";
const TPT_HC = "https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/";
const TPT_SITE = "https://takeprofittrader.com/";

const SRC = {
  compare: `${TPT_HC}40739474201501-Classic-vs-EOD-vs-Intraday-Which-Plan-Is-Right-for-You`,
  intraday: `${TPT_HC}40866422052125-Intraday-Plan-Overview-Specifications`,
  classic: `${TPT_HC}40866438124957-Classic-Plan-Overview-Specifications`,
  eod: `${TPT_HC}40866438043037-EOD-Plan-Overview-Specifications`,
  target: `${TPT_HC}15169070804125-Rule-1-Hit-Your-Profit-Target`,
  position: `${TPT_HC}15169066911133-Rule-2-Do-Not-Exceed-Maximum-Position-Size`,
  drawdown: `${TPT_HC}15170265979165-Rule-3-Stay-Within-Your-Drawdown-and-Daily-Loss-Limit`,
  consistency: `${TPT_HC}15170316538013-Rule-5-Be-Consistent`,
  dll: `${TPT_HC}40419036993437-Daily-Loss-Limit-DLL-Soft-Breach-vs-Hard-Breach`,
  proRules: `${TPT_HC}15171769361053-PRO-Account-Rules`,
  proWithdrawal: `${TPT_HC}15172219527581-PRO-Account-Profit-Split-Withdrawal-Rules`,
  trackDrawdown: `${TPT_HC}15171820366109-How-to-Keep-Track-Of-Your-Drawdown`,
  proReset: `${TPT_HC}15171895352733-Resetting-A-PRO-Account`,
  proPlusRules: `${TPT_HC}15172006753821-PRO-Account-Rules`,
  proPlusUpgrade: `${TPT_HC}15171978600349-PRO-Account-Upgrade-Process-Overview-and-Guidelines`,
  proPlusAdvantages: `${TPT_HC}15171929948829-Advantages-of-PRO`,
  proPlusReset: `${TPT_HC}30166235705629-Resetting-A-PRO-Account`,
  proPlusDevelopment: `${TPT_HC}36429526878237-PRO-Development-Accounts`,
  commissions: `${TPT_HC}15172548967069-Commissions-on-Test-and-PRO-accounts`,
  commissionsProPlus: `${TPT_HC}15172012844957-Commissions-for-PRO`,
  multiple: `${TPT_HC}15172695563933-Rules-for-Multiple-Accounts`,
  withdrawalFees: `${TPT_HC}15172354954525-Withdrawal-Fees`,
  promo: `${TPT_HC}29660646764445-NOFEE40-PROMO-FAQS`,
  products: `${TPT_HC}15172629238301-Approved-Instruments-Permitted-Products-List`,
  site: TPT_SITE,
} as const;

// ── Commissions (Test and PRO, every platform: Tradovate/NinjaTrader (CQG) and Rithmic alike) ──
//
// "Futures Contracts": $4.50 per round trip per contract; "Micros": $1.50 per round trip per contract; the same for
// every permitted product; the rates apply to both Test and PRO accounts.
//   https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/15172548967069-Commissions-on-Test-and-PRO-accounts
// The home page's path table repeats it: Commissions "$4.50/$1.50 RT" for Test and PRO, "Broker rates" for PRO+.
//   https://takeprofittrader.com/
// TPT says it sets these rates itself and names no exchange, clearing or NFA fee on top, so they are taken as all-in.
// All twelve symbols are on TPT's permitted list (so are SI, HG, NG and others at the same $4.50; RB and HO are not on it).
//   https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/15172629238301-Approved-Instruments-Permitted-Products-List
const TPT_FEES: Record<string, number> = {
  ES: 4.5,
  NQ: 4.5,
  RTY: 4.5,
  YM: 4.5,
  GC: 4.5,
  CL: 4.5,
  MES: 1.5,
  MNQ: 1.5,
  M2K: 1.5,
  MYM: 1.5,
  MGC: 1.5,
  MCL: 1.5,
};

type Path = "intraday" | "classic" | "eod";

// Monthly Test price, $50K column: Intraday $150, Classic $170, EOD $209 (40% off with code NOFEE40: $90, $102, $125.40).
// Test reset, $50K: $89, $99, $109. PRO activation: $130 once, on every plan ($0 with NOFEE40). PRO reset, $50K: $649,
// $649, $759, at most 3 per PRO account. None of these is part of PropPlan; they are here for a run's cost settings.
//   SRC.intraday, SRC.classic, SRC.eod, SRC.proReset
export const TPT_50K_PRICES: Record<Path, { monthly: number; testReset: number; proActivation: number; proReset: number; proResetsAllowed: number }> = {
  intraday: { monthly: 150, testReset: 89, proActivation: 130, proReset: 649, proResetsAllowed: 3 },
  classic: { monthly: 170, testReset: 99, proActivation: 130, proReset: 649, proResetsAllowed: 3 },
  eod: { monthly: 209, testReset: 109, proActivation: 130, proReset: 759, proResetsAllowed: 3 },
};

// Daily Loss Limit (EOD plan only), $50K row: $1,000, for the EOD Test, PRO and PRO+ alike. Tracked in real time,
// realized and unrealized, commissions included, measured from the balance at the session's start (profit made earlier
// in the same session gives more room).
//   SRC.dll, SRC.drawdown, SRC.eod
// At the limit positions are closed and the day is over. Then: balance at or above the STARTING balance ($50,000; $0 in
// PRO+) = soft breach, trade again next session; balance below it = hard breach, the account is breached (reset needed).
//   SRC.dll
// The engine's "fail-under-start" is this rule (rules.ts).
const TPT_EOD_DLL: NonNullable<Stage["dailyLoss"]> = { amount: 1_000, breach: "fail-under-start" };

/** The $50K Test (TPT's evaluation), by plan */
function tptTest(path: Path): Stage {
  return {
    // A $50,000 account: the minimum account balance starts at $48,000 ($50,000 less $2,000)
    //   SRC.drawdown
    start: 50_000,
    // Profit Target, $50K row: $3,000, the same on all 3 plans
    //   SRC.target
    target: 3_000,
    drawdown: {
      // Maximum Trailing Drawdown, $50K row: $2,000
      //   SRC.drawdown
      amount: 2_000,
      // Test Drawdown row: Intraday plan Intraday; Classic End of Day; EOD End of Day. Intraday follows new highs in
      // real time, unrealized profit on open positions included; end of day moves only on the closing balance.
      //   SRC.compare, SRC.drawdown
      trail: path === "intraday" ? "intraday" : "eod",
      // Both kinds: the minimum balance rises until it reaches the $50,000 starting balance, then stays fixed.
      // "the drawdown stops trailing when it reaches the starting balance of the account" (SRC.trackDrawdown)
      //   SRC.drawdown
      lockAt: 0,
    },
    // Intraday and Classic Tests have no daily loss limit; the EOD Test has $1,000, soft or hard (see TPT_EOD_DLL)
    //   SRC.dll
    dailyLoss: path === "eod" ? TPT_EOD_DLL : null,
    // The best day's net P/L over the total net P/L must be BELOW 50% (the profit goal becomes more than twice the
    // best day); over it the Test is not failed, the goal only rises. The engine passes at exactly 50% too (`<=`).
    //   SRC.consistency
    consistency: 0.5,
    // At least 3 trading days (a day with at least one trade); no time limit
    //   SRC.consistency
    minDays: 3,
    // Max Position Size, $50K row: 6 contracts / 60 micros (micros 10 to a contract), static, the same on all 3 plans
    //   SRC.position
    lots: [{ below: null, lots: 6 }],
    scaleBy: "balance",
  };
}

/** The $50K PRO account (simulated, funded), by plan */
function tptPro(path: Path): Stage {
  return {
    // A $50,000 PRO account with a $2,000 drawdown: the minimum account balance starts at $48,000
    //   SRC.proRules
    start: 50_000,
    target: null,
    drawdown: {
      // The PRO maximum drawdown is the same as the passed Test's ($2,000)
      //   SRC.proRules
      amount: 2_000,
      // PRO Drawdown Type: Intraday plan Intraday; Classic Intraday; EOD End of Day (so Classic changes from end of
      // day in the Test to intraday in PRO)
      //   SRC.proRules, SRC.compare
      trail: path === "eod" ? "eod" : "intraday",
      // Trails up as the account grows and stops once it reaches the starting balance ($50,000), on every plan
      //   SRC.proRules, SRC.trackDrawdown
      lockAt: 0,
    },
    // EOD plan PRO accounts: $1,000, soft or hard as in the Test; Intraday and Classic PRO accounts: none
    //   SRC.proRules, SRC.dll
    dailyLoss: path === "eod" ? TPT_EOD_DLL : null,
    // Funded Consistency Rule: None (all plans)
    //   SRC.compare
    consistency: null,
    minDays: 0,
    // Max Contracts (Minis / Micros), $50K column: 6 / 60; no scaling plan on any account
    //   SRC.intraday, SRC.classic, SRC.eod, SRC.compare
    lots: [{ below: null, lots: 6 }],
    scaleBy: "balance",
  };
}

// PRO payouts, the same on all three plans:
const TPT_PRO_PAYOUT: PayoutRules = {
  // Payout Frequency: daily from day 1; no payout windows, no minimum winning days
  //   SRC.intraday, SRC.compare
  minDays: 0,
  winningDays: 0,
  // No winning day is defined (none is needed); 0 only fills the field
  winningDay: 0,
  // A $50,000 account must reach a $52,000 balance (the "buffer zone", equal to the max drawdown) to start withdrawing
  //   SRC.proWithdrawal
  minProfit: 2_000,
  // No minimum profit required between payouts
  //   SRC.classic
  cycleProfit: null,
  // The profits above the buffer can be withdrawn, with no withdrawal limit
  //   SRC.proWithdrawal, SRC.classic
  share: 1,
  // Payout Caps: None
  //   SRC.classic
  caps: null,
  // Buffer, $50K: $2,000; only profit above it is withdrawable while the account is open
  //   SRC.classic, SRC.proWithdrawal
  keep: 2_000,
  // TPT publishes no least amount, but charges $50 on a withdrawal of $250 or less from the wallet to the bank, so
  // this app takes no payout that small (its own choice, said in the notes)
  //   SRC.withdrawalFees
  min: 250.01,
  // Funded Consistency Rule: None
  //   SRC.classic
  consistency: null,
  // PRO profit split 80/20, the trader keeping 80%
  //   SRC.proWithdrawal
  split: 0.8,
  // TPT does not say a payout moves the floor. By the time a payout is possible the balance has been at $52,000, so the
  // floor already sits locked at $50,000; "lock" and "same" are the same here.
  floorAfter: "lock",
  // No number of payouts ends a PRO account; the move to PRO+ is TPT's decision (see the notes)
  count: null,
};

const TPT_NOTES = [
  "Take Profit Trader's help centre was read on 10 Dec 2026 through its public article API, as its pages refuse automated reading; its plans changed on 23 Nov 2026 (Intraday, Classic, EOD).",
  "Commissions ($4.50 a contract, $1.50 a micro, per round trip) are TPT's own flat rates for Test and PRO on every platform; they are taken as all-in, as TPT names no exchange fee on top.",
  "To pass, the best day must be below 50% of the net profit; this app passes at exactly 50% too.",
  "TPT does not say whether the target counts during the day or at its end (its dashboard updates after the close); here at the end of the day.",
  "A PRO account withdraws only its profit above the $2,000 buffer ($52,000). TPT publishes no least amount for a withdrawal; as it charges $50 on wallet withdrawals of $250 or less, this app takes payouts over $250 only.",
  "When a PRO account is closed TPT lets the trader withdraw 50% of the buffer; not modelled, so a closed account's buffer counts as lost here.",
  "PRO accounts have a daily profit limit ($10,000 on Intraday and Classic, $5,000 on EOD): at it positions are closed and trading pauses until the next session. Not modelled; a simulated day above it would be cut there by the firm.",
  "A breached PRO account can be reset up to 3 times for a fee ($649 on Intraday and Classic, $759 on EOD at $50K); here a breached PRO account is taken as a new Test.",
  "The move from PRO to PRO+ (live, 90/10, no buffer, starting at $0) is by TPT's invitation after a review with no published threshold, so a run stays in PRO; PRO+ is a separate plan here. TPT can instead place a trader in PRO+ Development (2 contracts, $1,000 daily loss limit, $1,250 drawdown at $50K).",
  "Not modelled: PRO's and PRO+'s news rule (flat one minute either side of FOMC statements, NFP and CPI), the 4:55 PM ET auto-close, one traded day a calendar month to keep a funded account, the no-counter-positions and no-bots rules, the limit up/down rule, and TPT's review of trading it finds unsustainable.",
];

const TPT_EOD_NOTES = [
  "The EOD plan's $1,000 daily loss limit ends the day; it also breaches the account when the balance after it is below the starting balance (a hard breach), and otherwise only stops the day (a soft breach).",
];

const TPT_INTRADAY_NOTES = [
  "An intraday trailing floor is checked against the morning's floor and raised by the day's highest equity after (which came first in the day is not kept).",
];

function tpt(path: Path): PropPlan {
  return {
    id: `tpt-50k-${path}`,
    firm: "Take Profit Trader",
    name:
      path === "intraday"
        ? "50K Intraday (Test → PRO, intraday drawdown throughout)"
        : path === "classic"
          ? "50K Classic (end-of-day Test → intraday PRO)"
          : "50K EOD (end-of-day drawdown throughout, with the daily loss limit)",
    checked: CHECKED,
    sources: [
      SRC.compare,
      SRC[path],
      SRC.target,
      SRC.position,
      SRC.drawdown,
      SRC.consistency,
      ...(path === "eod" ? [SRC.dll] : []),
      SRC.proRules,
      SRC.trackDrawdown,
      SRC.proWithdrawal,
      SRC.withdrawalFees,
      SRC.proReset,
      SRC.commissions,
      SRC.products,
      SRC.multiple,
      SRC.proPlusUpgrade,
      SRC.site,
    ],
    evaluation: tptTest(path),
    funded: tptPro(path),
    payout: TPT_PRO_PAYOUT,
    commissions: TPT_FEES,
    notes: [
      ...TPT_NOTES,
      ...(path === "eod" ? TPT_EOD_NOTES : []),
      // Intraday trails in the Test and PRO; Classic's PRO trails intraday
      ...(path === "eod" ? [] : TPT_INTRADAY_NOTES),
      ...(path === "classic" ? ["On Classic the drawdown changes from end of day (Test) to intraday (PRO)."] : []),
    ],
  };
}

/** The three $50K plans sold since 23 Nov 2026: Test, then PRO */
export const TPT_PLANS: PropPlan[] = [tpt("intraday"), tpt("classic"), tpt("eod")];

// ── Accounts held at once ──
//
// https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/15172695563933-Rules-for-Multiple-Accounts — up to five active funded accounts per person, PRO and
// PRO+ together (the allowance of five moves with the trader to PRO+); Test accounts are unlimited and sit outside the
// five. https://takeprofittrader.com/ repeats it (Maximum # of accounts: Test Unlimited, PRO 5, PRO+ 5).
// Also there, not expressible in FIRM_LIMITS: at most 10 passed Tests may be activated into PRO in any 30 calendar days.
export const TPT_LIMITS: { funded: number; total: number | null } = { funded: 5, total: null };
