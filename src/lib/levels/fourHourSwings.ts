import { aggregateBars } from "../market/aggregate";
import type { Bar } from "../market/types";
import { AM_RULES, relevantOf, type DayCandle, type RelevantRules } from "./relevantSwings";

// The 4H relevant swings (11 Dec 2026: every relevant swing on the daily and 4H, cleanly displayed):
// the daily engine read on 4H candles. A 4H high or low at the edge of its range, not traded through since, with no
// other 4H swing close to it further out. Only the standing ones: no reactions or bias are read on 4H.
//
// This app's readings: the same separation as the daily (0.45, here of a usual 4H candle's range), a look back of 120
// 4H candles (about 20 trading days), and the last closed candle's high or low counted only when it is beyond the
// candle before's, so the level does not change every four hours for no reason. On a year of NQ and ES about 4 stand a
// side, 1.5 of them a daily relevant swing's own price, which the chart draws once, as the daily.

export const FOUR_HOURS = 4 * 3600;
export const LOOKBACK_4H = 120;
export const RULES_4H: RelevantRules = { ...AM_RULES, yesterday: "beyond" };
/** Closed candles handed to the engine: the look back and room for its usual range */
const READ = LOOKBACK_4H + 60;

export interface FourHourSwing {
  side: 1 | -1;
  price: number;
  /** When its 4H candle opened (unix seconds) */
  time: number;
}

/**
 * The market's 4H candles as the chart can know them: closed ones oldest first, and the one forming. Built from the
 * chart's own bars where they fit a 4H whole (so a replay reads them as they stood), with the market's held 4H candles
 * before those; the chart's own on a 4H chart; else the held ones alone, the newest left out in a replay, where it can
 * run past the moment shown.
 */
export function fourHourCandles(bars: readonly Bar[], seconds: number, held: readonly Bar[] | undefined, replay: boolean): { closed: Bar[]; forming: Bar | null } {
  if (!bars.length) return { closed: [], forming: null };
  if (seconds === FOUR_HOURS) return { closed: bars.slice(0, -1), forming: bars[bars.length - 1] };
  if (seconds < FOUR_HOURS && FOUR_HOURS % seconds === 0) {
    const built = aggregateBars(bars as Bar[], "4h");
    // The first may be cut short by where the chart's bars start: the held one stands in for it where there is one
    const own = held?.length && built.length > 1 ? built.slice(1) : built;
    const from = own[0]?.time ?? Infinity;
    const older = (held ?? []).filter((b) => b.time < from);
    return { closed: [...older, ...own.slice(0, -1)], forming: own[own.length - 1] ?? null };
  }
  if (!held?.length) return { closed: [], forming: null };
  return { closed: held.slice(0, -1), forming: replay ? null : held[held.length - 1] };
}

/** The standing 4H relevant swings, highs then lows, the forming candle taking out any it has traded through */
export function fourHourSwings(closed: readonly Bar[], forming: Bar | null): FourHourSwing[] {
  const read = closed.slice(-READ);
  if (read.length < 10) return [];
  const candles: DayCandle[] = read.map((b, i) => ({ day: i, open: b.open, high: b.high, low: b.low, close: b.close }));
  const now: DayCandle | null = forming ? { day: read.length, open: forming.open, high: forming.high, low: forming.low, close: forming.close } : null;
  return ([1, -1] as const).flatMap((side) => relevantOf(candles, side, now, LOOKBACK_4H, RULES_4H).map((s) => ({ side, price: s.price, time: read[s.day].time })));
}
