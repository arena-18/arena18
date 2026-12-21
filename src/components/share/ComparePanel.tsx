"use client";

import { useEffect, useMemo, useState } from "react";
import { minutesAround, type HistorySource } from "@/lib/market/replayHistory";
import { formatClock, barWallClock } from "@/lib/market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { bodyWidth, cardBars, indexAt, paneBoxes, paneY, priceTicks, xAt, xOf, type Anchor, type CardGeometry, type CardTheme, type Mark, type PriceRange, type ShareCard } from "@/lib/share/card";
import { closeSplits, compareMarkets, pspBox, findPsps, findSmts, moveWords, pspWords, readLine, smtWords, type LineRead, type OtherMarket, type PspFind, type SmtFind, type SmtRow } from "@/lib/share/smt";
import { MONO, rgba } from "./paintCard";

// The SMT and PSP check (8 Dec 2026): the other markets of the trade's group over the card's own candles. The editor's
// bench stacks them under this market's candles on the same columns, with one crosshair through them all, so the
// trader checks by eye; this file loads them, finds the SMTs and PSPs on the card, paints the stacked panes and lists
// what was found to add with one press. Nothing here is on the card until Add puts it there.

export interface Compare {
  /** The markets checked against, and those still loading */
  markets: string[];
  loading: string[];
  /** Those with candles for this stretch, on the card's timeframe */
  others: OtherMarket[];
  finds: SmtFind[];
  psps: PspFind[];
  /** For each of the card's candles, the markets that closed the other way on it */
  splits: string[][];
}

const NONE: Compare = { markets: [], loading: [], others: [], finds: [], psps: [], splits: [] };

/** Each other market's minutes around the trade: absent while loading, empty when there are none */
export function useOthers(symbols: readonly string[], at: number, source: HistorySource): Record<string, Bar[]> {
  const key = `${symbols.join(",")}:${at}:${source}`;
  const [state, setState] = useState<{ key: string; minutes: Record<string, Bar[]> }>({ key: "", minutes: {} });
  useEffect(() => {
    let live = true;
    setState({ key, minutes: {} });
    for (const symbol of symbols) {
      minutesAround(symbol, at, source)
        .catch(() => [] as Bar[])
        .then((minutes) => live && setState((was) => (was.key === key ? { key, minutes: { ...was.minutes, [symbol]: minutes } } : was)));
    }
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state.minutes : {};
}

/** The check's data for a card: nothing is loaded while it is off */
export function useCompare(on: boolean, symbol: string, at: number, source: HistorySource, card: ShareCard, bars: Bar[]): Compare {
  const markets = useMemo(() => (on ? compareMarkets(symbol) : []), [on, symbol]);
  const minutes = useOthers(markets, at, source);
  const others: OtherMarket[] = useMemo(
    () => markets.filter((m) => minutes[m]?.length).map((m) => ({ symbol: m, bars: cardBars(minutes[m], card) })).filter((o) => o.bars.length > 1),
    [markets, minutes, card.timeframe, card.from, card.to], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return useMemo(() => {
    if (!on) return NONE;
    return {
      markets,
      loading: markets.filter((m) => !(m in minutes)),
      others,
      finds: findSmts(bars, card.timeframe, others),
      psps: findPsps(bars, others),
      splits: closeSplits(bars, others),
    };
  }, [on, markets, minutes, others, bars, card.timeframe]);
}

/** A found SMT as the line it would add: red at the highs, blue at the lows, named for the markets it parted from */
export function smtMark(find: Pick<SmtFind, "id" | "side" | "a" | "b" | "against">): Mark {
  return { id: `smt-${find.id}`, type: "line", a: find.a, b: find.b, tone: find.side === "high" ? "red" : "blue", weight: 2, label: `SMT · ${find.against.map((r) => r.symbol).join(" · ")}` };
}

/** A found PSP as the box it would add round its candle, named for the markets that closed the other way */
export { pspBox };

export function pspMark(psp: PspFind, timeframe: Timeframe): Mark {
  return pspBox(psp.id, { time: psp.time, high: psp.high, low: psp.low }, timeframe, psp.against);
}

export interface PaneLine {
  a: Anchor;
  b: Anchor;
  /** This market did the other thing from the card's: the SMT */
  parted: boolean;
}

/** The lines each market's pane shows: the SMT pointed at, else the selected line read on that market */
export function paneLines(find: SmtFind | null, read: LineRead | null): Record<string, PaneLine[]> {
  const rows: { row: SmtRow; parted: boolean }[] = find
    ? [...find.against.map((row) => ({ row, parted: true })), ...find.same.map((row) => ({ row, parted: false }))]
    : read
      ? read.rows.map((row) => ({ row, parted: row.took !== read.took }))
      : [];
  const out: Record<string, PaneLine[]> = {};
  for (const { row, parted } of rows) (out[row.symbol] ??= []).push({ a: row.a, b: row.b, parted });
  return out;
}

export const PARTED = "#ef4444";
export const PSP_TONE = "#f59e0b";

/**
 * The other markets' panes, stacked: each market's candles on its own price scale, in the very columns the card's
 * candles sit in above (`g` is the bench's geometry and `bars` this market's candles), so a candle here is under the
 * candle of the same time there. A dot under a candle says that market closed the other way on it. Each pane's prices
 * are named down its right edge; `ranges` holds the panes whose scale was set by hand.
 */
export function paintPanes(ctx: CanvasRenderingContext2D, W: number, H: number, g: CardGeometry, bars: readonly Bar[], timeframe: Timeframe, th: CardTheme, others: readonly OtherMarket[], lines: Record<string, PaneLine[]>, splits: readonly string[][], ranges: Readonly<Record<string, PriceRange>> = {}): void {
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, W, H);
  const s = g.s;
  const each = H / Math.max(1, others.length);
  // The same width as the card's own candles above, so a candle here reads as the one over it
  const body = bodyWidth(g);
  const boxes = paneBoxes(H, s, others, ranges);
  others.forEach((other, k) => {
    const top = k * each;
    ctx.fillStyle = th.faint;
    ctx.fillRect(0, top, W, Math.max(1, s));
    const box = boxes.find((b) => b.symbol === other.symbol);
    if (!box) return;
    const y = (p: number) => paneY(box, p);
    // Candles stretched past the pane stop at its edges, clear of the pane above and of its own row of dots
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top + 2 * s, W, each - 26 * s);
    ctx.clip();
    for (const b of other.bars) {
      const column = Math.floor(indexAt(bars, timeframe, b.time));
      if (column < 0 || column >= g.n) continue;
      const up = b.close >= b.open;
      const cx = xOf(g, column);
      ctx.strokeStyle = up ? th.upLine : th.dnLine;
      ctx.lineWidth = Math.max(1, 1.4 * s);
      ctx.beginPath();
      ctx.moveTo(cx, y(b.high));
      ctx.lineTo(cx, y(b.low));
      ctx.stroke();
      const bodyTop = y(Math.max(b.open, b.close));
      const tall = Math.max(1.5 * s, Math.abs(y(b.open) - y(b.close)));
      ctx.fillStyle = up ? th.upBody : th.dnBody;
      ctx.fillRect(cx - body / 2, bodyTop, body, tall);
      ctx.strokeRect(cx - body / 2, bodyTop, body, tall);
    }
    for (const line of lines[other.symbol] ?? []) {
      const ax = xAt(g, indexAt(bars, timeframe, line.a.t));
      const bx = xAt(g, indexAt(bars, timeframe, line.b.t));
      ctx.strokeStyle = line.parted ? PARTED : rgba(th.ink, 0.55);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 3 * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(ax, y(line.a.p));
      ctx.lineTo(bx, y(line.b.p));
      ctx.stroke();
      for (const [px, py] of [
        [ax, y(line.a.p)],
        [bx, y(line.b.p)],
      ]) {
        ctx.beginPath();
        ctx.arc(px, py, 5 * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Its price scale: round prices down the right edge. Dragged, it stretches this market's candles
    const info = getSymbol(other.symbol);
    ctx.font = `500 ${19 * s}px ${MONO}`;
    ctx.fillStyle = th.muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const price of priceTicks(box.range, info.tickSize, 3)) {
      const py = y(price);
      if (py < top + 16 * s || py > top + each - 34 * s) continue;
      ctx.fillText(formatPrice(price, info), W - g.pad, py);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.restore();
    // Candles this market closed the other way on
    ctx.fillStyle = PSP_TONE;
    splits.forEach((against, column) => {
      if (!against.includes(other.symbol)) return;
      ctx.beginPath();
      ctx.arc(xOf(g, column), top + each - 14 * s, 4.5 * s, 0, Math.PI * 2);
      ctx.fill();
    });
  });
}

const clock = (t: number) => formatClock(barWallClock(t, "1m"));

export interface ComparePanelProps {
  symbol: string;
  card: ShareCard;
  compare: Compare;
  /** The selected line read as an SMT check, when a line or arrow is selected */
  read: LineRead | null;
  /** The find pointed at: shown faintly on the card and lit on the other markets' panes */
  pointed: string | null;
  onPoint(id: string | null): void;
  onAdd(mark: Mark): void;
  /** Names the selected line */
  onName(label: string, tone: Mark["tone"]): void;
  onClose(): void;
}

const sameSpot = (m: Mark, a: Anchor, b: Anchor) => "b" in m && m.a.t === a.t && m.b.t === b.t && m.a.p === a.p && m.b.p === b.p;

function Row({ id, pointed, onPoint, tone, glyph, title, detail, added, onAdd, label }: { id: string; pointed: boolean; onPoint(id: string | null): void; tone: string; glyph: string; title: string; detail: string; added: boolean; onAdd(): void; label: string }) {
  return (
    <div onPointerEnter={() => onPoint(id)} onPointerLeave={() => onPoint(null)} className={`flex items-start gap-2 rounded-md px-2 py-1.5 ${pointed ? "bg-surface-2" : ""}`}>
      <span aria-hidden="true" className="mt-0.5 text-[10px]" style={{ color: tone }}>
        {glyph}
      </span>
      <div className="min-w-0 flex-1">
        <p className="tabular font-mono text-[11px]">{title}</p>
        <p className="text-[11px] leading-snug text-muted">{detail}</p>
      </div>
      <button
        type="button"
        disabled={added}
        onClick={() => (onAdd(), onPoint(null))}
        onFocus={() => onPoint(id)}
        onBlur={() => onPoint(null)}
        aria-label={label}
        className="shrink-0 rounded-md border border-line px-2 py-0.5 text-[11px] hover:border-text disabled:opacity-50"
      >
        {added ? "On card" : "Add"}
      </button>
    </div>
  );
}

export function ComparePanel({ symbol, card, compare, read, pointed, onPoint, onAdd, onName, onClose }: ComparePanelProps) {
  const { markets, loading, others, finds, psps } = compare;
  const missing = markets.filter((m) => !loading.includes(m) && !others.some((o) => o.symbol === m));
  return (
    <aside aria-label="SMT and PSP check against other markets" className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted">SMT · PSP check · {card.timeframe}</h3>
        <button type="button" onClick={onClose} className="text-xs text-muted hover:text-text">
          Back to the card
        </button>
      </div>
      {markets.length === 0 ? (
        <p className="p-3 text-xs text-muted">{symbol} has no group of markets to check it against.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1 border-b border-line p-3 text-[11px] leading-snug text-muted">
            <p>
              {symbol} is on top with {others.map((o) => o.symbol).join(", ") || "its group"} under it, candle under candle. Move across any of them: one line runs through the same candle on all.
            </p>
            <p>
              <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: PSP_TONE }} />A dot under a candle: that market closed the other way from {symbol} on it.
            </p>
            <p>
              Each market has its prices at the right, as the chart does: drag them up to stretch its candles taller, down to squeeze them, and drag the candles themselves up or down to move them. Double-click the prices to fit the candles
              again. F is full screen.
            </p>
            {loading.length > 0 && <p>Loading {loading.join(", ")}…</p>}
            {missing.length > 0 && <p>No candles of {missing.join(", ")} for this stretch.</p>}
          </div>

          {read && (
            <div className="flex flex-col gap-1.5 border-b border-line p-3">
              <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted">Your line · the {read.side}s</h4>
              <p className="text-xs">
                {symbol}: <span className="font-medium">{moveWords(read.side, read.took)}</span>
              </p>
              {read.rows.map((row) => (
                <p key={row.symbol} className="text-xs">
                  {row.symbol}: <span className="font-medium">{moveWords(read.side, row.took)}</span>
                  {row.took !== read.took && <span className="ml-1.5 rounded bg-loss/15 px-1 py-0.5 text-[10px] font-semibold text-loss">SMT</span>}
                </p>
              ))}
              {read.rows.length === 0 ? (
                <p className="text-xs text-muted">No other market has candles at both ends.</p>
              ) : read.smt ? (
                <button
                  type="button"
                  onClick={() => onName(`SMT · ${read.rows.filter((r) => r.took !== read.took).map((r) => r.symbol).join(" · ")}`, read.side === "high" ? "red" : "blue")}
                  className="mt-1 self-start rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-text"
                >
                  Name it SMT
                </button>
              ) : (
                <p className="text-xs text-muted">No SMT: every market did the same between these two candles.</p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1 border-b border-line p-3">
            <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted">SMTs on this card · {finds.length}</h4>
            {finds.length === 0 && <p className="text-xs text-muted">{others.length ? "No two swings here where the markets parted. Zoom out, or try another timeframe." : "Waiting for the other markets' candles."}</p>}
            {finds.map((f) => (
              <Row
                key={f.id}
                id={f.id}
                pointed={pointed === f.id}
                onPoint={onPoint}
                tone={f.side === "high" ? PARTED : "#3b82f6"}
                glyph={f.side === "high" ? "▲" : "▼"}
                title={`${f.side === "high" ? "Highs" : "Lows"} ${clock(f.a.t)} → ${clock(f.b.t)}`}
                detail={smtWords(
                  symbol,
                  f.side,
                  f.took,
                  f.against.map((r) => r.symbol),
                )}
                added={card.marks.some((m) => sameSpot(m, f.a, f.b))}
                onAdd={() => onAdd(smtMark(f))}
                label={`Add the SMT at the ${f.side}s from ${clock(f.a.t)} to ${clock(f.b.t)} to the card`}
              />
            ))}
          </div>

          <div className="flex flex-col gap-1 p-3">
            <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted">PSPs at swings · {psps.length}</h4>
            {psps.length === 0 && others.length > 0 && <p className="text-xs text-muted">No swing high or low here whose candle the markets closed opposite ways on.</p>}
            {psps.map((p) => {
              const mark = pspMark(p, card.timeframe);
              return (
                <Row
                  key={p.id}
                  id={p.id}
                  pointed={pointed === p.id}
                  onPoint={onPoint}
                  tone={PSP_TONE}
                  glyph="●"
                  title={`${p.side === "high" ? "High" : "Low"} ${clock(p.time)}`}
                  detail={pspWords(symbol, p.up, p.against)}
                  added={"b" in mark && card.marks.some((m) => sameSpot(m, mark.a, mark.b))}
                  onAdd={() => onAdd(mark)}
                  label={`Add the PSP at the ${p.side} at ${clock(p.time)} to the card`}
                />
              );
            })}
            <p className="mt-1 text-[11px] leading-snug text-muted">
              An SMT here: two swing highs or lows where one market went past its earlier swing and another did not. A PSP: a swing whose candle the markets closed opposite ways on. Or draw your own line between two highs or lows and
              select it.
            </p>
          </div>
        </>
      )}
    </aside>
  );
}

/** The selected mark read as an SMT check, when it is a line or an arrow */
export function readOf(mark: Mark | null, bars: readonly Bar[], timeframe: Timeframe, others: readonly OtherMarket[]): LineRead | null {
  return mark && (mark.type === "line" || mark.type === "arrow") ? readLine(mark, bars, timeframe, others) : null;
}
