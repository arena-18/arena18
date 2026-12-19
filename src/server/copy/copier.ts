import fs from "node:fs";
import path from "node:path";
import { orderActions, positionActions, scaledPosition, type CopyAction, type CopyMarket, type Follower, type Link } from "@/lib/copy/mirror";
import type { LiveAccount, LiveState } from "@/lib/trading/live";
import { dataFile } from "../dataDir";
import { getProjectX } from "../projectx";
import { readConfig } from "../projectx/config";
import { accountBoard, liveAccounts, tradableAccount, type AccountHandle } from "../trading";
import { liveTradingOn, TRADING_OFF } from "../trading/guard";
import { engineTrading } from "../trading/engineHolds";

// Server only. Copy trading (5 Dec 2026): one leader account watched here, every trade it takes copied to the
// followers at their multipliers, whether it was placed in this app or in the broker's own platform, and whether or not a
// page is open. The rules are src/lib/copy/mirror.ts; this reads the accounts, sends what they say, and keeps the twins
// it placed (`links`) and the leader's position it last copied (`copied`) in .data/copier.json, so a restart carries on.
// It sends real orders, so it runs only with LIVE_TRADING on.

const FILE = dataFile("copier.json");
const PASS_MS = 2_000;
const SOON_MS = 150;
const LOG_KEEP = 60;
/**
 * How long after the Risk-Sync engine was last seen trading an account in a market the mirror goes on leaving it alone
 * there: the engine closes its accounts at about the moment the leader's position changes, and a follower's position
 * read a moment old would have the mirror "bring it back in step" with a market order
 */
const ENGINE_GRACE_MS = 60_000;

export interface CopyLogEntry {
  at: number;
  /** The follower, or "" for the copier itself */
  account: string;
  text: string;
  ok: boolean;
}

export interface CopierSettings {
  on: boolean;
  leader: string | null;
  followers: Follower[];
}

interface Saved extends CopierSettings {
  links: Link[];
  /** The leader's position in each market as last copied; absent is flat */
  copied: Record<string, number>;
  log: CopyLogEntry[];
}

interface Kept extends Saved {
  problem: string | null;
  checkedAt: number | null;
  timer?: ReturnType<typeof setInterval>;
  soon?: ReturnType<typeof setTimeout> | null;
  running?: Promise<void> | null;
  listening?: boolean;
  latest?: () => Promise<void>;
  /** "account|symbol" the engine was trading, and until when the mirror leaves each alone */
  engine?: Map<string, number>;
}

const store = globalThis as typeof globalThis & { __sinktradesCopier?: Kept };

const EMPTY: Saved = { on: false, leader: null, followers: [], links: [], copied: {}, log: [] };

function load(): Saved {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Saved>;
    return {
      on: data.on === true,
      leader: typeof data.leader === "string" ? data.leader : null,
      followers: Array.isArray(data.followers) ? data.followers : [],
      links: Array.isArray(data.links) ? data.links : [],
      copied: data.copied && typeof data.copied === "object" ? data.copied : {},
      log: Array.isArray(data.log) ? data.log : [],
    };
  } catch {
    return { ...EMPTY };
  }
}

function kept(): Kept {
  store.__sinktradesCopier ??= { ...load(), problem: null, checkedAt: null };
  return store.__sinktradesCopier;
}

function save(): void {
  const k = kept();
  const data: Saved = { on: k.on, leader: k.leader, followers: k.followers, links: k.links, copied: k.copied, log: k.log };
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const temporary = `${FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data));
    fs.renameSync(temporary, FILE);
  } catch (error) {
    console.error("[copier] could not save", error);
  }
}

function note(account: string, text: string, ok = true): void {
  const k = kept();
  k.log = [{ at: Date.now(), account, text, ok }, ...k.log].slice(0, LOG_KEEP);
  console.log(`[copier] ${account || "copier"}: ${text}`);
}

const marketOf = (state: Pick<LiveState, "position" | "orders">): CopyMarket => ({
  position: state.position?.qty ?? 0,
  // A stop or target waiting on an entry is not an order yet: it is copied once the entry fills and it is placed
  orders: state.orders.filter((o) => !o.waiting).map(({ id, side, qty, type, price }) => ({ id, side, qty, type, price })),
});

/**
 * Whether the Risk-Sync engine has this follower in this market (15 Dec 2026): a trade armed in the app is sized and
 * sent to each account by the engine, so the mirror neither twins the leader's orders there nor moves the follower's
 * position, until ENGINE_GRACE_MS after the engine lets go. Trades placed in the broker's own platform are mirrored as
 * ever.
 */
function engineHas(account: string, symbol: string, now = Date.now()): boolean {
  const k = kept();
  k.engine ??= new Map();
  const key = `${account}|${symbol}`;
  if (engineTrading(account, symbol)) {
    k.engine.set(key, now + ENGINE_GRACE_MS);
    return true;
  }
  const until = k.engine.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  k.engine.delete(key);
  return false;
}

/** The markets worth looking at: wherever the leader is, and wherever a twin or a copied position is left */
function marketsToRead(leader: Map<string, CopyMarket>): Set<string> {
  const k = kept();
  const symbols = new Set(leader.keys());
  for (const link of k.links) symbols.add(link.symbol);
  for (const [symbol, position] of Object.entries(k.copied)) if (position !== 0) symbols.add(symbol);
  return symbols;
}

async function leaderMarkets(account: LiveAccount): Promise<Map<string, CopyMarket>> {
  const board = await accountBoard(account);
  return new Map(board.map((m) => [m.symbol, marketOf(m)]));
}

async function send(handle: AccountHandle, action: CopyAction): Promise<boolean> {
  const k = kept();
  if (action.kind === "place") {
    const result = await handle.place({
      account: action.follower,
      symbol: action.symbol,
      side: action.side,
      qty: action.qty,
      type: action.type,
      price: action.price,
      reference: action.price,
    });
    if (result.ok && result.orderId) {
      k.links = [...k.links, { symbol: action.symbol, leaderOrder: action.leaderOrder, follower: action.follower, order: result.orderId }];
      note(action.follower, `${action.side === "buy" ? "Buy" : "Sell"} ${action.qty} ${action.symbol} ${action.type} ${action.price} placed`);
      return true;
    }
    note(action.follower, `Could not place ${action.side} ${action.qty} ${action.symbol} ${action.type}: ${result.ok ? "no order id" : result.error}`, false);
    return false;
  }
  if (action.kind === "modify") {
    const result = await handle.modify(action.order, action.price, action.symbol);
    note(action.follower, result.ok ? `${action.symbol} order moved to ${action.price}` : `Could not move the ${action.symbol} order: ${result.error}`, result.ok);
    return result.ok;
  }
  if (action.kind === "cancel") {
    const result = await handle.cancel(action.order);
    if (result.ok) k.links = k.links.filter((l) => !(l.follower === action.follower && l.order === action.order));
    note(
      action.follower,
      result.ok
        ? `${action.symbol} order cancelled (${action.why === "gone" ? "the leader's is gone" : "resized"})`
        : `Could not cancel the ${action.symbol} order: ${result.error}`,
      result.ok,
    );
    return result.ok;
  }
  // No stop or target goes with a copied market order, so the price they are measured from is never read
  const result = await handle.place({ account: action.follower, symbol: action.symbol, side: action.side, qty: action.qty, type: "market", reference: 1 });
  note(
    action.follower,
    result.ok
      ? `${action.side === "buy" ? "Bought" : "Sold"} ${action.qty} ${action.symbol} at market (${action.from} → ${action.to})`
      : `Could not ${action.side} ${action.qty} ${action.symbol} at market: ${result.error}`,
    result.ok,
  );
  return result.ok;
}

/** Drops twins whose leader order and own order are both gone */
function tidyLinks(leader: Map<string, CopyMarket>, followers: Map<string, Map<string, CopyMarket>>): void {
  const k = kept();
  k.links = k.links.filter((link) => {
    const leaderHas = leader.get(link.symbol)?.orders.some((o) => o.id === link.leaderOrder) ?? false;
    const twinHas =
      followers
        .get(link.follower)
        ?.get(link.symbol)
        ?.orders.some((o) => o.id === link.order) ?? true;
    return leaderHas || twinHas;
  });
}

/** One look at the leader and every follower, sending what the rules say */
async function pass(): Promise<void> {
  const k = kept();
  if (!k.on || !k.leader) return;
  if (!liveTradingOn()) {
    k.problem = TRADING_OFF;
    return;
  }
  const accounts = await liveAccounts();
  const leaderAccount = accounts.find((a) => a.key === k.leader);
  if (!leaderAccount) {
    k.problem = "The leader account is not signed in or not found.";
    return;
  }
  const leader = await leaderMarkets(leaderAccount);
  const symbols = marketsToRead(leader);
  const active = k.followers.filter((f) => f.on && f.key !== k.leader);
  const handles = new Map<string, AccountHandle>();
  const problems: string[] = [];
  for (const follower of active) {
    try {
      handles.set(follower.key, await tradableAccount(follower.key));
    } catch (error) {
      problems.push(`${follower.key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const read = async (fresh: boolean) => {
    const all = new Map<string, Map<string, CopyMarket>>();
    for (const [key, handle] of handles) {
      const markets = new Map<string, CopyMarket>();
      for (const symbol of symbols) markets.set(symbol, marketOf(await handle.state(symbol, fresh)));
      all.set(key, markets);
    }
    return all;
  };

  let followers = await read(false);
  let sent = false;
  // The followers the mirror acts on in a market: not one the Risk-Sync engine has there
  const mirrored = (symbol: string) => active.filter((f) => handles.has(f.key) && !engineHas(f.key, symbol));
  for (const symbol of symbols) {
    const actions = orderActions(
      symbol,
      leader.get(symbol) ?? { position: 0, orders: [] },
      mirrored(symbol).map((follower) => ({ follower, market: followers.get(follower.key)!.get(symbol)! })),
      k.links,
    );
    for (const action of actions) {
      await send(handles.get(action.follower)!, action);
      sent = true;
    }
  }

  // The position, read fresh once any cancel went through, so a twin filling meanwhile is never doubled
  const changed = [...symbols].filter((s) => (leader.get(s)?.position ?? 0) !== (k.copied[s] ?? 0));
  if (changed.length) {
    if (sent) followers = await read(true);
    for (const symbol of changed) {
      const position = leader.get(symbol)?.position ?? 0;
      const actions = positionActions(
        symbol,
        position,
        k.copied[symbol] ?? 0,
        mirrored(symbol).map((follower) => ({ follower, position: followers.get(follower.key)!.get(symbol)!.position })),
      );
      for (const action of actions) await send(handles.get(action.follower)!, action);
      if (position === 0) delete k.copied[symbol];
      else k.copied[symbol] = position;
      sent = true;
    }
  }

  tidyLinks(leader, followers);
  k.problem = problems.length ? problems.join(" · ") : null;
  k.checkedAt = Date.now();
  if (sent) save();
}

function run(): Promise<void> {
  const k = kept();
  k.running ??= pass()
    .catch((error: unknown) => {
      k.problem = `Could not read the accounts: ${error instanceof Error ? error.message : String(error)}`;
      console.error("[copier] pass failed", error);
    })
    .finally(() => {
      k.running = null;
    });
  return k.running;
}

function passSoon(): void {
  const k = kept();
  if (k.soon || !k.on) return;
  k.soon = setTimeout(() => {
    k.soon = null;
    void k.latest?.();
  }, SOON_MS);
}

/** One pass now, as the timer runs it; for tests */
export const copierPass = (): Promise<void> => run();

/** Stops the timer; for tests */
export function stopCopier(): void {
  const k = kept();
  if (k.timer) clearInterval(k.timer);
  if (k.soon) clearTimeout(k.soon);
  k.timer = undefined;
  k.soon = null;
}

/** Starts the copier (instrumentation.ts, and whenever it is switched on); passes only while on */
export function startCopier(): void {
  const k = kept();
  k.latest = run;
  k.timer ??= setInterval(() => {
    if (k.on) void k.latest?.();
  }, PASS_MS);
  if (!k.listening && !("missing" in readConfig())) {
    k.listening = true;
    getProjectX().user.onChange(() => passSoon());
  }
}

/**
 * Cancels the copier's twins that would open or add to a position (resting entries), for followers taken out or the
 * copier switched off: nothing would manage them after. Twins that close what a follower holds (its stop and target)
 * are left working, as are positions.
 */
async function cancelEntries(keys: string[]): Promise<void> {
  const k = kept();
  for (const key of keys) {
    const mine = k.links.filter((l) => l.follower === key);
    if (!mine.length) continue;
    let handle: AccountHandle;
    try {
      handle = await tradableAccount(key);
    } catch {
      continue;
    }
    for (const symbol of new Set(mine.map((l) => l.symbol))) {
      const state = await handle.state(symbol, true);
      const position = state.position?.qty ?? 0;
      for (const link of mine.filter((l) => l.symbol === symbol)) {
        const order = state.orders.find((o) => o.id === link.order);
        if (!order) continue;
        const opens = position === 0 || Math.sign(position) === (order.side === "buy" ? 1 : -1);
        if (!opens) continue;
        const result = await handle.cancel(order.id);
        note(key, result.ok ? `${symbol} entry cancelled (no longer copied)` : `Could not cancel the ${symbol} entry: ${result.error}`, result.ok);
      }
    }
    k.links = k.links.filter((l) => l.follower !== key);
  }
}

export interface CopierFollowerStatus extends Follower {
  name: string;
  found: boolean;
  /** Markets where the follower is not where the leader's position says it should be */
  outOfStep: { symbol: string; holds: number; should: number }[];
}

export interface CopierStatus extends CopierSettings {
  liveTrading: boolean;
  problem: string | null;
  checkedAt: number | null;
  leaderName: string | null;
  /** The leader's positions now */
  positions: { symbol: string; qty: number }[];
  followers: CopierFollowerStatus[];
  log: CopyLogEntry[];
  /** Every account that could lead or follow */
  accounts: { key: string; name: string; platform: string }[];
}

export async function copierStatus(): Promise<CopierStatus> {
  const k = kept();
  let accounts: LiveAccount[] = [];
  try {
    accounts = await liveAccounts();
  } catch {
    // Shown as not found
  }
  const named = new Map(accounts.map((a) => [a.key, a]));
  const leaderAccount = k.leader ? named.get(k.leader) : undefined;
  let leader = new Map<string, CopyMarket>();
  if (leaderAccount) {
    try {
      leader = await leaderMarkets(leaderAccount);
    } catch {
      // Left empty
    }
  }
  const positions = [...leader].filter(([, m]) => m.position !== 0).map(([symbol, m]) => ({ symbol, qty: m.position }));
  const followers: CopierFollowerStatus[] = [];
  for (const follower of k.followers) {
    const account = named.get(follower.key);
    const outOfStep: CopierFollowerStatus["outOfStep"] = [];
    if (account && follower.on && k.on) {
      try {
        const handle = await tradableAccount(follower.key);
        for (const symbol of marketsToRead(leader)) {
          const lead = leader.get(symbol)?.position ?? 0;
          // Only once the leader's position has been copied: in between a pass is on its way
          if (lead !== (k.copied[symbol] ?? 0)) continue;
          // In a trade the engine sized: not the leader's contracts times a multiplier, and not out of step
          if (engineHas(follower.key, symbol)) continue;
          const holds = (await handle.state(symbol)).position?.qty ?? 0;
          const should = scaledPosition(lead, follower);
          if (holds !== should) outOfStep.push({ symbol, holds, should });
        }
      } catch {
        // Read on the next look
      }
    }
    followers.push({ ...follower, name: account?.name ?? follower.key, found: !!account, outOfStep });
  }
  return {
    on: k.on,
    leader: k.leader,
    liveTrading: liveTradingOn(),
    problem: k.problem,
    checkedAt: k.checkedAt,
    leaderName: leaderAccount?.name ?? null,
    positions,
    followers,
    log: k.log,
    accounts: accounts.filter((a) => a.canTrade && a.venue !== "paper").map((a) => ({ key: a.key, name: a.name, platform: a.platform })),
  };
}

/** Saves the settings sent from Settings; switching on or changing the leader starts from the leader's position now */
export async function setCopier(next: CopierSettings): Promise<string | null> {
  const k = kept();
  if (next.on && !liveTradingOn()) return TRADING_OFF;
  if (next.on && !next.leader) return "Pick the leader account first.";
  if (next.on && !next.followers.some((f) => f.on && f.key !== next.leader)) return "Add a follower account first.";
  const keys = new Set(next.followers.map((f) => f.key));
  if (keys.size !== next.followers.length) return "An account is listed twice.";
  if (next.leader && keys.has(next.leader)) return "The leader cannot follow itself.";

  const fresh = next.on && (!k.on || next.leader !== k.leader);
  const stillOn = (key: string) => next.on && next.leader === k.leader && next.followers.some((f) => f.key === key && f.on);
  const leaving = [...new Set(k.links.map((l) => l.follower))].filter((key) => !stillOn(key));
  await cancelEntries(leaving);

  if (fresh) {
    const accounts = await liveAccounts();
    const leaderAccount = accounts.find((a) => a.key === next.leader);
    if (!leaderAccount) return "The leader account is not signed in or not found.";
    const leader = await leaderMarkets(leaderAccount);
    // A trade the leader is already in is not copied: followers come in on its next change
    k.copied = Object.fromEntries([...leader].filter(([, m]) => m.position !== 0).map(([s, m]) => [s, m.position]));
    k.links = [];
  }
  const was = k.on;
  k.on = next.on;
  k.leader = next.leader;
  k.followers = next.followers;
  if (was !== next.on) note("", next.on ? "Copying on" : "Copying off: followers' resting entries cancelled, positions and their stops left as they are");
  save();
  startCopier();
  passSoon();
  return null;
}
