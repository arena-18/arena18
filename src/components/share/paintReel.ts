import { timeframeSeconds } from "@/lib/market/types";
import { cardGeometry, heldText, indexAt, resultText, toneColor, tradeOutcome, xAt, xOf, yOf, type CardGeometry, type CardTheme, type CardView, type Measure } from "@/lib/share/card";
import { captionAt, contextState, entryState, stepAlphas, zoomCut, type Rect, type ReelPlan, type ReelScene } from "@/lib/share/reel";
import { clamp, easeBack, easeInOut, easeOut, lerp, MONO, paintCard, pill, rgba, roundRect, SANS, seg, type PaintOptions } from "./paintCard";

// One frame of the replay (lib/share/reel.ts lays the scenes out): each card painted as far as it has got, the zoom
// from each card into the next, the step the film is on and what it says, and over the trade's card the fill's rings,
// the R riding the price, the gauge, the hit and the result.

export interface ReelLook {
  measure: Measure;
  show: NonNullable<PaintOptions["show"]>;
}

/** The R or ticks a running trade stands at, as its chip says it */
function standing(view: CardView, r: number | null, price: number): string {
  if (r !== null) return `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;
  const t = view.trade!;
  const ticks = Math.round(((t.side === "long" ? 1 : -1) * (price - t.entry)) / view.info.tickSize);
  return `${ticks >= 0 ? "+" : "−"}${Math.abs(ticks)}t`;
}

function paintEntry(ctx: CanvasRenderingContext2D, W: number, H: number, view: CardView, th: CardTheme, scene: ReelScene, t: number, look: ReelLook, first: boolean, alpha: number, clear: boolean): void {
  const st = entryState(scene, view, t, first);
  if (alpha <= 0) return;
  const g = cardGeometry(view, W, H);
  const s = g.s;
  const tr = view.trade;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(W / 2, H / 2);
  ctx.scale(st.zoom, st.zoom);
  ctx.translate(-W / 2, -H / 2);
  paintCard(ctx, W, H, view, th, {
    measure: look.measure,
    show: { ...look.show, ...view.parts, handle: st.hit && look.show.handle !== false },
    reveal: st.reveal,
    entryBar: st.entryBar,
    headP: st.headP,
    boxP: st.boxP,
    tagsP: st.tagsP,
    pathP: st.path ? 1 : 0,
    live: st.live,
    resultP: st.resultP,
    share: st.share,
    footer: st.hit,
    alphas: stepAlphas(scene, t),
    clear,
  });
  paintPulse(ctx, g, view, th, scene, t);
  if (tr) {
    const good = (st.liveR ?? (tr.side === "long" ? 1 : -1) * (st.price - tr.entry)) >= 0;
    const color = good ? th.gain : th.loss;
    const ex = xOf(g, tr.entryIdx);
    const ey = yOf(g, tr.entry);

    // The fill: two rings out from the entry
    for (let k = 0; k < 2; k++) {
      const p = seg(st.rings, k * 0.16, 0.84 + k * 0.16);
      if (p <= 0 || p >= 1) continue;
      ctx.strokeStyle = rgba(th.ink, 0.7 * (1 - p));
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.arc(ex, ey, (10 + 70 * easeOut(p)) * s, 0, Math.PI * 2);
      ctx.stroke();
    }

    // While it runs: a dot at the price, and what the trade stands at riding beside it
    if (st.live) {
      const lx = xOf(g, st.live.index);
      const ly = yOf(g, st.live.price);
      const a = seg(st.gauge, 0, 0.6);
      ctx.save();
      ctx.globalAlpha = alpha * a;
      ctx.fillStyle = rgba(color, 0.25);
      ctx.beginPath();
      ctx.arc(lx, ly, (14 + 5 * Math.sin(t * 6)) * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(lx, ly, 8 * s, 0, Math.PI * 2);
      ctx.fill();
      const text = standing(view, st.liveR, st.price);
      // Kept inside the card: left of the dot where the right edge is near
      const leftSide = lx > W - 260 * s;
      pill(ctx, text, lx + (leftSide ? -20 : 20) * s, ly - 30 * s, { font: `700 ${24 * s}px ${MONO}`, padX: 12 * s, h: 42 * s, bg: color, ink: th.bg, align: leftSide ? "right" : "left" });
      ctx.restore();
    }

    // The gauge under the chart: from the stop to the target, the entry marked, a dot at the price
    const far = tr.target ?? (tr.stop !== null ? tr.entry + (tr.entry - tr.stop) * 2 : null);
    if (st.gauge > 0 && tr.stop !== null && far !== null) {
      const x0 = g.pad;
      const width = W - g.pad * 2;
      const y = H - g.bottom - 40 * s;
      const at = (p: number) => x0 + width * Math.min(1, Math.max(0, (p - tr.stop!) / (far - tr.stop!)));
      ctx.save();
      ctx.globalAlpha = alpha * st.gauge;
      ctx.lineCap = "round";
      ctx.strokeStyle = th.faint;
      ctx.lineWidth = 10 * s;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x0 + width, y);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(at(tr.entry), y);
      ctx.lineTo(at(st.price), y);
      ctx.stroke();
      ctx.lineCap = "butt";
      ctx.fillStyle = th.ink;
      ctx.fillRect(at(tr.entry) - 2 * s, y - 16 * s, 4 * s, 32 * s);
      ctx.beginPath();
      ctx.arc(at(st.price), y, 13 * s, 0, Math.PI * 2);
      ctx.fillStyle = th.bg;
      ctx.fill();
      ctx.lineWidth = 5 * s;
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.font = `600 ${19 * s}px ${SANS}`;
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = th.loss;
      ctx.textAlign = "left";
      ctx.fillText("STOP", x0, y + 50 * s);
      ctx.fillStyle = th.muted;
      ctx.textAlign = "center";
      ctx.fillText("ENTRY", Math.min(x0 + width - 110 * s, Math.max(x0 + 90 * s, at(tr.entry))), y + 50 * s);
      ctx.fillStyle = th.gain;
      ctx.textAlign = "right";
      ctx.fillText("TARGET", x0 + width, y + 50 * s);
      ctx.restore();
    }

    // Where it came out: a burst for a win, a single ring for a loss, and a soft wash of its colour
    if (st.burst > 0 && st.burst < 1) {
      const p = st.burst;
      const hx = xOf(g, tr.exitIdx);
      const hy = yOf(g, tr.exit);
      const tone = tr.outcome === "loss" ? th.loss : th.gain;
      ctx.save();
      ctx.strokeStyle = tone;
      ctx.lineCap = "round";
      if (tr.outcome !== "loss") {
        ctx.lineWidth = 4 * s * (1 - p);
        for (let q = 0; q < 16; q++) {
          const angle = (q / 16) * Math.PI * 2 + 0.2;
          const r1 = (18 + 90 * easeOut(p)) * s;
          const r2 = r1 + (26 * (1 - p) + 4) * s;
          ctx.beginPath();
          ctx.moveTo(hx + Math.cos(angle) * r1, hy + Math.sin(angle) * r1);
          ctx.lineTo(hx + Math.cos(angle) * r2, hy + Math.sin(angle) * r2);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = alpha * 0.6 * (1 - p);
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.arc(hx, hy, (12 + 130 * easeOut(p)) * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = rgba(tone, 0.1 * (1 - p));
      ctx.fillRect(0, 0, W, H);
    }
  }
  ctx.restore();
}

/** The result card: the number, how it ended, the path from the fill to the exit, whose it is */
function paintFinale(ctx: CanvasRenderingContext2D, W: number, H: number, view: CardView, th: CardTheme, plan: ReelPlan, t: number, look: ReelLook): void {
  const start = plan.finale.start;
  const fade = easeInOut(seg(t, start, start + 0.6));
  if (fade <= 0) return;
  const s = Math.min(W, H) / 1080;
  const trade = view.source;
  const outcome = tradeOutcome(trade, view.info);
  const tone = outcome === "loss" ? th.loss : outcome === "win" ? th.gain : th.ink;
  const midY = H / 2;
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = seg(t, start + 0.2, start + 0.6);
  const chipY = midY - 250 * s;
  const chip = `600 ${28 * s}px ${SANS}`;
  pill(ctx, view.symbol, W / 2 - 8 * s, chipY, { font: chip, padX: 16 * s, h: 52 * s, bg: th.chipBg, ink: th.chipInk, align: "right" });
  pill(ctx, trade.side === "long" ? "LONG" : "SHORT", W / 2 + 8 * s, chipY, { font: chip, padX: 16 * s, h: 52 * s, ink: th.ink, stroke: th.ink, lineWidth: 2 * s });
  const pop = 0.7 + 0.3 * easeBack(seg(t, start + 0.2, start + 0.9));
  const text = resultText(trade, view.info, look.measure);
  ctx.save();
  ctx.translate(W / 2, midY - 40 * s);
  ctx.scale(pop, pop);
  let size = 190 * s;
  ctx.font = `700 ${size}px ${SANS}`;
  while (size > 90 * s && ctx.measureText(text).width > (W - 120 * s) / pop) {
    size -= 8 * s;
    ctx.font = `700 ${size}px ${SANS}`;
  }
  ctx.fillStyle = tone;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, 0, 0);
  ctx.restore();
  ctx.font = `500 ${30 * s}px ${SANS}`;
  ctx.fillStyle = th.muted;
  ctx.textAlign = "center";
  const how = view.trade?.how;
  ctx.fillText([how, heldText(trade), look.show.date === false ? null : view.date.split(" · ")[0]].filter(Boolean).join(" · "), W / 2, midY + 30 * s);

  // The path from the fill to the exit, drawn out
  const tr = view.trade;
  if (tr) {
    const closes = view.bars.slice(tr.entryIdx, tr.exitIdx + 1).map((b) => b.close);
    if (closes.length < 2) closes.push(tr.exit);
    closes[0] = tr.entry;
    closes[closes.length - 1] = tr.exit;
    const drawn = easeOut(seg(t, start + 0.6, start + 1.8));
    const width = Math.min(W - 240 * s, 620 * s);
    const x0 = W / 2 - width / 2;
    const y0 = midY + 110 * s;
    const height = 150 * s;
    const lo = Math.min(tr.stop ?? tr.entry, ...closes);
    const hi = Math.max(tr.target ?? tr.entry, ...closes);
    const y = (p: number) => y0 + height - ((p - lo) / (hi - lo || 1)) * height;
    ctx.strokeStyle = th.faint;
    ctx.lineWidth = 2 * s;
    ctx.setLineDash([6 * s, 8 * s]);
    for (const p of [tr.entry, tr.target ?? tr.exit]) {
      ctx.beginPath();
      ctx.moveTo(x0, y(p));
      ctx.lineTo(x0 + width, y(p));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = tone;
    ctx.lineWidth = 5 * s;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    const upto = (closes.length - 1) * drawn;
    for (let j = 0; j <= Math.floor(upto); j++) {
      const x = x0 + (width * j) / (closes.length - 1);
      if (j === 0) ctx.moveTo(x, y(closes[j]));
      else ctx.lineTo(x, y(closes[j]));
    }
    const whole = Math.floor(upto);
    if (whole < closes.length - 1) ctx.lineTo(x0 + (width * upto) / (closes.length - 1), lerp(y(closes[whole]), y(closes[whole + 1]), upto - whole));
    ctx.stroke();
    if (drawn >= 1) {
      ctx.fillStyle = tone;
      ctx.beginPath();
      ctx.arc(x0 + width, y(tr.exit), 11 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    if (view.handle && look.show.handle !== false) {
      ctx.font = `500 ${26 * s}px ${SANS}`;
      ctx.fillStyle = th.muted;
      ctx.textAlign = "center";
      ctx.fillText(view.handle, W / 2, y0 + height + 90 * s);
    }
  }
  if (view.simulated) {
    ctx.font = `600 ${18 * s}px ${SANS}`;
    ctx.fillStyle = th.muted;
    ctx.textAlign = "center";
    ctx.fillText("SIMULATED PRICES", W / 2, midY - 320 * s);
  }
  ctx.restore();
}

/** The ring round a step's number as the film reaches it */
function paintPulse(ctx: CanvasRenderingContext2D, g: CardGeometry, view: CardView, th: CardTheme, scene: ReelScene, t: number): void {
  const cap = captionAt(scene, t);
  if (!cap || cap.pulse >= 1) return;
  const m = view.marks.find((mark) => mark.id === cap.step.id);
  if (!m || m.type !== "step") return;
  const s = g.s;
  const p = easeOut(cap.pulse);
  ctx.save();
  ctx.strokeStyle = rgba(toneColor(m.tone, th), 0.8 * (1 - cap.pulse));
  ctx.lineWidth = 3 * s;
  ctx.beginPath();
  ctx.arc(xAt(g, m.i1), yOf(g, m.p1) + (m.below ? 34 : -34) * s, (17 + 46 * p) * s, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Words broken into lines no wider than `width`, in the font already set */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * What the step the film is on says: its number and its words under the chart, where the result goes at the end. A
 * step passed while the trade runs has one line, above the gauge.
 */
function paintCaption(ctx: CanvasRenderingContext2D, g: CardGeometry, view: CardView, th: CardTheme, scene: ReelScene, t: number): void {
  const cap = captionAt(scene, t);
  if (!cap || !cap.step.caption || cap.p <= 0) return;
  const { s, W, H } = g;
  const mark = view.marks.find((m) => m.id === cap.step.id);
  const tone = toneColor(mark?.tone, th);
  const late = cap.step.late;
  const badge = (late ? 15 : 20) * s;
  const x = g.pad + badge * 2 + 14 * s;
  const width = W - g.pad - x;
  let size = (late ? 26 : 34) * s;
  ctx.save();
  ctx.globalAlpha = cap.p;
  ctx.translate(0, (1 - easeOut(cap.p)) * 12 * s);
  ctx.font = `600 ${size}px ${SANS}`;
  let lines = wrap(ctx, cap.step.caption, width);
  // Shrunk until it fits its room: three lines under the chart, one above the gauge
  while (lines.length > (late ? 1 : 3) && size > 20 * s) {
    size -= 2 * s;
    ctx.font = `600 ${size}px ${SANS}`;
    lines = wrap(ctx, cap.step.caption, width);
  }
  lines = lines.slice(0, late ? 1 : 3);
  const lineH = size * 1.25;
  const top = late ? H - g.bottom - 132 * s : g.plot.y + g.plot.h + 40 * s;
  ctx.fillStyle = tone;
  ctx.beginPath();
  ctx.arc(g.pad + badge, top + lineH / 2, badge, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = th.bg;
  ctx.font = `700 ${badge * 1.05}px ${SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(cap.step.n), g.pad + badge, top + lineH / 2 + s);
  ctx.font = `600 ${size}px ${SANS}`;
  ctx.textAlign = "left";
  ctx.fillStyle = th.ink;
  lines.forEach((line, i) => ctx.fillText(line, x, top + lineH / 2 + i * lineH));
  ctx.restore();
}

/**
 * The stretch of a card's plot that the next card shows, in pixels: the next card's candles by their times, its prices
 * by its own scale. Kept inside the plot and to a least size; where the two cards share no candles, a square round
 * where the trade went in.
 */
function stretchOf(view: CardView, g: CardGeometry, next: CardView, gNext: CardGeometry): Rect {
  const least = 70 * g.s;
  const plot = g.plot;
  let x1 = plot.x;
  let x2 = plot.x - 1;
  if (next.bars.length && view.bars.length) {
    x1 = xAt(g, indexAt(view.bars, view.timeframe, next.bars[0].time));
    x2 = xAt(g, indexAt(view.bars, view.timeframe, next.bars[next.bars.length - 1].time + timeframeSeconds(next.timeframe)));
  }
  // Another market's prices are not on this card's scale: between two markets the stretch is the candles' alone
  const same = view.symbol === next.symbol;
  let y1 = same ? yOf(g, gNext.hi) : plot.y;
  let y2 = same ? yOf(g, gNext.lo) : plot.y + plot.h;
  x1 = clamp(x1, plot.x, plot.x + plot.w);
  x2 = clamp(x2, plot.x, plot.x + plot.w);
  y1 = clamp(y1, plot.y, plot.y + plot.h);
  y2 = clamp(y2, plot.y, plot.y + plot.h);
  if (x2 - x1 < 2 || y2 - y1 < 2) {
    const cx = view.trade ? xOf(g, view.trade.entryIdx) : plot.x + plot.w * 0.8;
    const cy = view.trade ? clamp(yOf(g, view.trade.entry), plot.y, plot.y + plot.h) : plot.y + plot.h / 2;
    [x1, x2, y1, y2] = [cx - least, cx + least, cy - least, cy + least];
  }
  const grow = (a: number, b: number, lo: number, hi: number): [number, number] => {
    const size = Math.min(hi - lo, Math.max(b - a, least));
    const from = clamp((a + b) / 2 - size / 2, lo, hi - size);
    return [from, from + size];
  };
  [x1, x2] = grow(x1, x2, plot.x, plot.x + plot.w);
  [y1, y2] = grow(y1, y2, plot.y, plot.y + plot.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** The frame round the stretch the next card shows, named with its timeframe, before the zoom into it */
function paintFrame(ctx: CanvasRenderingContext2D, g: CardGeometry, th: CardTheme, r: Rect, name: string, p: number): void {
  if (p <= 0) return;
  const s = g.s;
  const e = easeOut(p);
  // It closes in from a little larger
  const pad = 18 * s * (1 - e);
  ctx.save();
  ctx.globalAlpha *= p;
  ctx.strokeStyle = th.ink;
  ctx.lineWidth = 3 * s;
  ctx.setLineDash([10 * s, 8 * s]);
  roundRect(ctx, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2, 8 * s);
  ctx.stroke();
  ctx.setLineDash([]);
  // Named above it, or under it where there is no room above
  const above = r.y - pad - g.plot.y > 6 * s;
  pill(ctx, name, r.x + r.w / 2, above ? r.y - pad - 24 * s : r.y + r.h + pad + 24 * s, { font: `700 ${20 * s}px ${SANS}`, padX: 12 * s, h: 36 * s, bg: th.ink, ink: th.bg, align: "center" });
  ctx.restore();
}

/**
 * Paints the replay at t seconds. `views` are the cards in the plan's order, the trade's own last. Each card zooms
 * into the stretch of its candles the next card shows, and the next comes up from exactly there.
 */
export function paintReel(ctx: CanvasRenderingContext2D, W: number, H: number, views: readonly CardView[], th: CardTheme, plan: ReelPlan, t: number, look: ReelLook): void {
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, W, H);
  const last = views.length - 1;
  const entry = views[last];
  if (!entry) return;
  const gs = views.map((view) => cardGeometry(view, W, H));
  const stretches = views.map((view, i) => (i < last ? stretchOf(view, gs[i], views[i + 1], gs[i + 1]) : null));

  plan.scenes.forEach((scene, i) => {
    // The trade's card stays under the result card as that fades in
    if (t < scene.start || (scene.kind === "context" && t >= scene.end)) return;
    const view = views[i];
    const g = gs[i];
    const before = plan.scenes[i - 1];
    const coming = before && t < before.end ? zoomCut(stretches[i - 1]!, g.plot, seg(t, before.cut, before.end)) : null;
    ctx.save();
    let alpha = 1;
    if (coming) {
      // Coming up out of the stretch of the card before that it shows
      alpha = coming.inAlpha;
      ctx.translate(coming.at[0], coming.at[1]);
      ctx.scale(coming.into, coming.into);
      ctx.translate(-coming.inPin[0], -coming.inPin[1]);
    }
    if (scene.kind === "entry") {
      paintEntry(ctx, W, H, view, th, scene, t, look, i === 0, alpha, !!coming);
      ctx.restore();
      return;
    }
    const st = contextState(scene, view.bars.length, t, i === 0);
    const next = views[i + 1];
    const stretch = stretches[i]!;
    if (st.cut > 0) {
      const going = zoomCut(stretch, gs[i + 1].plot, st.cut);
      alpha = going.outAlpha;
      ctx.translate(going.at[0], going.at[1]);
      ctx.scale(going.out, going.out);
      ctx.translate(-going.outPin[0], -going.outPin[1]);
    } else if (!coming) {
      // A slow push toward where the story goes next
      const fx = stretch.x + stretch.w / 2;
      const fy = stretch.y + stretch.h / 2;
      ctx.translate(fx, fy);
      ctx.scale(st.drift, st.drift);
      ctx.translate(-fx, -fy);
    }
    if (alpha > 0) {
      ctx.globalAlpha = alpha;
      // A context card shows where the trade is, never its result
      paintCard(ctx, W, H, view, th, {
        measure: look.measure,
        show: { ...look.show, box: view.parts.box, handle: false, tags: false, path: false },
        reveal: st.reveal,
        headP: st.headP,
        boxP: seg(st.reveal, view.bars.length, view.bars.length + 5),
        footer: false,
        context: true,
        alphas: stepAlphas(scene, t),
        // Coming up out of the card before, its candles dissolve in over that card's, both zooming as one
        clear: !!coming,
      });
      paintPulse(ctx, g, view, th, scene, t);
      paintFrame(ctx, g, th, stretch, next.tf, st.frame);
    }
    ctx.restore();
  });

  // What the step the film is on says, over the cards and still while they zoom
  if (t < plan.finale.start) plan.scenes.forEach((scene, i) => t >= scene.start && t < scene.end && paintCaption(ctx, gs[i], views[i], th, scene, t));
  paintFinale(ctx, W, H, entry, th, plan, t, look);

  // The story bar across the top: a part a scene and one for the result, filling as it plays
  const s = Math.min(W, H) / 1080;
  const tall = H / W > 1.6;
  const parts: [number, number][] = [...plan.scenes.map((sc, i): [number, number] => [sc.start, i < plan.scenes.length - 1 ? plan.scenes[i + 1].start : sc.end]), [plan.finale.start, plan.finale.end]];
  const x0 = 40 * s;
  const gap = 10 * s;
  const each = (W - 80 * s - gap * (parts.length - 1)) / parts.length;
  const y = (tall ? 70 : 28) * s;
  parts.forEach(([a, b], i) => {
    const x = x0 + i * (each + gap);
    ctx.fillStyle = rgba(th.ink, 0.18);
    roundRect(ctx, x, y, each, 6 * s, 3 * s);
    ctx.fill();
    const p = seg(t, a, b);
    if (p > 0) {
      ctx.fillStyle = th.ink;
      roundRect(ctx, x, y, each * p, 6 * s, 3 * s);
      ctx.fill();
    }
  });
}
