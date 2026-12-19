"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useShareMinutes } from "@/components/share/shareStore";
import { outcomeOf, rText } from "@/lib/journal/ideas";
import type { Fact } from "@/lib/journal/facts";
import { tradeCandles, type TradeCandles } from "@/lib/journal/tradeCandles";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { barWallClock, formatClock } from "@/lib/market/time";
import { useJournal } from "./journalContext";

// A trade as it happened (17 Dec 2026): the candles before it, its stop and target, then the trade played out to its exit.
// While its question is not answered the candles stop where it went in, so nothing on the page gives the result away.

const calmMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const INKS = ["text", "muted", "line", "gain", "calm", "surface", "candle-up-body", "candle-up-border", "candle-down-body", "candle-down-border"] as const;
type Ink = Record<(typeof INKS)[number], string>;

function inks(): Ink {
  const css = getComputedStyle(document.documentElement);
  return Object.fromEntries(INKS.map((name) => [name, css.getPropertyValue(`--${name}`).trim()])) as Ink;
}
const font = (variable: string, fallback: string) => {
  const name = getComputedStyle(document.body).getPropertyValue(variable).trim();
  return name ? `${name}, ${fallback}` : fallback;
};

function paint(canvas: HTMLCanvasElement, fact: Fact, candles: TradeCandles, shown: number, small: boolean) {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return;
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) {
    canvas.width = Math.round(W * ratio);
    canvas.height = Math.round(H * ratio);
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, W, H);
  const C = inks();
  const { idea, exits } = fact;
  const info = getSymbol(idea.symbol);
  const { bars, entry, exit, size } = candles;
  const gutter = small ? 8 : 78;
  const top = small ? 10 : 20;
  const bottom = small ? 10 : 30;
  const visible = bars.slice(0, Math.max(1, Math.floor(shown)));
  const out = shown > exit;
  const levels = [idea.entry, ...(idea.stop === undefined ? [] : [idea.stop]), ...(idea.target === undefined ? [] : [idea.target])];
  let high = Math.max(...levels, ...visible.map((b) => b.high));
  let low = Math.min(...levels, ...visible.map((b) => b.low));
  const room = (high - low || info.tickSize * 10) * 0.05;
  high += room;
  low -= room;
  const y = (price: number) => top + ((high - price) / (high - low)) * (H - top - bottom);
  const slot = (W - gutter - 10) / bars.length;
  const x = (i: number) => 10 + slot * (i + 0.5);
  const start = 10 + slot * entry;
  const right = W - gutter;
  const end = out ? x(exit) + slot / 2 : right;
  const area = (price: number | undefined, ink: string, alpha: number) => {
    if (price === undefined) return;
    g.globalAlpha = alpha;
    g.fillStyle = ink;
    g.fillRect(start, Math.min(y(price), y(idea.entry)), end - start, Math.abs(y(price) - y(idea.entry)));
    g.globalAlpha = 1;
  };
  area(idea.target, C.gain, 0.13);
  area(idea.stop, C.calm, 0.2);
  const width = Math.max(1.5, Math.min(13, Math.round(slot * 0.66)));
  g.lineWidth = 1;
  visible.forEach((bar, i) => {
    const up = bar.close >= bar.open;
    const cx = Math.round(x(i)) + 0.5;
    const a = Math.round(y(Math.max(bar.open, bar.close))) + 0.5;
    const tall = Math.max(1, Math.round(y(Math.min(bar.open, bar.close))) + 0.5 - a);
    g.strokeStyle = up ? C["candle-up-border"] : C["candle-down-border"];
    g.fillStyle = up ? C["candle-up-body"] : C["candle-down-body"];
    g.beginPath();
    g.moveTo(cx, y(bar.high));
    g.lineTo(cx, y(bar.low));
    g.stroke();
    const left = Math.round(cx - width / 2) + 0.5;
    g.fillRect(left, a, width, tall);
    g.strokeRect(left, a, width, tall);
  });
  if (!small) {
    const mono = font("--font-geist-mono", "ui-monospace, monospace");
    const sans = font("--font-geist-sans", "system-ui, sans-serif");
    const level = (price: number | undefined, name: string, ink: string, dash: number[]) => {
      if (price === undefined) return;
      g.strokeStyle = ink;
      g.setLineDash(dash);
      g.beginPath();
      g.moveTo(start, Math.round(y(price)) + 0.5);
      g.lineTo(right, Math.round(y(price)) + 0.5);
      g.stroke();
      g.setLineDash([]);
    };
    level(idea.target, "Target", C.gain, []);
    level(idea.stop, "Stop", C.calm, []);
    level(idea.entry, "Entry", C.text, [4, 4]);
    // Names past the right edge, each two lines tall, pushed apart where the prices sit close together
    const tags = [
      { price: idea.target, name: "Target", ink: C.gain },
      { price: idea.entry, name: "Entry", ink: C.text },
      { price: idea.stop, name: "Stop", ink: C.calm },
    ].flatMap((t) => (t.price === undefined ? [] : [{ ...t, price: t.price, at: y(t.price) }]));
    tags.sort((a, b) => a.at - b.at);
    for (let i = 1; i < tags.length; i++) tags[i].at = Math.max(tags[i].at, tags[i - 1].at + 30);
    g.textBaseline = "middle";
    g.textAlign = "left";
    for (const tag of tags) {
      g.fillStyle = tag.ink;
      g.font = `600 11px ${sans}`;
      g.fillText(tag.name, right + 6, tag.at - 7);
      g.font = `11px ${mono}`;
      g.fillText(formatPrice(tag.price, info), right + 6, tag.at + 7);
    }
    g.fillStyle = C.muted;
    g.textAlign = "center";
    const every = bars.length * size > 600 ? 120 : bars.length * size > 150 ? 60 : 15;
    let last = -99;
    bars.forEach((bar, i) => {
      const clock = barWallClock(bar.time, "1m");
      if ((clock.hour * 60 + clock.minute) % every !== 0 || x(i) - last < 54 || x(i) < 24 || x(i) > right - 20) return;
      g.fillText(formatClock(clock), x(i), H - 12);
      last = x(i);
    });
  }
  const dot = (cx: number, cy: number, radius: number, ink: string) => {
    g.fillStyle = ink;
    g.strokeStyle = C.surface;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, radius, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  };
  const won = outcomeOf(idea) === "win";
  for (const leg of exits) {
    const step = size * 60;
    const at = Math.max(entry, Math.min(exit, bars.findIndex((b) => b.time >= Math.floor(leg.time / step) * step)));
    if (shown <= at) continue;
    g.strokeStyle = C.text;
    g.lineWidth = small ? 1.2 : 1.5;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(start, y(idea.entry));
    g.lineTo(x(at), y(leg.price));
    g.stroke();
    g.setLineDash([]);
    dot(x(at), y(leg.price), small ? 4 : 6, won ? C.gain : C.calm);
  }
  if (!small) dot(start, y(idea.entry), 4.5, C.text);
  // While it plays, where the trade stands: the newest candle's close, in R of its stop
  const now = visible.length - 1;
  const risk = idea.stop === undefined ? 0 : Math.abs(idea.entry - idea.stop);
  if (!small && risk > 0 && now >= entry && now <= exit && !out) {
    const price = visible[now].close;
    const r = ((price - idea.entry) * (idea.side === "long" ? 1 : -1)) / risk;
    const ink = r > 0.004 ? C.gain : C.calm;
    dot(x(now), y(price), 4, ink);
    g.font = `600 13px ${font("--font-geist-mono", "ui-monospace, monospace")}`;
    g.textAlign = "left";
    g.textBaseline = "middle";
    const text = rText(r).replace("-", "−");
    const w = g.measureText(text).width + 14;
    const left = Math.min(x(now) + 10, right - w - 2);
    const mid = Math.max(top + 12, Math.min(H - bottom - 12, y(price)));
    g.fillStyle = C.surface;
    g.strokeStyle = ink;
    g.lineWidth = 1;
    g.beginPath();
    g.roundRect(left, mid - 11, w, 22, 11);
    g.fill();
    g.stroke();
    g.fillStyle = ink;
    g.fillText(text, left + 7, mid + 0.5);
  }
}

/** How long the candles wait at the entry before a trade plays by itself */
const ENTRY_MS = 700;

/**
 * `asked`: the trade's question is still open, so the candles stop at its entry. Answering plays it out, and `onPlayed`
 * says when it is done (at once with nothing to play). `auto`: it plays by itself as it opens, from its entry; `paused`
 * and `pace` are a player's that steps through several (Replay.tsx), which has the buttons in this chart's place.
 */
export function TradeChart({
  fact,
  asked = false,
  small = false,
  auto = false,
  paused = false,
  pace = 1,
  bare = false,
  onExit,
  onPlayed,
}: {
  fact: Fact;
  asked?: boolean;
  small?: boolean;
  auto?: boolean;
  paused?: boolean;
  pace?: number;
  bare?: boolean;
  /** An `auto` trade reaching its exit, the candles after it still to come */
  onExit?(): void;
  onPlayed?(): void;
}) {
  const { historyOf } = useJournal();
  const { idea } = fact;
  const last = fact.exits[fact.exits.length - 1]?.time ?? idea.exitTime;
  const { minutes, error } = useShareMinutes(idea.symbol, last, historyOf(idea));
  const candles = useMemo(() => (minutes ? tradeCandles(fact, minutes) : null), [fact, minutes]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const count = candles?.bars.length ?? 0;
  /** Set to play by itself and not started yet */
  const [waiting, setWaiting] = useState(() => auto && !calmMotion());
  const at = !candles ? 0 : asked || (waiting && shown === null) ? candles.entry : (shown ?? count);
  const played = useRef(onPlayed);
  played.current = onPlayed;

  useEffect(() => {
    const node = canvas.current;
    if (!node || !candles) return;
    const draw = () => paint(node, fact, candles, at, small);
    draw();
    const size = new ResizeObserver(draw);
    size.observe(node);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const system = matchMedia("(prefers-color-scheme: dark)");
    system.addEventListener("change", draw);
    return () => {
      size.disconnect();
      theme.disconnect();
      system.removeEventListener("change", draw);
    };
  }, [fact, candles, at, small]);

  // The question answered: the trade plays out from where it went in
  const wasAsked = useRef({ id: idea.id, asked });
  useEffect(() => {
    const before = wasAsked.current;
    wasAsked.current = { id: idea.id, asked };
    if (before.id !== idea.id) {
      setShown(null);
      setPlaying(false);
    } else if (before.asked && !asked) {
      setWaiting(false);
      if (!candles || calmMotion()) return played.current?.();
      setShown(candles.entry);
      setPlaying(true);
    }
  }, [idea.id, asked, candles]);

  // Played by itself, a moment after it shows its entry
  useEffect(() => {
    if (!waiting || asked || paused || !candles) return;
    const timer = setTimeout(() => {
      setWaiting(false);
      setShown(candles.entry);
      setPlaying(true);
    }, ENTRY_MS / pace);
    return () => clearTimeout(timer);
  }, [waiting, asked, paused, candles, pace]);

  const gone = auto && !asked && candles !== null && at > candles.exit;
  const exited = useRef(onExit);
  exited.current = onExit;
  useEffect(() => {
    if (gone) exited.current?.();
  }, [gone]);

  // Nothing to play: no candles kept for the day, or motion turned off
  const still = auto && !asked && !waiting && !playing && shown === null;
  const none = !candles && (minutes !== null || error !== null);
  useEffect(() => {
    if (!asked && (none || still)) played.current?.();
  }, [asked, none, still]);

  useEffect(() => {
    if (!playing || paused || !candles) return;
    const from = shown !== null && shown < count ? shown : candles.entry;
    // Read through in a player or opened on its own, a trade takes a little longer than as an answer's reveal
    const length = Math.min(auto ? 6500 : 3200, 900 + (count - from) * (auto ? 110 : 55)) / pace;
    const began = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const part = Math.min(1, (now - began) / length);
      setShown(from + (count - from) * part);
      if (part < 1) frame = requestAnimationFrame(step);
      else {
        setPlaying(false);
        played.current?.();
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // Only starting and stopping matter here: each step sets `shown` itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, paused, pace, candles]);

  if (!candles)
    return (
      <div className={`grid h-full place-items-center p-4 text-center text-xs text-muted ${small ? "" : "min-h-52"}`}>
        {small ? "" : minutes === null && !error ? "Loading the candles…" : (minutes?.length ? "The candles kept for that day are not at this trade's price, so they are not shown." : "No candles are kept for that day.")}
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <canvas ref={canvas} role="img" aria-label={`${idea.symbol} ${idea.side}, the candles around the trade`} className={`w-full min-w-0 flex-1 ${small ? "" : "min-h-52"}`} />
      {!small && !asked && !bare && (
        <div className="flex items-center gap-3 px-3 pb-2">
          <button
            type="button"
            onClick={() => {
              setWaiting(false);
              setPlaying((on) => !on);
            }}
            aria-label={playing ? "Pause" : "Play the trade"}
            title={playing ? "Pause" : "Play the trade out again"}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line hover:border-text"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="currentColor">
              {playing ? <path d="M2.5 1.5h2.4v9H2.5zM7.1 1.5h2.4v9H7.1z" /> : <path d="M3 1.5v9l7.5-4.5z" />}
            </svg>
          </button>
          <input
            type="range"
            min={candles.entry}
            max={count}
            step={1}
            value={Math.floor(at)}
            onChange={(e) => {
              setWaiting(false);
              setPlaying(false);
              setShown(Number(e.target.value));
            }}
            aria-label="Moment in the trade"
            className="min-w-0 flex-1 accent-[var(--text)]"
          />
        </div>
      )}
    </div>
  );
}
