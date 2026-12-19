"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatBarTime } from "@/lib/market/time";
import { DAY_CHIPS, SPEEDS, dateOf, morningOf, roomyChips, tradingDayOf } from "./playback";

// The strip under a replayed chart: play and pause, a candle back or on, the speed, and the trading day as a timeline
// to drag along, with chips for the times worth jumping to. The Trade page's rewind and the Backtest page's mornings
// both use it; each says what lies at either end.

export interface StripMark {
  /** Unix seconds */
  at: number;
  kind: "in" | "out";
  title: string;
}

interface Props {
  at: number;
  playing: boolean;
  speed: number;
  /** The earliest and latest the replay may show */
  earliest: number;
  latest: number;
  /** The timeline's span; the trading day holding `at` when absent */
  span?: { from: number; to: number };
  onPlay(): void;
  onSpeed(speed: number): void;
  /** A candle either way; `big` five */
  onStep(direction: 1 | -1, big: boolean): void;
  onSeek(at: number): void;
  /** Going back is held (Honest mode at its limit) */
  backHeld?: string | null;
  /** Its trades in and out, as dots on the timeline */
  marks?: StripMark[];
  /** Shown before the controls (what is being replayed) and after them (Live, End morning) */
  lead?: ReactNode;
  tail?: ReactNode;
  /** Days on either side and a date to jump to (the Trade page's rewind) */
  days?: boolean;
  /**
   * The times to jump to along the timeline, the most important first (those with no room beside one before them are
   * left out); the trading day's (18:00, 03:00, 08:00, 09:30, 12:00, 16:00) when absent
   */
  chips?: { label: string; at: number }[];
  /** The time shown in place of the date and time (Honest mode hides the date) */
  clock?: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function ReplayStrip(props: Props) {
  const { at, playing, earliest, latest } = props;
  const span = props.span ?? tradingDayOf(at);
  const width = Math.max(60, span.to - span.from);
  const share = (t: number) => `${clamp(((t - span.from) / width) * 100, 0, 100)}%`;
  const seek = (t: number) => props.onSeek(clamp(Math.round(t / 60) * 60, earliest, latest));
  // The timeline's width, so chips too close to sit side by side are left out
  const track = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  useEffect(() => {
    const el = track.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setTrackWidth(entry.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const chips = roomyChips(
    (props.chips ?? DAY_CHIPS.map((c) => ({ label: c.label, at: span.from + c.hours * 3600 }))).filter((c) => c.at >= span.from && c.at <= span.to),
    span,
    trackWidth,
  );
  const button = "flex h-7 min-w-7 items-center justify-center rounded-md border border-line px-1.5 hover:bg-surface-2 disabled:opacity-40";
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-line bg-surface px-3 py-2 text-xs" role="group" aria-label="Replay">
      <div className="flex flex-wrap items-center gap-1.5">
        {props.lead}
        <button
          type="button"
          className={button}
          disabled={at <= earliest || !!props.backHeld}
          onClick={(e) => props.onStep(-1, e.shiftKey)}
          title={props.backHeld ?? "A candle back · ← (Shift: five)"}
          aria-label="A candle back"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="currentColor">
            <path d="M4 3h1.6v10H4zM13 3.5v9L6.5 8z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={props.onPlay}
          disabled={!playing && at >= latest}
          className="flex h-7 w-16 items-center justify-center gap-1 rounded-md bg-accent font-medium text-accent-text disabled:opacity-40"
          title="Space"
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          className={button}
          disabled={at >= latest}
          onClick={(e) => props.onStep(1, e.shiftKey)}
          title="A candle on · → (Shift: five)"
          aria-label="A candle on"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="currentColor">
            <path d="M10.4 3H12v10h-1.6zM3 3.5v9L9.5 8z" />
          </svg>
        </button>
        <select
          value={props.speed}
          onChange={(e) => props.onSpeed(Number(e.target.value))}
          className="h-7 rounded-md border border-line bg-surface px-1 font-mono"
          aria-label="Speed"
        >
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s} min/s
            </option>
          ))}
        </select>
        <span className="tabular font-mono text-text" title="The last minute shown ended then (New York time)">
          {props.clock ?? formatBarTime(at - 60, "1m")}
        </span>
        {props.days && (
          <>
            <button
              type="button"
              className={button}
              disabled={at - 86_400 < earliest}
              onClick={() => seek(Math.max(earliest, at - 86_400))}
              title="The day before, same time"
            >
              ‹ Day
            </button>
            <button type="button" className={button} disabled={at + 86_400 > latest} onClick={() => seek(Math.min(latest, at + 86_400))} title="The day after, same time">
              Day ›
            </button>
            <input
              type="date"
              value={dateOf(at)}
              min={dateOf(earliest)}
              max={dateOf(latest)}
              onChange={(e) => {
                const t = morningOf(e.target.value);
                if (t !== null) seek(t);
              }}
              className="h-7 rounded-md border border-line bg-surface px-1 font-mono"
              aria-label="Go to a date (its 09:30)"
            />
          </>
        )}
        <span className="flex-1" />
        {props.tail}
      </div>
      <div ref={track} className="relative pt-3.5">
        {chips.map((c) => {
          const t = c.at;
          const off = t < earliest || t > latest;
          return (
            <button
              key={c.label}
              type="button"
              disabled={off}
              onClick={() => seek(t)}
              className={`absolute top-0 rounded px-0.5 font-mono text-[10px] leading-3 text-muted hover:text-text disabled:opacity-30 ${t === span.from ? "" : t >= span.to ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: share(t) }}
              title={`Go to ${c.label}`}
            >
              {c.label}
            </button>
          );
        })}
        <div className="relative h-4">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded bg-surface-2" />
          <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded bg-accent/60" style={{ width: share(at) }} />
          {props.marks?.map((m, i) => (
            <span
              key={i}
              title={m.title}
              className={`absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ${m.kind === "in" ? "bg-text" : "border border-text bg-surface"}`}
              style={{ left: share(m.at) }}
            />
          ))}
          <input
            type="range"
            min={span.from}
            max={span.to}
            step={60}
            value={clamp(at, span.from, span.to)}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Where in the day"
            className="replay-range absolute inset-0 h-4 w-full cursor-pointer appearance-none bg-transparent"
          />
        </div>
      </div>
    </div>
  );
}
