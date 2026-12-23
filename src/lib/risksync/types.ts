import type { TradeContext } from "../journal/context";
import type { Side as OrderSide } from "../broker/types";
import type { Limits, Placement, RiskStyle, Side, Slot } from "./sizing";

// Shapes shared by the Risk-Sync engine on the server and the panel that
// drives it. A trade idea is one shared stop (and target) across up to three
// legs, each leg one or more accounts.

/**
 * waiting: not placed yet (legs 2 and 3 wait for leg 1 to fill)
 * resting: its entry order is working at the broker
 * filled: the account holds the position
 * closed: it was filled and is flat again
 * cancelled / refused: never filled
 */
export type LegStatus = "waiting" | "resting" | "filled" | "closed" | "cancelled" | "refused";

export interface IdeaLeg {
  id: string;
  /** 1 = leader, 2, 3 */
  slot: number;
  account: string;
  accountName: string;
  role: "primary" | "follower";
  entry: number;
  /** In `symbol` when it went in as minis */
  contracts: number;
  /** Contracts taken off it since it filled; `contracts` is what is left */
  scaledOut?: number;
  /** What those made, from its account's fills; absent until read */
  banked?: number;
  /** The mini this leg trades on its account (option C, 19 Oct 2026); absent, the idea's own symbol */
  symbol?: string;
  /** Its own stop in equal division (the next leg's entry); absent, the idea's shared stop */
  stop?: number;
  status: LegStatus;
  /** The broker's id for the entry order, once placed */
  orderId: string | null;
  placedAt: number | null;
  fillPrice: number | null;
  error: string | null;
  /**
   * Set when the leg fills: until then (a time), the engine makes sure its
   * stop and target sit at the shared prices. Null once they do.
   */
  checkExitsUntil?: number | null;
  /** When the leg filled */
  filledAt?: number;
  /** When the leg went flat */
  closedAt?: number;
  /**
   * What the leg made, from its account's fills, once it has closed; null if
   * the fills could not be read in time. The average exit price with it.
   */
  pnl?: number | null;
  exitPrice?: number | null;
}

/**
 * armed: leg 1 is placed and not yet filled
 * active: leg 1 has filled; legs 2 and 3 are placed
 * closing: leg 1 has exited (or the trader flattened) and the rest are being closed
 * closed / cancelled: finished
 */
export type IdeaStatus = "armed" | "active" | "closing" | "closed" | "cancelled";

export interface IdeaEvent {
  at: number;
  text: string;
  tone: "info" | "warn" | "bad";
}

/** How good the setup looked when armed: A a textbook setup, C a marginal one */
export const GRADES = ["A", "B", "C"] as const;
export type Grade = (typeof GRADES)[number];

/**
 * The trade's plan in a few seconds: its grade and why, optional, given on
 * the arm card before arming or on the trade just after (a market entry
 * should never wait on it).
 */
export interface TradePlan {
  grade?: Grade;
  /** Why this trade, in a line */
  thesis?: string;
  /** What kind of trade the trader calls it (20 Oct 2026), by their own definition */
  kind?: TradeKind;
}

/**
 * The kind of trade, as the trader calls it (20 Oct 2026, asked for after continuation trades looked to reach the
 * deeper legs less often than reversals): one tap on the arm card, kept with the trade, so the payouts and the journal can
 * split by it
 */
export const TRADE_KINDS = ["reversal", "continuation"] as const;
export type TradeKind = (typeof TRADE_KINDS)[number];

/** How the trader felt when writing a thought, if they said */
export const MOODS = ["Calm", "Confident", "Patient", "Anxious", "FOMO", "Doubt"] as const;
export type Mood = (typeof MOODS)[number];

/**
 * A thought written while the trade was on (or just before, or just after),
 * kept with it and copied to its journal entry, stamped with what the trade
 * was doing at that moment so it can be read against how it turned out.
 */
export interface Thought {
  id: string;
  /** Unix ms */
  at: number;
  text: string;
  mood?: Mood;
  /** Armed and waiting for leg 1, in the trade, or after it finished */
  phase: "before" | "during" | "after";
  /** The price the chart showed, and the trade's open dollars and R then; null when not known */
  price: number | null;
  openPnl: number | null;
  openR: number | null;
}

export interface ThoughtRequest {
  text: string;
  mood?: Mood;
  price?: number | null;
  openPnl?: number | null;
  openR?: number | null;
}

/** Who moved a level: the trader by hand (a drag, a typed price), a one-press break-even or R target, or auto break-even */
export type MoveBy = "hand" | "be" | "target" | "auto";

/** A stop, target or resting entry moved while the trade was on, kept with it for the journal */
export interface TradeMove {
  /** Unix ms */
  at: number;
  stop?: number;
  target?: number;
  /** Leg 1's entry, moved while it rested */
  entry?: number;
  by: MoveBy;
}

/**
 * Moves the stop to break-even (plus `ticks`) once price reaches `atR` R its way from leg 1's fill (24 Oct 2026; off
 * unless chosen). Live, the server engine does it on the prices it sees, so it holds with no browser open.
 */
export interface AutoBreakEven {
  atR: number;
  ticks: number;
}

/**
 * Close one account at its pass mark by itself (8 Dec 2026, a user, after the pass line: part 3): its plan and stage and
 * its closed balance as the card read them when switched on, and the buffer past the mark. The server engine works the
 * price out from the account's own fills on the prices it sees (src/lib/risksync/passLine.ts), so it holds with no
 * browser open; `seenAt` when the price reached it, `doneAt` once the account was closed or the engine gave up.
 */
export interface PassClose {
  plan: string;
  stage: "evaluation" | "funded";
  balance: number;
  buffer: number;
  /** The firm's own pass balance, typed from its dashboard, and the consistency share where the account's differs */
  passAt?: number;
  consistency?: number;
  /** The account's closed result today when the rule was set, for the consistency rule */
  today?: number;
  seenAt?: number;
  doneAt?: number;
  /** Closes that failed so far; the engine gives up after a few */
  tries?: number;
}

export interface Idea {
  id: string;
  symbol: string;
  side: Side;
  stop: number;
  target: number | null;
  riskPerAccount: number;
  buffer: number;
  slots: (Slot | null)[];
  /** Per-account risk and contract caps, as they were when armed */
  limits: Limits;
  /** How leg 1 entered, so a resting leg 1 is placed again the same way */
  leaderType: "market" | "limit" | "stop";
  createdAt: number;
  status: IdeaStatus;
  legs: IdeaLeg[];
  events: IdeaEvent[];
  /** Problems right now, such as an account that cannot be read */
  warnings: string[];
  /** Run on paper accounts: simulated fills, no real orders */
  paper?: boolean;
  /** Where legs 2 and 3 go from leg 1's fill toward the stop; even thirds when absent */
  placement?: Placement;
  /** How the legs are sized and stopped; building when absent */
  style?: RiskStyle;
  /** Legs go in as minis where they fit (option C); legs 2 and 3 are sized so too when leg 1 fills */
  minis?: true;
  /** The target pinned at this many R of leg 1's fill: set from the fill once leg 1 fills, then left to the trader */
  targetR?: number;
  /** When leg 1's fill set the target (unix ms) */
  targetSetAt?: number;
  /** The trader's thoughts during the trade, oldest first */
  thoughts?: Thought[];
  /** The stop as armed, which R is counted against once the stop has moved */
  firstStop?: number;
  /** The target as leg 1 went in (22 Dec 2026), kept once the target is moved; absent on trades from before, or with no target */
  firstTarget?: number;
  /** Every stop, target or entry moved since it was armed, oldest first */
  moves?: TradeMove[];
  /** Auto break-even, when chosen; `doneAt` once it has moved the stop (or found it there already), `seenAt` when its trigger was reached */
  autoBe?: AutoBreakEven & { seenAt?: number; doneAt?: number };
  /** Accounts to close at their pass mark by themselves (8 Dec 2026), by account key */
  passClose?: Record<string, PassClose>;
  plan?: TradePlan;
  /** GXV's bias on the chart it was armed from, at arming */
  bias?: -1 | 0 | 1;
  /** What it was taken into, noted at arming (src/lib/journal/context.ts) */
  structure?: TradeContext;
  /** The account kept at the invalidation: the idea's second trade, not another idea (`ArmRequest.wide`) */
  wide?: true;
}

export interface ArmRequest {
  symbol: string;
  side: Side;
  /** How leg 1 enters: at market now, or resting at `entry` as a limit or stop */
  leaderType: "market" | "limit" | "stop";
  /** Leg 1's price, or for a market entry the price the page saw */
  entry: number;
  stop: number;
  target: number | null;
  riskPerAccount: number;
  buffer: number;
  slots: (Slot | null)[];
  limits: Limits;
  /** Where legs 2 and 3 go; even thirds when left out */
  placement?: Placement;
  /** How the legs are sized and stopped; building when left out */
  style?: RiskStyle;
  /** The target pinned at this many R: set again from leg 1's actual fill when it fills (12 Oct 2026) */
  targetR?: number;
  /** Minis where they fit (option C, 19 Oct 2026): each account's leg in the market's mini when that suits its dollars */
  minis?: boolean;
  /** Auto break-even, when chosen on the arm card */
  autoBe?: AutoBreakEven;
  plan?: TradePlan;
  /** GXV's bias on the chart it is armed from, kept with the trade (the journal splits trades by it) */
  bias?: -1 | 0 | 1;
  /** What the chart noted as it was armed */
  structure?: TradeContext;
  /**
   * The account kept at the invalidation (29 Oct 2026, every account on leg 1, prop/l1.ts): the same idea's second trade,
   * at the box's stop with a target of its own. Its money counts; it is not another idea
   */
  wide?: true;
}

export type RiskSyncResult<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

/** Paper Risk-Sync accounts, simulated on this app's server, are keyed "paper:<n>" */
export const PAPER_PREFIX = "paper:";
export const isPaperAccount = (key: string): boolean => key.startsWith(PAPER_PREFIX);

export const orderSide = (side: Side): OrderSide => (side === "long" ? "buy" : "sell");
export const exitSide = (side: Side): OrderSide => (side === "long" ? "sell" : "buy");
