// Server only. The accounts the Risk-Sync engine is trading, market by market, which the mirror (src/server/copy)
// leaves alone (15 Dec 2026, when one list of accounts came to drive both: an account on the list is sized by the
// engine for a trade armed in the app, and mirrored for a trade placed in the broker's own platform; without this the
// mirror would copy the engine's own orders on the lead to an account the engine had already sent the trade to).
//
// Two sources. While a trade is being armed the engine holds its accounts here before it sends a single order, as it
// only records the trade once leg 1's orders are out. After that the engine's own running trades say it (`live`).
// Kept on globalThis: the engine and the mirror are bundled apart.

export interface EngineTrade {
  accounts: readonly string[];
  /** Every contract the trade may use: its market, and its mini where a leg goes in as one */
  symbols: readonly string[];
}

interface Holds {
  arming: Set<EngineTrade>;
  live: (() => EngineTrade[]) | null;
}

const store = globalThis as typeof globalThis & { __sinktradesEngineHolds?: Holds };

function holds(): Holds {
  store.__sinktradesEngineHolds ??= { arming: new Set(), live: null };
  return store.__sinktradesEngineHolds;
}

/** Holds a trade's accounts while it is armed; the function returned lets them go (the trade is recorded, or was refused) */
export function holdWhileArming(trade: EngineTrade): () => void {
  const h = holds();
  h.arming.add(trade);
  return () => {
    h.arming.delete(trade);
  };
}

/** Where the engine's running trades are read from; set as the engine starts */
export function setEngineTrades(read: () => EngineTrade[]): void {
  holds().live = read;
}

/** Whether the engine is trading this account in this contract now */
export function engineTrading(account: string, symbol: string): boolean {
  const h = holds();
  const has = (t: EngineTrade) => t.accounts.includes(account) && t.symbols.includes(symbol);
  for (const trade of h.arming) if (has(trade)) return true;
  try {
    return h.live?.().some(has) ?? false;
  } catch {
    return false;
  }
}

/** For tests: nothing held, no engine */
export function clearEngineHolds(): void {
  store.__sinktradesEngineHolds = { arming: new Set(), live: null };
}
