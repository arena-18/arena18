import type { PracticeSession } from "./sessions";

// Trading a practice session like it's live (1 Oct 2026: practice felt
// rushed next to live trading). A plan before the bell (bias, levels, what
// the trader waits to see, trades at most), made at 09:25 while the replay waits;
// then the bell to the session's end (12:00 in New York's morning; it was
// a 09:30-10:35 window until 2 Oct 2026, when trades taken later
// found the pauses gone), played a minute every few seconds with no
// skipping ahead and a pause as each 5m candle closes. Each
// trade can be tagged (a level swept? the CISD confirmed?), but nothing waits
// on it (2 Oct 2026: entries are just taken). The pace and the pause are
// this app's choices, not a rule of the trader's.

export interface LiveSettings {
  /** Seconds each minute takes in the window */
  pace: number;
  /**
   * Pauses as each candle of this many minutes closes, or each candle of the chart worked on ("candle", 17 Oct 2026, the
   * trader backtesting on 1m and 3m: a 5m pause carried on past their candles' closes); null never
   */
  pauseEvery: LivePause;
  /** Honest mode: no going back more than one candle once it has played (25 Oct 2026) */
  noRewind?: boolean;
}

export type LivePause = number | "candle" | null;

/** 1 s since 25 Oct 2026, for 1m charts played candle by candle */
export const LIVE_PACES = [1, 3, 5, 10, 60];
export const LIVE_PAUSES: LivePause[] = ["candle", 5, 15, null];
export const DEFAULT_LIVE: LiveSettings = { pace: 5, pauseEvery: "candle" };
export const pauseName = (pause: LivePause): string => (pause === null ? "Never" : pause === "candle" ? "Each candle" : `${pause}m`);
/** The plan is made this long before the bell */
export const PLAN_BEFORE = 5 * 60;
export type BiasCall = "bull" | "bear" | "neutral";

/** The morning's plan, made before the bell */
export interface SessionPlan {
  /** Optional since 9 Oct 2026 (no requirement to pick a bias to backtest); absent reads as no bias */
  bias?: BiasCall;
  /** Levels being watched */
  levels: string;
  /** What the trader waits to see, all of it together (`WAIT_CHOICES`); none for plans before it */
  waits?: string[];
  /** Anything else waited for, in their words (once the one setup waited for) */
  setup: string;
  maxTrades: number;
  /** GXV's bias on the chart the plan was made on, then */
  gxvBias?: -1 | 0 | 1;
}

export const MAX_TRADE_CHOICES = [1, 2, 3];

/**
 * What the trader waits to see before taking a trade, picked together: they
 * wait for things as a whole rather than one setup (said 1 Oct 2026). From
 * how they trade: a CISD after the 6-9 range's levels are swept, a strong
 * reaction and a quick CISD, GXV's bias, SMT, the 9:40 window.
 */
export const WAIT_CHOICES = [
  "6-9 high or low swept",
  "6-9 ±0.5 swept",
  "Another level swept",
  "Strong reaction",
  "Quick CISD",
  "SMT",
  "With GXV's bias",
  "9:40 window",
];

/** What a plan waits for, in a line: the things picked, then anything else */
export function waitingFor(plan: Pick<SessionPlan, "waits" | "setup">): string {
  return [...(plan.waits ?? []), plan.setup].filter(Boolean).join(" + ");
}

/** The check before a practice trade in a live-pace session */
export interface TakeCheck {
  /** A level was swept first */
  swept: boolean;
  /** The CISD had confirmed (a close through it) */
  cisd: boolean;
}

/** Where a live-pace session waits for the plan, and its window */
export function liveWindow(session: Pick<PracticeSession, "start" | "bell" | "end">): { hold: number; from: number; to: number } {
  return {
    hold: Math.max(session.start, session.bell - PLAN_BEFORE),
    from: session.bell,
    to: session.end,
  };
}

/** Why the plan stops a trade, or null */
export function planBlocks(plan: SessionPlan | null, taken: number): string | null {
  // The plan is optional since 9 Oct 2026, to backtest faster: only a plan made holds its trade count
  if (!plan) return null;
  if (taken >= plan.maxTrades) return plan.maxTrades === 1 ? "Your plan: 1 trade, taken" : `Your plan: ${plan.maxTrades} trades, all taken`;
  return null;
}

