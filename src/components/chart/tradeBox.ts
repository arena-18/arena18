import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { alpha, oneRLevel, paintRung, paintZone, type BoxColors, type MomentX } from "./positionBox";
import type { Lane } from "./tradeLane";

// A trade's box while it runs, and after (5 Dec 2026: the position tool stays up, the position clear
// through the trade). Once placed, the box the trade was planned with stays where it was, in the trade lane
// beside the last candle (tradeLane.ts; from its fill to the chart's right edge until 16 Dec 2026, which shaded over the
// candles since), as the trade itself: the risk to its stop shaded red and the reward to its target green, over them the
// stretch from the entry to the price now, stronger, in the colour of where it stands, and a dotted line back to the
// candle it went in on. Its numbers are the trade's own lines' (orderLines.ts), which are what is dragged and closed. A
// Risk-Sync idea's legs are rungs across it, solid once in, dashed while they wait. A finished trade stays as a faint box
// from its fill to its exit, headed with its result ("LONG · Target +$279.00 · +1.00R"), so the day's trades read at a
// glance. Drawn under the candles, it takes no presses.

export interface TradeBox {
  key: string;
  side: "long" | "short";
  /** "waiting": its entry rests; "open": in; "closed": out */
  status: "waiting" | "open" | "closed";
  /** Where it starts: the moment it filled (or was placed, while waiting), unix seconds */
  from: number;
  /** Where a finished trade ends: the moment it went out */
  to: number | null;
  /** Its average fill, or the resting entry's price */
  entry: number;
  stop: number | null;
  target: number | null;
  /** The price now, or its exit once out */
  price: number | null;
  /** Its header: "LONG 3 MNQ", "BUY LMT 3", "Target", "Stopped" */
  title: string;
  /** Dollars made (closed) or standing (open), all its contracts and legs; null before it is in */
  pnl: number | null;
  /** In R of its first stop; null with none */
  r: number | null;
  /**
   * A Risk-Sync idea's legs past the first: where each goes in, and whether it has. Once the idea is out, each filled
   * leg's result in R at its own stop (13 Dec 2026, a backtest won by leg 2 read only "+1.00R")
   */
  legs?: { slot: number; price: number; filled: boolean; r?: number | null }[];
  /** A finished Risk-Sync idea: leg 1's own result in R at its own stop, named on its entry line */
  leadR?: number | null;
  /**
   * A trade on: the stop it went in with, for the 1R tick on the way to a further target (its stop now may have moved
   * to break-even). Left out, no tick.
   */
  firstStop?: number | null;
}

/** The least width a finished trade's box is drawn */
const MIN_CLOSED_PX = 14;
const HEADER_H = 18;

/** "+$142.50 · +0.62R": a trade's standing in dollars and R, signed */
export function standingText(pnl: number | null, r: number | null): string {
  const parts: string[] = [];
  if (pnl !== null) parts.push(`${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  if (r !== null) parts.push(`${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);
  return parts.join(" · ");
}

/** Where a box sits across the chart: the trade lane while on or waiting, from its fill to its exit's candle once out */
export function tradeBoxSpan(box: Pick<TradeBox, "status" | "from" | "to">, xOf: MomentX, lane: Lane): Lane | null {
  if (box.status !== "closed") return lane;
  const from = xOf(box.from);
  const to = box.to === null ? null : xOf(box.to);
  if (from === null || to === null) return null;
  return { left: from, right: Math.max(to, from + MIN_CLOSED_PX) };
}

class TradeBoxRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: TradeBoxPrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { boxes, colors, series, xOf } = this.owner;
    if (!boxes.length || !colors || !series || !xOf) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const y = (price: number | null) => (price === null ? null : series.priceToCoordinate(price));
      // Finished ones first, so a trade on now is drawn over them
      const order = [...boxes].sort((a, b) => (a.status === "closed" ? 0 : 1) - (b.status === "closed" ? 0 : 1));
      const planning = this.owner.planning?.() ?? false;
      const busy = planning || boxes.some((b) => b.status !== "closed") ? (this.owner.lane?.(mediaSize.width) ?? null) : null;
      for (const box of order) {
        // A box being planned has the lane to itself
        if (planning && box.status !== "closed") continue;
        const span = tradeBoxSpan(box, xOf, this.owner.lane?.(mediaSize.width) ?? { left: 0, right: mediaSize.width });
        const entry = y(box.entry);
        if (!span || entry === null) continue;
        const { left, right } = span;
        const w = right - left;
        const stop = y(box.stop);
        const tgt = y(box.target);
        const done = box.status === "closed";

        // The risk and the reward, as the planning box shades them
        if (tgt !== null) paintZone(ctx, span, entry, tgt, colors.gain, done ? 0.055 : 0.12);
        if (stop !== null) paintZone(ctx, span, entry, stop, colors.loss, done ? 0.055 : 0.12);

        // Where it stands: the stretch from the entry to the price now (or its exit), stronger, in its colour
        const now = y(box.price);
        const ahead = box.price === null ? 0 : (box.price - box.entry) * (box.side === "long" ? 1 : -1);
        const tone = ahead > 0 ? colors.gain : ahead < 0 ? colors.loss : colors.text;
        if (box.status !== "waiting" && now !== null && Math.abs(now - entry) >= 1) {
          paintZone(ctx, span, entry, now, tone, done ? 0.16 : 0.3);
        }

        // Its lines: a finished one's own, faint (a trade on has the account's lines over it)
        const hline = (at: number, color: string, dash: number[], lineWidth = 1) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.setLineDash(dash);
          ctx.beginPath();
          ctx.moveTo(left, Math.round(at) + 0.5);
          ctx.lineTo(right, Math.round(at) + 0.5);
          ctx.stroke();
          ctx.setLineDash([]);
        };
        if (done) {
          if (stop !== null) hline(stop, alpha(colors.loss, 0.5), []);
          if (tgt !== null) hline(tgt, alpha(colors.gain, 0.5), []);
          hline(entry, alpha(colors.text, 0.45), [3, 3]);
        } else if (box.status === "waiting") {
          // Not in yet: its outline dashed, so it reads as a plan still
          const top = Math.min(entry, stop ?? entry, tgt ?? entry);
          const bottom = Math.max(entry, stop ?? entry, tgt ?? entry);
          ctx.strokeStyle = alpha(colors.text, 0.5);
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(w), Math.round(bottom - top));
          ctx.setLineDash([]);
        }

        // 1R on the way to a further target, clear of the lines and of a leg's rung
        if (box.status === "open" && tgt !== null) {
          const oneR = oneRLevel(box.entry, box.firstStop ?? null, box.target);
          const oneY = oneR === null ? null : y(oneR);
          const clear = (other: number | null) => other === null || oneY === null || Math.abs(other - oneY) >= 14;
          if (oneY !== null && clear(tgt) && clear(entry) && (box.legs ?? []).every((l) => clear(y(l.price)))) paintRung(ctx, span, oneY, "1R", colors);
        }

        // A Risk-Sync idea's legs: rungs across it, solid once in, dashed while they wait
        ctx.font = `600 10px ${colors.font}`;
        ctx.textBaseline = "middle";
        // Each label sits just over its line (under it when another leg's label is there already)
        const labelled: number[] = [];
        const legLabel = (text: string, r: number | null | undefined, at: number, strong: boolean) => {
          let ty = at - 7;
          if (labelled.some((o) => Math.abs(o - ty) < 11)) ty = at + 8;
          labelled.push(ty);
          ctx.textAlign = "left";
          ctx.fillStyle = alpha(colors.text, strong ? 0.85 : 0.5);
          ctx.fillText(text, left + 6, ty);
          if (r === null || r === undefined) return;
          ctx.fillStyle = r > 0 ? colors.gain : r < 0 ? colors.loss : alpha(colors.text, 0.85);
          ctx.fillText(` ${standingText(null, r)}`, left + 6 + ctx.measureText(text).width, ty);
        };
        for (const leg of box.legs ?? []) {
          const at = y(leg.price);
          if (at === null) continue;
          // On now: a rung named at the lane's right, as the planning box names it; its order's own tag says the rest
          if (!done) {
            paintRung(ctx, span, at, `L${leg.slot}`, colors, leg.filled ? 0.7 : 0.45, leg.filled ? [] : [4, 3]);
            continue;
          }
          hline(at, alpha(colors.text, leg.filled ? 0.7 : 0.4), leg.filled ? [] : [4, 3]);
          legLabel(`L${leg.slot}${leg.filled ? "" : done ? " no fill" : " waiting"}`, leg.r, at, leg.filled);
        }
        if (done && box.leadR !== undefined) legLabel("L1", box.leadR, entry, true);

        // A finished trade's path from its entry to its exit, dashed; one on now, a dotted line back to the candle it
        // went in on
        if (done && now !== null) {
          ctx.strokeStyle = alpha(tone, 0.6);
          ctx.lineWidth = 1.25;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(left, entry);
          ctx.lineTo(right, now);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        const filled = box.status === "open" ? xOf(box.from) : null;
        if (filled !== null && filled < left) {
          ctx.strokeStyle = alpha(colors.text, 0.45);
          ctx.lineWidth = 1;
          ctx.setLineDash([1, 4]);
          ctx.beginPath();
          ctx.moveTo(Math.max(0, filled), Math.round(entry) + 0.5);
          ctx.lineTo(left, Math.round(entry) + 0.5);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // A finished trade's header: what it was and how it ended, over the box's top left (a trade on is named by its lines)
        if (!done) continue;
        const top = Math.min(entry, stop ?? entry, tgt ?? entry, now ?? entry);
        const standing = standingText(box.pnl, box.r);
        ctx.font = `600 11px ${colors.font}`;
        const titleW = ctx.measureText(box.title).width;
        ctx.font = `500 11px ${colors.font}`;
        const standW = standing ? ctx.measureText(standing).width : 0;
        const pad = 7;
        const gap = standing ? 8 : 0;
        const hw = pad * 2 + titleW + gap + standW;
        const hx = Math.round(left) + 0.5;
        // Not over a trade planned or on in the lane beside it: named again once that one is out
        if (busy && hx + hw > busy.left - 4 && hx < busy.right) continue;
        const hy = Math.round(Math.max(1, top - HEADER_H - 4)) + 0.5;
        const sideTone = box.side === "long" ? colors.gain : colors.loss;
        ctx.globalAlpha = done ? 0.75 : 1;
        ctx.fillStyle = colors.background;
        ctx.strokeStyle = done ? alpha(colors.text, 0.35) : sideTone;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(hx, hy, hw, HEADER_H, 4);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `600 11px ${colors.font}`;
        ctx.fillStyle = done ? colors.text : sideTone;
        ctx.fillText(box.title, hx + pad, hy + HEADER_H / 2 + 0.5);
        if (standing) {
          ctx.font = `500 11px ${colors.font}`;
          ctx.fillStyle = (box.pnl ?? box.r ?? 0) > 0 ? colors.gain : (box.pnl ?? box.r ?? 0) < 0 ? colors.loss : colors.text;
          ctx.fillText(standing, hx + pad + titleW + gap, hy + HEADER_H / 2 + 0.5);
        }
        ctx.globalAlpha = 1;
      }
    });
  }
}

class TradeBoxView implements IPrimitivePaneView {
  private readonly painter: TradeBoxRenderer;
  constructor(owner: TradeBoxPrimitive) {
    this.painter = new TradeBoxRenderer(owner);
  }
  zOrder() {
    return "bottom" as const;
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

export class TradeBoxPrimitive implements ISeriesPrimitive<Time> {
  boxes: TradeBox[] = [];
  colors: BoxColors | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  /** Where a moment's candle is on the chart now */
  xOf: MomentX | null = null;
  /** The trade lane on the chart as it is now */
  lane: ((width: number) => Lane) | null = null;

  /** Whether a box is being planned in the lane now */
  planning: (() => boolean) | null = null;

  private requestUpdate: (() => void) | null = null;
  private readonly views = [new TradeBoxView(this)];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  set(boxes: TradeBox[]): void {
    this.boxes = boxes;
    this.requestUpdate?.();
  }

  setColors(colors: BoxColors): void {
    this.colors = colors;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.boxes.length ? this.views : [];
  }
}
