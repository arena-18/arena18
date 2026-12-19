import { targetAtR } from "../trading/positionPlan";
import type { TradeContext } from "../journal/context";
import { firstAtOrAfter } from "../market/replay";
import { roundToTick } from "../market/symbols";
import type { Bar, Timeframe } from "../market/types";
import { legEntries, legStops, THIRDS, type Limits, type Placement, type RiskStyle } from "../risksync/sizing";
import type { AutoBreakEven, Grade, MoveBy, Thought, TradeKind } from "../risksync/types";
import type { TakeCheck } from "./livePace";

// A practice trade played out on 1-minute candles by the Risk-Sync engine's
// rules: leg 1 goes in (at the next minute's open, or resting at its price),
// legs 2 and 3 then rest at their places between leg 1's actual fill and the
// stop, every leg shares the stop and target, and when leg 1 is out the rest
// are closed with it and any still resting are cancelled. Worked out again
// from the start at every moment of the replay, so stepping back is exact.
//
// A minute's candle has no order inside it. Where it reaches both the stop and
// the target, or a leg fills and the trade exits in the same minute, the worse
// outcome is taken (the stop) and the trade is marked as uncertain. A stop or
// target passed at a minute's open fills there (a gap) only for legs that were
// in before that minute: in the minute a leg fills, its open came before the
// fill, so the exit is at the level itself (24 Oct 2026: a buy limit filled in
// a minute that opened above its 1R target was paid the open, 2R, and on the
// trader's practice trades four such exits added 1.17R).
//
// The stop and target can be moved while the trade is on (from the minute
// starting at the move), as the engine moves them (engine.ts reprice):
// filled legs take the new levels, a resting leg the new stop is past is
// cancelled, and legs 2 and 3 go in from leg 1's fill toward the stop in
// force then.
//
// Equal division (`PracticeOrder.style`, 10 Oct 2026): each leg's stop is the
// next leg's entry (the deepest used leg's the shared stop), so a leg stopped
// hands over to the next, which rests at that price and fills in the same
// minute; a leg stopped with the next not filled there (at break-even, say)
// ends the trade. A moved stop holds a leg with a stop of its own at the
// tighter of the two. Decreasing differs only in how the accounts are sized
// (practiceIdea.ts), so it plays as building.

/**
 * A practice trade armed from the Risk-Sync card (1 Oct 2026): every account
 * by leg as the card sized it, to count its dollars and R as the journal
 * counts live ones. Leg 1 keeps its contracts; legs 2 and 3 are sized again
 * at their price against the stop when they go in, as the engine does.
 */
export interface PracticeSizing {
  riskPerAccount: number;
  buffer: number;
  limits: Limits;
  leaderType: "market" | "limit" | "stop";
  /** Leg 1's price as armed: for a market entry, the replay's price then, where it is drawn until it fills */
  entry: number;
  accounts: { slot: 1 | 2 | 3; account: string; name: string; role: "primary" | "follower"; contracts: number }[];
}

/** A stop, target or resting entry moved while the trade was on: it holds from the minute starting at `at` */
export interface PracticeMove {
  at: number;
  stop?: number;
  target?: number;
  /** Leg 1's price, moved while it rested */
  entry?: number;
  /** Who moved it, as live keeps it; by hand when absent */
  by?: MoveBy;
}

export interface PracticeOrder {
  id: string;
  symbol: string;
  side: "long" | "short";
  /** Leg 1: at the next minute's open, or resting at a price (a limit, or a stop beyond the market) */
  entry: { kind: "market" } | { kind: "limit" | "stop"; price: number };
  stop: number;
  target: number;
  /** Where legs 2 and 3 rest, as fractions of the way from leg 1's fill to the stop */
  placement: Placement;
  /** How the legs are sized and stopped; building when absent */
  style?: RiskStyle;
  /** The target pinned at this many R: set from leg 1's fill as the engine does (12 Oct 2026), until a move of the target */
  targetR?: number;
  /**
   * The account kept at the invalidation beside a trade whose other accounts' stops sit at leg 2's entry (29 Oct 2026, a
   * prop run's `L1Setup`): armed with it from the same entry, its money counted, but not an idea of its own in the run's stats
   */
  wide?: boolean;
  /** When it was taken (unix seconds, a whole minute): it works from the minute starting then */
  at: number;
  /** When the trader closed it, if they did */
  flattenedAt?: number;
  /** How the setup looked when taken, and why, as on the Risk-Sync arm card */
  grade?: Grade;
  /** A reversal or a continuation, as the trader called it */
  kind?: TradeKind;
  thesis?: string;
  /** GXV's bias on the chart it was taken on, then */
  bias?: -1 | 0 | 1;
  /** What the chart noted then (src/lib/journal/context.ts) */
  structure?: TradeContext;
  /** The check answered before it was taken, in a session traded like it's live */
  check?: TakeCheck;
  /** Armed from the Risk-Sync card: its accounts and sizes */
  riskSync?: PracticeSizing;
  /** The stop or target moved while it was on, oldest first */
  moves?: PracticeMove[];
  /** Auto break-even, as the engine runs it live: played here from the minute after its trigger is reached */
  autoBe?: AutoBreakEven;
  /** How wide its running box is drawn, in seconds from when it was taken */
  span?: number;
  /** Thoughts written while it was on (stamped at the replay's moment) */
  thoughts?: Thought[];
  /** A trailing stop switched on or off while it was on (a backtest's), oldest first; played by backtest/manage.ts `withTrails` */
  trails?: TrailSpell[];
  /** Split off another trade at `at` (closing part of it, or half at 1R): its contracts were that trade's */
  partOf?: { id: string; at: number };
}

/** From `at`, the stop trails by `rule` (TradeBar's Trail), swings read on `timeframe` */
export interface TrailSpell {
  at: number;
  rule: "off" | "r" | "swing";
  timeframe: Timeframe;
}

/** Whether the trader had moved the target by `at` */
const targetMovedBy = (order: Pick<PracticeOrder, "moves">, at: number) => (order.moves ?? []).some((m) => m.target !== undefined && m.at <= at);

/**
 * The target in force at `at` for a trade as it played out: a target pinned at R stands at its place from leg 1's
 * fill, as `simulate` plays it, until the trader moves the target
 */
export function targetAt(order: PracticeOrder, outcome: Pick<PracticeOutcome, "legs">, at: number, tickSize: number): number {
  const lead = outcome.legs.find((l) => l.slot === 1);
  if (order.targetR && lead?.fill != null && lead.stopAtFill !== null && !targetMovedBy(order, at)) {
    // The trade's stop when it filled (in equal division leg 1's own stop is the next leg's entry)
    const stop = levelsAt(order, lead.fillTime ?? at).stop;
    return targetAtR(lead.fill, stop, order.targetR, tickSize);
  }
  return levelsAt(order, at).target;
}

/** Leg 1's resting price in force at `at`: as taken, or where it was last moved by then; null for a market entry */
export function entryAt(order: Pick<PracticeOrder, "entry" | "moves">, at: number): number | null {
  if (order.entry.kind === "market") return null;
  let price = order.entry.price;
  for (const move of order.moves ?? []) {
    if (move.at > at) break;
    price = move.entry ?? price;
  }
  return price;
}

/** The stop and target in force at `at` (unix seconds): the last move made by then */
export function levelsAt(order: Pick<PracticeOrder, "stop" | "target" | "moves">, at: number): { stop: number; target: number } {
  let { stop, target } = order;
  for (const move of order.moves ?? []) {
    if (move.at > at) break;
    stop = move.stop ?? stop;
    target = move.target ?? target;
  }
  return { stop, target };
}

export interface PracticeLeg {
  slot: 1 | 2 | 3;
  /** Where it rests (leg 1's own price, or legs 2 and 3's once leg 1 has filled); null before it is known */
  price: number | null;
  fill: number | null;
  fillTime: number | null;
  exit: number | null;
  exitTime: number | null;
  /** In R at its own stop distance: what it made once out, or stands at while open */
  r: number | null;
  /** The stop in force when it went in (its R is measured from it, and legs 2 and 3 are sized against it) */
  stopAtFill: number | null;
  /** Cancelled before it filled: a moved stop went past its price */
  cancelled: boolean;
}

export type PracticeStatus = "waiting" | "open" | "closed" | "cancelled";
export type ExitReason = "stop" | "target" | "flat" | "end";

export interface PracticeOutcome {
  status: PracticeStatus;
  legs: PracticeLeg[];
  /** Every leg's R together: made once closed, standing while open */
  r: number;
  exitReason: ExitReason | null;
  /** When the last leg came out (unix seconds) */
  exitTime: number | null;
  /** A minute decided it where the candle alone cannot say which came first */
  uncertain: boolean;
  /** The last minute's close it was worked out to, where open legs stand */
  price: number | null;
  /** When auto break-even moved the stop (the minute it held from, unix seconds); null when it has not */
  autoBeAt: number | null;
  /** That move, to keep with the trade's moves */
  autoBe: PracticeMove | null;
}

export const legR = (side: "long" | "short", fill: number, exit: number, stop: number) => {
  const risk = Math.abs(fill - stop);
  if (risk === 0) return 0;
  return (side === "long" ? exit - fill : fill - exit) / risk;
};

/**
 * The order as it stands at `now` (unix seconds: the minutes before it have
 * happened). A session's `endAt` cancels leg 1 if it has not filled by then;
 * a trade in by then runs on until `runOn` (a practice session passes the
 * day's 17:00 close: the trader lets a morning trade run till then if need
 * be, said 2 Oct 2026), where it is closed at the last minute's close.
 * Without `runOn` it closes at `endAt`, as before.
 */
export function simulate(
  order: PracticeOrder,
  minutes: readonly Bar[],
  shownAt: number,
  tickSize: number,
  endAt: number | null = null,
  runOn: number | null = endAt,
): PracticeOutcome {
  const long = order.side === "long";
  const legs: PracticeLeg[] = [1, 2, 3].map((slot) => ({
    slot: slot as 1 | 2 | 3,
    price: slot === 1 && order.entry.kind !== "market" ? order.entry.price : null,
    fill: null,
    fillTime: null,
    exit: null,
    exitTime: null,
    r: null,
    stopAtFill: null,
    cancelled: false,
  }));
  const [lead, ...rest] = legs;
  let status: PracticeStatus = "waiting";
  let exitReason: ExitReason | null = null;
  let exitTime: number | null = null;
  let uncertain = false;
  // Whole minutes only (13 Dec 2026, the replay's 15-second steps): a moment inside a minute reads the minutes before it,
  // never the minute under way, whose high and low are not known yet; a close made inside a minute takes effect at its
  // end, as an order placed then goes in from the next minute (`firstAtOrAfter(bars, order.at)` below)
  const now = Math.floor(shownAt / 60) * 60;
  const flattenedAt = order.flattenedAt === undefined ? Infinity : Math.ceil(order.flattenedAt / 60) * 60;
  // The trade stops being worked out at the first of: now, the trader closing it, how far a trade may run on
  const until = Math.min(now, flattenedAt, runOn ?? Infinity);
  const bars = minutes as Bar[];
  let lastClose: number | null = null;
  let lastTime: number | null = null;

  const closeAll = (price: number, time: number, reason: ExitReason) => {
    for (const leg of legs) {
      if (leg.fill !== null && leg.exit === null) {
        leg.exit = price;
        leg.exitTime = time;
        leg.r = legR(order.side, leg.fill, price, leg.stopAtFill!);
      }
    }
    status = "closed";
    exitReason = reason;
    exitTime = time;
  };

  const equal = order.style === "equal";
  // The legs with accounts (all three for a trade taken without the card); an unused leg never goes in
  const used = order.riskSync ? [...new Set(order.riskSync.accounts.map((a) => a.slot as number))] : [1, 2, 3];
  /** Equal division: each leg's own stop, set once leg 1 fills; null for one that keeps the shared stop */
  const own: (number | null)[] = [null, null, null];
  /** A leg's stop now: its own, held at the tighter of it and a moved shared stop */
  const stopOf = (leg: PracticeLeg) => {
    const mine = own[leg.slot - 1];
    return mine === null ? stop : long ? Math.max(mine, stop) : Math.min(mine, stop);
  };

  // The trader's moves, and auto break-even's once it comes, in time order
  let moves = order.moves ?? [];
  const levels = (at: number) => levelsAt({ stop: order.stop, target: order.target, moves }, at);
  let autoBe: PracticeMove | null = null;
  let autoDone = !order.autoBe;
  let { stop, target } = levels(order.at);
  /** A target pinned at R, set once leg 1 fills */
  let pinned: number | null = null;
  for (let i = firstAtOrAfter(bars, order.at); i < bars.length && bars[i].time < until; i++) {
    const bar = bars[i];
    const filledHere = new Set<number>();
    /** Leg 1 went in during this minute, after its open */
    let leadHere = false;
    const now = levels(bar.time);
    // A resting leg 1 moved by the trader rests at its new price from that minute
    if (status === "waiting" && order.entry.kind !== "market") lead.price = entryAt(order, bar.time);
    if (now.stop !== stop) {
      stop = now.stop;
      // A resting leg the new stop is past is taken down
      for (const leg of legs) {
        if (leg.fill !== null || leg.price === null || leg.cancelled) continue;
        if (long ? leg.price <= stop : leg.price >= stop) {
          leg.cancelled = true;
          if (leg.slot === 1) status = "cancelled";
        }
      }
      if (status === "cancelled") break;
    }
    // A target pinned at R holds at its place from leg 1's fill until the trader moves the target
    target = pinned !== null && !targetMovedBy(order, bar.time) ? pinned : now.target;
    // Leg 1 not in by the session's end never goes in
    if (status === "waiting" && endAt !== null && bar.time >= endAt) break;
    if (status === "waiting") {
      const entry = order.entry;
      let fill: number | null = null;
      if (entry.kind === "market") fill = bar.open;
      else {
        const p = lead.price ?? entry.price;
        // A buy limit (or sell stop) goes in at or below its price; a buy stop (or sell limit) at or above
        const below = (long && entry.kind === "limit") || (!long && entry.kind === "stop");
        if (below) fill = bar.open <= p ? bar.open : bar.low <= p ? p : null;
        else fill = bar.open >= p ? bar.open : bar.high >= p ? p : null;
      }
      if (fill !== null) {
        lead.fill = fill;
        lead.fillTime = bar.time;
        lead.stopAtFill = stop;
        if (order.targetR) {
          pinned = targetAtR(fill, stop, order.targetR, tickSize);
          if (!targetMovedBy(order, bar.time)) target = pinned;
        }
        lead.price ??= fill;
        status = "open";
        leadHere = true;
        if (entry.kind !== "market") filledHere.add(1);
        // Opened through the stop: out at once at a full loss
        if ((long && fill <= stop) || (!long && fill >= stop)) {
          closeAll(fill, bar.time, "stop");
          break;
        }
        const entries = legEntries(fill, stop, tickSize, order.placement ?? THIRDS);
        rest[0].price = entries[1];
        rest[1].price = entries[2];
        // A leg with no account never goes in, in any style (7 Nov 2026: a one-leg trade, every account on L1, played
        // phantom legs 2 and 3 in building and drew them with their R)
        for (const leg of rest) if (!used.includes(leg.slot)) leg.cancelled = true;
        if (equal) {
          const stops = legStops(entries, stop, used, "equal");
          for (const leg of legs) own[leg.slot - 1] = stops[leg.slot - 1] === stop ? null : stops[leg.slot - 1];
          lead.stopAtFill = stopOf(lead);
        }
      }
    }
    if (status === "open") {
      for (const leg of rest) {
        if (leg.fill !== null || leg.price === null || leg.cancelled) continue;
        const p = leg.price;
        const fill = long ? (bar.open <= p ? bar.open : bar.low <= p ? p : null) : bar.open >= p ? bar.open : bar.high >= p ? p : null;
        if (fill === null) continue;
        leg.fill = fill;
        leg.fillTime = bar.time;
        leg.stopAtFill = equal ? stopOf(leg) : stop;
        filledHere.add(leg.slot);
      }
      if (equal) {
        // A leg with a stop of its own reaching it is out, and the trade goes on only if the next leg is in by now
        let ended = false;
        for (const leg of legs) {
          if (own[leg.slot - 1] === null || leg.fill === null || leg.exit !== null) continue;
          const at = stopOf(leg);
          if (!(long ? bar.low <= at : bar.high >= at)) continue;
          // A gap through its stop at the open only for a leg in before this minute
          const inBefore = !filledHere.has(leg.slot) && !(leg.slot === 1 && leadHere);
          leg.exit = !inBefore ? at : long ? Math.min(bar.open, at) : Math.max(bar.open, at);
          leg.exitTime = bar.time;
          leg.r = legR(order.side, leg.fill, leg.exit, leg.stopAtFill!);
          if (filledHere.size > 0) uncertain = true;
          const next = legs.find((l) => l.slot > leg.slot && used.includes(l.slot) && !l.cancelled);
          if (!next || next.fill === null) ended = true;
        }
        if (ended) {
          for (const leg of rest) if (leg.fill === null) leg.cancelled = true;
          closeAll(bar.close, bar.time, "stop");
          break;
        }
      }
      const shared = legs.filter((l) => l.fill !== null && l.exit === null && (!equal || own[l.slot - 1] === null));
      const hitStop = (!equal || shared.length > 0) && (long ? bar.low <= stop : bar.high >= stop);
      const hitTarget = long ? bar.high >= target : bar.low <= target;
      if (hitStop || hitTarget) {
        // Both in one minute, or a fill and an exit in one minute: the order inside it is unknown, so the worse
        if ((hitStop && hitTarget) || filledHere.size > 0) uncertain = true;
        // A gap at the open: through the stop for a trade on before this minute (the worse for a leg that went in during it,
        // as the order inside the minute is unknown); through the target only when no leg went in during it
        if (hitStop) closeAll(leadHere ? stop : long ? Math.min(bar.open, stop) : Math.max(bar.open, stop), bar.time, "stop");
        else closeAll(!leadHere && filledHere.size === 0 ? (long ? Math.max(bar.open, target) : Math.min(bar.open, target)) : target, bar.time, "target");
        break;
      }
      // Auto break-even: price reached its R from leg 1's fill (against the stop as taken), so from the next minute the
      // stop is at the fill of the leg it protects (leg 1's; in equal division the leg in), as the engine moves it live.
      // In the minute a resting leg 1 filled the high or low may have come first, so that minute does not count
      if (!autoDone && lead.fill !== null && order.autoBe && (!leadHere || order.entry.kind === "market")) {
        const risk = Math.abs(lead.fill - order.stop);
        const trigger = lead.fill + (long ? 1 : -1) * order.autoBe.atR * risk;
        if (risk > 0 && (long ? bar.high >= trigger : bar.low <= trigger)) {
          autoDone = true;
          const inLeg = equal ? [...legs].reverse().find((l) => l.fill !== null && l.exit === null) : lead.exit === null ? lead : undefined;
          if (inLeg && inLeg.fill !== null) {
            const be = roundToTick(inLeg.fill + (long ? 1 : -1) * order.autoBe.ticks * tickSize, tickSize);
            if (long ? stopOf(inLeg) < be : stopOf(inLeg) > be) {
              autoBe = { at: bar.time + 60, stop: be, by: "auto" };
              const move = autoBe;
              // A move of the trader's in that same minute came after it, so it stands
              moves = [...moves.filter((m) => m.at < move.at), move, ...moves.filter((m) => m.at >= move.at)];
            }
          }
        }
      }
    }
    lastClose = bar.close;
    lastTime = bar.time;
  }

  // Waiting at the session's end (or closed by the trader): never filled
  if (status === "waiting" && Math.min(flattenedAt, endAt ?? Infinity) <= now) status = "cancelled";
  // Still on when closed by the trader, or when it may run no further
  const closeAt = Math.min(flattenedAt, runOn ?? Infinity);
  if (status === "open" && closeAt <= now && lastClose !== null) {
    closeAll(lastClose, lastTime ?? closeAt, closeAt === flattenedAt ? "flat" : "end");
  }
  if (status === "open" && lastClose !== null) {
    for (const leg of legs) if (leg.fill !== null && leg.exit === null) leg.r = legR(order.side, leg.fill, lastClose, leg.stopAtFill!);
  }
  const r = legs.reduce((sum, leg) => sum + (leg.r ?? 0), 0);
  return { status, legs, r, exitReason, exitTime, uncertain, price: lastClose, autoBeAt: autoBe?.at ?? null, autoBe };
}
