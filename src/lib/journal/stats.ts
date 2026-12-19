import type { JournalTrade } from "./store";

export interface JournalStats {
  trades: number;
  netPnl: number;
  wins: number;
  losses: number;
  /** 0 to 1, or null with no decided trades */
  winRate: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** Gross profit divided by gross loss; null when there are no losses */
  profitFactor: number | null;
  best: number | null;
  worst: number | null;
}

export interface EquityPoint {
  /** Exit time, unix milliseconds */
  time: number;
  /** Cumulative P&L after this trade */
  equity: number;
  pnl: number;
}

/** What the trade made or lost once fees are taken off. */
export function netPnl(trade: Pick<JournalTrade, "pnl" | "fees">): number {
  return Math.round((trade.pnl - (trade.fees ?? 0)) * 100) / 100;
}

export function computeStats(trades: JournalTrade[]): JournalStats {
  const results = trades.map(netPnl);
  const wins = results.filter((pnl) => pnl > 0);
  const losses = results.filter((pnl) => pnl < 0);
  const grossWin = wins.reduce((sum, pnl) => sum + pnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, pnl) => sum + pnl, 0));
  const decided = wins.length + losses.length;
  return {
    trades: trades.length,
    netPnl: Math.round((grossWin - grossLoss) * 100) / 100,
    wins: wins.length,
    losses: losses.length,
    winRate: decided ? wins.length / decided : null,
    avgWin: wins.length ? grossWin / wins.length : null,
    avgLoss: losses.length ? -grossLoss / losses.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    best: results.length ? Math.max(...results) : null,
    worst: results.length ? Math.min(...results) : null,
  };
}

/** Running P&L in the order trades were closed. */
export function equityCurve(trades: JournalTrade[]): EquityPoint[] {
  let equity = 0;
  return [...trades]
    .sort((a, b) => a.exitTime - b.exitTime)
    .map((trade) => {
      const pnl = netPnl(trade);
      equity = Math.round((equity + pnl) * 100) / 100;
      return { time: trade.exitTime, equity, pnl };
    });
}

export function formatMoney(value: number, withSign = false): string {
  const abs = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `-$${abs}`;
  return withSign && value > 0 ? `+$${abs}` : `$${abs}`;
}
