"use client";

import { useEffect } from "react";
import { stepAt } from "@/lib/market/replay";
import { QUARTER } from "@/lib/market/subMinute";
import { etOffsetSeconds } from "@/lib/market/time";
import { timeframeSeconds, type Timeframe } from "@/lib/market/types";

// Moving a replay's moment: playing a minute at a time, stepping a candle either way, and the trading day it is in.

/** Minutes a second while playing */
export const SPEEDS = [1, 2, 5, 10, 30, 60];

/** Minutes a second when played fast to the end */
export const FAST_SPEED = 240;

/**
 * Up to this many minutes a second, playing goes 15 seconds at a time, each minute's candle growing along its path
 * (subMinute.ts); faster, a minute at a time, as steps that quick are not seen (13 Dec 2026)
 */
export const QUARTER_STEPS_UP_TO = 10;

/** Seconds a step of playing takes at `speed` minutes a second: 15 inside the minute when asked and slow enough, else 60 */
export const playStep = (speed: number, quarters: boolean): number => (quarters && speed <= QUARTER_STEPS_UP_TO ? QUARTER : 60);

/**
 * Plays `speed` minutes a second up to `end`, by the time passed, so a timer the browser slows (a page out of sight)
 * never slows the replay. Stops itself at `end`, and where `pauseEvery` is given at each multiple of it (seconds: a
 * candle's close). With `quarters`, each minute plays in four 15-second steps at the same minutes a second.
 */
export function usePlayback(o: {
  playing: boolean;
  speed: number;
  end: number | null;
  setAt(change: (at: number) => number): void;
  stop(): void;
  pauseEvery?: number | null;
  quarters?: boolean;
}): void {
  const { playing, speed, end, setAt, stop } = o;
  const every = o.pauseEvery ?? null;
  const step = playStep(speed, Boolean(o.quarters));
  useEffect(() => {
    if (!playing || end === null) return;
    let last = performance.now();
    let owed = 0;
    const perSecond = (speed * 60) / step;
    const timer = setInterval(
      () => {
        const now = performance.now();
        owed += ((now - last) / 1000) * perSecond;
        last = now;
        const steps = Math.floor(owed);
        if (!steps) return;
        owed -= steps;
        setAt((at) => {
          let next = at;
          for (let i = 0; i < steps; i++) {
            next = stepAt(next, step, 1);
            if (next >= end) {
              stop();
              return end;
            }
            if (every && next % every === 0) {
              stop();
              return next;
            }
          }
          return next;
        });
      },
      Math.max(16, 1000 / perSecond),
    );
    return () => clearInterval(timer);
    // `setAt` and `stop` are the page's own setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, end, every, step]);
}

/**
 * The moment a candle on from `at`: the end of the chart's next candle, or of the one before going back (15 or 30
 * seconds on a chart under a minute). Candles longer than an hour count from 18:00, not the clock, so those step an hour
 * at a time; a big step is five.
 */
export function candleStep(at: number, timeframe: Timeframe, direction: 1 | -1, big = false): number {
  const seconds = Math.min(timeframeSeconds(timeframe), 3600);
  let next = at;
  for (let i = 0; i < (big ? 5 : 1); i++) next = stepAt(next, seconds, direction);
  return next;
}

/** What the arrow keys step by: a candle of the chart worked on, or a set number of minutes whatever the timeframe */
export type ArrowStep = "candle" | 1 | 5 | 15;
export const ARROW_STEPS: readonly ArrowStep[] = ["candle", 1, 5, 15];

/**
 * The moment a step on from `at` (5 Dec 2026, a user: a minute at a time on a 15m chart rather than its whole candle):
 * a candle as `candleStep` steps, or `step` minutes on the clock; a big step (Shift) is five
 */
export function arrowStep(at: number, timeframe: Timeframe, direction: 1 | -1, big: boolean, step: ArrowStep): number {
  if (step === "candle") return candleStep(at, timeframe, direction, big);
  let next = at;
  for (let i = 0; i < (big ? 5 : 1); i++) next = stepAt(next, step * 60, direction);
  return next;
}

/** Where a candle of `timeframe` closes, for pausing at each one (an hour at most, as `candleStep` steps); none for 1m */
export function candleCloses(timeframe: Timeframe): number | null {
  const seconds = Math.min(timeframeSeconds(timeframe), 3600);
  return seconds > 60 ? seconds : null;
}

/** The trading day holding `at`: from the 18:00 New York open before it to the 17:00 close after */
export function tradingDayOf(at: number): { from: number; to: number } {
  const offset = etOffsetSeconds(at);
  const local = at + offset;
  let from = Math.floor(local / 86_400) * 86_400 + 18 * 3600 - offset;
  // The open is the latest 18:00 before the last minute shown
  if (from >= at) from -= 86_400;
  return { from, to: from + 23 * 3600 };
}

/** Points along a trading day worth jumping to, by their New York time */
export const DAY_CHIPS: { label: string; hours: number }[] = [
  { label: "18:00", hours: 0 },
  { label: "03:00", hours: 9 },
  { label: "08:00", hours: 14 },
  { label: "09:30", hours: 15.5 },
  { label: "12:00", hours: 18 },
  { label: "16:00", hours: 22 },
];

/** The least room between two chips' middles, in pixels: "09:30" in the strip's small type and a gap */
export const CHIP_ROOM = 38;

/**
 * The chips a timeline `width` pixels wide has room for: taken in the order given (the most important first), each
 * kept only when it sits CHIP_ROOM or more from every one kept before it. All of them while the width is not known.
 */
export function roomyChips<T extends { at: number }>(chips: readonly T[], span: { from: number; to: number }, width: number, room = CHIP_ROOM): T[] {
  if (!(width > 0) || span.to <= span.from) return [...chips];
  const px = (at: number) => ((at - span.from) / (span.to - span.from)) * width;
  const kept: T[] = [];
  for (const chip of chips) if (kept.every((k) => Math.abs(px(k.at) - px(chip.at)) >= room)) kept.push(chip);
  return kept;
}

/** A date's New York morning at 09:30, from "YYYY-MM-DD" */
export function morningOf(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const noon = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) / 1000;
  const offset = etOffsetSeconds(noon);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 30) / 1000 - offset;
}

/** The New York date of a moment, "YYYY-MM-DD" */
export function dateOf(at: number): string {
  return new Date((at + etOffsetSeconds(at)) * 1000).toISOString().slice(0, 10);
}
