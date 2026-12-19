import fs from "node:fs";
import path from "node:path";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { keeperStep, mergePlan, wantsPrice, type KeptPlan } from "@/lib/trading/liveKeeper";
import { DEFAULT_LOSS_LIMIT } from "@/lib/trading/manageTrade";
import { dataFile } from "../dataDir";
import { getProjectX } from "../projectx";
import { readConfig } from "../projectx/config";
import { tradableAccount } from ".";
import { holdExitsToSize } from "./scaleOut";

// Server only. Keeps each real account's trade between the trader's clicks (2 Dec 2026, trade management stage 3):
// break-even moved by itself, the stop trailed, and the trade's leftover stop or target cancelled once it is flat. The
// rules are src/lib/trading/liveKeeper.ts. It runs whether or not a page is open, and with LIVE_TRADING off too, as it
// only ever takes risk off. Also holds the day's loss limit, which the order route checks before any new entry.
// Kept in .data/live-trades.json so a restart carries on.

const FILE = dataFile("live-trades.json");
/** A pass this often, and soon after ProjectX pushes a change or the price reaches a trigger */
const PASS_MS = 2_000;
const SOON_MS = 150;
/** Bars read for the swing trail; a swing needs a few bars each side, so a session's worth is plenty */
const SWING_BARS = 300;

interface Saved {
  plans: KeptPlan[];
  lossLimit: number;
}

interface Kept {
  plans: Map<string, KeptPlan>;
  lossLimit: number;
  prices: Map<string, number>;
  feeds: Map<string, Promise<() => void>>;
  timer?: ReturnType<typeof setInterval>;
  soon?: ReturnType<typeof setTimeout> | null;
  running?: Promise<void> | null;
  listening?: boolean;
  /** The newest pass, which the timer runs, so a code reload takes effect */
  latest?: () => Promise<void>;
}

const store = globalThis as typeof globalThis & { __sinktradesKeeper?: Kept };

function load(): Saved {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Saved>;
    return { plans: Array.isArray(data.plans) ? data.plans : [], lossLimit: typeof data.lossLimit === "number" ? data.lossLimit : DEFAULT_LOSS_LIMIT };
  } catch {
    return { plans: [], lossLimit: DEFAULT_LOSS_LIMIT };
  }
}

function kept(): Kept {
  if (!store.__sinktradesKeeper) {
    const saved = load();
    store.__sinktradesKeeper = {
      plans: new Map(saved.plans.map((p) => [keyOf(p.account, p.symbol), p])),
      lossLimit: saved.lossLimit,
      prices: new Map(),
      feeds: new Map(),
    };
  }
  return store.__sinktradesKeeper;
}

function save(): void {
  const k = kept();
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const temporary = `${FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ plans: [...k.plans.values()], lossLimit: k.lossLimit } satisfies Saved));
    fs.renameSync(temporary, FILE);
  } catch (error) {
    console.error("[keeper] could not save", error);
  }
}

const keyOf = (account: string, symbol: string) => `${account}|${symbol}`;

export function keptPlan(account: string, symbol: string): KeptPlan | null {
  return kept().plans.get(keyOf(account, symbol)) ?? null;
}

/** A plan sent by a page (placed, or changed on the trade bar); null forgets it */
export function setKeptPlan(account: string, symbol: string, plan: KeptPlan | null): void {
  const k = kept();
  const key = keyOf(account, symbol);
  if (plan) k.plans.set(key, mergePlan(k.plans.get(key), { ...plan, account, symbol }));
  else k.plans.delete(key);
  save();
  startTradeKeeper();
  passSoon();
}

/** Changes made on the trade bar (auto break-even, the trail, break-even done by hand, a resting stop moved) */
export function patchKeptPlan(account: string, symbol: string, patch: Partial<Pick<KeptPlan, "autoBe" | "trail" | "beDone" | "firstStop">>): KeptPlan | null {
  const k = kept();
  const key = keyOf(account, symbol);
  const plan = k.plans.get(key);
  if (!plan) return null;
  const next = { ...plan, ...patch, beDone: plan.beDone || patch.beDone === true };
  k.plans.set(key, next);
  save();
  passSoon();
  return next;
}

/** An add sent to a trade kept here: cancelled with the rest once the trade is flat, and its stop and target joined to the trade's */
export function keepAdd(account: string, symbol: string, add: { orderId: string | null; qty: number; target: number | null }): void {
  const k = kept();
  const key = keyOf(account, symbol);
  const plan = k.plans.get(key);
  if (!plan) return;
  k.plans.set(key, { ...plan, join: { qty: add.qty, target: add.target }, ...(add.orderId ? { adds: [...(plan.adds ?? []), add.orderId] } : {}) });
  save();
  passSoon();
}

export function lossLimit(): number {
  return kept().lossLimit;
}

export function setLossLimit(limit: number): void {
  if (!(limit >= 0)) return;
  kept().lossLimit = limit;
  save();
}

/** The market's price as the keeper last saw it; ProjectX's trades are CME's, so they serve every venue */
function watchPrices(): void {
  const k = kept();
  const wanted = new Set([...k.plans.values()].filter(wantsPrice).map((p) => p.symbol));
  for (const [symbol, subscription] of k.feeds) {
    if (wanted.has(symbol)) continue;
    k.feeds.delete(symbol);
    k.prices.delete(symbol);
    void subscription.then((stop) => stop()).catch(() => {});
  }
  if ("missing" in readConfig()) return;
  for (const symbol of wanted) {
    if (k.feeds.has(symbol)) continue;
    const subscription = getProjectX().hub.subscribe(symbol, (trade) => {
      k.prices.set(symbol, trade.price);
      passSoon();
    });
    k.feeds.set(symbol, subscription);
    subscription.catch((error: unknown) => {
      k.feeds.delete(symbol);
      for (const plan of k.plans.values()) {
        if (plan.symbol === symbol) plan.problem = `No prices for ${symbol} (${error instanceof Error ? error.message : "unknown"}): break-even and the trail wait`;
      }
    });
  }
}

async function swingBars(plan: KeptPlan): Promise<Bar[] | null> {
  if (plan.trail !== "swing" || "missing" in readConfig()) return null;
  try {
    const bars = await getProjectX().history.getBars(plan.symbol, plan.timeframe, SWING_BARS, true);
    // The forming bar is no swing yet
    return bars.slice(0, -1);
  } catch {
    return null;
  }
}

/** One look at every kept trade, acting where the rules say */
async function pass(): Promise<void> {
  const k = kept();
  watchPrices();
  let changed = false;
  for (const [key, plan] of [...k.plans]) {
    try {
      const handle = await tradableAccount(plan.account);
      const tick = getSymbol(plan.symbol).tickSize;
      const price = k.prices.get(plan.symbol) ?? null;
      const bars = await swingBars(plan);
      let step = keeperStep(plan, await handle.state(plan.symbol), price, tick, Date.now(), bars);
      // Flat after being open: the pushed picture can show the position gone before the orders, so read it again
      if (step.confirmFlat) step = keeperStep(plan, await handle.state(plan.symbol, true), price, tick, Date.now(), bars, true);
      // A stop or target larger than the position: confirmed on the broker's own answer before it is cut
      else if (step.confirmFit) step = keeperStep(plan, await handle.state(plan.symbol, true), price, tick, Date.now(), bars, true);
      let next = step.plan;
      for (const action of step.actions) {
        if (action.kind === "stop") {
          const result = await handle.modify(action.orderId, action.level, plan.symbol);
          console.log(`[keeper] ${plan.account} ${plan.symbol}: stop to ${action.level} (${action.why === "be" ? "auto break-even" : action.why === "join" ? "an add joined to the trade" : "trail"}) ${result.ok ? "done" : result.error}`);
          if (next) next = { ...next, beDone: next.beDone || (result.ok && action.why === "be"), problem: result.ok ? null : result.error };
        } else if (action.kind === "fit") {
          const problem = await holdExitsToSize(handle, plan.symbol);
          console.log(`[keeper] ${plan.account} ${plan.symbol}: stop and targets cut to the position ${problem ? `failed: ${problem}` : "done"}`);
          if (next) next = { ...next, problem: problem ? `The stop is larger than the position and could not be cut (${problem}). Check the account.` : null };
        } else {
          for (const id of action.orderIds) {
            const result = await handle.cancel(id);
            console.log(`[keeper] ${plan.account} ${plan.symbol}: flat, cancelled leftover order ${id} ${result.ok ? "" : result.error}`);
          }
        }
      }
      if (next === null) {
        k.plans.delete(key);
        changed = true;
      } else if (JSON.stringify(next) !== JSON.stringify(plan)) {
        k.plans.set(key, next);
        changed = true;
      }
    } catch (error) {
      const problem = `Could not read the account: ${error instanceof Error ? error.message : String(error)}`;
      if (plan.problem !== problem) {
        k.plans.set(key, { ...plan, problem });
        changed = true;
      }
    }
  }
  if (changed) save();
}

function run(): Promise<void> {
  const k = kept();
  k.running ??= pass()
    .catch((error: unknown) => console.error("[keeper] pass failed", error))
    .finally(() => {
      k.running = null;
    });
  return k.running;
}

function passSoon(): void {
  const k = kept();
  if (k.soon || k.plans.size === 0) return;
  k.soon = setTimeout(() => {
    k.soon = null;
    void k.latest?.();
  }, SOON_MS);
}

/** Starts the keeper (instrumentation.ts, and whenever a plan is sent); passes only while it keeps a trade */
export function startTradeKeeper(): void {
  const k = kept();
  k.latest = run;
  k.timer ??= setInterval(() => {
    if (k.plans.size || k.feeds.size) void k.latest?.();
  }, PASS_MS);
  if (!k.listening && !("missing" in readConfig())) {
    k.listening = true;
    getProjectX().user.onChange(() => passSoon());
  }
}
