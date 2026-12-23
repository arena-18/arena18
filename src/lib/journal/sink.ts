import type { TradeContext } from "./context";
import { accountLimits, type RiskStyle } from "../risksync/sizing";
import type { Grade, Idea, IdeaLeg, Thought, TradeKind, TradeMove } from "../risksync/types";
import type { Mistake } from "./mistakes";
import type { Venue } from "../trading/live";

// Risk-Sync ("risk sink") trades in the journal: one idea, entered in up to
// three legs (slots L1, L2, L3).
//
// They arrive two ways. The app's own Risk-Sync engine knows every leg's
// account and records its real P&L from that account's fills. An earlier
// journal app, imported from its JSON export, logs each slot's result at the
// planned risk per entry (e.g. $200 for a full loss), not per account, so
// imported legs are kept as plain L1, L2 and L3 with no account. The trader
// chose this (29 Sep 2026) over estimating accounts from the journal's slot
// rotation, which did not match the real accounts (one "Topstep" slot was
// three TopstepX accounts trading together). Accounts are counted from the
// app's own trades and the brokers' fills instead.

export type Slot = 1 | 2 | 3;

export interface SinkLeg {
  slot: Slot;
  /** The account that traded it; null for imported legs, which were logged by slot */
  account: string | null;
  /** "engine" when the app placed it in that account; "none" when no account is recorded */
  accountSource: "engine" | "none";
  /** The account's platform, for the app's own trades */
  venue?: Venue;
  /** Dollars this account planned to risk, when it differs from the trade's risk per entry */
  risk?: number;
  triggered: boolean;
  result: "W" | "L" | "BE" | null;
  /** Dollars: from fills for engine trades, at the planned risk for imports */
  pnl: number;
  contracts?: number;
  /** The mini it went in as (option C, 19 Oct 2026); absent, the trade's own market */
  symbol?: string;
  entry?: number | null;
  exit?: number | null;
  /** The app's own trades: the price the leg was placed (or planned) at, and when it filled and went flat, unix ms */
  planned?: number;
  entryTime?: number | null;
  exitTime?: number | null;
}

export interface SinkTrade {
  id: string;
  origin: "engine" | "import";
  paper: boolean;
  /** Trade date, YYYY-MM-DD in New York */
  date: string;
  /** When leg 1 went in and the last leg came out, unix ms, when known */
  entryTime: number | null;
  exitTime: number | null;
  symbol: string;
  side: "long" | "short" | null;
  /** Dollars each leg was planned to risk: one R */
  riskPerEntry: number;
  /**
   * The account kept at the invalidation (29 Oct 2026, every account on leg 1): the idea's second trade, at the box's stop
   * with a target of its own. Its money counts in the accounts; it is not another idea in the Ideas view or the day's count
   */
  wide?: true;
  /** The app's own trades: the shared stop and target, for drawing the trade where it happened */
  stop?: number;
  target?: number | null;
  /** What the trader wrote while it was on, each with where the trade stood then */
  thoughts?: Thought[];
  /** The stop as armed, when it was moved since (`stop` is the last) */
  firstStop?: number;
  /** The target as leg 1 went in (`target` is the last); absent on trades from before 22 Dec 2026 */
  firstTarget?: number;
  /** Every stop, target or entry moved while it was on, oldest first, and who moved it (24 Oct 2026) */
  moves?: TradeMove[];
  /** How good the setup looked, given when arming or after */
  grade?: Grade;
  /** A reversal or a continuation, as the trader called it (20 Oct 2026) */
  kind?: TradeKind;
  /**
   * GXV's bias at entry: on the chart it was armed from, or worked out later
   * from the history for trades from before it was kept (src/lib/gxt/bias.ts)
   */
  bias?: -1 | 0 | 1;
  /** How the legs were sized and stopped, for trades armed with a style other than building (10 Oct 2026) */
  style?: RiskStyle;
  /** When the bias is from: entry (armed, or its logged entry time), or that morning's 09:30 bell for a trade with only a date */
  biasAt?: "entry" | "bell";
  /** What it was taken into, noted as it was armed (context.ts) */
  structure?: TradeContext;
  /** Mistakes the trader tagged it with */
  mistakes?: Mistake[];
  /** "fills" when the P&L is what the accounts made; "planned" when it is at the planned risk */
  pnlBasis: "fills" | "planned";
  legs: SinkLeg[];
  setup: string;
  tags: string[];
  notes: string;
  /** How well the plan was followed, 1 to 5 */
  rating: number | null;
  /** From an imported journal, when it had them */
  thesis?: string;
  lesson?: string;
  emotion?: string;
  quality?: string;
  session?: string;
}

// ── An earlier journal's export ──

interface ExportEntry {
  slot: number;
  triggered: boolean;
  result: "W" | "L" | "BE" | null;
  r?: number;
  pnl: number;
}

interface ExportIdea {
  id: string;
  date: string;
  instrument: string;
  side: "long" | "short" | null;
  entries: ExportEntry[];
  notes?: string;
  broker?: { entered_ts?: number; exited_ts?: number } | null;
  /** A chart picture, as a data URL, in the older backup */
  screenshot?: string | null;
}

interface ExportTrade extends ExportIdea {
  tags?: Record<string, string[]>;
  setup?: string;
  lesson?: string;
  thesis?: string;
  emotion?: string;
  quality?: string;
  session?: string;
}

/** What the journal export files hold, whichever version */
export interface ExportFile {
  version?: number;
  settings?: { riskPerEntry?: number };
  /** The current export: ideas with their three slots */
  ideas?: ExportIdea[];
  /** The older full backup: trades with notes, tags and chart pictures */
  trades?: ExportTrade[];
}

export interface ImportPlan {
  trades: SinkTrade[];
  riskPerEntry: number;
  /** Things the trader should know about what comes in */
  notes: string[];
  /** Chart pictures from the backup, by journal trade id; too big for the journal itself */
  screenshots: { id: string; image: string }[];
}

const asSlot = (n: number): Slot | null => (n === 1 || n === 2 || n === 3 ? n : null);

const signature = (idea: ExportIdea) =>
  `${idea.date}|${idea.instrument}|${idea.entries.map((e) => `${e.slot}:${e.result}:${e.pnl}`).join(",")}`;

/**
 * Turns one or both export files into journal trades. The current export has
 * every trade; the older backup adds notes, tags, session, quality and chart
 * pictures to the trades it shares.
 */
export function planImport(files: ExportFile[]): ImportPlan {
  // Trades are kept by their own id; the backup's extras are matched by what they record,
  // since the two files give the same trade different ids
  const ideas = new Map<string, ExportTrade>();
  const extras = new Map<string, ExportTrade[]>();
  let riskPerEntry = 0;
  for (const file of files) {
    riskPerEntry ||= file.settings?.riskPerEntry ?? 0;
    for (const idea of file.ideas ?? []) ideas.set(idea.id, idea);
    for (const trade of file.trades ?? []) extras.set(signature(trade), [...(extras.get(signature(trade)) ?? []), trade]);
  }
  // A backup on its own still gives its trades
  if (ideas.size === 0) for (const list of extras.values()) for (const trade of list) ideas.set(trade.id, trade);
  riskPerEntry ||= 200;
  const used = new Map<string, number>();
  const extraFor = (idea: ExportIdea): ExportTrade | undefined => {
    const key = signature(idea);
    const list = extras.get(key) ?? [];
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    return list[n] ?? list[0];
  };

  const screenshots: ImportPlan["screenshots"] = [];
  // The journal spells some tags two ways ("Style 2", "style 2"): keep the first spelling
  const spelling = new Map<string, string>();
  const tagsOf = (extra: ExportTrade | undefined) => {
    const tags = extra?.tags ? Object.values(extra.tags).flat() : [];
    const kept = tags.map((tag) => {
      const key = tag.trim().toLowerCase();
      if (!spelling.has(key)) spelling.set(key, tag.trim());
      return spelling.get(key)!;
    });
    return [...new Set(kept)].filter(Boolean);
  };

  const trades: SinkTrade[] = [...ideas.values()].map((idea) => {
    const extra = files.some((f) => f.ideas?.length) ? extraFor(idea) : idea;
    const legs: SinkLeg[] = [];
    for (const entry of idea.entries) {
      const slot = asSlot(entry.slot);
      if (!slot) continue;
      legs.push({
        slot,
        account: null,
        accountSource: "none",
        triggered: entry.triggered,
        result: entry.triggered ? (entry.result ?? (entry.pnl > 0 ? "W" : entry.pnl < 0 ? "L" : "BE")) : null,
        pnl: entry.triggered ? entry.pnl : 0,
      });
    }
    const image = extra?.screenshot ?? idea.screenshot;
    if (typeof image === "string" && image.startsWith("data:image/")) screenshots.push({ id: `import-${idea.id}`, image });
    return {
      id: `import-${idea.id}`,
      origin: "import",
      paper: false,
      date: idea.date,
      entryTime: idea.broker?.entered_ts ?? null,
      exitTime: idea.broker?.exited_ts ?? null,
      symbol: idea.instrument,
      side: idea.side ?? extra?.side ?? null,
      riskPerEntry,
      pnlBasis: "planned",
      legs,
      setup: extra?.setup ?? "",
      tags: tagsOf(extra),
      notes: [idea.notes, extra?.notes].filter((n, i, all) => n && all.indexOf(n) === i).join("\n"),
      rating: null,
      ...(extra?.thesis ? { thesis: extra.thesis } : {}),
      ...(extra?.lesson ? { lesson: extra.lesson } : {}),
      ...(extra?.emotion ? { emotion: extra.emotion } : {}),
      ...(extra?.quality ? { quality: extra.quality } : {}),
      ...(extra?.session ? { session: extra.session } : {}),
    };
  });
  trades.sort((a, b) => b.date.localeCompare(a.date));

  return {
    trades,
    riskPerEntry,
    notes: [
      "Legs come in as L1, L2 and L3, as your journal logged them. It logged slots, not accounts, so no account is attached: accounts are counted from the app's own Risk-Sync trades and your brokers' fills.",
      `Each leg is counted at the planned $${riskPerEntry} per entry, so results read in R: a full loss is -1R.`,
    ],
    screenshots,
  };
}

/**
 * Imported legs saved before the journal stopped estimating accounts carry
 * the old guesses; this drops them, so every imported leg is a plain slot.
 */
export function withoutGuessedAccounts(trade: SinkTrade): SinkTrade {
  if (trade.origin !== "import" || trade.legs.every((l) => l.account === null && l.accountSource === "none")) return trade;
  return { ...trade, legs: trade.legs.map((l) => ({ ...l, account: null, accountSource: "none" })) };
}

// ── The app's own Risk-Sync trades ──

const nyDate = (ms: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

const venueOf = (key: string): Venue | undefined => {
  const prefix = key.split(":")[0];
  return prefix === "topstepx" || prefix === "tradovate" || prefix === "paper" ? prefix : undefined;
};

/**
 * A finished trade from the app's Risk-Sync engine, once every leg that
 * filled has its P&L from its account's fills. Null until then, or for a
 * trade that never filled.
 */
/**
 * When a leg filled: recorded since 30 Sep 2026; before that, the time of
 * the engine's "filled" event for it; a market leg 1 fills as it is placed.
 */
function fillTime(idea: Idea, leg: IdeaLeg): number | null {
  if (leg.filledAt) return leg.filledAt;
  const said = idea.events.find((e) => e.text.startsWith(`${leg.accountName} (leg ${leg.slot}) filled`));
  if (said) return said.at;
  return leg.slot === 1 && idea.leaderType === "market" ? leg.placedAt : null;
}

export function fromIdea(idea: Idea): SinkTrade | null {
  if (idea.status !== "closed" && idea.status !== "cancelled") return null;
  const filled = idea.legs.filter((l) => l.fillPrice !== null);
  if (filled.length === 0) return null;
  // Still waiting for a leg's fills to be read
  if (filled.some((l) => l.pnl === undefined)) return null;
  const unread = filled.filter((l) => l.pnl === null);
  const legs: SinkLeg[] = idea.legs.flatMap((leg) => {
    const slot = asSlot(leg.slot);
    if (!slot) return [];
    const triggered = leg.fillPrice !== null;
    const pnl = triggered ? (leg.pnl ?? 0) : 0;
    const { risk } = accountLimits(idea.limits, leg.account, idea.riskPerAccount);
    const venue = venueOf(leg.account);
    return [
      {
        slot,
        account: leg.accountName,
        accountSource: "engine" as const,
        ...(venue ? { venue } : {}),
        ...(risk !== idea.riskPerAccount ? { risk } : {}),
        triggered,
        result: triggered ? (pnl > 0 ? "W" : pnl < 0 ? "L" : "BE") : null,
        pnl,
        contracts: leg.contracts + (leg.scaledOut ?? 0),
        ...(leg.symbol ? { symbol: leg.symbol } : {}),
        entry: leg.fillPrice,
        exit: leg.exitPrice ?? null,
        planned: leg.entry,
        entryTime: triggered ? fillTime(idea, leg) : null,
        exitTime: leg.closedAt ?? null,
      },
    ];
  });
  const exits = idea.legs.map((l) => l.closedAt ?? 0).filter((t) => t > 0);
  return {
    id: `engine-${idea.id}`,
    origin: "engine",
    paper: Boolean(idea.paper),
    date: nyDate(idea.createdAt),
    entryTime: idea.createdAt,
    exitTime: exits.length ? Math.max(...exits) : null,
    symbol: idea.symbol,
    side: idea.side,
    riskPerEntry: idea.riskPerAccount,
    stop: idea.stop,
    target: idea.target,
    ...(idea.wide ? { wide: true as const } : {}),
    ...(idea.thoughts?.length ? { thoughts: idea.thoughts } : {}),
    ...(idea.firstStop !== undefined && idea.firstStop !== idea.stop ? { firstStop: idea.firstStop } : {}),
    ...(idea.firstTarget !== undefined ? { firstTarget: idea.firstTarget } : {}),
    ...(idea.moves?.length ? { moves: idea.moves } : {}),
    ...(idea.plan?.grade ? { grade: idea.plan.grade } : {}),
    ...(idea.plan?.kind ? { kind: idea.plan.kind } : {}),
    ...(idea.plan?.thesis ? { thesis: idea.plan.thesis } : {}),
    ...(idea.bias !== undefined ? { bias: idea.bias, biasAt: "entry" as const } : {}),
    ...(idea.style && idea.style !== "building" ? { style: idea.style } : {}),
    ...(idea.structure ? { structure: idea.structure } : {}),
    pnlBasis: "fills",
    legs,
    setup: "",
    tags: [],
    notes: unread.map((l) => `${l.accountName} (leg ${l.slot}): P&L could not be read from its fills, so it counts as $0.`).join("\n"),
    rating: null,
  };
}

/** A trade's total P&L across its legs, and what it would have been with only some slots */
export function sinkPnl(trade: SinkTrade, slots: Slot[] = [1, 2, 3]): number {
  return Math.round(trade.legs.filter((l) => slots.includes(l.slot)).reduce((sum, l) => sum + l.pnl, 0) * 100) / 100;
}

/**
 * The trade as its legs: one per slot, each at the planned risk per entry.
 * An imported trade already is this. For the app's own trades, a slot copied
 * to several accounts counts once, at those accounts' average R, and each
 * account's R is its P&L over the risk it planned (accounts can differ). This
 * is how the Legs view reads every trade, so the method is judged the same way
 * whichever accounts took it.
 */
export function asLegs(trade: SinkTrade): SinkTrade {
  if (trade.origin === "import") return trade;
  const legs: SinkLeg[] = [];
  for (const slot of [1, 2, 3] as Slot[]) {
    const inSlot = trade.legs.filter((l) => l.slot === slot);
    if (inSlot.length === 0) continue;
    const filled = inSlot.filter((l) => l.triggered);
    const r = filled.length ? filled.reduce((s, l) => s + l.pnl / (l.risk ?? trade.riskPerEntry), 0) / filled.length : 0;
    const pnl = Math.round(r * trade.riskPerEntry * 100) / 100;
    const planned = inSlot.find((l) => l.planned !== undefined)?.planned;
    legs.push({
      slot,
      account: null,
      accountSource: "none",
      triggered: filled.length > 0,
      result: filled.length ? (pnl > 0 ? "W" : pnl < 0 ? "L" : "BE") : null,
      pnl,
      ...(planned !== undefined ? { planned } : {}),
    });
  }
  return { ...trade, legs };
}
