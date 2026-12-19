"use client";

import { useSyncExternalStore } from "react";
import type { TradeReplay } from "@/lib/journal/replay";
import { replayMinute, stepAt } from "@/lib/market/replay";

// The replay's clock, shared by every chart on the page so they all show the
// same moment (a 1m chart and its higher timeframes together). Charts read
// the moment and cut their bars off there; the controls move it. Nothing
// here is saved: a replay ends when the app is reopened.

/** A moment worth jumping to in a trade's replay */
export interface ReplayMark {
  /** Unix seconds, a whole minute */
  at: number;
  label: string;
  /** A trade's own moments, a session's hours, and when looking back at a practice session: its trades in and out, and the market's setups */
  kind: "before" | "armed" | "fill" | "exit" | "after" | "in" | "out" | "setup";
}

export interface ReplayTrade {
  id: string;
  symbol: string;
  /** Where the slider starts and ends (unix seconds) */
  from: number;
  to: number;
  marks: ReplayMark[];
  /** When thoughts were written, for dots on the slider (unix seconds) */
  thoughts: number[];
}

export interface Replay {
  /** The moment shown (unix seconds, a whole minute): bars up to the minute that ended then */
  at: number;
  playing: boolean;
  /** Steps a second while playing */
  speed: number;
  /** Seconds per step: a whole number of minutes */
  step: number;
  /** The latest it can go: the minute it started in */
  limit: number;
  /** The trade being replayed, if it was started from one (or a practice session's timeline) */
  trade: ReplayTrade | null;
  /** Where it stops of itself: a practice session's end */
  stopAt: number | null;
  /** How far past `stopAt` it goes while a practice trade is on: the day's close (2 Oct 2026: a morning trade runs till then if need be) */
  runOn: number | null;
  /** Forward stops here until released: a practice session traded like it's live waits at 09:25 for the plan */
  hold: number | null;
  /** Live pace through a window (a practice session traded like it's live) */
  pace: ReplayPace | null;
  /**
   * Playing goes straight here, without pausing as candles close, then waits
   * once: a prop run that enters only from a time (asked for 2 Oct 2026)
   */
  pauseAt: number | null;
  /** Why it stopped by itself, waiting for the trader: a candle closed at the live pace, the window ended, or the run's entry time came */
  paused: "close" | "window" | "entry" | "out" | null;
  /**
   * A practice trade that ran on past the session's end has closed (19 Oct 2026: the summary came up the
   * minute the target filled, so the candle that hit it was never seen): the replay stays, paused there, free to play on
   * to `runOn` at its own speed, until the trader ends the session. Nothing new is armed past the end
   */
  watching?: boolean;
  /**
   * Playing fast to the next setup (9 Oct 2026, asked for to get to setups quicker): at FAST_SPEED a minute a step, past
   * the live pace's pauses, until the chart worked on sees a new two-stage ✓ (`setupSeen`), then paused there
   */
  seeking?: boolean;
}

/**
 * Live pace (1 Oct 2026, as practice felt rushed): through the window the
 * replay only goes on by playing, a minute every `seconds`, never past the
 * furthest minute seen (stepping back to look again, and forward up to
 * there, stay free), and it pauses as each candle of `pauseEvery` closes.
 */
export interface ReplayPace {
  /** The window, unix seconds: the bell to the end of the trader's window */
  from: number;
  to: number;
  /** Seconds each minute takes */
  seconds: number;
  /** Pauses as each candle of this many seconds closes, or of the chart worked on ("candle"); null never */
  pauseEvery: number | "candle" | null;
  /** The furthest moment shown */
  seen: number;
  /**
   * Playing the rest fast (6 Oct 2026, asked for to see how the session plays out after a trade without waiting on the
   * paced candles): no live edge, no pauses at candle closes, the replay's own speed, until taken back (`hurryReplay`)
   */
  fast?: boolean;
  /**
   * Honest mode (25 Oct 2026): no step back, no scrub or jump to
   * an earlier moment, until the session is over (`freeReplay` drops the pace), but one candle (`rewindFloor`). Looking
   * at played candles by scrolling the chart stays free; it never goes on by itself either
   */
  noRewind?: boolean;
  /**
   * A practice trade is in (leg 1 filled): candle closes do not pause it and
   * the window's end does not stop it, so the trade plays out a minute at a
   * time; a trade is left alone once in (1 Oct 2026)
   */
  inTrade?: boolean;
}

/** How far either side of a trade its replay reaches */
const AROUND = 30 * 60;

/**
 * A finished trade's replay: from 30 minutes before it was armed to 30
 * after its last exit, with its moments to jump to. Each moment is shown
 * from the end of its minute, so the event itself is on the chart.
 */
export function replayTradeOf(trade: TradeReplay, limit: number): ReplayTrade {
  const raw: ReplayMark[] = [
    { at: replayMinute(trade.start) - AROUND, label: "30m before", kind: "before" },
    { at: replayMinute(trade.start, true), label: "Armed", kind: "armed" },
    ...trade.legs
      .filter((leg) => leg.filled && leg.entryTime !== null)
      .map((leg): ReplayMark => ({ at: replayMinute(leg.entryTime!, true), label: trade.legs.every((l) => l.slot === 1) ? "Filled" : `L${leg.slot} filled`, kind: "fill" })),
    { at: replayMinute(trade.end, true), label: "Exit", kind: "exit" },
    { at: replayMinute(trade.end, true) + AROUND, label: "30m after", kind: "after" },
  ];
  // Moments in the same minute share a mark: "Armed · L1 filled"
  const marks: ReplayMark[] = [];
  for (const mark of raw.filter((m) => m.at <= limit).sort((a, b) => a.at - b.at)) {
    const same = marks.find((m) => m.at === mark.at);
    if (same) same.label = `${same.label} · ${mark.label}`;
    else marks.push({ ...mark });
  }
  return {
    id: trade.id,
    symbol: trade.symbol,
    from: marks[0]?.at ?? replayMinute(trade.start),
    to: Math.min(limit, replayMinute(trade.end, true) + AROUND),
    marks,
    thoughts: trade.thoughts.map((t) => Math.floor(t.at / 1000)),
  };
}

export const REPLAY_SPEEDS = [1, 2, 5, 10];
export const REPLAY_STEPS = [60, 300, 900, 3600];

let replay: Replay | null = null;
/** Speed and step carry over from one replay to the next while the app is open */
let prefs = { speed: 2, step: 60 };
/** Waiting for the trader to click where a replay starts */
let picking = false;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function set(next: Replay | null): void {
  if (next?.pace && next.at > next.pace.seen) next = { ...next, pace: { ...next.pace, seen: next.at } };
  // Stopped for any reason while finding the next setup (a ✓, the session's end, the trader's pause): the speed and
  // the live pace as they were
  if (next?.seeking && !next.playing) {
    next = { ...next, seeking: false, speed: beforeSeek.speed, step: beforeSeek.step, ...(next.pace ? { pace: { ...next.pace, fast: beforeSeek.fast } } : {}) };
  }
  // Reached the entry time by stepping or seeking: nothing left to wait for
  if (next?.pauseAt != null && next.at >= next.pauseAt) next = { ...next, pauseAt: null };
  // Playing again: it is no longer waiting where it stopped
  if (next?.paused && next.playing) next = { ...next, paused: null };
  replay = next;
  if (next) prefs = { speed: next.speed, step: next.step };
  // The play loop runs only while playing, at the speed chosen (or the live pace at its edge)
  if (timer) clearInterval(timer);
  timer = null;
  if (next?.playing) timer = setInterval(tick, atLiveEdge(next) ? next.pace!.seconds * 1000 : 1000 / next.speed);
  emit();
}

/**
 * At the furthest minute seen inside a live-pace window: only playing goes on
 * from here, a minute at a time. A trade running on past the session's end
 * plays at the replay's own speed.
 */
export function atLiveEdge(r: Replay): boolean {
  return (
    r.pace !== null &&
    !r.pace.fast &&
    r.at >= r.pace.from &&
    (r.at < r.pace.to || Boolean(r.pace.inTrade)) &&
    r.at >= r.pace.seen &&
    (r.stopAt === null || r.at < r.stopAt)
  );
}

/** The furthest a step, a seek or playing at the usual speed may go: the end, a hold, and in a live-pace window the furthest minute seen */
export function replayCap(r: Replay): number {
  let cap = r.limit;
  if (r.hold !== null) cap = Math.min(cap, r.hold);
  // Not past the window's start by a big step, nor inside it past what has been seen
  if (r.pace && !r.pace.fast && r.pace.seen < r.pace.to) cap = Math.min(cap, Math.max(r.pace.seen, r.pace.from));
  return cap;
}

/** Whether playing can go on from here */
export function canAdvance(r: Replay): boolean {
  return r.at < replayCap(r) || (atLiveEdge(r) && r.at < r.limit);
}

/** One step of playing: a minute at the live edge (pausing as a candle closes, and where the window ends), else a step */
function tick(): void {
  const r = replay;
  if (!r) return;
  if (!atLiveEdge(r)) {
    // A step would pass the entry time: stop on it
    if (r.pauseAt !== null && r.at < r.pauseAt && stepAt(r.at, r.step, 1) >= r.pauseAt && replayCap(r) >= r.pauseAt) {
      set({ ...r, at: r.pauseAt, playing: false, pauseAt: null, paused: "entry" });
      return;
    }
    stepReplay(1);
    return;
  }
  set(liveMinute(r, true));
}

/**
 * The next minute at the live edge, as playing shows it: stopping on the entry time and where the window ends, and while
 * playing as a candle closes. Taken by hand (→, 25 Oct 2026; it
 * waited the pace before), it shows the minute at once and stays paused, still never past a minute not yet seen
 */
function liveMinute(r: Replay, playing: boolean): Replay {
  const pace = r.pace!;
  const at = Math.min(stepAt(r.at, 60, 1), r.limit);
  if (r.pauseAt !== null && r.at < r.pauseAt && at >= r.pauseAt) return { ...r, at, playing: false, pauseAt: null, paused: "entry" };
  const every = pauseSeconds(pace.pauseEvery, chartCandle);
  const closed = playing && r.pauseAt === null && !pace.inTrade && every !== null && at % every === 0;
  const ended = !(at < pace.to || Boolean(pace.inTrade)) || at >= r.limit;
  const on = playing && !closed && !ended;
  return { ...r, at, playing: on, paused: on ? null : ended && at >= pace.to ? "window" : closed ? "close" : null };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The replay on, or null when the charts are live */
export function useReplay(): Replay | null {
  return useSyncExternalStore(subscribe, () => replay, () => null);
}

export function currentReplay(): Replay | null {
  return replay;
}

/** Whether the charts are waiting for a click on where to start */
export function useReplayPicking(): boolean {
  return useSyncExternalStore(subscribe, () => picking, () => false);
}

export function isPickingReplay(): boolean {
  return picking;
}

export function pickReplayStart(on: boolean): void {
  picking = on;
  emit();
}

/**
 * Starts a replay at `at` (any time; shown from its whole minute), paused;
 * `stopAt` ends it there (a practice session), and `rules` hold it (a hold,
 * live pace through a window)
 */
export function startReplay(
  at: number,
  trade: ReplayTrade | null = null,
  stopAt: number | null = null,
  rules: { hold?: number; pace?: Omit<ReplayPace, "seen">; runOn?: number; pauseAt?: number } = {},
): void {
  const limit = Math.min(replayMinute(Date.now() / 1000), stopAt ?? Infinity);
  const start = Math.min(replayMinute(at), limit);
  picking = false;
  set({
    at: start,
    playing: false,
    speed: prefs.speed,
    step: prefs.step,
    limit,
    trade,
    stopAt,
    runOn: rules.runOn ?? null,
    hold: rules.hold ?? null,
    pace: rules.pace ? { ...rules.pace, seen: start } : null,
    pauseAt: rules.pauseAt !== undefined && rules.pauseAt > start ? rules.pauseAt : null,
    paused: null,
  });
}

/**
 * Whether a practice trade is in. The live pace plays it out without
 * pausing, and the session's end does not stop it: it runs on to `runOn`
 * (the day's close) until the trade is out. Out again past the window's or
 * the session's end, the replay stops there as that end would have.
 */
export function setReplayInTrade(on: boolean): void {
  const r = replay;
  if (!r) return;
  const extended = on || Boolean(r.watching);
  const limit = r.stopAt !== null && r.runOn !== null ? Math.min(replayMinute(Date.now() / 1000), extended ? Math.max(r.stopAt, r.runOn) : r.stopAt) : r.limit;
  const paceChanged = r.pace !== null && Boolean(r.pace.inTrade) !== on;
  if (!paceChanged && limit === r.limit) return;
  const pace = r.pace && paceChanged ? { ...r.pace, inTrade: on } : r.pace;
  const done = !extended && r.playing && ((pace !== null && r.at >= pace.to) || (r.stopAt !== null && r.at >= r.stopAt));
  set({ ...r, pace, limit, ...(done ? { playing: false, paused: "window" as const } : {}) });
}

/**
 * A trade that ran on past the session's end is out: the replay stays where it is, paused, and may play on to the day's
 * close; the session ends when the trader ends it
 */
export function watchReplay(): void {
  const r = replay;
  if (!r || r.watching) return;
  const limit = r.stopAt !== null && r.runOn !== null ? Math.min(replayMinute(Date.now() / 1000), Math.max(r.stopAt, r.runOn)) : r.limit;
  set({ ...r, watching: true, limit, playing: false, paused: "out" });
}

/** The speed and step the rest of a session plays at when hurried: ten minutes a second, candle by candle */
export const FAST_SPEED = 10;

/**
 * Plays the rest of a live-pace session fast (`fast`), playing at once: no pacing and no pauses as candles close, a
 * minute a step at FAST_SPEED, still stopping at the session's end (and a trade still on runs on as before). False
 * takes the live pace up again from the moment shown, should another setup come.
 */
export function hurryReplay(fast: boolean): void {
  const r = replay;
  if (!r?.pace || Boolean(r.pace.fast) === fast) return;
  if (fast) {
    prefsBeforeFast = { speed: r.speed, step: r.step };
    const next: Replay = { ...r, pace: { ...r.pace, fast: true }, speed: FAST_SPEED, step: 60, paused: null };
    set({ ...next, playing: canAdvance(next) });
  } else {
    set({ ...r, pace: { ...r.pace, fast: false, seen: r.at }, speed: prefsBeforeFast.speed, step: prefsBeforeFast.step });
  }
}
/** The speed and step chosen before hurrying, put back with the live pace */
let prefsBeforeFast = { speed: 2, step: 60 };
/** The speed, step and hurry as they were before finding the next setup */
let beforeSeek = { speed: 2, step: 60, fast: false as boolean | undefined };

/**
 * Plays fast to the next setup (`on`), or stops looking: a minute a step at FAST_SPEED, past the live pace's pauses
 * (as "Fast to the end"), until a new two-stage ✓ shows on the chart worked on (`setupSeen`), the session's end or a
 * pause. It stops at the minute the ✓ first shows, as GXV draws it on the forming candle
 */
export function seekSetup(on: boolean): void {
  const r = replay;
  if (!r || Boolean(r.seeking) === on) return;
  if (!on) {
    set({ ...r, playing: false });
    return;
  }
  beforeSeek = { speed: r.speed, step: r.step, fast: r.pace?.fast };
  seekFrom = r.at;
  const next: Replay = { ...r, seeking: true, speed: FAST_SPEED, step: 60, paused: null, ...(r.pace ? { pace: { ...r.pace, fast: true } } : {}) };
  set({ ...next, playing: canAdvance(next) });
}

/** The moment finding the next setup began */
let seekFrom = 0;

/**
 * A new two-stage ✓ came into view: finding the next setup stops here, when its candle (opening at `at`, `seconds` long)
 * was still forming or closed after the finding began (16 Oct 2026: a ✓ on an older candle that shows only once the
 * compared markets' bars are in is no new setup, and stopped freestyle's first jump at once)
 */
export function setupSeen(at?: number, seconds?: number): void {
  if (!replay?.seeking) return;
  if (at !== undefined && seconds !== undefined && at + seconds <= seekFrom) return;
  set({ ...replay, playing: false });
}

/** Lets the replay go on past its hold */
export function releaseReplay(): void {
  if (replay?.hold != null) set({ ...replay, hold: null });
}

/** Drops the hold and the live pace: the session is over, and looking back at it is free */
export function freeReplay(): void {
  if (replay && (replay.hold !== null || replay.pace)) set({ ...replay, hold: null, pace: null });
}

export function stopReplay(): void {
  picking = false;
  set(null);
}

/**
 * How far back honest mode lets the replay go: one candle of the chart worked on (a minute off the clock's candles) before
 * the furthest moment seen (25 Oct 2026, on 1m: a big candle can run through an entry they would have taken
 * live, inside it); no limit outside honest mode
 */
export const rewindFloor = (r: Replay): number => (r.pace?.noRewind ? r.pace.seen - (chartCandle ?? 60) : -Infinity);

/** Whether honest mode refuses this move: back past one candle */
export const rewindRefused = (r: Replay, at: number): boolean => at < r.at && at < rewindFloor(r);

/** Whether a step back can go anywhere: honest mode, at its one candle back already, cannot */
export const canStepBack = (r: Replay): boolean => r.at > rewindFloor(r);

/** Where a move to `at` lands: back past honest mode's one candle, held to it; null when that is no move back at all */
function backTo(r: Replay, at: number): number | null {
  if (at >= r.at) return at;
  const held = Math.max(at, rewindFloor(r));
  return held < r.at ? held : null;
}

export function seekReplay(at: number): void {
  const to = replay ? backTo(replay, replayMinute(at)) : null;
  if (!replay || to === null) return;
  set({ ...replay, at: Math.max(0, Math.min(to, replayCap(replay))), paused: null });
}

/**
 * A deliberate move to a moment, the timeline dragged or one of its marks clicked (9 Oct 2026, asked for to scrub to a
 * time in a session): anywhere up to the session's end, past the live pace's furthest minute too, from where the live
 * pace plays on
 */
export function jumpReplay(at: number): void {
  const to = replay ? backTo(replay, replayMinute(at)) : null;
  if (!replay || to === null) return;
  set({ ...replay, at: Math.max(0, Math.min(to, replay.limit)), paused: null });
}

/**
 * One step forward or back; playing stops at the latest it can go, and at the live edge goes on at the live pace. Forward
 * at the live edge is the next minute at once (`liveMinute`): the next candle on a 1m chart, a minute of a longer one
 */
export function stepReplay(direction: 1 | -1): void {
  if (!replay) return;
  if (direction > 0 && atLiveEdge(replay)) {
    if (replay.at < replay.limit) set(liveMinute(replay, replay.playing));
    return;
  }
  const cap = replayCap(replay);
  const back = direction < 0 ? backTo(replay, stepAt(replay.at, replay.step, direction)) : null;
  if (direction < 0 && back === null) return;
  const at = direction > 0 ? Math.min(stepAt(replay.at, replay.step, direction), Math.max(cap, replay.at)) : back!;
  // A step that cannot go anywhere (the live edge) leaves it waiting as it was
  const next = { ...replay, at, paused: at === replay.at ? replay.paused : null };
  set({ ...next, playing: replay.playing && canAdvance(next) });
}

export function playReplay(playing: boolean): void {
  if (!replay || replay.playing === playing) return;
  // Played to the end (or to a hold): there is nothing further to show yet
  if (playing && !canAdvance(replay)) return;
  // At the live edge the first minute comes at once, then the pace (25 Oct 2026: on a 1m chart pausing each candle, a
  // press waited the pace for every candle)
  if (playing && atLiveEdge(replay)) {
    set(liveMinute(replay, true));
    return;
  }
  set({ ...replay, playing });
}

/** The candle of the chart worked on, for the live pace's pauses (seconds; null off the clock's candles) */
let chartCandle: number | null = null;
export function setReplayCandle(seconds: number | null): void {
  chartCandle = seconds;
}

/**
 * The live pace's pause in seconds: each of the chart's candles ("candle"; 5m off a chart of a whole part of an hour), or
 * the minutes chosen, except one the chart's candle does not fit (5m on a 3m chart, whose candles close at :33 and :36
 * while the pause came at :35 and play ran on past the close; 17 Oct 2026), which pauses on the chart's candles instead
 */
export function pauseSeconds(pauseEvery: number | "candle" | null, candle: number | null): number | null {
  const own = candle !== null && candle > 0 && candle <= 3600 && 3600 % candle === 0 ? candle : null;
  if (pauseEvery === null) return null;
  if (pauseEvery === "candle") return own ?? 300;
  if (own !== null && own < pauseEvery && pauseEvery % own !== 0) return own;
  return pauseEvery;
}

/** The live pace's pause changed during a session (the replay bar's choice) */
export function setReplayPause(pauseEvery: number | "candle" | null): void {
  if (replay?.pace) set({ ...replay, pace: { ...replay.pace, pauseEvery } });
}

/** The pause in force now, in seconds */
export const pauseNow = (r: Replay): number | null => (r.pace ? pauseSeconds(r.pace.pauseEvery, chartCandle) : null);

/** The candle of the chart worked on (seconds), as the live pace reads it */
export const replayCandle = (): number | null => chartCandle;

/** Honest mode turned on during a session (the replay bar's lock); it is not turned off until the session is over */
export function lockRewind(): void {
  if (replay?.pace && !replay.pace.noRewind) set({ ...replay, pace: { ...replay.pace, noRewind: true } });
}

/** The live pace's seconds a minute changed during a session (the replay bar's choice, 25 Oct 2026) */
export function setReplayPace(seconds: number): void {
  if (replay?.pace && replay.pace.seconds !== seconds) set({ ...replay, pace: { ...replay.pace, seconds } });
}

export function setReplaySpeed(speed: number): void {
  if (replay) set({ ...replay, speed });
}

export function setReplayStep(step: number): void {
  if (replay) set({ ...replay, step });
}
