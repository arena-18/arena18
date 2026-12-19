import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { NewsMoment } from "@/lib/news/news";
import { barWallClock, formatClock } from "@/lib/market/time";
import type { MomentX } from "./positionBox";

// US red folder news down the chart (5 Dec 2026, brought over from the private app this edition came from): a faint red dotted line at
// each red news moment, through the candle it falls in, with a short tag at its foot ("CPI 08:30"); fainter once it is
// two minutes out. Moments still to come in the room past the last candle are drawn too, as the schedule was known.
// The lines sit under the candles; the tags over them, at the foot of the pane, where candles seldom reach.

export interface NewsColors {
  loss: string;
  background: string;
  font: string;
}

/** How long after a moment it still reads as "now", seconds */
const OUT_AFTER = 120;

function alpha(color: string, a: number): string {
  const hex = color.trim().replace("#", "");
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    const n = parseInt(hex, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  return color;
}

/** "CPI 08:30", "FOMC · FOMC presser 14:00" */
export function newsTag(moment: NewsMoment): string {
  return `${moment.names.join(" · ")} ${formatClock(barWallClock(moment.at, "1m"))}`;
}

/** The moments worth placing on a chart at `now`: the last year's and the next four weeks' */
export function newsInView(moments: readonly NewsMoment[], now: number): NewsMoment[] {
  return moments.filter((m) => m.at >= now - 400 * 86_400 && m.at <= now + 28 * 86_400);
}

class Lines implements IPrimitivePaneRenderer {
  constructor(
    private readonly owner: NewsLayer,
    private readonly part: "lines" | "tags",
  ) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { moments, colors, xOf, now } = this.owner;
    if (!moments.length || !colors || !xOf) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = `600 10px ${colors.font}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      let lastRight = -Infinity;
      for (const moment of moments) {
        const x = xOf(moment.at);
        if (x === null || x < -40 || x > mediaSize.width + 40) continue;
        const out = now !== null && moment.at + OUT_AFTER <= now;
        const strength = out ? 0.35 : 0.8;
        if (this.part === "lines") {
          ctx.strokeStyle = alpha(colors.loss, 0.55 * strength);
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, 0);
          ctx.lineTo(Math.round(x) + 0.5, mediaSize.height);
          ctx.stroke();
          ctx.setLineDash([]);
          continue;
        }
        // Its tag at the foot, left out where it would sit on the one before
        const text = newsTag(moment);
        const w = ctx.measureText(text).width + 10;
        const left = x - w / 2;
        if (left < lastRight + 4) continue;
        lastRight = left + w;
        const h = 15;
        const y = mediaSize.height - h - 4;
        ctx.globalAlpha = out ? 0.55 : 1;
        ctx.fillStyle = colors.background;
        ctx.strokeStyle = alpha(colors.loss, 0.7);
        ctx.beginPath();
        ctx.roundRect(Math.round(left) + 0.5, Math.round(y) + 0.5, Math.round(w), h, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = colors.loss;
        ctx.fillText(text, x, y + h / 2 + 0.5);
        ctx.globalAlpha = 1;
      }
    });
  }
}

class View implements IPrimitivePaneView {
  private readonly painter: Lines;
  constructor(
    owner: NewsLayer,
    private readonly part: "lines" | "tags",
  ) {
    this.painter = new Lines(owner, part);
  }
  zOrder() {
    return this.part === "lines" ? ("bottom" as const) : ("top" as const);
  }
  renderer(): IPrimitivePaneRenderer {
    return this.painter;
  }
}

export class NewsLayer implements ISeriesPrimitive<Time> {
  moments: NewsMoment[] = [];
  colors: NewsColors | null = null;
  /** Where a moment's candle is on the chart now */
  xOf: MomentX | null = null;
  /** The chart's moment (the replay's in one), for which are out; null draws them all as to come */
  now: number | null = null;

  private requestUpdate: (() => void) | null = null;
  private readonly views = [new View(this, "lines"), new View(this, "tags")];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  set(moments: NewsMoment[], now: number | null): void {
    if (moments === this.moments && now === this.now) return;
    this.moments = moments;
    this.now = now;
    this.requestUpdate?.();
  }

  setColors(colors: NewsColors): void {
    this.colors = colors;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.moments.length ? this.views : [];
  }
}
