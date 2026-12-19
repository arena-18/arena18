import fs from "node:fs";
import path from "node:path";
import { tripsFromFills, type BrokerTrip } from "@/lib/journal/tradovateTrips";
import type { BoardMarket } from "@/lib/trading/board";
import type { LiveAccount, LiveFill, LiveOrderRequest, LiveResult, LiveState } from "@/lib/trading/live";
import { getProjectX } from "../projectx";
import { readConfig } from "../projectx/config";
import { ProjectXTrading, type AttachedLevels } from "./projectx";
import { TradovateError } from "./tradovate/client";
import { emptyFillHistory, FillHistory, type FillHistoryData } from "./tradovate/history";
import { TradovateTrading, type SignedInLogin } from "./tradovate/trading";
import { dataFile } from "../dataDir";

// Server only. The venues this app can send real orders to: TopstepX through
// the official ProjectX API, and Tradovate (Lucid, Tradeify) through a login
// the trader makes in a Chrome window (see tradovate/signin.ts).

const ACCOUNT_LIST_MS = 30_000;

interface Venues {
  topstepx: ProjectXTrading | null;
  tradovate: TradovateTrading;
  accounts: { list: LiveAccount[]; at: number } | null;
}

/** What the trade routes can do with one account, whichever venue it is on. */
export interface AccountHandle {
  account: LiveAccount;
  /** `fresh` reads the broker itself, never a pushed picture: for the trader's actions and for confirming anything ending */
  state(symbol: string, fresh?: boolean): Promise<LiveState>;
  /** Recent fills in a symbol, for the chart's execution marks */
  fills(symbol: string): Promise<LiveFill[]>;
  place(request: LiveOrderRequest): Promise<LiveResult>;
  /** Moves a working order, and with `qty` sets its size */
  modify(orderId: string, price: number, symbol: string, qty?: number): Promise<LiveResult>;
  /** Closes `qty` of the position at market and nothing else: scaleOut.ts cuts the stop and targets after it */
  closeSome(symbol: string, qty: number): Promise<LiveResult>;
  cancel(orderId: string): Promise<LiveResult>;
  flatten(symbol: string): Promise<LiveResult>;
  cancelAll(symbol: string): Promise<LiveResult>;
  flattenAll(): Promise<LiveResult>;
}

export class TradingError extends Error {}

// In development the code reloads on every edit. Only data is kept across a
// reload (on globalThis): the Tradovate sign-ins, and the stop and target
// remembered for resting TopstepX entries. The objects that act on them are
// built again from the new code, so a change always takes effect. Keeping
// the objects themselves once left old code running after an edit, and a new
// action failed on it.
interface Kept {
  tradovateLogins: Map<string, SignedInLogin>;
  topstepxAttached: Map<number, AttachedLevels>;
  // Added later; filled in below so the kept object (and the sign-ins in it) survives
  tradovateFills?: FillHistoryData;
  fillTimer?: ReturnType<typeof setInterval>;
  /** The newest capture, which the timer runs, so an edit takes effect */
  captureLatest?: () => Promise<unknown>;
  capturing?: Promise<{ added: number; problems: string[] }> | null;
}
const store = globalThis as typeof globalThis & { __sinktradesTradingData?: Kept };
const kept: Kept = (store.__sinktradesTradingData ??= { tradovateLogins: new Map(), topstepxAttached: new Map() });

/** The contract the chart shows, so a Tradovate order goes to the same month. */
async function chartContract(symbol: string): Promise<string | null> {
  if ("missing" in readConfig()) return null;
  return (await getProjectX().rest.activeContract(symbol)).name;
}

let built: Venues | null = null;

function venues(): Venues {
  if (!built) {
    let topstepx: ProjectXTrading | null = null;
    if (!("missing" in readConfig())) {
      const projectx = getProjectX();
      topstepx = new ProjectXTrading(projectx.rest, projectx.accounts, Date.now, kept.topstepxAttached, undefined, projectx.user);
    }
    const tradovateVenue = new TradovateTrading(chartContract, undefined, undefined, undefined, kept.tradovateLogins);
    built = { topstepx, tradovate: tradovateVenue, accounts: null };
  }
  return built;
}

/** Builds the venues again on next use, as after a ProjectX key is first added in Settings */
export function forgetVenues(): void {
  built = null;
}

export function tradovate(): TradovateTrading {
  return venues().tradovate;
}

/** Every real account the app can see, briefly cached. */
export async function liveAccounts(fresh = false): Promise<LiveAccount[]> {
  const all = venues();
  if (!fresh && all.accounts && Date.now() - all.accounts.at < ACCOUNT_LIST_MS) return all.accounts.list;
  const [topstepx, tradovateAccounts] = await Promise.all([
    all.topstepx ? all.topstepx.list() : Promise.resolve([]),
    all.tradovate.list(),
  ]);
  const list = [...topstepx, ...tradovateAccounts];
  all.accounts = { list, at: Date.now() };
  return list;
}

export function forgetAccounts(): void {
  venues().accounts = null;
}

/**
 * A Tradovate call that finds the login signed out drops that login, so its
 * accounts leave the list and the trader is asked to sign in again.
 */
async function watchSignOut<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TradovateError && error.signedOut) {
      venues().tradovate.signOut(sessionId);
      forgetAccounts();
    }
    throw error;
  }
}

/**
 * The account behind a key, once it is known to be one of the trader's own
 * accounts that is allowed to trade.
 */
export async function tradableAccount(key: string): Promise<AccountHandle> {
  const all = venues();
  const account =
    (await liveAccounts()).find((a) => a.key === key) ?? (await liveAccounts(true)).find((a) => a.key === key);
  if (!account) throw new TradingError("That account is not one of yours, or is no longer signed in.");
  if (!account.canTrade) throw new TradingError(`${account.name} is not allowed to trade right now.`);

  const topstepx = /^topstepx:(\d+)$/.exec(key);
  if (topstepx && all.topstepx) {
    const venue = all.topstepx;
    const id = Number(topstepx[1]);
    return {
      account,
      state: (symbol, fresh) => venue.state(id, symbol, fresh),
      fills: (symbol) => venue.fills(id, symbol),
      place: (request) => venue.place(id, request),
      modify: (orderId, price, _symbol, qty) => venue.modify(id, orderId, price, qty),
      closeSome: (symbol, qty) => venue.closeSome(id, symbol, qty),
      cancel: (orderId) => venue.cancel(id, orderId),
      flatten: (symbol) => venue.flatten(id, symbol),
      cancelAll: (symbol) => venue.cancelAll(id, symbol),
      flattenAll: () => venue.flattenAll(id),
    };
  }
  const tradovateKey = /^tradovate:([^:]+):(\d+)$/.exec(key);
  if (tradovateKey) {
    const venue = all.tradovate;
    const session = tradovateKey[1];
    return {
      account,
      state: (symbol, fresh) => watchSignOut(session, () => venue.state(key, symbol, fresh)),
      fills: (symbol) => watchSignOut(session, () => venue.fills(key, symbol)),
      place: (request) => watchSignOut(session, () => venue.place(key, request)),
      modify: (orderId, price, symbol, qty) => watchSignOut(session, () => venue.modify(key, orderId, price, symbol, qty)),
      closeSome: (symbol, qty) => watchSignOut(session, () => venue.closeSome(key, symbol, qty)),
      cancel: (orderId) => watchSignOut(session, () => venue.cancel(key, orderId)),
      flatten: (symbol) => watchSignOut(session, () => venue.flatten(key, symbol)),
      cancelAll: (symbol) => watchSignOut(session, () => venue.cancelAll(key, symbol)),
      flattenAll: () => watchSignOut(session, () => venue.flattenAll(key)),
    };
  }
  throw new TradingError("Unknown account.");
}

/** Everything an account holds and has working, every market, for the orders board; read only */
export async function accountBoard(account: LiveAccount): Promise<BoardMarket[]> {
  const all = venues();
  const topstepx = /^topstepx:(\d+)$/.exec(account.key);
  if (topstepx && all.topstepx) return all.topstepx.board(Number(topstepx[1]));
  const tradovateKey = /^tradovate:([^:]+):(\d+)$/.exec(account.key);
  if (tradovateKey) return watchSignOut(tradovateKey[1], () => all.tradovate.board(account.key));
  return [];
}

// ── Tradovate fills for the journal ──
// Tradovate keeps only recent fills, so the app saves every fill it sees:
// every few minutes while a Tradovate login is signed in, right after signing
// in, and whenever the journal asks. The history starts at the first look.

const FILLS_FILE = dataFile("tradovate-fills.json");
const CAPTURE_MS = 3 * 60_000;

function loadFills(): FillHistoryData {
  try {
    const data = JSON.parse(fs.readFileSync(FILLS_FILE, "utf8")) as FillHistoryData;
    if (Array.isArray(data.fills)) return { ...emptyFillHistory(), ...data };
  } catch {
    // No file yet
  }
  return emptyFillHistory();
}

function saveFills(data: FillHistoryData): void {
  fs.mkdirSync(path.dirname(FILLS_FILE), { recursive: true });
  const temporary = `${FILLS_FILE}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data));
  fs.renameSync(temporary, FILLS_FILE);
}

function fillHistory(): FillHistory {
  kept.tradovateFills ??= loadFills();
  return new FillHistory(kept.tradovateFills, saveFills);
}

/** Saves the fills Tradovate holds now for every signed-in login. One at a time. */
export function captureTradovateFills(): Promise<{ added: number; problems: string[] }> {
  kept.capturing ??= (async () => {
    const venue = venues().tradovate;
    if (venue.sessionList().length === 0) return { added: 0, problems: [] };
    const { fills, accounts, problems, signedOut } = await venue.recentFills();
    if (signedOut) forgetAccounts();
    return { added: fillHistory().add(fills, accounts), problems };
  })().finally(() => {
    kept.capturing = null;
  });
  return kept.capturing;
}

/** Starts saving Tradovate fills in the background (src/instrumentation.ts calls this). */
export function startFillCapture(): void {
  kept.captureLatest = captureTradovateFills;
  kept.fillTimer ??= setInterval(() => {
    kept.captureLatest?.().catch((error: unknown) => console.error("Saving Tradovate fills failed", error));
  }, CAPTURE_MS);
}

export interface TradovateTrades {
  /** Whether any Tradovate login is signed in now */
  signedIn: boolean;
  trades: BrokerTrip[];
  /** When the saved history of each account begins */
  since: { account: string; since: number }[];
  /** Symbols with trades this app has no contract size for, so left out */
  unknownSymbols: string[];
  problems: string[];
}

/** Completed Tradovate trades from the saved fills, reading the latest first, from the last `days` days. */
export async function tradovateTrades(days: number, now = Date.now()): Promise<TradovateTrades> {
  // Also started at server start; this covers a server that started before the code did
  startFillCapture();
  const signedIn = venues().tradovate.sessionList().length > 0;
  const { problems } = await captureTradovateFills().catch((error: unknown) => ({
    added: 0,
    problems: [error instanceof Error ? error.message : "Could not read Tradovate fills."],
  }));
  const history = fillHistory();
  const { trips, unknownSymbols } = tripsFromFills(history.fills());
  const from = now - days * 86_400_000;
  return { signedIn, trades: trips.filter((t) => t.exitTime >= from), since: history.since(), unknownSymbols, problems };
}

/** When the saved Tradovate history of each account begins, for the settings page */
export function tradovateSavedSince(): { account: string; since: number }[] {
  return fillHistory().since();
}
