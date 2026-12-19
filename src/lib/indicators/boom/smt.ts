// This Source Code Form is subject to the terms of the Mozilla Public License,
// v. 2.0. If a copy of the MPL was not distributed with this file, You can
// obtain one at https://mozilla.org/MPL/2.0/.
//
// Ported from "GXV HTF Profiler-PRO" (c) Gregorius_XV & cdikici71, the
// "GXV SMT market-state engine" section. Flow per bar:
//   DATA -> RANGE -> SWEEP -> DIVERGENCE -> EVENT -> INVALIDATION -> PROJECTION

import { periodOf, tfSeconds, type DailyOpen, type PeriodTf } from "../../market/periods";
import type { Bar } from "../../market/types";

export const SMT_CYCLES = 13;
const SOURCES = 4;
const PAIRS = 3;
const LIVE_SLOTS = SMT_CYCLES * PAIRS * 2;
const DOMAIN_EVENT_CAP = 600;
const RENDER_EVENT_CAP = 480;
const BODY_SCAN_LIMIT = 4999;

export type SmtDirection = 1 | -1;
type EventState = "live" | "confirmed" | "invalidated";

/** Rank 1 (15m) to 13 (12M); index is rank - 1. */
export const SMT_RANKS: { name: string; tf: PeriodTf; gateSeconds: number }[] = [
  { name: "15m", tf: "15m", gateSeconds: 300 },
  { name: "30m", tf: "30m", gateSeconds: 300 },
  { name: "1H", tf: "60m", gateSeconds: 900 },
  { name: "90m", tf: "90m", gateSeconds: 900 },
  { name: "4H", tf: "240m", gateSeconds: 3600 },
  { name: "6H", tf: "360m", gateSeconds: 3600 },
  { name: "7H", tf: "420m", gateSeconds: 3600 },
  { name: "12H", tf: "720m", gateSeconds: 14_400 },
  { name: "1D", tf: "D", gateSeconds: 14_400 },
  { name: "1W", tf: "W", gateSeconds: 21_600 },
  { name: "1M", tf: "M", gateSeconds: 21_600 },
  { name: "3M", tf: "3M", gateSeconds: 86_400 },
  { name: "12M", tf: "12M", gateSeconds: 30 * 86_400 },
];

interface RangeState {
  currentHigh: number | null;
  previousHigh: number | null;
  currentLow: number | null;
  previousLow: number | null;
  currentHighBar: number | null;
  previousHighBar: number | null;
  currentLowBar: number | null;
  previousLowBar: number | null;
  cycleKey: number | null;
  previousCycleKey: number | null;
  hasCurrentRange: boolean;
  hasPreviousRange: boolean;
}

interface SweepState {
  ready: boolean;
  highSwept: boolean;
  lowSwept: boolean;
  highPivotA: number | null;
  highPivotB: number | null;
  lowPivotA: number | null;
  lowPivotB: number | null;
  highBarA: number | null;
  highBarB: number | null;
  lowBarA: number | null;
  lowBarB: number | null;
}

export interface SmtEvent {
  id: number;
  rank: number;
  pairSlot: number;
  dir: SmtDirection;
  cycleKey: number;
  pivotAPrice: number;
  pivotBPrice: number;
  pivotABar: number;
  pivotBBar: number;
  /** 1 higher low, 2 lower low, 3 higher high, 4 lower high, 0 equal */
  structType: number;
  state: EventState;
  /** A candle body crosses the line between the pivots, so it is not drawn */
  bodyBlocked: boolean;
  projectA: boolean;
  projectB: boolean;
  bypassed: boolean;
}

interface LiveSlot {
  active: boolean;
  eventId: number | null;
  cycleKey: number | null;
}

interface CycleClock {
  start: number | null;
  close: number;
}

export interface SmtState {
  ranges: RangeState[];
  events: SmtEvent[];
  slots: LiveSlot[];
  clocks: CycleClock[];
  /** Position reached in each pair's bar list */
  cursors: number[];
  /**
   * When each SMT was first seen, newest last (this app's, 4 Nov 2026, for Boom°'s "SMT on C2", which counts any SMT
   * detected since the C2 opened, kept or not); at most CREATED_KEPT
   */
  created: { bar: number; rank: number; dir: SmtDirection }[];
}

const CREATED_KEPT = 400;

export interface SmtPair {
  symbol: string;
  displayName: string;
  inverse: boolean;
  bars: Bar[];
}

export interface SmtEngineConfig {
  bars: Bar[];
  chartSeconds: number;
  /** Up to three correlated markets, in slot order */
  pairs: SmtPair[];
  dailyOpen: DailyOpen;
  /**
   * This app's addition (8 Oct 2026, asked for on a 4H chart): a rank also runs on a chart whose timeframe divides its
   * period evenly (the 4H SMT on a 4H chart, the 1H one on a 1H chart), past its gate. A rank the chart's candles would
   * straddle (6H on a 4H chart) stays off
   */
  ownTimeframe?: boolean;
}

/** Whether the SMT rank `spec` is worked out on a chart of `chartSeconds` */
export function rankRuns(spec: { tf: PeriodTf; gateSeconds: number }, chartSeconds: number, ownTimeframe: boolean): boolean {
  if (chartSeconds <= spec.gateSeconds) return true;
  if (!ownTimeframe) return false;
  const seconds = tfSeconds(spec.tf);
  // Days and longer count their days, which a chart's bars inside a day divide whole
  // (a weekly chart has its own weekly rank; months are no whole number of weeks)
  return seconds !== null && seconds >= chartSeconds && (seconds >= 86_400 ? chartSeconds <= 86_400 || seconds === chartSeconds : seconds % chartSeconds === 0);
}

export interface SmtProjectionConfig {
  rankEnabled: (rank: number) => boolean;
  directionVisible: (dir: SmtDirection) => boolean;
  monthlyMinSeconds: number;
  chartSeconds: number;
  nearbyBars: number | null;
  /** Only draw events whose second pivot is inside this window of bar times */
  dayWindow: { from: number; to: number } | null;
  cleanupMode: "All" | "Bypass Pivot A" | "Bypass Pivot B" | "Bypass Inside Range" | "None";
  aestheticBypass: boolean;
  historyLimit: number;
}

function emptyRange(): RangeState {
  return {
    currentHigh: null,
    previousHigh: null,
    currentLow: null,
    previousLow: null,
    currentHighBar: null,
    previousHighBar: null,
    currentLowBar: null,
    previousLowBar: null,
    cycleKey: null,
    previousCycleKey: null,
    hasCurrentRange: false,
    hasPreviousRange: false,
  };
}

/** The SMT engine's state copied by hand (this app's: quicker than structuredClone on every price update) */
export function cloneSmtState(state: SmtState): SmtState {
  return {
    ranges: state.ranges.map((r) => ({ ...r })),
    events: state.events.map((e) => ({ ...e })),
    slots: state.slots.map((s) => ({ ...s })),
    clocks: state.clocks.map((c) => ({ ...c })),
    cursors: [...state.cursors],
    created: [...state.created],
  };
}

export function createSmtState(): SmtState {
  return {
    ranges: Array.from({ length: SMT_CYCLES * SOURCES }, emptyRange),
    events: [],
    slots: Array.from({ length: LIVE_SLOTS }, () => ({ active: false, eventId: null, cycleKey: null })),
    clocks: Array.from({ length: SMT_CYCLES }, () => ({ start: null, close: 0 })),
    cursors: [0, 0, 0],
    created: [],
  };
}

const liveSlot = (rank: number, pairSlot: number, dir: SmtDirection) =>
  (rank - 1) * PAIRS * 2 + (pairSlot - 1) * 2 + (dir === 1 ? 1 : 0);

const eventId = (rank: number, pairSlot: number, dir: SmtDirection, cycleKey: number) =>
  cycleKey * 100 + liveSlot(rank, pairSlot, dir);

function structureType(isBull: boolean, y1: number, y2: number): number {
  if (isBull) return y2 > y1 ? 1 : y2 < y1 ? 2 : 0;
  return y2 > y1 ? 3 : y2 < y1 ? 4 : 0;
}

// Equality is not a liquidity take; strict extrema retain first-touch identity.
const highSwept = (current: number | null, previous: number | null) =>
  current !== null && previous !== null && current > previous;
const lowSwept = (current: number | null, previous: number | null) =>
  current !== null && previous !== null && current < previous;

/** Inverse pairs are normalised once into main-domain high/low liquidity actions. */
function buildSweeps(st: RangeState, inverse: boolean): SweepState {
  const ready = st.hasCurrentRange && st.hasPreviousRange;
  const highA = inverse ? st.previousLow : st.previousHigh;
  const highB = inverse ? st.currentLow : st.currentHigh;
  const lowA = inverse ? st.previousHigh : st.previousLow;
  const lowB = inverse ? st.currentHigh : st.currentLow;
  return {
    ready,
    highSwept: ready && (inverse ? lowSwept(highB, highA) : highSwept(highB, highA)),
    lowSwept: ready && (inverse ? highSwept(lowB, lowA) : lowSwept(lowB, lowA)),
    highPivotA: highA,
    highPivotB: highB,
    lowPivotA: lowA,
    lowPivotB: lowB,
    highBarA: inverse ? st.previousLowBar : st.previousHighBar,
    highBarB: inverse ? st.currentLowBar : st.currentHighBar,
    lowBarA: inverse ? st.previousHighBar : st.previousLowBar,
    lowBarB: inverse ? st.currentHighBar : st.currentLowBar,
  };
}

export function createSmtEngine(config: SmtEngineConfig) {
  const { bars, pairs, chartSeconds, dailyOpen } = config;
  const runs = SMT_RANKS.map((spec) => rankRuns(spec, chartSeconds, config.ownTimeframe ?? false));
  /** Scratch space reused on every bar */
  const pairBars: (Bar | null)[] = [null, null, null];

  const bodyIntersects = (index: number, bx1: number, bx2: number, y1: number, y2: number) => {
    const span = bx2 - bx1;
    if (span <= 3) return false;
    const from = Math.max(bx1 + 2, index - BODY_SCAN_LIMIT);
    const to = Math.min(bx2 - 2, index);
    for (let x = from; x <= to; x++) {
      const linePrice = y1 + ((y2 - y1) * (x - bx1)) / span;
      const bar = bars[x];
      if (Math.min(bar.open, bar.close) <= linePrice && linePrice <= Math.max(bar.open, bar.close)) {
        return true;
      }
    }
    return false;
  };

  const findEvent = (state: SmtState, id: number | null) =>
    id === null ? -1 : state.events.findIndex((event) => event.id === id);

  const releaseSlot = (state: SmtState, slot: number) => {
    state.slots[slot] = { active: false, eventId: null, cycleKey: null };
  };

  const removeLiveSlot = (state: SmtState, slot: number) => {
    const live = state.slots[slot];
    if (live.active) {
      const index = findEvent(state, live.eventId);
      if (index >= 0) state.events.splice(index, 1);
    }
    releaseSlot(state, slot);
  };

  /** Finalisation belongs to the main range transition and never to a line. */
  const finalizeSlot = (state: SmtState, slot: number, currentCycle: number) => {
    const live = state.slots[slot];
    if (!live.active || live.cycleKey === null || currentCycle === live.cycleKey) return;
    const event = state.events[findEvent(state, live.eventId)];
    if (event?.state === "live") {
      event.state = "confirmed";
      event.projectA = false;
      event.projectB = false;
      event.bypassed = false;
    }
    releaseSlot(state, slot);
  };

  const syncCandidate = (
    state: SmtState,
    index: number,
    valid: boolean,
    cycleKey: number,
    previousCycleKey: number | null,
    rank: number,
    pairSlot: number,
    dir: SmtDirection,
    y1: number | null,
    y2: number | null,
    b1: number | null,
    b2: number | null,
  ) => {
    const slot = liveSlot(rank, pairSlot, dir);
    const ready =
      previousCycleKey !== null && y1 !== null && y2 !== null && b1 !== null && b2 !== null;
    if (state.slots[slot].active && (!valid || !ready || state.slots[slot].cycleKey !== cycleKey)) {
      removeLiveSlot(state, slot);
    }
    if (!valid || !ready) return;

    const live = state.slots[slot];
    const existing = live.active ? state.events[findEvent(state, live.eventId)] : undefined;
    const blocked = () => rank !== 13 && bodyIntersects(index, b1, b2, y1, y2);
    if (!existing) {
      const id = eventId(rank, pairSlot, dir, cycleKey);
      state.events.unshift({
        id,
        rank,
        pairSlot,
        dir,
        cycleKey,
        pivotAPrice: y1,
        pivotBPrice: y2,
        pivotABar: b1,
        pivotBBar: b2,
        structType: structureType(dir === 1, y1, y2),
        state: "live",
        bodyBlocked: blocked(),
        projectA: false,
        projectB: false,
        bypassed: false,
      });
      state.slots[slot] = { active: true, eventId: id, cycleKey };
      state.created.push({ bar: index, rank, dir });
      if (state.created.length > CREATED_KEPT) state.created.shift();
      return;
    }
    const changed =
      existing.pivotAPrice !== y1 ||
      existing.pivotBPrice !== y2 ||
      existing.pivotABar !== b1 ||
      existing.pivotBBar !== b2;
    if (changed) {
      existing.pivotAPrice = y1;
      existing.pivotBPrice = y2;
      existing.pivotABar = b1;
      existing.pivotBBar = b2;
      existing.structType = structureType(dir === 1, y1, y2);
      existing.bodyBlocked = blocked();
    }
  };

  const updateRange = (
    st: RangeState,
    index: number,
    rangeKey: number,
    high: number | null,
    low: number | null,
  ) => {
    if (st.cycleKey === null) {
      st.cycleKey = rangeKey;
    } else if (rangeKey !== st.cycleKey) {
      st.previousHigh = st.currentHigh;
      st.previousLow = st.currentLow;
      st.previousHighBar = st.currentHighBar;
      st.previousLowBar = st.currentLowBar;
      st.previousCycleKey = st.cycleKey;
      st.hasPreviousRange = st.hasCurrentRange;
      st.currentHigh = null;
      st.currentLow = null;
      st.currentHighBar = null;
      st.currentLowBar = null;
      st.hasCurrentRange = false;
      st.cycleKey = rangeKey;
    }
    if (high === null || low === null) return;
    if (st.currentHigh === null || high > st.currentHigh) {
      st.currentHigh = high;
      st.currentHighBar = index;
    }
    if (st.currentLow === null || low < st.currentLow) {
      st.currentLow = low;
      st.currentLowBar = index;
    }
    st.hasCurrentRange = true;
  };

  return {
    create: createSmtState,
    clone: cloneSmtState,

    step(state: SmtState, index: number): void {
      const bar = bars[index];

      // The correlated markets' bars for this same moment, if they traded
      for (let p = 0; p < pairs.length; p++) {
        const list = pairs[p].bars;
        let cursor = state.cursors[p];
        while (cursor < list.length && list[cursor].time < bar.time) cursor += 1;
        state.cursors[p] = cursor;
        const found = list[cursor];
        pairBars[p] = found !== undefined && found.time === bar.time ? found : null;
      }

      for (let cycle = SMT_CYCLES - 1; cycle >= 0; cycle--) {
        const rank = cycle + 1;
        const spec = SMT_RANKS[cycle];
        // Calculation gates own engine cost. Show toggles own only final projection.
        if (!runs[cycle]) continue;

        const clock = state.clocks[cycle];
        if (clock.start === null || bar.time >= clock.close) {
          const period = periodOf(bar.time, spec.tf, dailyOpen);
          if (!period) continue;
          clock.start = period.start;
          clock.close = period.close;
        }
        const rangeKey = clock.start;

        const main = state.ranges[cycle * SOURCES];
        updateRange(main, index, rangeKey, bar.high, bar.low);
        for (let p = 0; p < pairs.length; p++) {
          const source = pairBars[p];
          updateRange(
            state.ranges[cycle * SOURCES + p + 1],
            index,
            rangeKey,
            source ? source.high : null,
            source ? source.low : null,
          );
        }

        if (main.cycleKey === null) continue;
        const mainSweep = buildSweeps(main, false);
        for (let p = 0; p < PAIRS; p++) {
          const pairSlot = p + 1;
          const bearSlot = liveSlot(rank, pairSlot, -1);
          const bullSlot = liveSlot(rank, pairSlot, 1);
          finalizeSlot(state, bearSlot, main.cycleKey);
          finalizeSlot(state, bullSlot, main.cycleKey);

          const pair = pairs[p];
          const pairState = state.ranges[cycle * SOURCES + pairSlot];
          const canResolve =
            pair !== undefined &&
            pairBars[p] !== null &&
            mainSweep.ready &&
            pairState.hasCurrentRange &&
            pairState.hasPreviousRange &&
            main.cycleKey === pairState.cycleKey &&
            main.previousCycleKey !== null &&
            main.previousCycleKey === pairState.previousCycleKey;

          if (!canResolve) {
            // Nothing to compare: withdraw any live candidates for this slot
            if (state.slots[bearSlot].active) removeLiveSlot(state, bearSlot);
            if (state.slots[bullSlot].active) removeLiveSlot(state, bullSlot);
            continue;
          }
          const pairSweep = buildSweeps(pairState, pair.inverse);
          // Pure divergence truth: exactly one synchronised market sweeps corresponding liquidity
          syncCandidate(
            state, index, mainSweep.highSwept !== pairSweep.highSwept,
            main.cycleKey, main.previousCycleKey, rank, pairSlot, -1,
            mainSweep.highPivotA, mainSweep.highPivotB, mainSweep.highBarA, mainSweep.highBarB,
          );
          syncCandidate(
            state, index, mainSweep.lowSwept !== pairSweep.lowSwept,
            main.cycleKey, main.previousCycleKey, rank, pairSlot, 1,
            mainSweep.lowPivotA, mainSweep.lowPivotB, mainSweep.lowBarA, mainSweep.lowBarB,
          );
        }
      }

      // Strict extreme breach: equality is a retest, not invalidation
      const { events } = state;
      for (let e = events.length - 1; e >= 0; e--) {
        const event = events[e];
        if (
          event.state === "confirmed" &&
          index > event.pivotBBar &&
          (event.dir === -1 ? bar.high > event.pivotBPrice : bar.low < event.pivotBPrice)
        ) {
          events.splice(e, 1);
        }
      }
      while (events.length > DOMAIN_EVENT_CAP) {
        let remove = events.length - 1;
        while (remove >= 0 && events[remove].state === "live") remove -= 1;
        if (remove < 0) break;
        events.splice(remove, 1);
      }
    },
  };
}

const structRequired = (rank: number) => rank >= 11;
const cleanupStructOk = (dominatedRank: number, dominated: number, dominant: number) =>
  !structRequired(dominatedRank) || (dominated !== 0 && dominated === dominant);

/**
 * Decides which events are drawn: visibility rules, then arbitration between
 * events that share pivots or sit inside one another, then the display caps.
 * Returns the events to draw, highest rank first.
 */
export function projectSmtEvents(
  events: SmtEvent[],
  bars: Bar[],
  config: SmtProjectionConfig,
): SmtEvent[] {
  const lastIndex = bars.length - 1;
  const monthlyOk = (rank: number) =>
    rank < 11 || config.monthlyMinSeconds === 0 || config.chartSeconds >= config.monthlyMinSeconds;
  const baseOk = (event: SmtEvent) =>
    event.state !== "invalidated" &&
    config.directionVisible(event.dir) &&
    config.rankEnabled(event.rank) &&
    monthlyOk(event.rank) &&
    (config.nearbyBars === null || event.pivotBBar >= lastIndex - config.nearbyBars) &&
    (config.dayWindow === null ||
      (bars[event.pivotBBar].time >= config.dayWindow.from &&
        bars[event.pivotBBar].time < config.dayWindow.to)) &&
    !event.bodyBlocked;

  for (const event of events) {
    event.projectA = baseOk(event);
    event.projectB = event.projectA;
    event.bypassed = false;
  }

  // Exact A-B arbitration is independent from optional cleanup modes
  const hardWinner = (dominant: SmtEvent, candidate: SmtEvent) =>
    dominant.rank > candidate.rank ||
    (dominant.rank === candidate.rank && dominant.pairSlot < candidate.pairSlot) ||
    (dominant.rank === candidate.rank &&
      dominant.pairSlot === candidate.pairSlot &&
      dominant.id < candidate.id);
  for (const candidate of events) {
    candidate.projectB =
      candidate.projectA &&
      !events.some(
        (other) =>
          other !== candidate &&
          other.projectA &&
          other.dir === candidate.dir &&
          other.pivotABar === candidate.pivotABar &&
          other.pivotBBar === candidate.pivotBBar &&
          hardWinner(other, candidate),
      );
  }

  const insideDominates = (keeper: SmtEvent, candidate: SmtEvent) => {
    const keepLeft = Math.min(keeper.pivotABar, keeper.pivotBBar);
    const keepRight = Math.max(keeper.pivotABar, keeper.pivotBBar);
    const left = Math.min(candidate.pivotABar, candidate.pivotBBar);
    const right = Math.max(candidate.pivotABar, candidate.pivotBBar);
    const keepSpan = keepRight - keepLeft;
    const span = right - left;
    return (
      left >= keepLeft + 1 &&
      right <= keepRight - 1 &&
      keepSpan > span &&
      span > 0 &&
      keepSpan >= 3 &&
      keeper.dir === candidate.dir &&
      cleanupStructOk(candidate.rank, candidate.structType, keeper.structType) &&
      (keeper.rank > candidate.rank || (keeper.rank === candidate.rank && keepSpan > span))
    );
  };
  const cleanInside = config.cleanupMode !== "Bypass Inside Range" && config.cleanupMode !== "None";
  const bypassInside = config.cleanupMode === "Bypass Inside Range";
  const insideLosers = events.map(
    (candidate) =>
      (cleanInside || bypassInside) &&
      candidate.projectB &&
      events.some((keeper) => keeper !== candidate && keeper.projectB && insideDominates(keeper, candidate)),
  );
  events.forEach((event, i) => {
    event.projectA = event.projectB && !(cleanInside && insideLosers[i]);
    event.bypassed = config.aestheticBypass && bypassInside && insideLosers[i];
  });

  const cleanA = config.cleanupMode !== "Bypass Pivot A" && config.cleanupMode !== "None";
  const cleanB = config.cleanupMode !== "Bypass Pivot B" && config.cleanupMode !== "None";
  const bypassA = config.cleanupMode === "Bypass Pivot A";
  const bypassB = config.cleanupMode === "Bypass Pivot B";
  const pivotLoses = (candidate: SmtEvent, pivotA: boolean) =>
    candidate.projectA &&
    events.some(
      (other) =>
        other !== candidate &&
        other.projectA &&
        (pivotA
          ? other.pivotABar === candidate.pivotABar
          : other.pivotBBar === candidate.pivotBBar) &&
        other.dir === candidate.dir &&
        cleanupStructOk(candidate.rank, candidate.structType, other.structType) &&
        (other.rank > candidate.rank || (other.rank === candidate.rank && other.id < candidate.id)),
    );
  const pivotResults = events.map((event) => ({
    a: (cleanA || bypassA) && pivotLoses(event, true),
    b: (cleanB || bypassB) && pivotLoses(event, false),
  }));
  events.forEach((event, i) => {
    const { a, b } = pivotResults[i];
    event.projectB = event.projectA && !((cleanA && a) || (cleanB && b));
    event.bypassed =
      event.bypassed || (config.aestheticBypass && ((bypassA && a) || (bypassB && b)));
  });

  // Display caps are resolved by rank first, then recency
  const buckets = new Array<number>(LIVE_SLOTS).fill(0);
  const drawn: SmtEvent[] = [];
  for (let rank = SMT_CYCLES; rank >= 1; rank--) {
    for (const event of events) {
      if (event.rank !== rank || !event.projectB) continue;
      if (event.state === "confirmed") {
        const bucket = liveSlot(event.rank, event.pairSlot, event.dir);
        if (buckets[bucket] >= config.historyLimit) continue;
        buckets[bucket] += 1;
      }
      if (drawn.length >= RENDER_EVENT_CAP) continue;
      drawn.push(event);
    }
  }
  return drawn;
}
