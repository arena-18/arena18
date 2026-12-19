import type { ClosedTrade, Fill } from "../broker/types";
import type { Mistake } from "./mistakes";
import { withoutGuessedAccounts, type SinkTrade } from "./sink";

const STORAGE_KEY = "sinktrades.journal.v1";
/** Risk-Sync trades: one entry per idea with its legs */
const SINK_KEY = "sinktrades.journal.sink.v1";
/** The app's own Risk-Sync trades the trader deleted, so the engine's list does not bring them back */
const REMOVED_KEY = "sinktrades.journal.sink.removed.v1";
/** Broker round trips the trader deleted, so the next sync of the account's fills does not bring them back (15 Oct 2026) */
const REMOVED_TRADES_KEY = "sinktrades.journal.removed.v1";
/** How many deleted ids each list keeps */
const REMOVED_KEEP = 2_000;

export interface JournalTrade {
  id: string;
  /** Where the trade came from. Broker-synced trades are added automatically. */
  source: "paper" | "manual" | "topstepx" | "tradovate";
  /** The broker account it was traded in, for trades that came from a broker */
  account?: string;
  symbol: string;
  side: "long" | "short";
  qty: number;
  /** Unix milliseconds */
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  /** Dollars, before fees */
  pnl: number;
  /** Commissions and exchange fees for the whole round trip, when known */
  fees?: number;
  setup: string;
  tags: string[];
  notes: string;
  /** How well the plan was followed, 1 to 5 */
  rating: number | null;
  fills: Fill[];
  /**
   * The trader's say on whether it was a Risk-Sync leg (placed some other way
   * than by this app, e.g. through the old copier); unset leaves it to the journal
   */
  riskSync?: boolean;
  /** Mistakes the trader tagged it with */
  mistakes?: Mistake[];
  /** The stop it was placed with, which 1R is measured to; absent for a trade placed some other way */
  stop?: number;
  /** The target it was placed with, where known (a TopstepX bracket's, from the account's order history) */
  target?: number;
}

export type JournalPatch = Partial<Pick<JournalTrade, "setup" | "tags" | "notes" | "rating" | "riskSync" | "mistakes">>;
export type SinkPatch = Partial<Pick<SinkTrade, "setup" | "tags" | "notes" | "rating" | "grade" | "kind" | "thesis" | "mistakes" | "bias" | "biasAt">>;

interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const EMPTY_JOURNAL: JournalTrade[] = [];
export const EMPTY_SINK: SinkTrade[] = [];

export class JournalStore {
  private trades: JournalTrade[] = EMPTY_JOURNAL;
  private sink: SinkTrade[] = EMPTY_SINK;
  private removed = new Set<string>();
  private removedTrades = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(private readonly storage?: KeyValueStore) {
    this.load();
  }

  /** Reads the journal from storage again, e.g. after another window's changes were combined in */
  reload(): void {
    this.load();
    for (const listener of this.listeners) listener();
  }

  private load(): void {
    const storage = this.storage;
    if (!storage) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) this.trades = JSON.parse(raw) as JournalTrade[];
    } catch {
      this.trades = [];
    }
    try {
      const raw = storage.getItem(SINK_KEY);
      // Imports saved while the journal still estimated accounts lose those guesses
      if (raw) this.sink = (JSON.parse(raw) as SinkTrade[]).map(withoutGuessedAccounts);
    } catch {
      this.sink = [];
    }
    try {
      const raw = storage.getItem(REMOVED_KEY);
      if (raw) this.removed = new Set(JSON.parse(raw) as string[]);
    } catch {
      this.removed = new Set();
    }
    try {
      const raw = storage.getItem(REMOVED_TRADES_KEY);
      if (raw) this.removedTrades = new Set(JSON.parse(raw) as string[]);
    } catch {
      this.removedTrades = new Set();
    }
  }

  /** Risk-Sync trades, newest first. */
  getSinkTrades(): SinkTrade[] {
    return this.sink;
  }

  /**
   * Adds Risk-Sync trades, or refreshes ones already here (same id). What the
   * trader wrote on a trade (setup, tags, notes, rating) is kept. Returns how
   * many were new.
   */
  upsertSink(incoming: SinkTrade[]): number {
    if (incoming.length === 0) return 0;
    const byId = new Map(this.sink.map((t) => [t.id, t]));
    let added = 0;
    let changed = false;
    for (const trade of incoming) {
      if (this.removed.has(trade.id)) continue;
      const current = byId.get(trade.id);
      if (!current) {
        byId.set(trade.id, trade);
        added += 1;
        changed = true;
        continue;
      }
      const merged: SinkTrade = {
        ...trade,
        setup: current.setup || trade.setup,
        tags: current.tags.length ? current.tags : trade.tags,
        notes: current.notes || trade.notes,
        rating: current.rating ?? trade.rating,
        // Once in the journal, the trader's grade and why win over the engine's
        grade: current.grade ?? trade.grade,
        kind: current.kind ?? trade.kind,
        thesis: current.thesis || trade.thesis,
        mistakes: current.mistakes ?? trade.mistakes,
        bias: current.bias ?? trade.bias,
        biasAt: current.biasAt ?? trade.biasAt,
      };
      for (const key of ["grade", "kind", "thesis", "mistakes", "bias", "biasAt"] as const) if (merged[key] === undefined) delete merged[key];
      if (JSON.stringify(merged) !== JSON.stringify(current)) {
        byId.set(trade.id, merged);
        changed = true;
      }
    }
    if (changed) this.commitSink([...byId.values()]);
    return added;
  }

  updateSink(id: string, patch: SinkPatch): void {
    this.commitSink(this.sink.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }

  removeSink(id: string): void {
    this.removeMany([id], []);
  }

  /**
   * Deletes ideas and account trades at once (15 Oct 2026, asked for to take an evaluation's practice-on-real-money trades
   * off the data). The app's own ideas and broker round trips are remembered as deleted, so the engine's list and the
   * next sync of the account's fills do not bring them back
   */
  removeMany(ideaIds: readonly string[], tradeIds: readonly string[]): void {
    const ideas = new Set(ideaIds);
    const trades = new Set(tradeIds);
    const remember = (key: string, set: Set<string>) => {
      try {
        this.storage?.setItem(key, JSON.stringify([...set].slice(-REMOVED_KEEP)));
      } catch {
        // Kept for this session only
      }
    };
    const engine = this.sink.filter((t) => ideas.has(t.id) && t.origin === "engine");
    if (engine.length) {
      for (const t of engine) this.removed.add(t.id);
      remember(REMOVED_KEY, this.removed);
    }
    const broker = this.trades.filter((t) => trades.has(t.id) && (t.source === "topstepx" || t.source === "tradovate"));
    if (broker.length) {
      for (const t of broker) this.removedTrades.add(t.id);
      remember(REMOVED_TRADES_KEY, this.removedTrades);
    }
    if (ideas.size && this.sink.some((t) => ideas.has(t.id))) this.commitSink(this.sink.filter((t) => !ideas.has(t.id)));
    if (trades.size && this.trades.some((t) => trades.has(t.id))) this.commit(this.trades.filter((t) => !trades.has(t.id)));
  }

  private commitSink(trades: SinkTrade[]): void {
    this.sink = trades.sort((a, b) => b.date.localeCompare(a.date) || (b.entryTime ?? 0) - (a.entryTime ?? 0));
    try {
      this.storage?.setItem(SINK_KEY, JSON.stringify(this.sink));
    } catch {
      // Storage can be full or blocked; the journal still works for this session
    }
    for (const listener of this.listeners) listener();
  }

  /** Newest trade first. */
  getTrades(): JournalTrade[] {
    return this.trades;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  addFromBroker(trade: ClosedTrade, source: JournalTrade["source"], extra: Pick<JournalTrade, "stop" | "target"> = {}): JournalTrade {
    return this.add({ ...trade, ...extra, source, setup: "", tags: [], notes: "", rating: null });
  }

  add(trade: Omit<JournalTrade, "id">): JournalTrade {
    const entry: JournalTrade = {
      ...trade,
      id: `trade-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    };
    this.commit([entry, ...this.trades].sort((a, b) => b.exitTime - a.exitTime));
    return entry;
  }

  /**
   * Adds trades that came from a broker, or refreshes ones already here.
   * Anything the user wrote (setup, tags, notes, rating) is kept.
   * Returns how many were new.
   */
  importTrades(incoming: Omit<JournalTrade, "setup" | "tags" | "notes" | "rating">[]): number {
    if (incoming.length === 0) return 0;
    const existing = new Map(this.trades.map((trade) => [trade.id, trade]));
    let added = 0;
    let changed = false;
    for (const trade of incoming) {
      if (this.removedTrades.has(trade.id)) continue;
      const current = existing.get(trade.id);
      if (!current) {
        existing.set(trade.id, { ...trade, setup: "", tags: [], notes: "", rating: null });
        added += 1;
        changed = true;
      } else if (
        current.pnl !== trade.pnl ||
        current.exitTime !== trade.exitTime ||
        current.fees !== trade.fees ||
        // A stop or target found since (trades kept before the order history was read have neither)
        (trade.stop !== undefined && current.stop !== trade.stop) ||
        (trade.target !== undefined && current.target !== trade.target)
      ) {
        existing.set(trade.id, { ...current, ...trade });
        changed = true;
      }
    }
    if (changed) this.commit([...existing.values()].sort((a, b) => b.exitTime - a.exitTime));
    return added;
  }

  update(id: string, patch: JournalPatch): void {
    this.commit(this.trades.map((trade) => (trade.id === id ? { ...trade, ...patch } : trade)));
  }

  remove(id: string): void {
    this.removeMany([], [id]);
  }

  private commit(trades: JournalTrade[]): void {
    this.trades = trades;
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(trades));
    } catch {
      // Storage can be full or blocked; the journal still works for this session
    }
    for (const listener of this.listeners) listener();
  }
}
