import { tradeDay } from "../market/time";
import type { Bar } from "../market/types";
import type { Fact } from "./facts";
import { candlesFit } from "./whatIf";

// The candles a trade is shown on in the journal (17 Dec 2026): those before it went in, the trade, and a little after,
// on the timeframe that shows its length best.

export interface TradeCandles {
  bars: Bar[];
  /** Minutes a candle */
  size: number;
  /** The candle it went in on, and the one its last exit was on */
  entry: number;
  exit: number;
}

const BEFORE = 42;
const AFTER = 12;

/** Candles a trade is drawn at: about 5 to 50 of them while it was on */
const sizeFor = (minutes: number): number => (minutes <= 48 ? 1 : minutes <= 110 ? 2 : minutes <= 280 ? 5 : 15);

/** Null with no candles of its day, or ones that are not at its price */
export function tradeCandles(fact: Fact, minutes: readonly Bar[]): TradeCandles | null {
  const { idea, exits } = fact;
  if (!candlesFit(idea, minutes)) return null;
  const out = Math.max(idea.entryTime, ...exits.map((e) => e.time));
  const size = sizeFor((out - idea.entryTime) / 60);
  const step = size * 60;
  const slot = (time: number) => Math.floor(time / step) * step;
  const day = tradeDay(idea.entryTime);
  const bars: Bar[] = [];
  for (const m of minutes) {
    if (m.time < idea.entryTime - (BEFORE + 60) * step * 2 || m.time >= slot(out) + (AFTER + 1) * step) continue;
    const time = slot(m.time);
    const last = bars[bars.length - 1];
    if (last && last.time === time) {
      last.high = Math.max(last.high, m.high);
      last.low = Math.min(last.low, m.low);
      last.close = m.close;
      last.volume += m.volume;
    } else bars.push({ ...m, time });
  }
  const at = (time: number) => {
    let found = bars.findIndex((b) => b.time >= slot(time));
    if (found < 0) found = bars.length - 1;
    return found;
  };
  const entry = at(idea.entryTime);
  const from = Math.max(0, entry - BEFORE);
  // A trade closed on its day never shows the next one's open after it
  const shown = bars.slice(from).filter((b) => b.time <= slot(out) || tradeDay(b.time) === day);
  return { bars: shown, size, entry: entry - from, exit: Math.min(shown.length - 1, at(out) - from) };
}
