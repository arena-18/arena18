export interface SymbolInfo {
  symbol: string;
  name: string;
  tickSize: number;
  /** Dollar value of one tick for one contract */
  tickValue: number;
  /** Decimal places shown in prices */
  precision: number;
  sim: {
    /** Symbols sharing a key follow the same simulated path (e.g. NQ and MNQ) */
    key: string;
    /** Markets of one family share most of each minute's simulated move, as correlated markets do */
    family?: string;
    basePrice: number;
    /** One-minute volatility as a fraction of price */
    volatility: number;
    baseVolume: number;
  };
}

export const SYMBOLS: SymbolInfo[] = [
  {
    symbol: "NQ",
    name: "E-mini Nasdaq-100",
    tickSize: 0.25,
    tickValue: 5,
    precision: 2,
    sim: { key: "NQ", family: "index", basePrice: 30650, volatility: 0.0004, baseVolume: 900 },
  },
  {
    symbol: "MNQ",
    name: "Micro E-mini Nasdaq-100",
    tickSize: 0.25,
    tickValue: 0.5,
    precision: 2,
    sim: { key: "NQ", family: "index", basePrice: 30650, volatility: 0.0004, baseVolume: 2400 },
  },
  {
    symbol: "ES",
    name: "E-mini S&P 500",
    tickSize: 0.25,
    tickValue: 12.5,
    precision: 2,
    sim: { key: "ES", family: "index", basePrice: 7755, volatility: 0.00028, baseVolume: 2200 },
  },
  {
    symbol: "MES",
    name: "Micro E-mini S&P 500",
    tickSize: 0.25,
    tickValue: 1.25,
    precision: 2,
    sim: { key: "ES", family: "index", basePrice: 7755, volatility: 0.00028, baseVolume: 1800 },
  },
  {
    symbol: "YM",
    name: "E-mini Dow",
    tickSize: 1,
    tickValue: 5,
    precision: 0,
    sim: { key: "YM", family: "index", basePrice: 57000, volatility: 0.00019, baseVolume: 300 },
  },
  {
    symbol: "MYM",
    name: "Micro E-mini Dow",
    tickSize: 1,
    tickValue: 0.5,
    precision: 0,
    sim: { key: "YM", family: "index", basePrice: 57000, volatility: 0.00019, baseVolume: 900 },
  },
  {
    // CME: $50 × the index, 0.10 points = $5.00 (checked 30 Sep 2026)
    symbol: "RTY",
    name: "E-mini Russell 2000",
    tickSize: 0.1,
    tickValue: 5,
    precision: 1,
    sim: { key: "RTY", family: "index", basePrice: 2650, volatility: 0.00034, baseVolume: 400 },
  },
  {
    symbol: "M2K",
    name: "Micro E-mini Russell 2000",
    tickSize: 0.1,
    tickValue: 0.5,
    precision: 1,
    sim: { key: "RTY", family: "index", basePrice: 2650, volatility: 0.00034, baseVolume: 700 },
  },
  {
    symbol: "CL",
    name: "Crude Oil",
    tickSize: 0.01,
    tickValue: 10,
    precision: 2,
    sim: { key: "CL", family: "energy", basePrice: 71.5, volatility: 0.00036, baseVolume: 500 },
  },
  {
    // CME: 100 barrels, $0.01 = $1.00 (checked 30 Sep 2026)
    symbol: "MCL",
    name: "Micro WTI Crude Oil",
    tickSize: 0.01,
    tickValue: 1,
    precision: 2,
    sim: { key: "CL", family: "energy", basePrice: 71.5, volatility: 0.00036, baseVolume: 900 },
  },
  {
    // CME: 42,000 gallons, $0.0001 a gallon = $4.20 (checked 30 Sep 2026)
    symbol: "RB",
    name: "RBOB Gasoline",
    tickSize: 0.0001,
    tickValue: 4.2,
    precision: 4,
    sim: { key: "RB", family: "energy", basePrice: 2.05, volatility: 0.0004, baseVolume: 250 },
  },
  {
    // CME NY Harbor ULSD: 42,000 gallons, $0.0001 a gallon = $4.20 (checked 30 Sep 2026)
    symbol: "HO",
    name: "Heating Oil (NY Harbor ULSD)",
    tickSize: 0.0001,
    tickValue: 4.2,
    precision: 4,
    sim: { key: "HO", family: "energy", basePrice: 2.35, volatility: 0.00038, baseVolume: 250 },
  },
  {
    symbol: "GC",
    name: "Gold",
    tickSize: 0.1,
    tickValue: 10,
    precision: 1,
    sim: { key: "GC", family: "metals", basePrice: 4190, volatility: 0.00021, baseVolume: 350 },
  },
  {
    symbol: "MGC",
    name: "Micro Gold",
    tickSize: 0.1,
    tickValue: 1,
    precision: 1,
    sim: { key: "GC", family: "metals", basePrice: 4190, volatility: 0.00021, baseVolume: 600 },
  },
  {
    symbol: "SI",
    name: "Silver",
    tickSize: 0.005,
    tickValue: 25,
    precision: 3,
    sim: { key: "SI", family: "metals", basePrice: 60, volatility: 0.0003, baseVolume: 200 },
  },
];

export const DEFAULT_SYMBOL = "NQ";

export function getSymbol(symbol: string): SymbolInfo {
  const info = SYMBOLS.find((s) => s.symbol === symbol);
  if (!info) throw new Error(`Unknown symbol: ${symbol}`);
  return info;
}

/**
 * Details for display when the symbol may be one this app does not chart,
 * such as a trade imported from a broker. Unknown symbols get two decimals.
 */
export function describeSymbol(symbol: string): SymbolInfo {
  return (
    SYMBOLS.find((s) => s.symbol === symbol) ?? {
      symbol,
      name: symbol,
      tickSize: 0.01,
      tickValue: 0,
      precision: 2,
      sim: { key: symbol, basePrice: 0, volatility: 0, baseVolume: 0 },
    }
  );
}

/**
 * Whether two symbols trade at the same price: the same market, or its full
 * and micro contracts (NQ and MNQ, ES and MES), which are grouped by the key
 * their simulated prices share.
 */
export function sharesPrice(a: string, b: string): boolean {
  return a === b || describeSymbol(a).sim.key === describeSymbol(b).sim.key;
}

export function roundToTick(price: number, tickSize: number): number {
  if (tickSize >= 1) return Math.round(price / tickSize) * tickSize;
  // Dividing by the whole-number inverse avoids results like 2689.6000000000004
  const inverse = Math.round(1 / tickSize);
  return Math.round(price * inverse) / inverse;
}

/** One formatter for each number of decimals: building one for every price took most of the time it costs (5 Oct 2026) */
const priceFormats = new Map<number, Intl.NumberFormat>();

export function formatPrice(price: number, info: SymbolInfo): string {
  let format = priceFormats.get(info.precision);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { minimumFractionDigits: info.precision, maximumFractionDigits: info.precision });
    priceFormats.set(info.precision, format);
  }
  return format.format(price);
}

/** Dollar P&L for a price move on `qty` contracts (qty is always positive). */
export function pnlForMove(
  info: SymbolInfo,
  side: "long" | "short",
  entry: number,
  exit: number,
  qty: number,
): number {
  const ticks = (exit - entry) / info.tickSize;
  const signed = side === "long" ? ticks : -ticks;
  return Math.round(signed * info.tickValue * qty * 100) / 100;
}
