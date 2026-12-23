import { describeSymbol, roundToTick, type SymbolInfo } from "@/lib/market/symbols";
import { isThirds, legEntries, legStops, MINI_OF, RISK_STYLE_NAMES, sizeIdeaAccount, sizeRiskSync, sizingDistance } from "@/lib/risksync/sizing";
import { autoBeTrigger, breakEvenStop, stopNow } from "@/lib/risksync/manage";
import { closeBlock, heldText, passOfRule } from "@/lib/risksync/passLine";
import {
  exitSide,
  isPaperAccount,
  orderSide,
  type ArmRequest,
  type AutoBreakEven,
  type MoveBy,
  type Idea,
  type IdeaLeg,
  type LegStatus,
  type PassClose,
  type RiskSyncResult,
  type Thought,
  type ThoughtRequest,
  type TradePlan,
} from "@/lib/risksync/types";
import { readExecutions } from "@/lib/trading/executions";
import { targetAtR } from "@/lib/trading/positionPlan";
import type { LiveResult, LiveState } from "@/lib/trading/live";
import type { AccountHandle } from "../trading";
import { holdExitsToSize, scaleOut as takeOff } from "../trading/scaleOut";
import { exitsOf, oversized } from "@/lib/trading/exitFit";
import { holdWhileArming, type EngineTrade } from "../trading/engineHolds";

// Server only. Runs Risk-Sync trades after they are armed, whether or not a
// browser is open: places legs 2 and 3 when leg 1 fills, and when leg 1
// exits, cancels the legs that never filled and closes the ones that did.
//
// Each leg's own stop and target sit at its broker from the moment it is
// placed, so a leg is protected even if this app stops. What stops with the
// app is the cascade: the closing of the other legs when leg 1 exits.
//
// Risk styles (10 Oct 2026, `Idea.style`): building and decreasing share one
// stop and differ only in how legs 2 and 3 are sized. In equal division each
// leg's stop is the next leg's entry, so one leg is in at a time: when a leg
// is stopped the next one is filling at that same price and the trade goes on;
// when it reaches the target, or the next leg did not fill as it was stopped,
// the trade ends.
//
// Every account in an idea must be flat in the symbol with no working orders
// when it is armed; a leg's state is read as "the account's position and
// orders in that symbol", so the accounts should be dedicated to Risk-Sync.
//
// No broker may hold the engine up (23 Oct 2026: on a 09:30 trade
// nothing was read for about 4 minutes after the open, while leg 1 was stopped
// and leg 2 filled and was stopped at the broker, and the card showed leg 1 in
// and leg 2 resting). Every call to an account has a time limit (`TimeLimits`;
// an order not answered in time may still have gone through, so the account is
// read to find it), the accounts of different logins are read at the same time
// (`loginOf`), at most one pass waits behind the one running, and each trade
// keeps when its accounts were last read (`checkedAt`) for the card to show. A
// resting leg found gone is checked against its account's fills before it is
// called cancelled, as it may have filled and exited between two reads.

export interface IdeaStore {
  load(): Idea[];
  save(ideas: Idea[]): void;
}

/**
 * The engine's state, which every copy of the engine in this server shares:
 * Next.js loads the startup hook and the API routes as separate bundles, and
 * both must see the same trades and take turns changing them.
 */
export interface Shared {
  ideas: Idea[] | null;
  queue: Promise<unknown>;
  /** A pass queued behind the one running, which later ticks share rather than queueing more */
  waiting?: Promise<void> | null;
  /** When each running trade's accounts were last read, by trade id */
  checked?: Record<string, number>;
}

/**
 * How long a call to an account may take. A read past it counts as failed (the trade shows "Cannot see"); an order
 * past it may still have gone through, so it is not called refused and the account is read to find it.
 */
export interface TimeLimits {
  readMs: number;
  orderMs: number;
}

export const TIME_LIMITS: TimeLimits = { readMs: 8_000, orderMs: 15_000 };

class NoAnswer extends Error {}

/** The work's result, or a NoAnswer once `ms` have passed; the work itself is left to finish on its own */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer(`no answer from ${what} in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** An order call held to the time limit: unanswered, it says so rather than failing outright */
function timedOrder(work: Promise<LiveResult>, ms: number): Promise<LiveResult> {
  return within(work, ms, "the broker").catch((error: unknown) => {
    if (error instanceof NoAnswer) {
      return { ok: false as const, error: `No answer from the broker in ${Math.round(ms / 1000)} s; it may still have gone through`, unanswered: true };
    }
    throw error;
  });
}

/** The account's handle with every call held to the time limits */
function timedHandle(handle: AccountHandle, limits: TimeLimits): AccountHandle {
  const read = <T>(work: Promise<T>) => within(work, limits.readMs, handle.account.name);
  const order = (work: Promise<LiveResult>) => timedOrder(work, limits.orderMs);
  return {
    account: handle.account,
    state: (symbol, fresh) => read(handle.state(symbol, fresh)),
    fills: (symbol) => read(handle.fills(symbol)),
    place: (request) => order(handle.place(request)),
    modify: (orderId, price, symbol, qty) => order(handle.modify(orderId, price, symbol, qty)),
    closeSome: (symbol, qty) => order(handle.closeSome(symbol, qty)),
    cancel: (orderId) => order(handle.cancel(orderId)),
    flatten: (symbol) => order(handle.flatten(symbol)),
    cancelAll: (symbol) => order(handle.cancelAll(symbol)),
    flattenAll: () => order(handle.flattenAll()),
  };
}

/**
 * The login an account belongs to: its accounts are read one after another (Tradovate limits requests per login),
 * those of different logins at the same time, so one broker answering slowly holds up no other
 */
export function loginOf(account: string): string {
  const [venue, user] = account.split(":");
  return venue === "tradovate" ? `${venue}:${user}` : venue;
}

export interface Venue {
  /** The account, once it is known to be the trader's and able to trade; throws otherwise */
  handle(account: string): Promise<AccountHandle>;
}

const MAX_EVENTS = 40;
/** Passes close-at-pass tries to close an account before it gives up and asks for a hand */
const PASS_CLOSE_TRIES = 3;
/** A thought is a few lines, and a trade holds plenty of them */
const MAX_THOUGHT = 2_000;
const MAX_THOUGHTS = 200;
/** A just-placed order may take a moment to appear in the broker's list */
const PLACE_GRACE_MS = 6_000;
/** An order the broker did not answer may show up later still: how long its account is watched for it */
const UNANSWERED_GRACE_MS = 30_000;
/** How long after a fill the engine keeps trying to put its stop and target on the shared prices */
const ALIGN_WINDOW_MS = 30_000;

/** A pinned target needs a target to pin */
const hasTarget = (request: ArmRequest) => request.target !== null;
/** How long after a leg closes the engine keeps looking for the fills that give its P&L */
const RESULT_WINDOW_MS = 10 * 60_000;
/**
 * How often the watcher reads an account, by what its legs are doing, to
 * stay well inside ProjectX's 200 requests a minute (each read is two: the
 * position and the orders). Every pass (2 s) for anything just placed or
 * just filled, leg 1 while it rests, legs about to be placed, and a trade
 * that is closing; less often for a leg resting unfilled or holding with its
 * stop and target working at the broker.
 */
export interface Cadence {
  restingMs: number;
  /** Leg 1 holding: its exit closes the other legs */
  leaderHoldingMs: number;
  holdingMs: number;
}

export const CADENCE: Cadence = { restingMs: 4_000, leaderHoldingMs: 4_000, holdingMs: 8_000 };
/** Passes run every 2 s and not to the millisecond */
const READ_SLACK_MS = 500;
/** A read turned away for too many requests is only reported if the account stays unseen this long */
const QUIET_FAILURE_MS = 20_000;
/** How long legs 2 and 3 wait for their accounts to answer after leg 1 fills, before they are given up */
const DEEPER_WAIT_MS = 20_000;
/**
 * Equal division: how long after a leg is stopped the engine waits for the next leg to show filled at that price
 * before ending the trade (it rests at exactly the stop's price, so it normally fills on the same touch)
 */
const HANDOFF_MS = 10_000;
const TERMINAL: LegStatus[] = ["closed", "cancelled", "refused"];
const LIVE: ReadonlySet<string> = new Set(["armed", "active", "closing"]);

let sequence = 0;
const newId = (prefix: string, now: number) => `${prefix}-${now.toString(36)}-${(++sequence).toString(36)}`;


/** The contract a leg trades on its account: the mini it went in as (option C), else the idea's market */
const legSymbol = (idea: Idea, leg: IdeaLeg): string => leg.symbol ?? idea.symbol;

/** A trade's accounts and every contract it may use: its market, its mini when minis are on, and each leg's own */
const engineTradeOf = (idea: Idea): EngineTrade => ({
  accounts: [...new Set(idea.legs.map((l) => l.account))],
  symbols: [...new Set([idea.symbol, ...(idea.minis && MINI_OF[idea.symbol] ? [MINI_OF[idea.symbol]] : []), ...idea.legs.map((l) => legSymbol(idea, l))])],
});

export class RiskSyncEngine {
  constructor(
    private readonly venue: Venue,
    private readonly store: IdeaStore,
    private readonly now: () => number = Date.now,
    private readonly shared: Shared = { ideas: null, queue: Promise.resolve() },
    private readonly cadence: Cadence = CADENCE,
    private readonly limits: TimeLimits = TIME_LIMITS,
  ) {
    shared.ideas ??= store.load();
    shared.checked ??= {};
  }

  /** The account, its handle held to the time limits */
  private async handleOf(account: string): Promise<AccountHandle> {
    return timedHandle(await within(this.venue.handle(account), this.limits.readMs, "the account"), this.limits);
  }

  /** When each running trade's accounts were last read, by trade id */
  checkedAt(): Record<string, number> {
    const checked = this.shared.checked ?? {};
    return Object.fromEntries(this.ideas.filter((i) => LIVE.has(i.status) && checked[i.id] !== undefined).map((i) => [i.id, checked[i.id]]));
  }

  /** When the watcher last read each trade's accounts, and since when a read has been failing and why */
  private readAt = new Map<string, number>();
  /** Accounts whose last read came from a pushed picture: reading them costs nothing, so they are read every pass */
  private pushed = new Set<string>();
  private failing = new Map<string, { since: number; message: string; rateLimited: boolean }>();

  private get ideas(): Idea[] {
    return this.shared.ideas ?? [];
  }

  private set ideas(ideas: Idea[]) {
    this.shared.ideas = ideas;
  }

  list(): Idea[] {
    return this.ideas;
  }

  /** Runs one change at a time, so a click and the watcher never trip over each other. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.shared.queue.then(work, work);
    this.shared.queue = next.catch(() => {});
    return next;
  }

  private save(): void {
    this.store.save(this.ideas);
  }

  private event(idea: Idea, text: string, tone: "info" | "warn" | "bad" = "info"): void {
    idea.events = [...idea.events, { at: this.now(), text, tone }].slice(-MAX_EVENTS);
  }

  private find(id: string): Idea {
    const idea = this.ideas.find((i) => i.id === id);
    if (!idea) throw new Error("That Risk-Sync trade is no longer listed.");
    return idea;
  }

  /**
   * A trade that is still running, for the trader's actions on it. A click
   * confirmed after the trade finished (say, a Flatten sheet left open while
   * the stop hit) must not touch its accounts or rewrite how it ended.
   */
  private running(id: string): Idea | string {
    const idea = this.find(id);
    return LIVE.has(idea.status) ? idea : `That trade had already finished (${idea.status}), so nothing was sent.`;
  }

  // ── Arming ──

  arm(request: ArmRequest): Promise<RiskSyncResult<{ idea: Idea }>> {
    return this.exclusive(() => this.armNow(request));
  }

  private async armNow(request: ArmRequest): Promise<RiskSyncResult<{ idea: Idea }>> {
    const info = describeSymbol(request.symbol);
    // Minis where they fit (option C): the market's mini, when it has one
    const miniSymbol = request.minis ? (MINI_OF[request.symbol] ?? null) : null;
    const sizing = sizeRiskSync({
      mini: miniSymbol ? describeSymbol(miniSymbol) : null,
      info,
      side: request.side,
      entry1: request.entry,
      stop: request.stop,
      target: request.target,
      riskPerAccount: request.riskPerAccount,
      buffer: request.buffer,
      slots: request.slots,
      limits: request.limits,
      placement: request.placement,
      style: request.style,
    });
    const blocking = sizing.flags.find((f) => f.level === "error");
    if (blocking) return { ok: false, error: blocking.message };

    // A paper leg 1's made-up fill must never send real legs 2 and 3
    const keys = request.slots.flatMap((slot) => (slot ? [slot.primary, ...slot.followers] : []));
    const paper = keys.filter(isPaperAccount).length;
    if (paper > 0 && paper < keys.length) {
      return { ok: false, error: "A Risk-Sync trade is either all paper accounts or all real ones. Take the paper accounts out, or use only paper." };
    }

    // Every account must be the trader's, able to trade, and flat in the symbol
    const handles = new Map<string, AccountHandle>();
    for (const leg of sizing.legs) {
      let handle: AccountHandle;
      try {
        handle = await this.handleOf(leg.account);
      } catch (error) {
        return { ok: false, error: `Leg ${leg.slot}: ${error instanceof Error ? error.message : "account not available"}` };
      }
      // Flat is checked with the broker itself, not a pushed picture: in the market, and in its mini when minis may be used
      for (const symbol of miniSymbol ? [request.symbol, miniSymbol] : [request.symbol]) {
        let state: LiveState;
        try {
          state = await handle.state(symbol, true);
        } catch (error) {
          return { ok: false, error: `${handle.account.name}: ${error instanceof Error ? error.message : "could not be read"}. Nothing was sent.` };
        }
        if (state.position || state.orders.some((o) => !o.waiting)) {
          return {
            ok: false,
            error: `${handle.account.name} already has a ${symbol} position or working orders. Risk-Sync needs every account flat in ${symbol} first.`,
          };
        }
      }
      handles.set(leg.account, handle);
    }

    const at = this.now();
    const idea: Idea = {
      id: newId("rs", at),
      symbol: request.symbol,
      side: request.side,
      stop: request.stop,
      target: request.target,
      riskPerAccount: request.riskPerAccount,
      buffer: request.buffer,
      slots: request.slots,
      limits: request.limits,
      leaderType: request.leaderType,
      createdAt: at,
      status: "armed",
      legs: sizing.legs.map((leg) => ({
        id: newId("leg", at),
        slot: leg.slot,
        account: leg.account,
        accountName: handles.get(leg.account)!.account.name,
        role: leg.role,
        entry: leg.entry,
        contracts: leg.contracts,
        ...(leg.symbol ? { symbol: leg.symbol } : {}),
        ...(leg.stop !== request.stop ? { stop: leg.stop } : {}),
        status: "waiting" as LegStatus,
        orderId: null,
        placedAt: null,
        fillPrice: null,
        error: null,
      })),
      events: [],
      warnings: [],
      paper: paper > 0,
      ...(request.plan && (request.plan.grade || request.plan.thesis || request.plan.kind) ? { plan: request.plan } : {}),
      ...(request.bias !== undefined ? { bias: request.bias } : {}),
      ...(request.structure ? { structure: request.structure } : {}),
      ...(request.wide ? { wide: true as const } : {}),
      ...(request.placement && !isThirds(request.placement) ? { placement: request.placement } : {}),
      ...(request.style && request.style !== "building" ? { style: request.style } : {}),
      ...(request.targetR && hasTarget(request) ? { targetR: request.targetR } : {}),
      ...(miniSymbol ? { minis: true as const } : {}),
      firstStop: request.stop,
      ...(request.autoBe ? { autoBe: { ...request.autoBe } } : {}),
    };

    // Leg 1 goes first; if its own account refuses, nothing else is sent. The trade's accounts are held from the mirror
    // meanwhile (engineHolds.ts): the trade is only recorded once these orders are out
    const release = idea.paper ? () => {} : holdWhileArming(engineTradeOf(idea));
    try {
      const leaders = idea.legs.filter((l) => l.slot === 1);
      for (const leg of leaders) {
        await this.place(idea, leg, handles.get(leg.account)!, request.leaderType, request.entry);
        if (leg.role === "primary" && leg.status === "refused") {
          return { ok: false, error: `Leg 1 was refused, so nothing else was sent: ${leg.error}` };
        }
      }
      this.event(
        idea,
        `Armed ${idea.side} ${idea.symbol}${idea.style ? ` (${RISK_STYLE_NAMES[idea.style].toLowerCase()})` : ""}: ${idea.legs.every((l) => l.slot === 1) ? "" : "leg 1 "}${request.leaderType === "market" ? "at market" : `${request.leaderType} ${request.entry}`}, stop ${idea.stop}${idea.target !== null ? `, target ${idea.target}` : ""}.${idea.legs.every((l) => l.slot === 1) ? "" : " Legs 2 and 3 go in when leg 1 fills."}`,
      );
      this.ideas = [idea, ...this.ideas];
      this.save();
      return { ok: true, idea };
    } finally {
      // Recorded (the running trade now says it) or refused: either way the arming hold is done
      release();
    }
  }

  /** The real trades running now, for the mirror to leave their accounts alone */
  engineTrades(): EngineTrade[] {
    return this.ideas.filter((idea) => !idea.paper && LIVE.has(idea.status)).map(engineTradeOf);
  }

  /** Sends one leg's entry with its stop and target attached. */
  private async place(
    idea: Idea,
    leg: IdeaLeg,
    handle: AccountHandle,
    type: "market" | "limit" | "stop",
    reference: number,
  ): Promise<void> {
    const result = await handle
      .place({
        account: leg.account,
        symbol: legSymbol(idea, leg),
        side: orderSide(idea.side),
        qty: leg.contracts,
        type,
        price: type === "market" ? undefined : leg.entry,
        reference: type === "market" ? reference : leg.entry,
        stopPrice: leg.stop ?? idea.stop,
        targetPrice: idea.target ?? undefined,
      })
      .catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : "no answer" }));
    leg.placedAt = this.now();
    if (result.ok) {
      leg.status = "resting";
      leg.orderId = result.orderId ?? null;
      leg.error = null;
    } else if ("unanswered" in result && result.unanswered) {
      // It may be working at the broker: watched as resting with no order id until its order or position shows up
      leg.status = "resting";
      leg.orderId = null;
      leg.error = null;
      this.event(idea, `${leg.accountName} (leg ${leg.slot}): ${result.error}. Watching the account for it.`, "warn");
    } else {
      leg.status = "refused";
      leg.error = result.error;
      this.event(idea, `${leg.accountName} (leg ${leg.slot}) refused: ${result.error}`, "bad");
    }
  }

  // ── Watching ──

  /** One pass over every live idea. Called every couple of seconds. */
  tick(): Promise<void> {
    const pending = (idea: Idea) => idea.legs.some((l) => this.awaitingResult(l));
    if (!this.ideas.some((i) => LIVE.has(i.status) || pending(i))) return Promise.resolve();
    // A pass already waiting its turn will see everything this one would
    if (this.shared.waiting) return this.shared.waiting;
    const pass = this.exclusive(async () => {
      this.shared.waiting = null;
      for (const idea of this.ideas.filter((i) => LIVE.has(i.status))) await this.watch(idea);
      // A finished trade's last legs may still be waiting for their fills to be read
      for (const idea of this.ideas.filter((i) => !LIVE.has(i.status) && pending(i))) await this.collectResults(idea);
      this.save();
    });
    this.shared.waiting = pass;
    // A pass that failed is not waiting any more either
    void pass.catch(() => {}).finally(() => {
      if (this.shared.waiting === pass) this.shared.waiting = null;
    });
    return pass;
  }

  /** A leg that has closed and whose P&L has not been read from its fills yet */
  private awaitingResult(leg: IdeaLeg): boolean {
    return leg.status === "closed" && leg.fillPrice !== null && leg.pnl === undefined;
  }

  /** Reads what each closed leg made, for the legs still waiting. */
  private async collectResults(idea: Idea): Promise<void> {
    for (const leg of idea.legs.filter((l) => this.awaitingResult(l))) {
      const handle = await this.handleOf(leg.account).catch(() => null);
      if (handle) await this.recordResult(idea, leg, handle);
      if (leg.pnl === undefined && this.now() - (leg.closedAt ?? 0) > RESULT_WINDOW_MS) {
        leg.pnl = null;
        this.event(idea, `${leg.accountName} (leg ${leg.slot}): its P&L could not be read from the account's fills`, "warn");
      }
    }
  }

  /**
   * A closed leg's P&L and average exit, from its account's fills since the
   * leg was placed. The accounts are Risk-Sync's alone and flat when armed,
   * so those fills are this leg's. Left unset (to try again) until the
   * closing fills show up.
   */
  private async recordResult(idea: Idea, leg: IdeaLeg, handle: AccountHandle): Promise<void> {
    const since = (leg.placedAt ?? idea.createdAt) - 5_000;
    const symbol = legSymbol(idea, leg);
    const closing = await this.closingFills(handle, symbol, since);
    if (!closing.length) return;
    const qty = closing.reduce((sum, e) => sum + e.qty, 0);
    leg.pnl = Math.round(closing.reduce((sum, e) => sum + (e.pnl ?? 0), 0) * 100) / 100;
    leg.exitPrice = closing.reduce((sum, e) => sum + e.price * e.qty, 0) / qty;
  }

  /** The fills that took contracts off in a market since a moment, each with what it made; none while they cannot be read */
  private async closingFills(handle: AccountHandle, symbol: string, since: number) {
    const fills = await handle.fills(symbol).catch(() => null);
    if (!fills) return [];
    const mine = fills
      .filter((f) => f.time >= since)
      .map((f) => ({ id: f.id, orderId: "", symbol, side: f.side, qty: f.qty, price: f.price, time: f.time }));
    return readExecutions(mine, describeSymbol(symbol)).executions.filter((e) => e.pnl !== null);
  }

  private accountsOf(idea: Idea): string[] {
    return [...new Set(idea.legs.map((l) => l.account))];
  }

  private readKey(idea: Idea, account: string): string {
    return `${idea.id} ${account}`;
  }

  /** Reads every account in the trade from the broker itself: for the trader's actions, which must see all of it now */
  private read(idea: Idea): Promise<Map<string, { handle: AccountHandle; state: LiveState } | null>> {
    return this.readAccounts(idea, this.accountsOf(idea), true);
  }

  /**
   * An account changed (ProjectX pushed an order, position or fill): the
   * watcher reads it on its next pass whatever its schedule.
   */
  nudge(account: string): void {
    for (const key of [...this.readAt.keys()]) if (key.endsWith(` ${account}`)) this.readAt.delete(key);
  }

  /** Reads the accounts the watcher is due to look at (see Cadence), except those already read this pass */
  private readDue(idea: Idea, except: ReadonlySet<string> = new Set()): Promise<Map<string, { handle: AccountHandle; state: LiveState } | null>> {
    const due = this.accountsOf(idea).filter((account) => {
      if (except.has(account)) return false;
      const scheduled = this.readEvery(idea, account);
      if (scheduled === null) return false;
      const every = this.pushed.has(this.readKey(idea, account)) ? 0 : scheduled;
      const last = this.readAt.get(this.readKey(idea, account));
      return last === undefined || this.now() - last >= every - READ_SLACK_MS;
    });
    return this.readAccounts(idea, due);
  }

  /** How often the watcher reads an account in this trade: 0 every pass, null not at all */
  private readEvery(idea: Idea, account: string): number | null {
    const leader = idea.legs.find((l) => l.slot === 1 && l.role === "primary")!;
    // Closing, or legs 2 and 3 going on after leg 1's fill: every account, every pass, until done
    if (idea.status === "closing" || (idea.status === "armed" && leader.status === "filled")) return 0;
    // Equal division handing over from a stopped leg to the next: every account, every pass, until decided
    if (this.handingOver(idea)) return 0;
    let every: number | null = null;
    const sooner = (ms: number) => (every = every === null ? ms : Math.min(every, ms));
    for (const leg of idea.legs.filter((l) => l.account === account)) {
      if (leg.status === "waiting") {
        // Placed once leg 1 fills; nothing to see before then
      } else if (leg.placedAt !== null && this.now() - leg.placedAt < PLACE_GRACE_MS) {
        sooner(0);
      } else if (leg.status === "resting") {
        // An order the broker did not answer is looked for every pass
        sooner(leg === leader || leg.orderId === null ? 0 : this.cadence.restingMs);
      } else if (leg.status === "filled") {
        // In equal division whichever leg is in decides what happens next, as leg 1 does otherwise
        const leads = leg === leader || (idea.style === "equal" && leg.role === "primary");
        sooner(leg.checkExitsUntil ? 0 : leads ? this.cadence.leaderHoldingMs : this.cadence.holdingMs);
      }
      // Closed, cancelled or refused: nothing left to watch
    }
    return every;
  }

  private async readAccounts(
    idea: Idea,
    accounts: string[],
    fresh = false,
  ): Promise<Map<string, { handle: AccountHandle; state: LiveState } | null>> {
    const seen = new Map<string, { handle: AccountHandle; state: LiveState } | null>();
    const read = async (account: string) => {
      const key = this.readKey(idea, account);
      try {
        const handle = await this.handleOf(account);
        // The account's leg's contract: the mini it went in as, else the idea's market
        const leg = idea.legs.find((l) => l.account === account);
        const state = await handle.state(leg ? legSymbol(idea, leg) : idea.symbol, fresh);
        seen.set(account, { handle, state });
        this.readAt.set(key, this.now());
        this.failing.delete(key);
        if (state.pushed) this.pushed.add(key);
        else if (!fresh) this.pushed.delete(key);
      } catch (error) {
        seen.set(account, null);
        const failure = {
          since: this.failing.get(key)?.since ?? this.now(),
          message: error instanceof Error ? error.message : "no answer",
          rateLimited: (error as { rateLimited?: unknown } | null)?.rateLimited === true,
        };
        this.failing.set(key, failure);
      }
    };
    const logins = new Map<string, string[]>();
    for (const account of accounts) logins.set(loginOf(account), [...(logins.get(loginOf(account)) ?? []), account]);
    await Promise.all(
      [...logins.values()].map(async (list) => {
        for (const account of list) await read(account);
      }),
    );
    // In the order asked for, whichever login answered first
    const ordered = new Map(accounts.filter((a) => seen.has(a)).map((a) => [a, seen.get(a)!] as const));
    seen.clear();
    for (const [account, value] of ordered) seen.set(account, value);
    // Too many requests passes on the next read, so it is only mentioned if it lasts; anything else at once
    idea.warnings = this.accountsOf(idea).flatMap((account) => {
      const failure = this.failing.get(this.readKey(idea, account));
      if (!failure || (failure.rateLimited && this.now() - failure.since < QUIET_FAILURE_MS)) return [];
      const name = idea.legs.find((l) => l.account === account)!.accountName;
      return [`Cannot see ${name}: ${failure.message}`];
    });
    return seen;
  }

  /** Whether a resting leg's order has had time to show in its broker's list: longer for one the broker did not answer */
  private settled(leg: IdeaLeg): boolean {
    return leg.placedAt === null || this.now() - leg.placedAt > (leg.orderId === null ? UNANSWERED_GRACE_MS : PLACE_GRACE_MS);
  }

  /** A resting leg's entry among the account's working orders; one the broker did not answer is taken from them */
  private working(idea: Idea, leg: IdeaLeg, state: LiveState): boolean {
    if (leg.orderId === null) {
      const order = state.orders.find((o) => !o.waiting && o.side === orderSide(idea.side) && !idea.legs.some((l) => l !== leg && l.orderId === o.id));
      if (!order) return false;
      leg.orderId = order.id;
      this.event(idea, `${leg.accountName} (leg ${leg.slot}): its order is working at the broker`);
    }
    return state.orders.some((o) => o.id === leg.orderId && !o.waiting);
  }

  /** Whether this state would end the leg: a resting entry gone without a fill, or a filled leg now flat */
  private ends(idea: Idea, leg: IdeaLeg, state: LiveState): boolean {
    const sign = idea.side === "long" ? 1 : -1;
    const held = state.position !== null && Math.sign(state.position.qty) === sign;
    if (leg.status === "filled") return !held;
    if (leg.status !== "resting" || held) return false;
    return !this.working(idea, leg, state) && this.settled(leg);
  }

  /**
   * The entry fills of a resting leg whose order is gone with the account flat: it filled and was out again between
   * two reads. Null when there are none, undefined when the fills could not be read.
   */
  private async filledUnseen(idea: Idea, leg: IdeaLeg, handle: AccountHandle): Promise<{ price: number; at: number } | null | undefined> {
    const fills = await handle.fills(legSymbol(idea, leg)).catch(() => undefined);
    if (!fills) return undefined;
    const since = (leg.placedAt ?? idea.createdAt) - 5_000;
    const entries = fills.filter((f) => f.time >= since && f.side === orderSide(idea.side));
    if (entries.length === 0) return null;
    const qty = entries.reduce((sum, f) => sum + f.qty, 0);
    return { price: entries.reduce((sum, f) => sum + f.price * f.qty, 0) / qty, at: Math.min(...entries.map((f) => f.time)) };
  }

  /** Works out each leg's state from its account's position and orders. */
  private async update(idea: Idea, leg: IdeaLeg, seen: { handle: AccountHandle; state: LiveState }): Promise<void> {
    const { state } = seen;
    const sign = idea.side === "long" ? 1 : -1;
    const held = state.position && Math.sign(state.position.qty) === sign ? state.position : null;
    if (leg.status === "resting") {
      if (held) {
        leg.status = "filled";
        leg.fillPrice = held.avgPrice;
        leg.filledAt = this.now();
        leg.checkExitsUntil = this.now() + ALIGN_WINDOW_MS;
        this.event(idea, `${leg.accountName} (leg ${leg.slot}) filled ${Math.abs(held.qty)} at ${held.avgPrice}`);
        return;
      }
      if (!this.working(idea, leg, state) && this.settled(leg)) {
        // Gone and flat: filled and out again between two reads, or taken down without a fill
        const unseen = await this.filledUnseen(idea, leg, seen.handle);
        if (unseen) {
          leg.status = "closed";
          leg.fillPrice = unseen.price;
          leg.filledAt = unseen.at;
          leg.closedAt = this.now();
          this.event(idea, `${leg.accountName} (leg ${leg.slot}) filled at ${unseen.price} and was out again before this app saw it`, "warn");
          return;
        }
        leg.status = "cancelled";
        this.event(
          idea,
          `${leg.accountName} (leg ${leg.slot}) entry is no longer working${unseen === undefined ? " (its fills could not be read to check it never filled)" : ""}`,
          "warn",
        );
      }
    } else if (leg.status === "filled" && !held) {
      leg.status = "closed";
      leg.closedAt = this.now();
      this.event(idea, `${leg.accountName} (leg ${leg.slot}) is flat`);
    }
  }

  private async watch(idea: Idea): Promise<void> {
    const accounts = await this.readDue(idea);
    // Read, or held to the time limit and shown as not seen: the card says how long ago this was
    this.shared.checked = { ...this.shared.checked, [idea.id]: this.now() };
    // The accounts left unread this pass, read now that something needs them all
    const readTheRest = async () => {
      for (const [account, seen] of await this.readDue(idea, new Set(accounts.keys()))) accounts.set(account, seen);
    };
    // A pushed picture can show an order gone a moment before the position that replaced it, so
    // before a leg is called cancelled or closed its account is read from the broker itself
    for (const [account, seen] of [...accounts]) {
      if (!seen?.state.pushed || !idea.legs.some((leg) => leg.account === account && this.ends(idea, leg, seen.state))) continue;
      accounts.set(account, (await this.readAccounts(idea, [account], true)).get(account) ?? null);
    }
    for (const leg of idea.legs) {
      const seen = accounts.get(leg.account);
      if (seen) await this.update(idea, leg, seen);
    }
    await this.handOverLeads(idea, accounts);
    this.pinTarget(idea);
    this.keepFirstTarget(idea);
    // Closed legs' accounts are no longer read, so their fills are asked for directly
    await this.collectResults(idea);
    // Not while closing: those orders are about to go
    if (idea.status === "armed" || idea.status === "active") {
      for (const leg of idea.legs) {
        const seen = accounts.get(leg.account);
        if (seen && leg.status === "filled" && leg.checkExitsUntil) await this.alignExits(idea, leg, seen);
      }
      await this.fitScaled(idea, accounts);
      await this.autoBreakEven(idea);
      await this.closeAtPass(idea);
      // Its last account closed at its pass mark: the trade is ending, read again on the next pass
      if (idea.status !== "armed" && idea.status !== "active") return;
    }
    const leader = idea.legs.find((l) => l.slot === 1 && l.role === "primary")!;
    // Decisions about the whole idea wait until leg 1's account can be read (in equal division, once leg 1 has done its
    // part, the legs after it decide)
    const equalOn = idea.style === "equal" && idea.status === "active";
    if (!equalOn && !accounts.get(leader.account)) return;

    if (equalOn) {
      await this.equalStep(idea, accounts, readTheRest);
    } else if (idea.status === "armed") {
      if (leader.status === "filled") {
        await readTheRest();
        await this.placeDeeperLegs(idea, accounts);
      } else if (leader.status === "closed") {
        // Filled and out again between two reads
        this.event(idea, "Leg 1 filled and exited before the other legs went in: closing the trade", "warn");
        idea.status = "closing";
        await readTheRest();
        await this.stopLegs(idea, accounts, true);
      } else if (TERMINAL.includes(leader.status)) {
        this.event(idea, "Leg 1 never filled, so the trade is called off", "warn");
        await this.stopLegs(idea, accounts, false);
        idea.status = "cancelled";
      }
    } else if (idea.status === "active" && leader.status === "closed") {
      this.event(idea, "Leg 1 has exited: closing the other legs");
      idea.status = "closing";
      await readTheRest();
      await this.stopLegs(idea, accounts, true);
    } else if (idea.status === "closing") {
      // Keep closing anything that is still open
      await this.stopLegs(idea, accounts, true);
    }

    if (idea.legs.every((l) => TERMINAL.includes(l.status)) && idea.status !== "cancelled") {
      idea.status = idea.legs.some((l) => l.status === "closed") ? "closed" : "cancelled";
      this.event(idea, idea.status === "closed" ? "All legs are flat. Trade finished." : "Trade called off.");
    }
  }

  /** An account whose stop or target could not be cut after contracts came off it: tried again each pass until it fits */
  private async fitScaled(idea: Idea, accounts: Map<string, { handle: AccountHandle; state: LiveState } | null>): Promise<void> {
    for (const leg of idea.legs) {
      const seen = accounts.get(leg.account);
      const qty = seen?.state.position?.qty ?? 0;
      if (!seen || !leg.scaledOut || leg.status !== "filled" || qty === 0) continue;
      const covered = exitsOf(seen.state.orders, qty).stops.reduce((n, o) => n + o.qty, 0);
      if (!oversized(seen.state.orders, qty) && covered >= Math.abs(qty)) continue;
      const problem = await holdExitsToSize(seen.handle, legSymbol(idea, leg), leg.stop ?? idea.stop).catch(() => "no answer");
      if (!problem) this.event(idea, `${leg.accountName} (leg ${leg.slot}): its stop and target cut to the ${Math.abs(qty)} it holds`);
    }
  }

  /**
   * A leg's lead account out while another account of the same leg is still in it (3 Dec 2026: Tradeify, leg
   * 1's lead, was closed outside the app at 10:12 and the engine flattened Topstep with it; at 10:14 Tradeify's market
   * order went without a fill while Topstep filled, and the trade was called off with Topstep left short and unwatched).
   * Every decision reads a leg's lead (`role` "primary"), so the lead passes to the account still in: one filled first,
   * else one still resting. A leg is out only once every account in it is, and never filled only if none did. Each
   * account keeps its own stop and target at its broker, so a real stop or target still takes the others out. The new
   * lead is read fresh at once, as followers are read less often and may already be out too.
   */
  private async handOverLeads(
    idea: Idea,
    accounts: Map<string, { handle: AccountHandle; state: LiveState } | null>,
  ): Promise<void> {
    if (idea.status !== "armed" && idea.status !== "active") return;
    for (const lead of idea.legs.filter((l) => l.role === "primary")) {
      if (!TERMINAL.includes(lead.status)) continue;
      const others = idea.legs.filter((l) => l.slot === lead.slot && l.role === "follower");
      const next = others.find((l) => l.status === "filled") ?? others.find((l) => l.status === "resting");
      if (!next) continue;
      lead.role = "follower";
      next.role = "primary";
      this.event(
        idea,
        `${lead.accountName} (leg ${lead.slot}) is ${lead.status === "closed" ? "out" : "not in"} while ${next.accountName} is ${next.status === "filled" ? "still in" : "still resting"}: ${next.accountName} leads leg ${next.slot} now`,
        "warn",
      );
      const fresh = (await this.readAccounts(idea, [next.account], true)).get(next.account);
      if (fresh) {
        accounts.set(next.account, fresh);
        await this.update(idea, next, fresh);
      }
    }
  }

  /**
   * A target pinned at R (`targetR`, 12 Oct 2026: 1R is the usual target, and a market entry fills a tick or two from the
   * price it was armed at): once leg 1 fills, the shared target is set at that many R of its actual fill against the
   * stop, once; every filled leg's target is then put there (alignExits), and later the target is the trader's to move
   */
  private pinTarget(idea: Idea): void {
    if (!idea.targetR || idea.targetSetAt || idea.target === null) return;
    const leader = idea.legs.find((l) => l.slot === 1 && l.role === "primary");
    if (!leader || leader.fillPrice === null || (leader.status !== "filled" && leader.status !== "closed")) return;
    const tick = describeSymbol(idea.symbol).tickSize;
    const target = targetAtR(roundToTick(leader.fillPrice, tick), idea.stop, idea.targetR, tick);
    idea.targetSetAt = this.now();
    if (Math.abs(target - idea.target) < tick / 2) return;
    this.event(idea, `Target set at ${idea.targetR}R of leg 1's fill (${leader.fillPrice}): ${target}, from ${idea.target}`);
    idea.target = target;
    for (const leg of idea.legs) if (leg.status === "filled") leg.checkExitsUntil = this.now() + ALIGN_WINDOW_MS;
  }

  /** The target as leg 1 went in, kept once, so the journal can tell a target left alone from one moved (22 Dec 2026) */
  private keepFirstTarget(idea: Idea): void {
    if (idea.firstTarget !== undefined || idea.target === null) return;
    const leader = idea.legs.find((l) => l.slot === 1 && l.fillPrice !== null);
    // Already moved since it went in: a trade running from before this was kept
    if (!leader || idea.moves?.some((m) => m.target !== undefined && m.at > (leader.filledAt ?? 0))) return;
    idea.firstTarget = idea.target;
  }

  /**
   * Puts a newly filled leg's stop and target on the shared prices.
   *
   * TopstepX only takes a stop and target as tick distances from the fill, so
   * a leg that fills away from the price it was sent at (a market order's
   * slippage, a limit filled better) gets both shifted by the same amount.
   * Tradovate and paper take exact prices, so theirs already match and
   * nothing is sent. This runs only in the moments after a fill: a level the
   * trader moves at the broker later is left alone.
   */
  private async alignExits(
    idea: Idea,
    leg: IdeaLeg,
    seen: { handle: AccountHandle; state: LiveState },
  ): Promise<void> {
    const tick = describeSymbol(idea.symbol).tickSize;
    const exits = seen.state.orders.filter((o) => o.side === exitSide(idea.side) && !o.waiting);
    const levels = [
      ["stop", leg.stop ?? idea.stop],
      ["target", idea.target],
    ] as const;
    const problems: string[] = [];
    for (const [name, level] of levels) {
      if (level === null) continue;
      const order = exits.find((o) => o.type === (name === "stop" ? "stop" : "limit"));
      if (!order || order.price === null) {
        // The broker may not list a filled entry's stop and target for a moment
        problems.push(`its ${name} order was not found`);
        continue;
      }
      if (Math.abs(order.price - level) < tick / 2) continue;
      const result = await seen.handle
        .modify(order.id, level, legSymbol(idea, leg))
        .catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : "no answer" }));
      if (result.ok) {
        this.event(idea, `${leg.accountName} (leg ${leg.slot}): moved its ${name} from ${order.price} to ${leg.stop !== undefined && name === "stop" ? "its" : "the shared"} ${name}, ${level}`);
      } else {
        problems.push(`its ${name} is at ${order.price}, not ${leg.stop !== undefined && name === "stop" ? "its" : "the shared"} ${level}, and could not be moved (${result.error})`);
      }
    }
    if (problems.length === 0) {
      leg.checkExitsUntil = null;
    } else if (this.now() >= leg.checkExitsUntil!) {
      leg.checkExitsUntil = null;
      this.event(idea, `${leg.accountName} (leg ${leg.slot}): ${problems.join("; ")}. Check it at the broker.`, "bad");
    }
  }

  /** Once leg 1 fills, legs 2 and 3 go in at thirds from its actual fill toward the stop. */
  private async placeDeeperLegs(
    idea: Idea,
    accounts: Map<string, { handle: AccountHandle; state: LiveState } | null>,
  ): Promise<void> {
    const info = describeSymbol(idea.symbol);
    const leader = idea.legs.find((l) => l.slot === 1 && l.role === "primary")!;
    const fill = roundToTick(leader.fillPrice ?? leader.entry, info.tickSize);
    // At the trader's placement (even thirds unless they placed the legs), measured from the actual fill
    const entries = legEntries(fill, idea.stop, info.tickSize, idea.placement);
    const stops = legStops(entries, idea.stop, idea.legs.map((l) => l.slot), idea.style);
    if (idea.style === "equal") {
      // Leg 1's own stop is leg 2's entry from its actual fill, a tick or so from where it was armed: moved there now
      for (const leg of idea.legs.filter((l) => l.slot === 1 && l.stop !== undefined && l.stop !== stops[0])) {
        leg.stop = stops[0];
        if (leg.status === "filled") leg.checkExitsUntil = Math.max(leg.checkExitsUntil ?? 0, this.now() + ALIGN_WINDOW_MS);
      }
    }
    let unreached = 0;
    for (const leg of idea.legs.filter((l) => l.slot > 1 && l.status === "waiting")) {
      const seen = accounts.get(leg.account);
      leg.entry = entries[leg.slot - 1];
      if (idea.style === "equal" && stops[leg.slot - 1] !== idea.stop) leg.stop = stops[leg.slot - 1];
      else delete leg.stop;
      this.sizeLeg(info, idea, leg, sizingDistance(idea.style, leg.slot, [fill, entries[1], entries[2]], stops, idea.stop));
      if (!seen) {
        // A read turned away (too many requests, a blip) is tried again on the next pass, for a while
        if (this.now() - (leader.filledAt ?? 0) < DEEPER_WAIT_MS) {
          unreached += 1;
          continue;
        }
        leg.status = "refused";
        leg.error = "Account could not be reached after leg 1 filled.";
        this.event(idea, `${leg.accountName} (leg ${leg.slot}) could not be placed: account not reachable`, "bad");
        continue;
      }
      if (leg.contracts < 1) {
        leg.status = "refused";
        leg.error = "Too close to the stop for one contract.";
        continue;
      }
      await this.place(idea, leg, seen.handle, "limit", leg.entry);
    }
    if (unreached) return;
    idea.status = "active";
    const placed = idea.legs.filter((l) => l.slot > 1 && l.orderId !== null).map((l) => `leg ${l.slot} ${l.contracts}${l.symbol ? ` ${l.symbol}` : ""} at ${l.entry}`);
    this.event(idea, `Leg 1 filled at ${fill}. ${placed.length ? `Placed ${placed.join(", ")}.` : "No deeper legs to place."}`);
  }

  /**
   * Sizes a leg at a distance to the stop: its account's own dollars (or the idea's), held to its cap, in the market's
   * mini where it fits when the idea uses minis (option C); sets the leg's contracts and contract
   */
  private sizeLeg(info: SymbolInfo, idea: Idea, leg: IdeaLeg, distance: number): void {
    const sized = sizeIdeaAccount(info, idea, leg.account, distance);
    leg.contracts = sized.contracts;
    if (sized.mini) leg.symbol = sized.mini;
    else delete leg.symbol;
  }


  /** Equal division: a leg that has done its part (closed) with the next leg not yet in, and the next one still resting */
  private handingOver(idea: Idea): boolean {
    if (idea.style !== "equal" || idea.status !== "active") return false;
    const primaries = idea.legs.filter((l) => l.role === "primary");
    if (primaries.some((l) => l.status === "filled")) return false;
    const last = primaries.filter((l) => l.status === "closed").sort((a, b) => b.slot - a.slot)[0];
    return Boolean(last && primaries.some((l) => l.slot > last.slot && l.status === "resting"));
  }

  /**
   * Equal division once leg 1 has filled: while a leg is in, its own stop and target are at its broker and nothing is
   * decided. Once it is out, the next leg is either in (it rests at that leg's stop, so it fills on the same touch) and
   * the trade goes on, or the trade ends: the leg reached the target, it was the last, or the next did not fill within
   * HANDOFF_MS of it being stopped (or stopped at break-even, away from the next entry).
   */
  private async equalStep(
    idea: Idea,
    accounts: Map<string, { handle: AccountHandle; state: LiveState } | null>,
    readTheRest: () => Promise<void>,
  ): Promise<void> {
    const primaries = idea.legs.filter((l) => l.role === "primary").sort((a, b) => a.slot - b.slot);
    if (primaries.some((l) => l.status === "filled")) return;
    const last = primaries.filter((l) => l.status === "closed").at(-1);
    if (!last) return;
    const next = primaries.find((l) => l.slot > last.slot && l.status === "resting");
    const end = async (text: string, tone: "info" | "warn" = "info") => {
      this.event(idea, text, tone);
      idea.status = "closing";
      await readTheRest();
      await this.stopLegs(idea, accounts, true);
    };
    if (!next) return end(`Leg ${last.slot} is out and no leg is left: closing the trade`);
    if (typeof last.pnl === "number" && last.pnl > 0) return end(`Leg ${last.slot} reached the target: closing the rest`);
    if (this.now() - (last.closedAt ?? 0) < HANDOFF_MS) return;
    // Read the next leg from its broker before giving up on it
    const fresh = (await this.readAccounts(idea, [next.account], true)).get(next.account);
    if (fresh) {
      await this.update(idea, next, fresh);
      accounts.set(next.account, fresh);
    }
    if (next.status === "filled") {
      this.event(idea, `Leg ${last.slot} was stopped and leg ${next.slot} took over at ${next.fillPrice}`);
      return;
    }
    // In and out again unseen: the next pass carries on from it
    if (next.status === "closed") return;
    return end(`Leg ${last.slot} is out and leg ${next.slot} did not fill at its price, so the trade ends`, "warn");
  }

  /**
   * Cancels every leg that has not filled and, if `close`, closes every leg
   * that has. Leg 1's account is also cleared of leftover orders: TopstepX
   * leaves a closed position's stop and target working.
   */
  private async stopLegs(
    idea: Idea,
    accounts: Map<string, { handle: AccountHandle; state: LiveState } | null>,
    close: boolean,
  ): Promise<void> {
    for (const leg of idea.legs) {
      const seen = accounts.get(leg.account);
      if (leg.status === "waiting") {
        leg.status = "cancelled";
        continue;
      }
      if (!seen) continue;
      if (leg.status === "resting" && leg.orderId) {
        const result = await seen.handle.cancel(leg.orderId).catch(() => ({ ok: false as const, error: "no answer" }));
        if (result.ok) leg.status = "cancelled";
        else this.event(idea, `Could not cancel ${leg.accountName} (leg ${leg.slot}): ${result.error}`, "bad");
      } else if (close && (leg.status === "filled" || (leg.status === "closed" && seen.state.orders.length > 0))) {
        const result = await seen.handle.flatten(legSymbol(idea, leg)).catch(() => ({ ok: false as const, error: "no answer" }));
        if (!result.ok) this.event(idea, `Could not close ${leg.accountName} (leg ${leg.slot}): ${result.error}`, "bad");
      }
    }
  }

  // ── The trader's own actions ──

  /** Cancels the legs that have not filled; filled legs keep running. */
  cancelUnfilled(id: string): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const accounts = await this.read(idea);
      for (const leg of idea.legs.filter((l) => l.status === "waiting" || l.status === "resting")) {
        const seen = accounts.get(leg.account);
        if (leg.status === "waiting") leg.status = "cancelled";
        else if (seen && leg.orderId) {
          const result = await seen.handle.cancel(leg.orderId).catch(() => ({ ok: false as const, error: "no answer" }));
          if (result.ok) leg.status = "cancelled";
        }
      }
      this.event(idea, "Cancelled the legs that had not filled");
      await this.watch(idea);
      this.save();
      return { ok: true };
    });
  }

  /** Closes the whole trade: cancels unfilled legs and flattens filled ones. */
  flatten(id: string): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const accounts = await this.read(idea);
      idea.status = idea.legs.some((l) => l.status === "filled") ? "closing" : "cancelled";
      this.event(idea, "Flatten: closing every leg");
      await this.stopLegs(idea, accounts, true);
      this.save();
      return { ok: true };
    });
  }

  /**
   * Closes one account's part of the trade (8 Dec 2026, a user: an evaluation that passes mid-trade can be taken out
   * while the other accounts run on to the target): its resting legs are cancelled and its filled legs flattened, the
   * trade going on without it. A leg's lead closed this way hands the leg to a follower still in (handOverLeads) on the
   * pass that follows. Refused when it is the only account still in its leg 1, or in the trade, as the engine would then
   * read leg 1 out and close everything: Flatten does that and says so.
   */
  closeAccount(id: string, account: string): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const result = await this.closeAccountNow(idea, account, "by hand");
      if (result.ok) {
        // Read it fresh on the next pass, so its leg is seen flat and its lead handed over at once
        this.readAt.delete(this.readKey(idea, account));
        await this.watch(idea);
      }
      this.save();
      return result;
    });
  }

  /** The close itself, for the trader's click and for close-at-pass inside a pass */
  private async closeAccountNow(idea: Idea, account: string, why: "by hand" | "at its pass mark"): Promise<RiskSyncResult> {
    {
      const block = closeBlock(idea, account);
      if (block) return { ok: false, error: block.text };
      const own = idea.legs.filter((l) => l.account === account);
      const name = own[0].accountName;
      const seen = (await this.readAccounts(idea, [account], true)).get(account);
      if (!seen) return { ok: false, error: `Cannot reach ${name} right now.` };
      for (const leg of own) {
        if (leg.status === "waiting") {
          leg.status = "cancelled";
        } else if (leg.status === "resting" && leg.orderId) {
          const result = await seen.handle.cancel(leg.orderId).catch(() => ({ ok: false as const, error: "no answer" }));
          if (!result.ok) return { ok: false, error: `Could not cancel ${name} (leg ${leg.slot}): ${result.error}` };
          leg.status = "cancelled";
        } else if (leg.status === "filled") {
          const result = await seen.handle.flatten(legSymbol(idea, leg)).catch(() => ({ ok: false as const, error: "no answer" }));
          if (!result.ok) return { ok: false, error: `Could not close ${name} (leg ${leg.slot}): ${result.error}` };
        }
      }
      this.event(idea, `${name} closed ${why}; the trade goes on with its other accounts`);
      return { ok: true };
    }
  }

  /**
   * Takes part of the trade off (16 Dec 2026, scaling out from the chart): half, or one contract, on every account in a
   * position, each account's stop and target cut to what it has left (trading/scaleOut.ts) and the rest running on. An
   * account holding one contract keeps it, as closing it would take the account out; legs still resting stay as they are.
   */
  scaleOut(id: string, part: "half" | "one"): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      if (idea.status === "closing") return { ok: false, error: "The trade is closing." };
      const filled = idea.legs.filter((l) => l.status === "filled");
      if (!filled.length) return { ok: false, error: "No account is in a position yet." };
      const going = filled.filter((l) => l.contracts >= 2);
      if (!going.length) return { ok: false, error: "Every account holds one contract: Flatten closes them." };
      const problems: string[] = [];
      // Accounts of one login one after another, different logins at the same time, as they are read
      const logins = new Map<string, IdeaLeg[]>();
      for (const leg of going) logins.set(loginOf(leg.account), [...(logins.get(loginOf(leg.account)) ?? []), leg]);
      await Promise.all(
        [...logins.values()].map(async (legs) => {
          for (const leg of legs) {
            const qty = part === "half" ? Math.floor(leg.contracts / 2) : 1;
            const symbol = legSymbol(idea, leg);
            const handle = await this.handleOf(leg.account).catch(() => null);
            if (!handle) {
              problems.push(`${leg.accountName}: cannot be reached`);
              continue;
            }
            const result = await takeOff(handle, symbol, qty).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : "no answer" }));
            // What it holds is read back whatever the answer, as the contracts can be off with the stop still to cut
            const now = await handle.state(symbol, true).catch(() => null);
            const left = now?.position ? Math.abs(now.position.qty) : result.ok ? leg.contracts - qty : leg.contracts;
            if (left > 0 && left < leg.contracts) {
              leg.scaledOut = (leg.scaledOut ?? 0) + leg.contracts - left;
              leg.contracts = left;
              // What came off is the account's now: its pass mark is that much nearer
              const closing = await this.closingFills(handle, symbol, (leg.placedAt ?? idea.createdAt) - 5_000);
              const banked = Math.round(closing.reduce((sum, e) => sum + (e.pnl ?? 0), 0) * 100) / 100;
              const rule = idea.passClose?.[leg.account];
              if (closing.length && rule && !rule.doneAt) rule.balance += banked - (leg.banked ?? 0);
              if (closing.length) leg.banked = banked;
            }
            this.readAt.delete(this.readKey(idea, leg.account));
            if (!result.ok) problems.push(`${leg.accountName}: ${result.error}`);
          }
        }),
      );
      const kept = filled.length - going.length;
      this.event(idea, `Took ${part === "half" ? "half" : "one contract"} off ${going.length} account${going.length === 1 ? "" : "s"}${kept ? `; ${kept} with one contract kept it` : ""}`, problems.length ? "warn" : "info");
      for (const problem of problems) this.event(idea, problem, "bad");
      this.save();
      return problems.length ? { ok: false, error: problems.join(" · ") } : { ok: true };
    });
  }

  // ── Close at pass (8 Dec 2026, part 3 of the pass line) ──

  /** Switches closing an account at its pass mark on (the plan and balance the card read) or off, on a running trade */
  setPassClose(id: string, account: string, rule: PassClose | null): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const own = idea.legs.filter((l) => l.account === account);
      if (!own.length) return { ok: false, error: "That account is not in this trade." };
      const name = own[0].accountName;
      const rules = { ...idea.passClose };
      if (rule) {
        const read = passOfRule(idea, account, describeSymbol(idea.symbol), rule);
        if (!read) return { ok: false, error: `${name} has no pass mark to read (no plan with a goal).` };
        // The consistency rule: making what the mark needs would put today over its share, so no price passes it today
        if (read.held) return { ok: false, error: heldText(read) };
        // Alone on leg 1 with another account in a position: its close would close them too, so it is never set
        const block = closeBlock(idea, account);
        if (block?.kind === "others") return { ok: false, error: `${name} is the only account still in leg 1 and another account is in a position, so closing it at its mark would close them too. Use Flatten when you want the trade closed.` };
        if (block?.kind === "out") return { ok: false, error: block.text };
        rules[account] = { ...rule };
        const where = read.price !== null ? ` at ${read.price}` : read.reached ? " now, as it is already there" : " once its legs fill";
        this.event(idea, `${name} closes by itself at its ${read.goal.label} mark${where}${block?.kind === "ends" ? ", which ends the trade: no other account is in a position" : ""}`);
      } else {
        delete rules[account];
        this.event(idea, `${name} no longer closes at its pass mark by itself`);
      }
      if (Object.keys(rules).length) idea.passClose = rules;
      else delete idea.passClose;
      this.save();
      return { ok: true };
    });
  }

  /** The close-at-pass rules still waiting on a trade: not done, their account still holding or waiting on something */
  private passWaiting(idea: Idea): [string, PassClose][] {
    if (!LIVE.has(idea.status) || !idea.passClose) return [];
    const inPlay = new Set(idea.legs.filter((l) => l.status === "filled" || l.status === "resting" || l.status === "waiting").map((l) => l.account));
    return Object.entries(idea.passClose).filter(([account, rule]) => !rule.doneAt && inPlay.has(account));
  }

  /** The price reached an account's pass mark: it is closed now, a few passes tried before the engine gives up */
  private async closeAtPass(idea: Idea): Promise<void> {
    for (const [account, rule] of this.passWaiting(idea)) {
      if (!rule.seenAt) continue;
      const name = idea.legs.find((l) => l.account === account)?.accountName ?? account;
      // The last account in a position (15 Dec 2026): its close is the trade's end, entries still resting cancelled.
      // It gave up here until then, so an evaluation alone on leg 1 rode past its pass mark.
      if (closeBlock(idea, account)?.kind === "ends") {
        const accounts = await this.read(idea);
        if (!accounts.get(account)) {
          rule.tries = (rule.tries ?? 0) + 1;
          if (rule.tries >= PASS_CLOSE_TRIES) {
            rule.doneAt = this.now();
            this.event(idea, `Close at pass gave up on ${name}: it cannot be reached. Close it by hand.`, "bad");
          }
          continue;
        }
        rule.doneAt = this.now();
        idea.status = idea.legs.some((l) => l.status === "filled") ? "closing" : "cancelled";
        this.event(idea, `${name} closed at its pass mark; it was the last account in a position, so the trade ends`);
        await this.stopLegs(idea, accounts, true);
        return;
      }
      const result = await this.closeAccountNow(idea, account, "at its pass mark");
      if (result.ok) {
        rule.doneAt = this.now();
        this.readAt.delete(this.readKey(idea, account));
        continue;
      }
      rule.tries = (rule.tries ?? 0) + 1;
      if (rule.tries >= PASS_CLOSE_TRIES) {
        rule.doneAt = this.now();
        this.event(idea, `Close at pass gave up on ${name}: ${result.error} Close it by hand.`, "bad");
      } else {
        this.event(idea, `Close at pass could not close ${name} yet: ${result.error}`, "warn");
      }
    }
  }

  /**
   * Moves the shared stop and/or target on every leg. Filled legs have their
   * working stop or target order moved. Resting legs are cancelled and placed
   * again at the same entry with the new levels, re-sized so each still risks
   * the same dollars, or just cancelled if the new stop is past their entry.
   * Legs still waiting on leg 1 use the new levels when they are placed.
   *
   * Equal division (24 Oct 2026, chosen with break-even): a leg with a stop of its own keeps the tighter
   * of it and the new shared stop, so the shared stop moved past a leg still to go in cancels that leg, as in building
   * (it was refused before). That is how break-even takes the risk off: the leg in moves its stop to its fill and the
   * legs after it are cancelled.
   */
  reprice(id: string, change: { stop?: number; target?: number }, by: MoveBy = "hand"): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const result = await this.repriceNow(idea, change, by);
      this.save();
      return result;
    });
  }

  private async repriceNow(idea: Idea, change: { stop?: number; target?: number }, by: MoveBy): Promise<RiskSyncResult> {
    const info = describeSymbol(idea.symbol);
    const tick = info.tickSize;
    const sign = idea.side === "long" ? 1 : -1;
    const stop = change.stop === undefined ? idea.stop : roundToTick(change.stop, tick);
    const target = change.target === undefined ? idea.target : roundToTick(change.target, tick);
    if (!(stop > 0) || (target !== null && !(target > 0))) return { ok: false, error: "Enter a price." };
    if (target !== null && sign * (target - stop) <= 0) {
      return { ok: false, error: `A ${idea.side}'s target must be ${idea.side === "long" ? "above" : "below"} its stop.` };
    }
    /** A leg's own stop after the move: the tighter of its own and the new shared one; none once that is the shared */
    const ownAfter = (leg: IdeaLeg): number | undefined => {
      if (leg.stop === undefined) return undefined;
      const tighter = sign > 0 ? Math.max(leg.stop, stop) : Math.min(leg.stop, stop);
      return Math.abs(tighter - stop) < tick / 2 ? undefined : tighter;
    };
    const accounts = await this.read(idea);
    const problems: string[] = [];
    const leaderFill = idea.legs.find((l) => l.slot === 1 && l.role === "primary")?.fillPrice ?? null;
    for (const leg of idea.legs) {
      const seen = accounts.get(leg.account);
      const own = ownAfter(leg);
      const stopBefore = leg.stop ?? idea.stop;
      const stopAfter = own ?? stop;
      if (leg.status === "waiting") {
        // Placed later from leg 1's fill toward the stop in force then; one the new stop is past never goes in
        if (sign * (leg.entry - stop) <= 0 && idea.status === "active") leg.status = "cancelled";
        else if (change.stop !== undefined) {
          if (own === undefined) delete leg.stop;
          else leg.stop = own;
        }
        continue;
      }
      if (leg.status === "filled") {
        if (!seen) {
          problems.push(`${leg.accountName}: cannot be reached`);
          continue;
        }
        const exits = seen.state.orders.filter((o) => o.side === exitSide(idea.side) && !o.waiting);
        const stopMoves = change.stop !== undefined && Math.abs(stopAfter - stopBefore) >= tick / 2;
        let stopMoved = !stopMoves;
        for (const [level, kind] of [
          [stopMoves ? stopAfter : null, "stop"],
          [change.target === undefined ? null : target, "limit"],
        ] as const) {
          if (level === null) continue;
          const order = exits.find((o) => o.type === kind);
          if (!order) {
            problems.push(`${leg.accountName}: no ${kind === "stop" ? "stop" : "target"} order to move`);
            continue;
          }
          const result = await seen.handle.modify(order.id, level, legSymbol(idea, leg));
          if (!result.ok) problems.push(`${leg.accountName}: ${result.error}`);
          else if (kind === "stop") stopMoved = true;
        }
        if (stopMoved && change.stop !== undefined) {
          if (own === undefined) delete leg.stop;
          else leg.stop = own;
        }
      } else if (leg.status === "resting" && seen && leg.orderId) {
        const cancelled = await seen.handle.cancel(leg.orderId).catch(() => ({ ok: false as const, error: "no answer" }));
        if (!cancelled.ok) {
          problems.push(`${leg.accountName}: could not take the old order down (${cancelled.error})`);
          continue;
        }
        if (sign * (leg.entry - stop) <= 0) {
          leg.status = "cancelled";
          this.event(idea, `${leg.accountName} (leg ${leg.slot}) cancelled: the new stop is past its entry`, "warn");
          continue;
        }
        if (change.stop !== undefined) {
          if (own === undefined) delete leg.stop;
          else leg.stop = own;
        }
        const distance =
          idea.style === "decreasing" && leg.slot > 1 && leaderFill !== null ? Math.abs(leaderFill - stop) : Math.abs(leg.entry - (leg.stop ?? stop));
        this.sizeLeg(info, idea, leg, distance);
        if (leg.contracts < 1) {
          leg.status = "cancelled";
          continue;
        }
        const previous = { stop: idea.stop, target: idea.target };
        idea.stop = stop;
        idea.target = target;
        // Leg 1 goes back in the way it first went; deeper legs are always limits
        const type = leg.slot === 1 && idea.leaderType !== "market" ? idea.leaderType : "limit";
        await this.place(idea, leg, seen.handle, type, leg.entry);
        idea.stop = previous.stop;
        idea.target = previous.target;
      }
    }
    idea.stop = stop;
    idea.target = target;
    // A target moved by the trader is theirs from then on: a pin at R waiting on leg 1's fill no longer sets it
    if (change.target !== undefined && idea.targetR && !idea.targetSetAt) idea.targetSetAt = this.now();
    idea.moves = [
      ...(idea.moves ?? []),
      { at: this.now(), ...(change.stop !== undefined ? { stop } : {}), ...(change.target !== undefined && target !== null ? { target } : {}), by },
    ];
    const who = by === "auto" ? "Auto break-even: moved" : by === "be" ? "Break-even: moved" : "Moved";
    this.event(
      idea,
      `${who} ${change.stop !== undefined ? `stop to ${stop}` : ""}${change.stop !== undefined && change.target !== undefined ? " and " : ""}${change.target !== undefined ? `target to ${target}` : ""}${problems.length ? ` (${problems.length} problem${problems.length === 1 ? "" : "s"})` : ""}`,
      problems.length ? "warn" : "info",
    );
    for (const problem of problems) this.event(idea, problem, "bad");
    return problems.length ? { ok: false, error: problems.join(" · ") } : { ok: true };
  }

  /**
   * Moves leg 1's resting entry (24 Oct 2026): every leg 1 account's order is taken down and placed again at the new
   * price the way it first went (limit or stop), re-sized to the same dollars as arming would; legs 2 and 3 still go in
   * from leg 1's fill. Only while leg 1 rests, and never for a market entry.
   */
  moveEntry(id: string, entry: number): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      const info = describeSymbol(idea.symbol);
      const sign = idea.side === "long" ? 1 : -1;
      const price = roundToTick(entry, info.tickSize);
      const lead = idea.legs.find((l) => l.slot === 1 && l.role === "primary");
      if (idea.status !== "armed" || idea.leaderType === "market" || lead?.status !== "resting" || !lead.orderId) {
        return { ok: false, error: "Only a resting leg 1 can be moved." };
      }
      if (sign * (price - idea.stop) <= 0) return { ok: false, error: `A ${idea.side}'s entry must be ${idea.side === "long" ? "above" : "below"} its stop.` };
      if (idea.target !== null && sign * (idea.target - price) <= 0) {
        return { ok: false, error: `A ${idea.side}'s entry must be ${idea.side === "long" ? "below" : "above"} its target.` };
      }
      const miniSymbol = idea.minis ? (MINI_OF[idea.symbol] ?? null) : null;
      const sizing = sizeRiskSync({
        mini: miniSymbol ? describeSymbol(miniSymbol) : null,
        info,
        side: idea.side,
        entry1: price,
        stop: idea.stop,
        target: idea.target,
        riskPerAccount: idea.riskPerAccount,
        buffer: idea.buffer,
        slots: idea.slots,
        limits: idea.limits,
        placement: idea.placement,
        style: idea.style,
      });
      const blocking = sizing.flags.find((f) => f.level === "error");
      if (blocking) return { ok: false, error: blocking.message };
      const accounts = await this.read(idea);
      const problems: string[] = [];
      // A target pinned at R goes with the entry until leg 1's fill sets it
      if (idea.targetR && !idea.targetSetAt && idea.target !== null) idea.target = targetAtR(price, idea.stop, idea.targetR, info.tickSize);
      for (const leg of idea.legs) {
        const sized = sizing.legs.find((l) => l.slot === leg.slot && l.account === leg.account);
        if (!sized) continue;
        if (leg.slot > 1) {
          // Where it would go from leg 1 at its new price; placed for real from leg 1's fill
          leg.entry = sized.entry;
          if (sized.stop !== idea.stop) leg.stop = sized.stop;
          else delete leg.stop;
          continue;
        }
        // A leg 1 account that never went in stays out
        if (leg.status !== "resting" || !leg.orderId) continue;
        const seen = accounts.get(leg.account);
        if (!seen) {
          problems.push(`${leg.accountName}: cannot be reached`);
          continue;
        }
        const cancelled = await seen.handle.cancel(leg.orderId).catch(() => ({ ok: false as const, error: "no answer" }));
        if (!cancelled.ok) {
          problems.push(`${leg.accountName}: could not take the old order down (${cancelled.error})`);
          continue;
        }
        leg.entry = sized.entry;
        leg.contracts = sized.contracts;
        if (sized.symbol) leg.symbol = sized.symbol;
        else delete leg.symbol;
        if (sized.stop !== idea.stop) leg.stop = sized.stop;
        else delete leg.stop;
        await this.place(idea, leg, seen.handle, idea.leaderType, price);
      }
      idea.moves = [...(idea.moves ?? []), { at: this.now(), entry: price, by: "hand" }];
      this.event(idea, `Moved leg 1's entry to ${price}${problems.length ? ` (${problems.length} problem${problems.length === 1 ? "" : "s"})` : ""}`, problems.length ? "warn" : "info");
      for (const problem of problems) this.event(idea, problem, "bad");
      this.save();
      return problems.length ? { ok: false, error: problems.join(" · ") } : { ok: true };
    });
  }

  // ── Auto break-even ──

  /** Turns auto break-even on (or changes it) or off for a running trade */
  setAutoBe(id: string, rule: AutoBreakEven | null): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.running(id);
      if (typeof idea === "string") return { ok: false, error: idea };
      if (rule) idea.autoBe = { ...rule };
      else delete idea.autoBe;
      this.event(idea, rule ? `Auto break-even at ${rule.atR}R${rule.ticks ? ` +${rule.ticks} tick${rule.ticks === 1 ? "" : "s"}` : ""}` : "Auto break-even off");
      this.save();
      return { ok: true };
    });
  }

  /** Auto break-even and close at pass cannot see the market's prices: each trade waiting on them says so */
  autoBeBlind(symbol: string, why: string): Promise<void> {
    return this.exclusive(async () => {
      for (const idea of this.ideas.filter((i) => i.symbol === symbol && LIVE.has(i.status))) {
        if (idea.autoBe && !idea.autoBe.doneAt) this.event(idea, `Auto break-even can't see ${symbol}'s prices (${why}); move the stop by hand`, "bad");
        if (this.passWaiting(idea).length) this.event(idea, `Close at pass can't see ${symbol}'s prices (${why}); close the account by hand`, "bad");
      }
      this.save();
    });
  }

  /** The markets whose prices auto break-even or close at pass is waiting on */
  autoBeSymbols(): string[] {
    return [
      ...new Set(this.ideas.filter((i) => LIVE.has(i.status) && ((i.autoBe && !i.autoBe.doneAt) || this.passWaiting(i).length > 0)).map((i) => i.symbol)),
    ];
  }

  /**
   * A trade in the market: a trade whose auto break-even trigger it reaches is marked, and the next pass moves the
   * stop. True when one was marked, so the caller can bring that pass forward.
   */
  onPrice(symbol: string, price: number): boolean {
    let marked = false;
    const d = (idea: Idea) => (idea.side === "long" ? 1 : -1);
    for (const idea of this.ideas) {
      if (idea.symbol !== symbol || !LIVE.has(idea.status)) continue;
      const rule = idea.autoBe;
      if (rule && !rule.doneAt && !rule.seenAt) {
        const trigger = autoBeTrigger(idea, rule);
        if (trigger !== null && d(idea) * (price - trigger) >= 0) {
          rule.seenAt = this.now();
          marked = true;
        }
      }
      // Close at pass: an account whose filled legs carry it to its mark at this price (or one already there) is marked
      for (const [account, pass] of this.passWaiting(idea)) {
        if (pass.seenAt) continue;
        const read = passOfRule(idea, account, describeSymbol(idea.symbol), pass);
        if (!read || (read.price === null && !read.reached)) continue;
        if (read.reached || d(idea) * (price - read.price!) >= 0) {
          pass.seenAt = this.now();
          marked = true;
        }
      }
    }
    return marked;
  }

  /** Auto break-even's trigger was reached: the stop goes to break-even once, through the trader's own move */
  private async autoBreakEven(idea: Idea): Promise<void> {
    const rule = idea.autoBe;
    if (!rule || !rule.seenAt || rule.doneAt) return;
    const tick = describeSymbol(idea.symbol).tickSize;
    const be = breakEvenStop(idea, tick, rule.ticks);
    // No leg in for a moment (equal division handing over): the next pass tries again
    if ("error" in be) return;
    rule.doneAt = this.now();
    const leg = idea.legs.find((l) => l.slot === be.slot && l.role === "primary")!;
    if ((idea.side === "long" ? 1 : -1) * (stopNow(idea, leg) - be.stop) >= 0) {
      this.event(idea, "Auto break-even: the stop was already there");
      return;
    }
    const result = await this.repriceNow(idea, { stop: be.stop }, "auto");
    if (!result.ok) this.event(idea, "Auto break-even could not move every stop: check the broker", "bad");
  }

  /** Removes a finished trade from the list. */
  /**
   * Keeps a thought with the trade, stamped with its phase: before leg 1
   * fills, during, or after it finished (while it is still listed).
   */
  think(id: string, request: ThoughtRequest): Promise<RiskSyncResult<{ thought: Thought }>> {
    return this.exclusive(async () => {
      const idea = this.find(id);
      const text = request.text.trim().slice(0, MAX_THOUGHT);
      if (!text && !request.mood) return { ok: false, error: "Write a thought first." };
      const at = this.now();
      const thought: Thought = {
        id: newId("th", at),
        at,
        text,
        ...(request.mood ? { mood: request.mood } : {}),
        phase: idea.status === "armed" ? "before" : LIVE.has(idea.status) ? "during" : "after",
        price: request.price ?? null,
        openPnl: request.openPnl ?? null,
        openR: request.openR ?? null,
      };
      idea.thoughts = [...(idea.thoughts ?? []), thought].slice(-MAX_THOUGHTS);
      this.save();
      return { ok: true, thought };
    });
  }

  /**
   * Sets the trade's grade and why, or changes them: given on the arm card, or
   * right after a market entry, and any time while the trade is listed.
   */
  setPlan(id: string, plan: TradePlan): Promise<RiskSyncResult<{ plan: TradePlan }>> {
    return this.exclusive(async () => {
      const idea = this.find(id);
      const next: TradePlan = {
        ...(plan.grade ? { grade: plan.grade } : {}),
        ...(plan.thesis?.trim() ? { thesis: plan.thesis.trim().slice(0, MAX_THOUGHT) } : {}),
        ...(plan.kind ? { kind: plan.kind } : {}),
      };
      if (next.grade || next.thesis || next.kind) idea.plan = next;
      else delete idea.plan;
      this.save();
      return { ok: true, plan: next };
    });
  }

  /** Takes back a thought, e.g. one typed into the wrong trade. */
  unthink(id: string, thoughtId: string): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.find(id);
      idea.thoughts = (idea.thoughts ?? []).filter((t) => t.id !== thoughtId);
      this.save();
      return { ok: true };
    });
  }

  dismiss(id: string): Promise<RiskSyncResult> {
    return this.exclusive(async () => {
      const idea = this.find(id);
      if (LIVE.has(idea.status)) return { ok: false, error: "Finish or flatten the trade first." };
      this.ideas = this.ideas.filter((i) => i.id !== id);
      this.save();
      return { ok: true };
    });
  }
}
