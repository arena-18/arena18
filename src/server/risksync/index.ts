import { setEngineTrades } from "../trading/engineHolds";
import fs from "node:fs";
import path from "node:path";
import { isPaperAccount } from "@/lib/risksync/types";
import { getProjectX } from "../projectx";
import { readConfig } from "../projectx/config";
import { tradableAccount } from "../trading";
import { RiskSyncEngine, type Shared } from "./engine";
import { emptyPaperData, PaperVenue, type PaperData, type PaperTrade, type PriceSource } from "./paper";
import { fileStore } from "./store";
import { dataFile } from "../dataDir";

// Server only. The one Risk-Sync watcher for this app. It starts with the
// server (src/instrumentation.ts), not with a page, so trades armed earlier
// are still watched after a restart even if no browser is open.

const WATCH_MS = 2_000;
const PAPER_FILE = dataFile("paper-accounts.json");

interface Kept {
  shared: Shared;
  timer: ReturnType<typeof setInterval> | null;
  /** The newest engine built, which the timer uses */
  latest: RiskSyncEngine | null;
  paper: PaperData | null;
  paperFeeds: Map<string, Promise<() => void>>;
  /** The newest paper venue built, which arriving trades go to */
  latestPaper: PaperVenue | null;
  /** Listening to ProjectX's pushed account changes, and the pass one of them brought forward */
  feedListening?: boolean;
  soon?: ReturnType<typeof setTimeout> | null;
  /** The markets auto break-even is watching, each its subscription to ProjectX's trades */
  autoFeeds?: Map<string, Promise<() => void>>;
  /** Markets whose prices could not be had, so a trade waiting on them is told once */
  autoBlind?: Set<string>;
}

// Only state and the timer are kept across code reloads; the engine itself is
// rebuilt from the current code (see src/server/trading/index.ts for why).
const store = globalThis as typeof globalThis & { __sinktradesRiskSync?: Kept };
const kept: Kept = (store.__sinktradesRiskSync ??= {
  shared: { ideas: null, queue: Promise.resolve() },
  timer: null,
  latest: null,
  paper: null,
  paperFeeds: new Map(),
  latestPaper: null,
});
// Kept data from before paper accounts existed lacks these
kept.paperFeeds ??= new Map();

function loadPaper(): PaperData {
  try {
    const data = JSON.parse(fs.readFileSync(PAPER_FILE, "utf8")) as PaperData;
    if (Array.isArray(data.accounts) && data.accounts.length > 0) return { ...emptyPaperData(), ...data };
  } catch {
    // No file yet
  }
  return emptyPaperData();
}

function savePaper(data: PaperData): void {
  fs.mkdirSync(path.dirname(PAPER_FILE), { recursive: true });
  const temporary = `${PAPER_FILE}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2));
  fs.renameSync(temporary, PAPER_FILE);
}

/** Paper accounts fill on the same live ProjectX trades the chart shows. */
const liveTrades: PriceSource = {
  // async, so a missing ProjectX setup comes back as a refusal instead of a throw
  subscribe: async (symbol, listener) =>
    getProjectX().hub.subscribe(symbol, (trade) => listener({ symbol, price: trade.price })),
  contract: async (symbol) => (await getProjectX().rest.activeContract(symbol)).name,
};

let paperVenue: PaperVenue | null = null;

/** The simulated accounts for trying Risk-Sync without real orders. */
export function paperAccounts(): PaperVenue {
  if (!paperVenue) {
    kept.paper ??= loadPaper();
    paperVenue = new PaperVenue(kept.paper, liveTrades, savePaper, kept.paperFeeds, (trade: PaperTrade) =>
      kept.latestPaper?.onTrade(trade),
    );
    kept.latestPaper = paperVenue;
    // Feeds are shared, so this only starts the ones not already running
    paperVenue.resume();
  }
  return paperVenue;
}

let engine: RiskSyncEngine | null = null;

export function riskSync(): RiskSyncEngine {
  if (!engine) {
    engine = new RiskSyncEngine(
      {
        handle: async (key) => (isPaperAccount(key) ? paperAccounts().handle(key) : tradableAccount(key)),
      },
      fileStore,
      Date.now,
      kept.shared,
    );
    kept.latest = engine;
    // The mirror leaves alone the accounts a running trade holds
    setEngineTrades(() => kept.latest?.engineTrades() ?? []);
    // Paper accounts holding orders or positions start filling again at once
    paperAccounts();
    kept.timer ??= setInterval(() => {
      kept.latest?.tick().catch((error: unknown) => console.error("Risk-Sync watch failed", error));
      watchAutoBreakEven();
    }, WATCH_MS);
    listenToAccountFeed();
  }
  return engine;
}

/** A pass this soon after a pushed change, so the order, position and fill that make up one change arrive first */
const SOON_MS = 150;

/**
 * When ProjectX pushes a change to a TopstepX account (a fill, an order
 * gone, a position closed), the watcher looks at it right away instead of
 * on its next pass.
 */
function listenToAccountFeed(): void {
  if (kept.feedListening || "missing" in readConfig()) return;
  kept.feedListening = true;
  getProjectX().user.onChange((accountId) => {
    kept.latest?.nudge(`topstepx:${accountId}`);
    if (kept.soon) return;
    kept.soon = setTimeout(() => {
      kept.soon = null;
      kept.latest?.tick().catch((error: unknown) => console.error("Risk-Sync watch failed", error));
    }, SOON_MS);
  });
}

/** A pass soon, rather than at the next tick */
function passSoon(): void {
  if (kept.soon) return;
  kept.soon = setTimeout(() => {
    kept.soon = null;
    kept.latest?.tick().catch((error: unknown) => console.error("Risk-Sync watch failed", error));
  }, SOON_MS);
}

/**
 * Auto break-even (24 Oct 2026) is done here, never in a page: every trade in a market with a trade waiting on it goes
 * to the engine, whose next pass moves the stop. ProjectX's trades are the market's for Tradovate accounts too (the
 * same CME contracts). Feeds no trade waits on any more are stopped each pass.
 */
function watchAutoBreakEven(): void {
  const engine = kept.latest;
  if (!engine) return;
  kept.autoFeeds ??= new Map();
  kept.autoBlind ??= new Set();
  const wanted = new Set(engine.autoBeSymbols());
  for (const [symbol, subscription] of kept.autoFeeds) {
    if (wanted.has(symbol)) continue;
    kept.autoFeeds.delete(symbol);
    void subscription.then((stop) => stop()).catch(() => {});
  }
  for (const symbol of wanted) {
    if (kept.autoFeeds.has(symbol)) continue;
    const subscription = (async () => {
      if ("missing" in readConfig()) throw new Error("ProjectX is not set up");
      return getProjectX().hub.subscribe(symbol, (trade) => {
        if (kept.latest?.onPrice(symbol, trade.price)) passSoon();
      });
    })();
    kept.autoFeeds.set(symbol, subscription);
    subscription
      .then(() => kept.autoBlind?.delete(symbol))
      .catch((error: unknown) => {
        // Tried again on a later pass; the trade says so once
        kept.autoFeeds?.delete(symbol);
        if (kept.autoBlind?.has(symbol)) return;
        kept.autoBlind?.add(symbol);
        void engine.autoBeBlind(symbol, error instanceof Error ? error.message : "no prices");
      });
  }
}
