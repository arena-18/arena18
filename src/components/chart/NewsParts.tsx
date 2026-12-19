"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { newsNear, nextNews, type NewsMoment, type NewsNear } from "@/lib/news/news";
import { periodOf } from "@/lib/market/periods";
import { barWallClock, formatClock } from "@/lib/market/time";
import { playAlertSound } from "@/lib/sound";
import { useNewsMoments, useWallClock } from "./newsStore";

// US red folder news beside the charts (5 Dec 2026, brought over from the private app this edition came from; src/lib/news/news.ts):
//   - the legend's chip: the next red event and how long until it, amber within the hour, red in the last 15 minutes
//     and for 2 after it is out; hover or tap for today's and the week's with forecasts and the previous figures;
//   - a callout 15 and 2 minutes before, put away by hand or 2 minutes after it is out, with a sound and a
//     notification when the page is out of view on live prices.
// In a replay (a backtest, the Trade page's rewind) both count from the replay's moment, as the schedule was known
// then, and the figure that came out is never shown.

const clock = (t: number) => formatClock(barWallClock(t, "1m"));
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" });
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** How long after a moment it still reads as out now, seconds */
const OUT_NOW = 120;

/** "in 42m", "in 2h 10m", "in 3 days" */
export function untilText(seconds: number): string {
  const minutes = Math.max(0, Math.ceil(seconds / 60));
  if (minutes < 60) return `in ${minutes}m`;
  if (minutes < 24 * 60) return `in ${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
  const days = Math.round(minutes / (24 * 60));
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

export type NewsTone = "far" | "soon" | "near" | "now";

/** How close the next one is: out now (and 2 minutes after), within 15 minutes, within the hour, or further */
export function newsTone(next: NewsMoment | null, now: number): NewsTone {
  if (!next) return "far";
  const left = next.at - now;
  if (left <= 0) return "now";
  if (left <= 15 * 60) return "near";
  if (left <= 3600) return "soon";
  return "far";
}

/** The one the chip names: out in the last 2 minutes, else the next */
export function chipNews(moments: readonly NewsMoment[], now: number): NewsMoment | null {
  const out = [...moments].reverse().find((m) => m.at <= now && m.at + OUT_NOW > now);
  return out ?? nextNews(moments as NewsMoment[], now);
}

/** What the chip says */
export function chipText(next: NewsMoment | null, now: number): string {
  if (!next) return "None ahead";
  const name = next.names.join(" · ");
  if (next.at <= now) return `${name} out now`;
  if (dayKey.format(next.at * 1000) === dayKey.format(now * 1000)) return `${name} ${clock(next.at)} · ${untilText(next.at - now).replace(/^in /, "")}`;
  return `${name} ${weekday.format(next.at * 1000)} ${clock(next.at)}`;
}

const toneText: Record<NewsTone, string> = { far: "text-muted", soon: "text-warn", near: "text-loss", now: "text-loss" };
const toneDot: Record<NewsTone, string> = { far: "bg-muted/60", soon: "bg-warn", near: "bg-loss", now: "bg-loss animate-pulse" };

export function NewsChip({ moments, now, replay }: { moments: NewsMoment[]; now: number; replay: boolean }) {
  const chipRef = useRef<HTMLSpanElement>(null);
  const [tapped, setTapped] = useState(false);
  useEffect(() => {
    if (!tapped) return;
    const away = (e: PointerEvent) => {
      if (!chipRef.current?.contains(e.target as Node)) setTapped(false);
    };
    document.addEventListener("pointerdown", away, { capture: true });
    return () => document.removeEventListener("pointerdown", away, { capture: true });
  }, [tapped]);
  if (!now || !moments.length) return null;
  const next = chipNews(moments, now);
  const tone = newsTone(next, now);
  const today = dayKey.format(now * 1000);
  // The card: today's red news, and the next 7 days'
  const listed = moments.filter((m) => (m.at >= now - 86_400 && m.at < now && dayKey.format(m.at * 1000) === today) || (m.at >= now && m.at < now + 7 * 86_400));
  return (
    <span ref={chipRef} className="group/news pointer-events-auto relative inline-flex">
      <button
        type="button"
        onPointerUp={(e) => {
          if (e.pointerType === "touch") setTapped((open) => !open);
        }}
        className="flex items-center gap-1.5 rounded px-1 text-[11px] hover:bg-line/40"
      >
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">News</span>
        <span className={`h-1.5 w-1.5 rounded-full ${toneDot[tone]}`} aria-hidden />
        <span className={`tabular ${next ? toneText[tone] : "text-muted"}`}>{chipText(next, now)}</span>
      </button>
      <span
        className={`absolute top-full left-0 z-40 pt-1 ${
          // Out of the layout while hidden: laid out invisibly it ran past a phone's right edge and widened the page
          tapped ? "block" : "hidden [@media(hover:hover)]:group-hover/news:block"
        }`}
      >
        <span role="tooltip" className="flex w-[min(24rem,calc(100vw-7rem))] flex-col gap-1.5 rounded-lg border border-line bg-surface p-2.5 text-[12px] leading-snug text-text shadow-lg">
          <span className="font-semibold">US red folder news{replay ? " (as scheduled then)" : ""}</span>
          {listed.length === 0 && <span className="text-muted">None in the next 7 days.</span>}
          {listed.map((m) => {
            const past = m.at + OUT_NOW <= now;
            return (
              <span key={m.at} className={`flex flex-col ${past ? "text-muted" : ""}`}>
                <span>
                  <span className="tabular-nums">
                    {weekday.format(m.at * 1000)} {clock(m.at)}
                  </span>{" "}
                  <span className="font-semibold">{m.names.join(" · ")}</span>
                  {!past && m.at > now && <span className="text-muted"> · {untilText(m.at - now)}</span>}
                </span>
                {m.events.map((e) => (
                  <span key={e.title} className="pl-3 text-[11px] text-muted">
                    {e.title}
                    {/* In a replay the figure that came out is not shown, as it was not known yet */}
                    {e.forecast && ` · forecast ${e.forecast}`}
                    {e.previous && ` · previous ${e.previous}`}
                    {!replay && past && e.actual && ` · actual ${e.actual}`}
                  </span>
                ))}
              </span>
            );
          })}
          <span className="border-t border-line pt-1.5 text-[11px] text-muted">
            Forex Factory&apos;s high-impact USD events: this week from its own calendar export, earlier weeks from a nightly copy of its calendar
            (janickfarrell/newfac). Times are New York&apos;s. Lines, callouts and sound are in Chart style.
          </span>
        </span>
      </span>
    </span>
  );
}

// ── The callouts ──

/** The callouts due at `now`: each moment once 15 minutes before, and again 2 minutes before. Keys of those shown */
export function calloutsDue(moments: readonly NewsMoment[], now: number): { key: string; moment: NewsMoment; lead: 15 | 2 }[] {
  const due: { key: string; moment: NewsMoment; lead: 15 | 2 }[] = [];
  for (const m of moments) {
    const left = m.at - now;
    if (left <= 0 || left > 15 * 60) continue;
    const lead = left <= 2 * 60 ? 2 : 15;
    due.push({ key: `${m.at}:${lead}`, moment: m, lead });
  }
  return due;
}

interface Shown {
  key: string;
  moment: NewsMoment;
}

/**
 * The chart worked on's callouts. Each is shown once (a step back in a replay never shows it again), the 2-minute one
 * taking the 15-minute one's place, and put away by hand or 2 minutes after the news is out.
 */
export function NewsCallouts({ moments, now, replay, sound }: { moments: NewsMoment[]; now: number; replay: boolean; sound: boolean }) {
  const seen = useRef(new Set<string>());
  const [shown, setShown] = useState<Shown[]>([]);
  useEffect(() => {
    if (!now) return;
    const fresh = calloutsDue(moments, now).filter((d) => !seen.current.has(d.key));
    for (const d of fresh) {
      seen.current.add(d.key);
      // The 15-minute one is passed over once inside 2 minutes
      seen.current.add(`${d.moment.at}:15`);
    }
    setShown((s) => {
      const kept = s.filter((x) => x.moment.at + OUT_NOW > now && x.moment.at - now <= 15 * 60 + 60);
      const added = fresh.filter((d) => !kept.some((x) => x.moment.at === d.moment.at)).map((d) => ({ key: d.key, moment: d.moment }));
      const swapped = kept.map((x) => fresh.find((d) => d.moment.at === x.moment.at) ?? x).map((x) => ({ key: x.key, moment: x.moment }));
      const next = [...swapped, ...added];
      return next.length === s.length && next.every((x, i) => x.key === s[i].key) ? s : next;
    });
    if (!fresh.length || replay) return;
    if (sound) playAlertSound();
    if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
      const d = fresh[fresh.length - 1];
      try {
        new Notification(`${d.moment.names.join(" · ")} ${untilText(d.moment.at - now)}`, { body: `US red news at ${clock(d.moment.at)} New York`, tag: `news-${d.key}` });
      } catch {
        // Some browsers only notify from a service worker: the callout and the sound still tell
      }
    }
  }, [moments, now, replay, sound]);
  if (!shown.length || typeof document === "undefined") return null;
  return createPortal(
    <div className="pointer-events-none fixed left-1/2 top-12 z-[54] flex w-[320px] -translate-x-1/2 flex-col gap-1.5" role="status" aria-live="polite">
      {shown.map((x) => {
        const left = x.moment.at - now;
        return (
          <div key={x.key} className="pointer-events-auto flex items-start gap-2 rounded-lg border border-loss/70 bg-surface px-3 py-2 text-[12px] shadow-lg">
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full bg-loss ${left <= 2 * 60 ? "animate-pulse" : ""}`} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">
                {x.moment.names.join(" · ")} {left > 0 ? untilText(left) : "out now"}
              </span>
              <span className="tabular block text-[11px] text-muted">
                US red news · {clock(x.moment.at)} New York{replay ? " · in the replay" : ""}
              </span>
            </span>
            <button type="button" aria-label="Put it away" onClick={() => setShown((s) => s.filter((y) => y.key !== x.key))} className="text-muted hover:text-text">
              ×
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

// ── Before placing ──

/** A line above Place and Arm within 15 minutes before red news or 2 after; null otherwise. Never holds anything */
export function newsWarning(moments: readonly NewsMoment[], now: number): string | null {
  const due = moments.find((m) => m.at > now - OUT_NOW && m.at <= now + 15 * 60);
  if (!due) return null;
  const name = due.names.join(" · ");
  return due.at > now ? `${name} ${untilText(due.at - now)} (${clock(due.at)}): red news, prices can jump` : `${name} just out: red news, prices can jump`;
}

/** That line, by the wall clock or a replay's moment (`at`) */
export function NewsWarning({ at = null }: { at?: number | null }) {
  const moments = useNewsMoments();
  const wall = useWallClock();
  const now = at ?? wall;
  const text = now ? newsWarning(moments, now) : null;
  return text ? <p className="text-xs text-warn">{text}</p> : null;
}

/** How near a trade's entry was to red news, in a line: "CPI 12m before · FOMC 2h 10m after", "Red news that day, further off" */
export function newsNearText(near: NewsNear): string {
  const span = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
  const parts = [
    ...(near.before ? [`${near.before.name} ${span(near.before.minutes)} before`] : []),
    ...(near.after ? [`${near.after.name} ${span(near.after.minutes)} after`] : []),
  ];
  if (parts.length) return parts.join(" · ");
  return near.day ? "Red news that day, more than 3h off" : "No red news that day";
}

/** That line for a trade, from the calendar; nothing until the calendar is in */
export function TradeNewsLine({ at }: { at: number }) {
  const moments = useNewsMoments();
  if (!moments.length) return null;
  const near = newsNear(moments, at, periodOf(at, "D")?.start ?? at);
  const close = (near.before && near.before.minutes <= 15) || (near.after && near.after.minutes <= 15);
  return (
    <span>
      Red news <span className={close ? "text-warn" : "text-text"}>{newsNearText(near)}</span>
    </span>
  );
}
