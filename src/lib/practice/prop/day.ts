import { firstAtOrAfter } from "../../market/replay";
import { pnlForMove, type SymbolInfo } from "../../market/symbols";
import type { Bar } from "../../market/types";
import { accountLegs, type AccountLeg } from "../practiceIdea";
import type { PracticeOrder, PracticeOutcome } from "../simulate";

// Each account's practice day, for the prop rules: what it closed the day at,
// and the lowest and highest its equity reached on the way (closed P&L plus
// open trades at each minute's worst and best price), which intraday
// drawdowns and daily loss limits are checked against. The worst and best of
// a minute are its low and high, though inside one minute the order is not
// known, so these are the furthest it could have gone (this app's reading).

export interface AccountDay {
  /** Closed P&L for the day, dollars */
  pnl: number;
  /** The day in R at the risk this account planned on each leg */
  r: number;
  /** The lowest and highest equity reached during the day, from the day's start (dollars, <= 0 and >= 0) */
  low: number;
  high: number;
  /** Trades it was in */
  trades: number;
  /** Contracts traded in and out, by symbol: round turns, for the firm's commissions */
  turns: Record<string, number>;
  /** When the low was reached (unix seconds), to say where a limit was hit */
  lowAt: number | null;
}

/** Equity at each minute while any leg is open: realized so far, and open legs at the minute's worst and best */
function path(legs: (AccountLeg & { side: "long" | "short"; info: SymbolInfo; minutes: readonly Bar[] })[]): { low: number; high: number; lowAt: number | null } {
  let low = 0;
  let high = 0;
  let lowAt: number | null = null;
  const times = new Set<number>();
  for (const leg of legs) {
    const bars = leg.minutes as Bar[];
    for (let i = firstAtOrAfter(bars, leg.fillTime); i < bars.length && bars[i].time <= (leg.exitTime ?? Infinity); i++) times.add(bars[i].time);
  }
  for (const t of [...times].sort((a, b) => a - b)) {
    let worst = 0;
    let best = 0;
    for (const leg of legs) {
      if (leg.exitTime !== null && leg.exitTime <= t) {
        // Closed by this minute: its result counts
        const made = pnlForMove(leg.info, leg.side, leg.fill, leg.exit!, leg.contracts);
        worst += made;
        best += made;
        continue;
      }
      if (leg.fillTime > t) continue;
      const bars = leg.minutes as Bar[];
      const bar = bars[firstAtOrAfter(bars, t)];
      if (!bar || bar.time !== t) continue;
      const down = leg.side === "long" ? bar.low : bar.high;
      const up = leg.side === "long" ? bar.high : bar.low;
      worst += pnlForMove(leg.info, leg.side, leg.fill, down, leg.contracts);
      best += pnlForMove(leg.info, leg.side, leg.fill, up, leg.contracts);
    }
    if (worst < low) {
      low = worst;
      lowAt = t;
    }
    high = Math.max(high, best);
  }
  return { low, high, lowAt };
}

/**
 * Each account's day from the session's practice trades: closed P&L, and
 * the lowest and highest equity on the way. Open trades count at the last
 * minute worked out (a session's end closes them).
 */
export function accountDays(
  orders: readonly PracticeOrder[],
  outcomes: ReadonlyMap<string, PracticeOutcome>,
  minutesBy: ReadonlyMap<string, readonly Bar[]>,
  infoOf: (symbol: string) => SymbolInfo,
): Record<string, AccountDay> {
  const byAccount = new Map<string, (AccountLeg & { side: "long" | "short"; info: SymbolInfo; minutes: readonly Bar[]; order: string })[]>();
  for (const order of orders) {
    const outcome = outcomes.get(order.id);
    const minutes = minutesBy.get(order.symbol);
    if (!outcome || !minutes) continue;
    const info = infoOf(order.symbol);
    for (const leg of accountLegs(order, outcome, info)) {
      // Still open: as it stands at the last minute worked out
      const closed = leg.exit !== null ? leg : { ...leg, exit: outcome.price ?? leg.fill, exitTime: outcome.exitTime ?? minutes[minutes.length - 1]?.time ?? leg.fillTime };
      byAccount.set(leg.account, [...(byAccount.get(leg.account) ?? []), { ...closed, side: order.side, info, minutes, order: order.id }]);
    }
  }
  const out: Record<string, AccountDay> = {};
  for (const [account, legs] of byAccount) {
    const made = legs.map((leg) => pnlForMove(leg.info, leg.side, leg.fill, leg.exit!, leg.contracts));
    const pnl = made.reduce((sum, m) => sum + m, 0);
    const r = legs.reduce((sum, leg, i) => sum + (leg.risk > 0 ? made[i] / leg.risk : 0), 0);
    const turns: Record<string, number> = {};
    for (const leg of legs) turns[leg.info.symbol] = (turns[leg.info.symbol] ?? 0) + leg.contracts;
    const { low, high, lowAt } = path(legs);
    out[account] = {
      pnl: Math.round(pnl * 100) / 100,
      r: Math.round(r * 1000) / 1000,
      low: Math.round(Math.min(low, pnl, 0) * 100) / 100,
      high: Math.round(Math.max(high, pnl, 0) * 100) / 100,
      trades: new Set(legs.map((l) => l.order)).size,
      turns,
      lowAt,
    };
  }
  return out;
}
