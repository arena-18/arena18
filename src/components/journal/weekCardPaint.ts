import { weekCurve, type WeekDay, type WeekSummary } from "@/lib/journal/weekCard";

// The week card painted, 1080 × 1350 (Instagram's and X's tall size), in Arena 18's brand: stencil capitals, volt on
// black. Six styles (18 Dec 2026, picked whole from the prototypes):
// Scoreboard, Volt, Paper and Split set the week out as a tile a weekday and the running total; Fight card as a row a
// day; Bars as a bar a day from a centre line. A loss is grey, as in the journal: never red. A week that did not end
// up has no volt behind its total.

export const WEEK_W = 1080;
export const WEEK_H = 1350;

/** How the result shows: R, R with dollars beside it, or dollars */
export type WeekMoney = "r" | "both" | "usd";

export type WeekStyle = "scoreboard" | "volt" | "paper" | "fight" | "bars" | "split";

export const WEEK_STYLES: { key: WeekStyle; name: string }[] = [
  { key: "scoreboard", name: "Scoreboard" },
  { key: "volt", name: "Volt" },
  { key: "paper", name: "Paper" },
  { key: "fight", name: "Fight card" },
  { key: "bars", name: "Bars" },
  { key: "split", name: "Split" },
];

/** A saved style read: anything else is the Scoreboard */
export const weekStyleOf = (saved: unknown): WeekStyle => WEEK_STYLES.find((s) => s.key === saved)?.key ?? "scoreboard";

export interface WeekCardInput {
  summary: WeekSummary;
  money: WeekMoney;
  style: WeekStyle;
  /** Shown with who it covers; left out when empty */
  handle: string;
  /** "All accounts", "L1", an account */
  chip: string;
  /** Who is in it: names, or "3 accounts" */
  detail: string;
  /** The page's families, as a canvas takes them: the text's, the stencil capitals' and the same face unbroken */
  sans: string;
  brand: string;
  head: string;
}

const VOLT = "#c8ff00";
const INK = "#0b0c0a";
const BONE = "#f4f3ec";
const MUTE = "#a3a796";
const GREY = "#8d917f";
const DIM = "#565b4c";
const PANEL = "#141610";
const LINE = "#2b3023";
const PAPER = "#f3f2ee";
const OLIVE = "#3f5200";

const DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const fmtR = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}R`;
export const fmtUsd = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}$${Math.round(Math.abs(v)).toLocaleString("en-US")}`;

const dateOf = (iso: string) => new Date(`${iso}T00:00:00Z`);
/** "Dec 7–11", or "Nov 30–Dec 4" across a month */
export function weekLabel(monday: string): string {
  const a = dateOf(monday);
  const b = new Date(a.getTime() + 4 * 86_400_000);
  const left = `${MON[a.getUTCMonth()]} ${a.getUTCDate()}`;
  return a.getUTCMonth() === b.getUTCMonth() ? `${left}–${b.getUTCDate()}` : `${left}–${MON[b.getUTCMonth()]} ${b.getUTCDate()}`;
}

/** The ISO week's number of a Monday: the week holding the year's first Thursday is week 1 */
export function weekNumber(monday: string): number {
  const thursday = new Date(dateOf(monday).getTime() + 3 * 86_400_000);
  const first = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - first) / (7 * 86_400_000)) + 1;
}

/** How a tile, row or bar of one kind of day is coloured */
interface Tone {
  bg: string | null;
  line: string;
  head: string;
  sub: string;
  ink: string;
  dash?: boolean;
}
type Tones = Record<"win" | "loss" | "none", Tone>;

const DARK_TONES: Tones = {
  win: { bg: PANEL, line: VOLT, head: BONE, sub: MUTE, ink: VOLT },
  loss: { bg: PANEL, line: LINE, head: BONE, sub: MUTE, ink: GREY },
  none: { bg: null, line: LINE, head: GREY, sub: GREY, ink: DIM, dash: true },
};

/** A tile-and-line style's colours */
interface Look {
  bg: string;
  logo: string;
  /** "Week of …" and the line of who it covers */
  sub: string;
  /** The total's colour in a week that ended up, and in any other */
  total: string;
  flat: string;
  bulbs: string | null;
  tones: Tones;
  /** The running total's box: its fill and outline; null for none */
  box: { bg: string | null; line: string } | null;
  curve: { line: string; dot: string; ring: string | null; zero: string; label: string };
  /** The three figures at the foot */
  stat: string;
  statSub: string;
}

type TileStyle = "scoreboard" | "volt" | "paper" | "split";

const LOOKS: Record<TileStyle, Look> = {
  scoreboard: {
    bg: INK,
    logo: VOLT,
    sub: MUTE,
    total: VOLT,
    flat: GREY,
    bulbs: VOLT,
    tones: DARK_TONES,
    box: { bg: PANEL, line: LINE },
    curve: { line: VOLT, dot: VOLT, ring: null, zero: "#3a4030", label: MUTE },
    stat: BONE,
    statSub: MUTE,
  },
  volt: {
    bg: VOLT,
    logo: INK,
    sub: OLIVE,
    total: VOLT,
    flat: MUTE,
    bulbs: null,
    tones: {
      win: { bg: INK, line: INK, head: BONE, sub: MUTE, ink: VOLT },
      loss: { bg: null, line: INK, head: INK, sub: OLIVE, ink: INK },
      none: { bg: null, line: "#7fa300", head: "#5a7400", sub: "#5a7400", ink: "#7fa300", dash: true },
    },
    box: { bg: null, line: INK },
    curve: { line: INK, dot: INK, ring: null, zero: "#7fa300", label: OLIVE },
    stat: INK,
    statSub: OLIVE,
  },
  paper: {
    bg: PAPER,
    logo: INK,
    sub: "#62665a",
    total: INK,
    flat: "#7c8072",
    bulbs: INK,
    tones: {
      win: { bg: VOLT, line: INK, head: INK, sub: OLIVE, ink: INK },
      loss: { bg: "#e6e5dd", line: "#cfcec4", head: INK, sub: "#62665a", ink: "#7c8072" },
      none: { bg: null, line: "#cfcec4", head: GREY, sub: GREY, ink: "#b5b6ab", dash: true },
    },
    box: { bg: "#fbfaf6", line: INK },
    curve: { line: INK, dot: VOLT, ring: INK, zero: "#cfcec4", label: "#62665a" },
    stat: INK,
    statSub: "#62665a",
  },
  split: {
    bg: INK,
    logo: INK,
    sub: OLIVE,
    total: INK,
    flat: GREY,
    bulbs: null,
    tones: DARK_TONES,
    box: null,
    curve: { line: VOLT, dot: VOLT, ring: null, zero: "#3a4030", label: MUTE },
    stat: BONE,
    statSub: MUTE,
  },
};

const X = 72;
const RIGHT = WEEK_W - 72;
const WIDTH = RIGHT - X;

type Ctx = CanvasRenderingContext2D;

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Letter spacing, where the canvas has it (it only loosens the capitals, so a canvas without it still reads) */
function track(ctx: Ctx, px: number) {
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${px}px`;
}

/** The largest size from `px` down to `least` at which the text fits the width; the font is left set to it */
function fit(ctx: Ctx, text: string, weight: number, px: number, family: string, width: number, least = px * 0.45): number {
  let size = px;
  for (; size > least; size -= 2) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= width) break;
  }
  ctx.font = `${weight} ${size}px ${family}`;
  return size;
}

/** Everything a style paints with: the card's own words and numbers, and the three ways of writing */
function kit(ctx: Ctx, input: WeekCardInput) {
  const { summary: wk, money, sans, brand, head } = input;
  const inR = money !== "usd" && wk.hasR;
  const main = (r: number, usd: number) => (inR ? fmtR(r) : fmtUsd(usd));
  const side = (usd: number) => (inR && money === "both" ? fmtUsd(usd) : "");
  const value = (x: { r: number; usd: number }) => (inR ? x.r : x.usd);
  const traded = (d: WeekDay) => d.entries.length > 0;
  const kind = (d: WeekDay): "win" | "loss" | "none" => (!traded(d) ? "none" : value(d) > 0 ? "win" : "loss");
  const what = (d: WeekDay) => (!traded(d) ? "No trade" : d.entries.length > 1 ? `${d.entries.length} ideas` : `${d.entries[0].symbol} ${d.entries[0].side}`);
  const best = wk.days.reduce((b, d) => (traded(d) && (!traded(b) || value(d) > value(b)) ? d : b), wk.days[0]);
  const who = [input.handle.trim(), input.chip, input.detail].filter(Boolean).join(" · ");

  /** Capitals in the unbroken face, on a baseline; shrunk to `width` when one is given */
  const caps = (text: string, px: number, color: string, x: number, y: number, align: CanvasTextAlign = "left", width = 0, spacing = 0.06) => {
    track(ctx, px * spacing);
    ctx.textAlign = align;
    ctx.fillStyle = color;
    if (width) fit(ctx, text.toUpperCase(), 900, px, head, width);
    else ctx.font = `900 ${px}px ${head}`;
    ctx.fillText(text.toUpperCase(), x, y);
    track(ctx, 0);
  };
  /**
   * The stencil text at the size that fits `width`: how far it rises above its baseline (a "$" stands taller than the
   * capitals), how far it drops below it (a comma does), and how wide it is
   */
  const measure = (text: string, px: number, width: number) => {
    track(ctx, 0);
    fit(ctx, text, 900, px, brand, width);
    const m = ctx.measureText(text);
    return { cap: Math.max(ctx.measureText("0").actualBoundingBoxAscent, m.actualBoundingBoxAscent), drop: Math.max(0, m.actualBoundingBoxDescent), width: m.width };
  };
  /** Stencil capitals with their top at `top`; gives back what `measure` does */
  const stencil = (text: string, px: number, color: string, x: number, top: number, align: CanvasTextAlign, width: number) => {
    const m = measure(text, px, width);
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(text, x, top + m.cap);
    return m;
  };
  /** Stencil capitals on a baseline */
  const stencilOn = (text: string, px: number, color: string, x: number, baseline: number, align: CanvasTextAlign, width: number) => {
    measure(text, px, width);
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(text, x, baseline);
  };
  const words = (text: string, px: number, color: string, x: number, y: number, align: CanvasTextAlign = "left", width = 0) => {
    ctx.textAlign = align;
    ctx.fillStyle = color;
    if (width) fit(ctx, text, 400, px, sans, width, px * 0.6);
    else ctx.font = `400 ${px}px ${sans}`;
    ctx.fillText(text, x, y);
  };
  /** The logo, ARENA and a boxed 18, its top at `top`; `align` is the side `x` is on */
  const logo = (px: number, color: string, x: number, top: number, align: "left" | "right" = "left") => {
    track(ctx, px * 0.01);
    ctx.font = `900 ${px}px ${brand}`;
    const cap = ctx.measureText("A").actualBoundingBoxAscent;
    const name = ctx.measureText("ARENA").width;
    const digits = ctx.measureText("18").width;
    const border = Math.max(2, px * 0.045);
    const boxW = digits + px * 0.18 + border;
    const full = name + px * 0.14 + boxW;
    const left = align === "left" ? x : x - full;
    const baseline = top + px * 0.1 + cap;
    ctx.textAlign = "left";
    ctx.fillStyle = color;
    ctx.fillText("ARENA", left, baseline);
    const bx = left + name + px * 0.14;
    ctx.fillText("18", bx + (boxW - digits) / 2, baseline);
    ctx.strokeStyle = color;
    ctx.lineWidth = border;
    ctx.setLineDash([]);
    ctx.strokeRect(bx, top + border / 2, boxW, cap + px * 0.2 - border);
    track(ctx, 0);
    return { height: cap + px * 0.2, width: full };
  };
  /** The scoreboard's 18 bulbs across a width */
  const bulbs = (color: string, x: number, y: number, width: number, size = 16) => {
    ctx.fillStyle = color;
    for (let i = 0; i < 18; i++) {
      ctx.beginPath();
      ctx.arc(x + size / 2 + (i * (width - size)) / 17, y, size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  return { wk, inR, main, side, value, traded, kind, what, best, who, caps, measure, stencil, stencilOn, words, logo, bulbs };
}
type Kit = ReturnType<typeof kit>;

/** The logo top left and "Week of …" top right */
function header(k: Kit, logo: string, sub: string) {
  const mark = k.logo(58, logo, X, 70);
  k.caps(`Week of ${weekLabel(k.wk.monday)}`, 30, sub, RIGHT, 70 + mark.height - 4, "right", 0, 0.08);
}

/** The line of who it covers, with the week's dollars at its right when both are shown */
function whoLine(k: Kit, y: number, sub: string, money: string, left = X, right = RIGHT) {
  const dollars = k.side(k.wk.usd);
  k.words(k.who, 26, sub, left, y, "left", right - left - (dollars ? 260 : 0));
  if (dollars) k.caps(dollars, 30, money, right, y, "right", 0, 0.02);
}

/** A tile a weekday; gives back where the tiles end */
function tiles(ctx: Ctx, k: Kit, tones: Tones, top: number): number {
  const gap = 12;
  const h = 214;
  const w = (WIDTH - gap * 4) / 5;
  k.wk.days.forEach((d, i) => {
    const x = X + i * (w + gap);
    const t = tones[k.kind(d)];
    roundRect(ctx, x + 1.5, top + 1.5, w - 3, h - 3, 8);
    if (t.bg) {
      ctx.fillStyle = t.bg;
      ctx.fill();
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = t.line;
    ctx.setLineDash(t.dash ? [9, 8] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    const date = dateOf(d.date);
    k.caps(DOW[date.getUTCDay()], 30, t.head, x + 15, top + 44, "left", 0, 0.04);
    k.caps(String(date.getUTCDate()), 24, t.sub, x + w - 15, top + 44, "right", 0, 0.02);
    const extra = k.traded(d) ? k.side(d.usd) : "";
    const foot = top + h - 20;
    k.stencilOn(k.traded(d) ? k.main(d.r, d.usd) : "—", 54, t.ink, x + 14, foot - (extra ? 64 : 34), "left", w - 28);
    if (extra) k.caps(extra, 22, t.sub, x + 15, foot - 32, "left", w - 30, 0.02);
    k.words(k.what(d), 20, t.sub, x + 15, foot, "left", w - 30);
  });
  return top + h;
}

/** The running total through the week, Monday to Friday */
function curve(ctx: Ctx, k: Kit, look: Look, top: number, h: number) {
  const points = weekCurve(k.wk, k.inR ? "r" : "usd");
  const last = points[points.length - 1];
  if (look.box) {
    roundRect(ctx, X + 1.5, top + 1.5, WIDTH - 3, h - 3, 8);
    if (look.box.bg) {
      ctx.fillStyle = look.box.bg;
      ctx.fill();
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = look.box.line;
    ctx.stroke();
  }
  const inset = look.box ? 26 : 0;
  k.caps("Through the week", 24, look.curve.label, X + inset, top + 46, "left", 0, 0.08);
  k.caps(k.inR ? fmtR(last) : fmtUsd(last), 24, last > 0 ? look.curve.line : look.curve.label, RIGHT - inset, top + 46, "right", 0, 0.04);
  const plot = { x: X + inset + 30, y: top + 84, w: WIDTH - 2 * inset - 60, h: h - 84 - 70 };
  const lo = Math.min(0, ...points);
  const hi = Math.max(0, ...points);
  const span = hi - lo || 1;
  const px = (i: number) => plot.x + (i / 5) * plot.w;
  const py = (v: number) => plot.y + (1 - (v - lo) / span) * plot.h;
  ctx.setLineDash([6, 8]);
  ctx.strokeStyle = look.curve.zero;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(plot.x - 14, py(0));
  ctx.lineTo(plot.x + plot.w + 14, py(0));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = look.curve.line;
  ctx.lineWidth = 6;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  points.forEach((v, i) => (i ? ctx.lineTo(px(i), py(v)) : ctx.moveTo(px(i), py(v))));
  ctx.stroke();
  points.forEach((v, i) => {
    if (!i) return;
    ctx.beginPath();
    ctx.arc(px(i), py(v), 10, 0, Math.PI * 2);
    ctx.fillStyle = look.curve.dot;
    ctx.fill();
    if (look.curve.ring) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = look.curve.ring;
      ctx.stroke();
    }
  });
  ["M", "T", "W", "T", "F"].forEach((t, i) => k.caps(t, 24, look.curve.label, px(i + 1), top + h - 22, "center"));
}

/** Ideas won, green and red days, the best day */
function stats(k: Kit, ink: string, sub: string) {
  const { wk, best } = k;
  const third = WIDTH / 3 - 20;
  const rows: [string, string, CanvasTextAlign, number][] = [
    [`${wk.won} of ${wk.entries.length}`, "ideas won", "left", X],
    [`${wk.green} green · ${wk.red} red`, "days", "center", WEEK_W / 2],
    [k.traded(best) ? k.main(best.r, best.usd) : "—", k.traded(best) ? `best day · ${DAY[dateOf(best.date).getUTCDay()]}` : "best day", "right", RIGHT],
  ];
  for (const [v, label, align, x] of rows) {
    k.caps(v, 46, ink, x, 1226, align, third, 0.02);
    k.words(label, 21, sub, x, 1266, align);
  }
}

/** Scoreboard, Volt, Paper and Split: the total, a tile a weekday, the running total, three figures */
function paintTiles(ctx: Ctx, k: Kit, style: TileStyle) {
  const look = LOOKS[style];
  const { wk } = k;
  const up = k.value(wk) > 0;
  const total = k.main(wk.r, wk.usd);
  ctx.fillStyle = look.bg;
  ctx.fillRect(0, 0, WEEK_W, WEEK_H);
  let tilesTop: number;

  if (style === "split") {
    // The top of the card is the total's, volt in a week that ended up; the total stands on its edge, its foot just through it
    const edge = 560;
    ctx.fillStyle = up ? VOLT : PANEL;
    ctx.fillRect(0, 0, WEEK_W, edge);
    header(k, up ? INK : VOLT, up ? OLIVE : MUTE);
    const m = k.measure(total, 318, WIDTH + 8);
    const top = edge + 14 - m.cap;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, WEEK_W, edge);
    ctx.clip();
    k.stencil(total, 318, up ? INK : GREY, X - 8, top, "left", WIDTH + 8);
    ctx.restore();
    whoLine(k, top - 30, up ? OLIVE : MUTE, up ? INK : GREY);
    tilesTop = edge + 62;
  } else if (style === "volt") {
    header(k, look.logo, look.sub);
    // The total on a black slab, as tall as the total makes it
    const m = k.measure(total, 292, WIDTH - 74);
    roundRect(ctx, X, 152, WIDTH, 92 + m.cap + m.drop + 38, 10);
    ctx.fillStyle = INK;
    ctx.fill();
    whoLine(k, 214, MUTE, up ? VOLT : MUTE, X + 40, RIGHT - 40);
    k.stencil(total, 292, up ? look.total : look.flat, X + 34, 244, "left", WIDTH - 74);
    tilesTop = 244 + m.cap + m.drop + 38 + 40;
  } else {
    header(k, look.logo, look.sub);
    whoLine(k, 176, look.sub, up ? look.total : look.flat);
    const m = k.measure(total, 318, WIDTH + 8);
    if (style === "paper" && up) {
      // A swipe of highlighter behind the lower half of the total
      ctx.fillStyle = VOLT;
      ctx.fillRect(X - 22, 204 + m.cap * 0.56, Math.min(m.width + 36, WEEK_W - X + 22), m.cap * 0.44 + 8);
    }
    k.stencil(total, 318, up ? look.total : look.flat, X - 8, 204, "left", WIDTH + 8);
    const foot = 204 + m.cap + m.drop;
    if (look.bulbs) k.bulbs(look.bulbs, X, foot + 44, WIDTH);
    tilesTop = foot + (look.bulbs ? 88 : 44);
  }

  const tilesEnd = tiles(ctx, k, look.tones, tilesTop);
  curve(ctx, k, look, tilesEnd + 38, 1150 - (tilesEnd + 38));
  stats(k, look.stat, look.statSub);
}

/** Fight card: the week's number as the headline, the total on a volt block, then a row a day */
function paintFight(ctx: Ctx, k: Kit) {
  const { wk } = k;
  const up = k.value(wk) > 0;
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, WEEK_W, WEEK_H);
  const mark = k.logo(46, VOLT, RIGHT, 70, "right");
  const title = k.stencil(`WEEK ${weekNumber(wk.monday)}`, 210, BONE, X - 6, 70, "left", WIDTH - mark.width - 30);
  k.caps([weekLabel(wk.monday), k.who].filter(Boolean).join(" · "), 30, MUTE, X, 70 + title.cap + 52, "left", WIDTH, 0.08);

  // The total's block: volt in a week that ended up
  const top = 330;
  const h = 238;
  roundRect(ctx, X + 1.5, top + 1.5, WIDTH - 3, h - 3, 10);
  ctx.fillStyle = up ? VOLT : PANEL;
  ctx.fill();
  if (!up) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = LINE;
    ctx.stroke();
  }
  const ink = up ? INK : GREY;
  k.stencil(k.main(wk.r, wk.usd), 236, ink, X + 32, top + 34, "left", WIDTH - 64 - 210);
  const dollars = k.side(wk.usd);
  if (dollars) k.caps(dollars, 30, ink, RIGHT - 36, top + h - 118, "right", 0, 0.02);
  k.caps(`${wk.won} of ${wk.entries.length}`, 40, ink, RIGHT - 36, top + h - 66, "right", 0, 0.02);
  k.caps("ideas won", 22, up ? OLIVE : MUTE, RIGHT - 36, top + h - 34, "right", 0, 0.08);

  // A row a day
  const rowTop = 640;
  const rowH = 96;
  wk.days.forEach((d, i) => {
    const y = rowTop + i * rowH;
    ctx.fillStyle = i ? LINE : BONE;
    ctx.fillRect(X, y, WIDTH, 3);
    const kind = k.kind(d);
    const date = dateOf(d.date);
    const base = y + 66;
    k.caps(DOW[date.getUTCDay()], 50, kind === "none" ? GREY : BONE, X, base, "left", 0, 0.02);
    k.caps(String(date.getUTCDate()), 30, GREY, X + 116, base, "left", 0, 0.02);
    const extra = k.traded(d) ? k.side(d.usd) : "";
    k.caps(extra ? `${k.what(d)} · ${extra}` : k.what(d), 30, MUTE, X + 190, base, "left", 440, 0.06);
    k.stencilOn(k.traded(d) ? k.main(d.r, d.usd) : "—", 62, kind === "win" ? VOLT : kind === "loss" ? GREY : DIM, RIGHT, base, "right", 280);
  });
  ctx.fillStyle = BONE;
  ctx.fillRect(X, rowTop + 5 * rowH, WIDTH, 3);

  k.bulbs(VOLT, X, 1262, 440, 14);
  const best = k.best;
  const bestText = k.traded(best) ? ` · best ${k.main(best.r, best.usd)} ${DAY[dateOf(best.date).getUTCDay()]}` : "";
  k.caps(`${wk.green} green · ${wk.red} red${bestText}`, 26, MUTE, RIGHT, 1272, "right", WIDTH - 470, 0.08);
}

/** Bars: the total in a box like the logo's 18, then a bar a day up or down from a centre line */
function paintBars(ctx: Ctx, k: Kit) {
  const { wk } = k;
  const up = k.value(wk) > 0;
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, WEEK_W, WEEK_H);
  header(k, VOLT, MUTE);
  whoLine(k, 176, MUTE, up ? VOLT : GREY);

  const ink = up ? VOLT : GREY;
  const border = 12;
  const text = k.stencil(k.main(wk.r, wk.usd), 250, ink, X + border + 34, 204 + border + 32, "left", WIDTH - 2 * (border + 34));
  const boxH = text.cap + text.drop + 64 + border;
  ctx.lineWidth = border;
  ctx.strokeStyle = ink;
  roundRect(ctx, X + border / 2, 204 + border / 2, text.width + 2 * 34 + border, boxH, 12);
  ctx.stroke();

  // The bars: as tall as the week allows, the centre line where the week's ups and downs put it
  const colW = 150;
  const gap = (WIDTH - 5 * colW) / 4;
  const top = 204 + boxH + border + 40;
  const names = 1104;
  const values = wk.days.map((d) => (k.traded(d) ? k.value(d) : 0));
  const high = Math.max(0, ...values);
  const low = Math.max(0, ...values.map((v) => -v));
  const room = names - 50 - top - 66 - (low ? 66 : 0);
  const scale = room / (high + low || 1);
  const zero = top + 66 + high * scale;
  wk.days.forEach((d, i) => {
    const x = X + i * (colW + gap);
    const kind = k.kind(d);
    const mid = x + colW / 2;
    if (kind === "none") {
      roundRect(ctx, x, zero - 5, colW, 10, 5);
      ctx.fillStyle = LINE;
      ctx.fill();
      k.stencilOn("—", 44, DIM, mid, zero - 22, "center", colW);
    } else {
      const h = Math.max(8, Math.abs(k.value(d)) * scale);
      const label = k.main(d.r, d.usd);
      if (kind === "win") {
        roundRect(ctx, x, zero - h, colW, h, 6);
        ctx.fillStyle = VOLT;
        ctx.fill();
        k.stencilOn(label, 48, VOLT, mid, zero - h - 18, "center", colW + 40);
      } else {
        roundRect(ctx, x + 2, zero + 2, colW - 4, Math.max(2, h - 4), 6);
        ctx.lineWidth = 4;
        ctx.strokeStyle = GREY;
        ctx.stroke();
        k.stencilOn(label, 48, GREY, mid, zero + h + 54, "center", colW + 40);
      }
    }
    k.caps(DOW[dateOf(d.date).getUTCDay()], 30, kind === "none" ? GREY : BONE, mid, names, "center", 0, 0.06);
  });
  ctx.fillStyle = BONE;
  ctx.fillRect(X - 24, zero - 1.5, WIDTH + 48, 3);
  stats(k, BONE, MUTE);
}

/** Paints the card on a 1080 × 1350 canvas */
export function paintWeekCard(ctx: Ctx, input: WeekCardInput): void {
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.setLineDash([]);
  const k = kit(ctx, input);
  if (input.style === "fight") paintFight(ctx, k);
  else if (input.style === "bars") paintBars(ctx, k);
  else paintTiles(ctx, k, input.style);
  ctx.restore();
}
