import type { CapturedFill } from "@/lib/journal/tradovateTrips";

// Server only. The Tradovate fills this app has seen, kept for the journal.
// Tradovate holds only recent fills and has no trade history to search, so
// the history starts the first time the app reads an account's fills and
// grows from there, as the trade copier's does. Saved to
// .data/tradovate-fills.json on the trader's own computer.

export interface FillHistoryData {
  fills: CapturedFill[];
  /** When the app first saved each account's fills, by account name */
  since: Record<string, number>;
}

export const emptyFillHistory = (): FillHistoryData => ({ fills: [], since: {} });

const keyOf = (fill: CapturedFill) => `${fill.accountId}:${fill.id}`;

export class FillHistory {
  constructor(
    private readonly data: FillHistoryData,
    private readonly save: (data: FillHistoryData) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Keeps fills not seen before, and fees that arrive after their fill.
   * Every account read counts from the first time it was read, fills or not.
   * Returns how many fills were new.
   */
  add(fills: CapturedFill[], accountsRead: string[] = []): number {
    const index = new Map(this.data.fills.map((f, i) => [keyOf(f), i]));
    let added = 0;
    let changed = false;
    for (const fill of fills) {
      const at = index.get(keyOf(fill));
      if (at === undefined) {
        index.set(keyOf(fill), this.data.fills.length);
        this.data.fills.push(fill);
        added += 1;
        changed = true;
      } else if (this.data.fills[at].fees === null && fill.fees !== null) {
        this.data.fills[at] = { ...this.data.fills[at], fees: fill.fees };
        changed = true;
      }
    }
    for (const account of new Set([...accountsRead, ...fills.map((f) => f.account)])) {
      if (this.data.since[account] === undefined) {
        // Fills older than the first look still count; the history starts at the oldest one seen
        const oldest = Math.min(this.now(), ...fills.filter((f) => f.account === account).map((f) => f.time));
        this.data.since[account] = oldest;
        changed = true;
      }
    }
    if (changed) this.save(this.data);
    return added;
  }

  fills(): CapturedFill[] {
    return this.data.fills;
  }

  /** When each account's saved history begins */
  since(): { account: string; since: number }[] {
    return Object.entries(this.data.since).map(([account, since]) => ({ account, since }));
  }
}
