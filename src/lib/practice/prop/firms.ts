import type { PayoutRules, PropPlan, Stage } from "./rules";
import { FUNDEDNEXT_LIMITS, FUNDEDNEXT_PLANS } from "./fundednext";
import { TPT_LIMITS, TPT_PLANS } from "./tpt";
import { TRADEDAY_LIMITS, TRADEDAY_PLANS } from "./tradeday";

// The prop plans a run can practise: the $50K accounts the trader holds
// (said 1 Oct 2026), read from each firm's own help pages on the date given.
// Rules change often; the app shows the date checked, and each plan's notes
// say where this app read between the lines. Not modelled anywhere: news and
// CPI restrictions, Tradeify's 10-second rule, inactivity closures, holiday
// early closes and the firms' review of oversized positions.

const CHECKED = "2026-10-01";

// ── Topstep (help.topstep.com, read 1 Oct 2026) ──

const TOPSTEP_HC = "https://help.topstep.com/en/articles/";
const TOPSTEP_FEES: Record<string, number> = { ES: 3.78, NQ: 3.78, RTY: 3.78, YM: 3.78, MES: 1.22, MNQ: 1.22, M2K: 1.22, MYM: 1.22, GC: 4.32, MGC: 1.92, CL: 4.02, MCL: 1.72 };

function topstepCombine(dll: boolean): Stage {
  return {
    start: 50_000,
    target: 3_000,
    // Trails the end-of-day balance and locks at the starting balance
    drawdown: { amount: 2_000, trail: "eod", lockAt: 0 },
    // Optional, bought at checkout: flattens and locks the account for the day, never fails it
    dailyLoss: dll ? { amount: 1_000, breach: "stop" } : null,
    // 55%: the target becomes the larger of $3,000 and the best day / 0.55
    consistency: 0.55,
    minDays: 1,
    lots: [{ below: null, lots: 5 }],
    scaleBy: "balance",
  };
}

function topstepXfa(dll: boolean): Stage {
  return {
    start: 0,
    target: null,
    drawdown: { amount: 2_000, trail: "eod", lockAt: 0 },
    dailyLoss: dll ? { amount: 1_000, breach: "stop" } : null,
    consistency: null,
    minDays: 0,
    // Scaling Plan: below $1,500 2 lots, to $2,000 3, above 5
    lots: [
      { below: 1_500, lots: 2 },
      { below: 2_000, lots: 3 },
      { below: null, lots: 5 },
    ],
    scaleBy: "balance",
  };
}

function topstepPayout(path: "standard" | "consistency", dll: boolean): PayoutRules {
  const base = { minProfit: 0, share: 0.5, keep: 0, min: 125, split: 0.9, floorAfter: "lock" as const, count: null };
  return path === "standard"
    ? // 5 winning days of $150 net; from the second payout, profit since the last above $0
      { ...base, minDays: 0, winningDays: 5, winningDay: 150, cycleProfit: [0, 0.01], caps: [dll ? 4_000 : 2_000], consistency: null }
    : // 3 days traded, the best day at most 40% of the profit since the last payout
      { ...base, minDays: 3, winningDays: 0, winningDay: 150, cycleProfit: null, caps: [dll ? 6_000 : 3_000], consistency: [0.4] };
}

function topstep(path: "standard" | "consistency", dll: boolean): PropPlan {
  return {
    id: `topstep-50k-${path}${dll ? "-dll" : ""}`,
    firm: "Topstep",
    name: `50K Combine → Express Funded, ${path === "standard" ? "Standard" : "Consistency"} payouts${dll ? ", with the daily loss limit" : ""}`,
    checked: CHECKED,
    sources: [
      `${TOPSTEP_HC}8284197-trading-combine-parameters`,
      `${TOPSTEP_HC}8284204-what-is-the-maximum-loss-limit`,
      `${TOPSTEP_HC}8284208-consistency-at-topstep`,
      `${TOPSTEP_HC}10490293-daily-loss-limit-in-the-trading-combine-and-express-funded-account`,
      `${TOPSTEP_HC}8284215-express-funded-account-parameters`,
      `${TOPSTEP_HC}8284223-what-is-the-scaling-plan`,
      `${TOPSTEP_HC}8284233-topstep-payout-policy`,
      `${TOPSTEP_HC}8284213-topstepx-commissions-and-fees`,
    ],
    evaluation: topstepCombine(dll),
    funded: topstepXfa(dll),
    payout: topstepPayout(path, dll),
    commissions: TOPSTEP_FEES,
    notes: [
      "The Express Funded account starts at $0; its balance is shown from there.",
      "A breached Express Funded account is taken as a new Combine (Back2Funded is not modelled).",
      "Topstep does not say whether the target counts during the day or at its end; here at the end of the day.",
      "Scaling steps at exactly $1,500 and $2,000 are taken to move up.",
      ...(dll ? ["The doubled payout caps with the daily loss limit apply to Combines bought from 2 Jun 2026."] : []),
    ],
  };
}

// ── Tradeify (help.tradeify.co, read 1 Oct 2026) ──

const TRADEIFY_HC = "https://help.tradeify.co/en/articles/";
// Tradeify's pricing page lists ES, NQ, MES and MNQ; YM, RTY, MYM and M2K are taken at the same rates
const TRADEIFY_FEES: Record<string, number> = { ES: 5.76, NQ: 5.76, YM: 5.76, RTY: 5.76, MES: 1.82, MNQ: 1.82, MYM: 1.82, M2K: 1.82 };
const TRADEIFY_NOTES = [
  "Commissions for YM, RTY, MYM and M2K are taken at Tradeify's ES and MES rates (its pricing page lists only ES, NQ, MES, MNQ).",
  "The daily loss limit is soft: the day stops there and the account goes on.",
  "Tradeify's 10-second rule and weekly activity rule are not modelled.",
];
/** Funded accounts: $2,000 end-of-day trailing, locking at the start + $100 (at a $52,100 balance, or on a payout) */
const tradeifyFundedDrawdown = { amount: 2_000, trail: "eod" as const, lockAt: 100 };
const selectScaling = [
  { below: 1_500, lots: 2 },
  { below: 2_000, lots: 3 },
  { below: null, lots: 4 },
];
const selectEvaluation: Stage = {
  start: 50_000,
  target: 3_000,
  drawdown: { amount: 2_000, trail: "eod", lockAt: null },
  dailyLoss: null,
  consistency: 0.4,
  minDays: 1,
  lots: [{ below: null, lots: 4 }],
  scaleBy: "balance",
};

const TRADEIFY_PLANS: PropPlan[] = [
  {
    id: "tradeify-50k-growth",
    firm: "Tradeify",
    name: "50K Growth",
    checked: CHECKED,
    sources: [`${TRADEIFY_HC}10495915-growth-evaluation-accounts`, `${TRADEIFY_HC}11083796-growth-funded-account-payout-policy`, `${TRADEIFY_HC}10495897-rules-trailing-max-drawdowns`, `${TRADEIFY_HC}10468321-rules-daily-loss-limit`],
    evaluation: {
      start: 50_000,
      target: 3_000,
      drawdown: { amount: 2_000, trail: "eod", lockAt: null },
      dailyLoss: { amount: 1_250, breach: "stop" },
      consistency: null,
      minDays: 1,
      lots: [{ below: null, lots: 4 }],
      scaleBy: "balance",
    },
    funded: {
      start: 50_000,
      target: null,
      drawdown: tradeifyFundedDrawdown,
      // $1,250, $2,000 from the session after the balance reaches $53,000
      dailyLoss: { amount: 1_250, breach: "stop", raised: { profit: 3_000, amount: 2_000 } },
      consistency: null,
      minDays: 0,
      lots: [{ below: null, lots: 4 }],
      scaleBy: "balance",
    },
    // Balance at least $53,000, 5 days over $150 in the cycle, 35% consistency; $500 to the cap for that payout
    payout: { minDays: 0, winningDays: 5, winningDay: 150.01, minProfit: 3_000, cycleProfit: null, share: 1, caps: [1_500, 2_000, 2_500, 3_000], keep: 100, min: 500, consistency: [0.35], split: 0.9, floorAfter: "lock", count: null },
    commissions: TRADEIFY_FEES,
    notes: [...TRADEIFY_NOTES, "A payout leaves at least $100 above the start, where the floor locks (Tradeify does not say how a $3,000 payout from $53,000 is handled)."],
  },
  {
    id: "tradeify-50k-select-flex",
    firm: "Tradeify",
    name: "50K Select, Flex payouts",
    checked: CHECKED,
    sources: [`${TRADEIFY_HC}12853921-select-evaluation-accounts`, `${TRADEIFY_HC}12853966-select-flex-and-select-daily-payout-policies`, `${TRADEIFY_HC}10495897-rules-trailing-max-drawdowns`],
    evaluation: selectEvaluation,
    funded: { start: 50_000, target: null, drawdown: tradeifyFundedDrawdown, dailyLoss: null, consistency: null, minDays: 0, lots: selectScaling, scaleBy: "best" },
    // 5 winning days of $150; up to 50% of the profit, $2,500 at most; from the second, the cycle's profit above $0
    payout: { minDays: 0, winningDays: 5, winningDay: 150, minProfit: 0, cycleProfit: [0, 0.01], share: 0.5, caps: [2_500], keep: 0, min: 250, consistency: null, split: 0.9, floorAfter: "lock", count: null },
    commissions: TRADEIFY_FEES,
    notes: TRADEIFY_NOTES,
  },
  {
    id: "tradeify-50k-select-daily",
    firm: "Tradeify",
    name: "50K Select, Daily payouts",
    checked: CHECKED,
    sources: [`${TRADEIFY_HC}12853921-select-evaluation-accounts`, `${TRADEIFY_HC}12853966-select-flex-and-select-daily-payout-policies`],
    evaluation: selectEvaluation,
    funded: { start: 50_000, target: null, drawdown: tradeifyFundedDrawdown, dailyLoss: { amount: 1_000, breach: "stop" }, consistency: null, minDays: 0, lots: selectScaling, scaleBy: "best" },
    // Any session with the balance above the $52,100 buffer: the profit above it, $1,250 at most
    payout: { minDays: 1, winningDays: 0, winningDay: 150, minProfit: 2_100.01, cycleProfit: [0, 0.01], share: 1, caps: [1_250], keep: 2_100, min: 250, consistency: null, split: 0.9, floorAfter: "lock", count: null },
    commissions: TRADEIFY_FEES,
    notes: [...TRADEIFY_NOTES, "From the second payout Tradeify allows at most twice the profit since the last; this app takes the profit above the buffer, up to $1,250."],
  },
  {
    id: "tradeify-50k-lightning",
    firm: "Tradeify",
    name: "50K Lightning (funded straight away)",
    checked: CHECKED,
    sources: [`${TRADEIFY_HC}10495938-lightning-funded-accounts`, `${TRADEIFY_HC}10495932-lightning-funded-account-payout-policy`],
    evaluation: null,
    funded: {
      start: 50_000,
      target: null,
      drawdown: tradeifyFundedDrawdown,
      dailyLoss: { amount: 1_250, breach: "stop", raised: { profit: 3_000, amount: 2_000 } },
      consistency: null,
      minDays: 0,
      lots: [{ below: null, lots: 4 }],
      scaleBy: "balance",
    },
    // $3,000 profit for the first, $2,000 new for each after; 20%, 25%, then 30% consistency; $1,000 to $2,000 ($2,500 from the fourth)
    payout: { minDays: 0, winningDays: 0, winningDay: 150, minProfit: 0, cycleProfit: [3_000, 2_000], share: 1, caps: [2_000, 2_000, 2_000, 2_500], keep: 100, min: 1_000, consistency: [0.2, 0.25, 0.3], split: 0.9, floorAfter: "lock", count: null },
    commissions: TRADEIFY_FEES,
    notes: [...TRADEIFY_NOTES, "A failed Lightning account is taken as a new one bought (Lightning has no resets)."],
  },
];


// ── Lucid (support.lucidtrading.com, read 1 Oct 2026; its plan prices and DLL amount from lucidtrading.com as captured 5 Sep 2026) ──

const LUCID_HC = "https://support.lucidtrading.com/en/articles/";
const LUCID_FEES: Record<string, number> = { ES: 3.5, NQ: 3.5, YM: 3.5, RTY: 3.5, MES: 1, MNQ: 1, MYM: 1, M2K: 1 };
const LUCID_NOTES = [
  "Lucid does not say whether its max loss and daily limit count open trades; here they do, as at the other firms.",
  "The daily loss limit is soft: the day stops there and the account goes on.",
  "After the fifth payout Lucid reviews the account for live; the run marks it finished there.",
  "Inactivity, news (on LucidDaily) and the 5-second rule are not modelled.",
];
/** $2,000 below the highest close, locking at the start + $100 once a close passes $52,100 */
const lucidTrail = { amount: 2_000, trail: "eod" as const, lockAt: 100 };
const lucidEval = (consistency: number | null, dll: boolean, trail: "eod" | "intraday" = "eod"): Stage => ({
  start: 50_000,
  target: 3_000,
  drawdown: { amount: 2_000, trail, lockAt: 100 },
  dailyLoss: dll ? { amount: 1_200, breach: "stop" } : null,
  consistency,
  minDays: 1,
  lots: [{ below: null, lots: 4 }],
  scaleBy: "balance",
});
/** $1,200, then 60% of the best end-of-day profit once a close passes $52,100 (LucidScale) */
const lucidScale = { amount: 1_200, breach: "stop" as const, raised: { profit: 2_100, share: 0.6 } };

function lucidFlex(dll: boolean): PropPlan {
  return {
    id: `lucid-50k-flex${dll ? "-dll" : ""}`,
    firm: "Lucid",
    name: `50K LucidFlex${dll ? ", with the daily loss limit" : ""}`,
    checked: CHECKED,
    sources: [`${LUCID_HC}12945790-lucidflex-evaluation-account`, `${LUCID_HC}12945795-lucidflex-funded-account`, `${LUCID_HC}12945796-lucidflex-payouts`, `${LUCID_HC}12945805-lucidflex-consistency-percentage`, `${LUCID_HC}12945808-lucidflex-scaling-plan`, `${LUCID_HC}12945815-lucidflex-drawdown`],
    // 40% consistency to pass, 50% only with the add-on bought at checkout (Lucid's consistency page and its
    // dashboard, read 15 Dec 2026; this said 50% until then, which was the add-on's). An account with the add-on sets its
    // own share on the Accounts page. Lucid adds an unstated cushion to the add-on's 50% (about 52% in its example)
    evaluation: lucidEval(0.4, dll),
    funded: {
      start: 50_000,
      target: null,
      drawdown: lucidTrail,
      dailyLoss: dll ? { amount: 1_200, breach: "stop" } : null,
      consistency: null,
      minDays: 0,
      // By profit at each session's end: under $1,000 2 lots, under $2,000 3, then 4
      lots: [
        { below: 1_000, lots: 2 },
        { below: 2_000, lots: 3 },
        { below: null, lots: 4 },
      ],
      scaleBy: "balance",
    },
    // 5 days of $150 and a positive cycle; 50% of the profit up to $2,000; 5 payouts
    payout: { minDays: 0, winningDays: 5, winningDay: 150, minProfit: 0, cycleProfit: [1], share: 0.5, caps: [2_000], keep: 0, min: 500, consistency: null, split: 0.9, floorAfter: "lock", count: 5 },
    commissions: LUCID_FEES,
    notes: [
      ...LUCID_NOTES,
      "A payout is 50% of the profit above the start (Lucid's pages say both balance and profit, and do not say whether it is the cycle's).",
      ...(dll ? ["Lucid does not say whether the $1,200 limit changes above $52,100; here it does not."] : []),
      "The evaluation's consistency is 40%, as Lucid's page gives it; with its 50% add-on, set the account's own share on the Accounts page.",
    ],
  };
}

function lucidPro(dll: boolean): PropPlan {
  return {
    id: `lucid-50k-pro${dll ? "-dll" : ""}`,
    firm: "Lucid",
    name: `50K LucidPro${dll ? ", with the daily loss limit" : ""}`,
    checked: CHECKED,
    sources: [`${LUCID_HC}12890029-lucidpro-evaluation-account`, `${LUCID_HC}12890069-lucidpro-funded-account`, `${LUCID_HC}12890092-lucidpro-payouts`, `${LUCID_HC}12890109-lucidpro-consistency-percentage`, `${LUCID_HC}12890122-lucidpro-daily-loss-limit`, `${LUCID_HC}12890136-lucidpro-drawdown`],
    evaluation: lucidEval(null, dll),
    funded: { start: 50_000, target: null, drawdown: lucidTrail, dailyLoss: dll ? lucidScale : null, consistency: null, minDays: 0, lots: [{ below: null, lots: 4 }], scaleBy: "balance" },
    // $500 in the cycle, best day at most 40% of it, above the $52,100 buffer; $2,000, then $2,500; 5 payouts
    payout: { minDays: 0, winningDays: 0, winningDay: 150, minProfit: 0, cycleProfit: [500], share: 1, caps: [2_000, 2_500], keep: 2_100, min: 500, consistency: [0.4], split: 0.9, floorAfter: "lock", count: 5 },
    commissions: LUCID_FEES,
    notes: [...LUCID_NOTES, "Lucid's site shows \"Days to Payout: 3\", which its help pages do not explain; not modelled.", "LucidScale's 60% is read as 60% of the best end-of-day profit."],
  };
}

const LUCID_PLANS: PropPlan[] = [
  lucidFlex(false),
  lucidFlex(true),
  lucidPro(false),
  lucidPro(true),
  ...(["eod", "intraday"] as const).map(
    (trail): PropPlan => ({
      id: `lucid-50k-daily-${trail}`,
      firm: "Lucid",
      name: `50K LucidDaily, ${trail === "eod" ? "end-of-day" : "intraday"} evaluation`,
      checked: CHECKED,
      sources: [`${LUCID_HC}15996664-luciddaily-evaluation`, `${LUCID_HC}15997244-luciddaily-funded-account`, `${LUCID_HC}15997266-luciddaily-payouts`, `${LUCID_HC}15998425-luciddaily-drawdown`, `${LUCID_HC}16085900-luciddaily-daily-loss-limit`],
      evaluation: lucidEval(0.5, true, trail),
      // Funded: always intraday trailing, $1,200 daily limit
      funded: { start: 50_000, target: null, drawdown: { amount: 2_000, trail: "intraday", lockAt: 100 }, dailyLoss: { amount: 1_200, breach: "stop" }, consistency: null, minDays: 0, lots: [{ below: null, lots: 4 }], scaleBy: "balance" },
      // Any day with profit above the $52,100 buffer and a positive cycle: all of it above the buffer, $500 at least
      payout: { minDays: 1, winningDays: 0, winningDay: 150, minProfit: 2_100.01, cycleProfit: [0.01], share: 1, caps: null, keep: 2_100, min: 500, consistency: null, split: 0.9, floorAfter: "lock", count: null },
      commissions: LUCID_FEES,
      notes: [
        ...LUCID_NOTES.slice(0, 2),
        "The daily loss limit is taken as on (Lucid sells LucidDaily with it on or off).",
        "An intraday trailing floor is checked against the morning's floor and raised by the day's highest equity after (which came first in the day is not kept).",
        "LucidDaily's $8,000 best-day move to live and its news rule are not modelled.",
      ],
    }),
  ),
  {
    id: "lucid-50k-direct",
    firm: "Lucid",
    name: "50K LucidDirect (funded straight away)",
    checked: CHECKED,
    sources: [`${LUCID_HC}12890148-luciddirect-funded-account`, `${LUCID_HC}12890164-luciddirect-payout-objectives`, `${LUCID_HC}12890178-luciddirect-consistency-percentage`, `${LUCID_HC}12890185-luciddirect-daily-loss-limit`, `${LUCID_HC}12890192-luciddirect-drawdown`],
    evaluation: null,
    funded: { start: 50_000, target: null, drawdown: lucidTrail, dailyLoss: lucidScale, consistency: null, minDays: 0, lots: [{ below: null, lots: 4 }], scaleBy: "balance" },
    // $3,000 in the first cycle, $2,500 after; best day at most 20%; $2,000 for 1-3, $2,500 for 4-5
    payout: { minDays: 5, winningDays: 0, winningDay: 150, minProfit: 0, cycleProfit: [3_000, 2_500], share: 1, caps: [2_000, 2_000, 2_000, 2_500], keep: 100, min: 500, consistency: [0.2], split: 0.9, floorAfter: "lock", count: 5 },
    commissions: LUCID_FEES,
    notes: [...LUCID_NOTES, "Lucid's site shows 5 days to a payout, which its help pages do not; taken as 5 days traded.", "A payout leaves at least $100 above the start, where the floor locks."],
  },
];

export const PROP_PLANS: PropPlan[] = [topstep("standard", false), topstep("consistency", false), topstep("standard", true), topstep("consistency", true), ...LUCID_PLANS, ...TRADEIFY_PLANS, ...TPT_PLANS, ...TRADEDAY_PLANS, ...FUNDEDNEXT_PLANS];

// The trader's own plans (customPlan.ts) are kept with the app's saved data, so whatever holds them (planStore.ts) says
// where to read them, and every lookup by id finds them beside the built-in ones.
let ownPlans: () => readonly PropPlan[] = () => [];

/** Where the trader's own plans are read from */
export function setOwnPlans(read: () => readonly PropPlan[]): void {
  ownPlans = read;
}

/** The trader's own plans, those put away included, as a run or an account set up on one still needs its rules */
export const customPlans = (): readonly PropPlan[] => ownPlans();

export function propPlan(id: string): PropPlan | null {
  return PROP_PLANS.find((p) => p.id === id) ?? ownPlans().find((p) => p.id === id) ?? null;
}

/** LucidFlex's evaluation consistency with the add-on bought at checkout (Lucid's consistency page, read 15 Dec 2026) */
export const LUCID_ADD_ON_SHARE = 0.5;

/** Whether `plan` is a LucidFlex plan, whose evaluation takes Lucid's 50% consistency add-on */
export const takesLucidAddOn = (plan: Pick<PropPlan, "id">): boolean => plan.id.startsWith("lucid-50k-flex");

/**
 * The plan as an account with Lucid's consistency add-on trades it (17 Dec 2026, the trader: an L2 LucidFlex evaluation
 * past its target in a backtest was held by the 40% rule): its evaluation's best day may be 50% of the profit. Any plan
 * but LucidFlex, or `on` false, is returned as it is.
 */
export function withLucidAddOn(plan: PropPlan, on: boolean): PropPlan {
  if (!on || !takesLucidAddOn(plan) || !plan.evaluation) return plan;
  return { ...plan, evaluation: { ...plan.evaluation, consistency: LUCID_ADD_ON_SHARE } };
}

/** The firms whose plans this app has read: the three the trader holds accounts at, then those added on 10 Dec 2026 */
export const FIRMS = ["Topstep", "Lucid", "Tradeify", "Take Profit Trader", "Tradeday", "FundedNext"] as const;

/** The plans to pick from, by firm: the built-in firms, then the trader's own plans under "Your plans" */
export function planGroups(own: readonly PropPlan[] = ownPlans()): { label: string; plans: PropPlan[] }[] {
  const groups = FIRMS.map((firm) => ({ label: firm as string, plans: PROP_PLANS.filter((p) => p.firm === firm) }));
  return own.length ? [...groups, { label: "Your plans", plans: [...own] }] : groups;
}

/** A plan's name in a list of several firms' */
export const planLabel = (plan: PropPlan): string => (plan.custom ? `${plan.firm} · ${plan.name}` : plan.name);

/**
 * The most accounts a firm lets one trader hold at once, for a run that grows
 * (read 1 Oct 2026): Topstep 5 active Express Funded accounts; Lucid 5 funded
 * per household and 10 evaluation and funded in all; Tradeify 5 funded per
 * household. Evaluations are otherwise not capped here.
 */
export const FIRM_LIMITS: Record<string, { funded: number; total: number | null }> = {
  Topstep: { funded: 5, total: null },
  Lucid: { funded: 5, total: 10 },
  Tradeify: { funded: 5, total: null },
  "Take Profit Trader": TPT_LIMITS,
  Tradeday: TRADEDAY_LIMITS,
  FundedNext: FUNDEDNEXT_LIMITS,
};

/** A firm's limits; a firm this app has not read (the trader's own plan) is taken at 5 funded, the commonest cap, and says so on the plan */
export const firmLimits = (firm: string): { funded: number; total: number | null } => FIRM_LIMITS[firm] ?? { funded: 5, total: null };
