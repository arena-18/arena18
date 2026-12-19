// The chart's style (4 Dec 2026, asked for as an s-tier chart customizer, with the candles' roundness): candles, the
// price line, background, grid, crosshair and the scale's text, shared by every chart of the Trade and Backtest pages.
// Colours left unset follow the light or dark theme, so a style made in one still reads in the other.

export type LineDash = "solid" | "dashed" | "dotted";

export interface CandleColors {
  upBody: string;
  upBorder: string;
  upWick: string;
  downBody: string;
  downBorder: string;
  downWick: string;
}

/** The theme's black and white, Arena 18's volt, the slide's soft ink, green and red, hollow up candles, or the trader's own */
export type CandleScheme = "theme" | "arena" | "slide" | "classic" | "hollow" | "custom";

export interface PriceLineStyle {
  show: boolean;
  /** Null: the last candle's colour, whichever of its body and outline shows on the background */
  color: string | null;
  dash: LineDash;
  /** 1-4px */
  width: number;
  /** The price's tag on the scale */
  label: boolean;
}

export interface ChartStyle {
  scheme: CandleScheme;
  /** The colours "custom" uses, kept while another scheme is picked */
  custom: CandleColors;
  /** Each body outlined in its border colour */
  borders: boolean;
  /** 0 square, 100 as round as the body allows (a pill) */
  roundness: number;
  priceLine: PriceLineStyle;
  /** The time left in the forming candle, under the price's tag */
  countdown: boolean;
  /** Null: the theme's */
  background: string | null;
  gridColor: string | null;
  /** 0-100, how strongly the grid shows */
  gridStrength: number;
  crosshair: { color: string | null; dash: LineDash; /** Snaps to the candle's open, high, low or close */ magnet: boolean };
  /** The scales' text, 10-14px */
  textSize: number;
}

/** What the theme gives (from the page's CSS) */
export interface ThemeColors {
  background: string;
  grid: string;
  text: string;
  muted: string;
  upBody: string;
  upBorder: string;
  downBody: string;
  downBorder: string;
  slideUpBody: string;
  slideUpBorder: string;
  slideDownBody: string;
  slideDownBorder: string;
  /** The brand's candles: volt up, the theme's ink down */
  arenaUpBody: string;
  arenaUpBorder: string;
  arenaDownBody: string;
  arenaDownBorder: string;
}

/** TradingView's green and red */
export const GREEN = "#089981";
export const RED = "#f23645";
const CLEAR = "rgba(0, 0, 0, 0)";

export const CLASSIC_COLORS: CandleColors = { upBody: GREEN, upBorder: GREEN, upWick: GREEN, downBody: RED, downBorder: RED, downWick: RED };

/** What a chart starts with: Arena 18's candles (18 Dec 2026; black and white before). A style already saved keeps its own. */
export const DEFAULT_STYLE: ChartStyle = {
  scheme: "arena",
  custom: CLASSIC_COLORS,
  borders: true,
  roundness: 0,
  priceLine: { show: true, color: null, dash: "dotted", width: 1, label: true },
  countdown: true,
  background: null,
  gridColor: null,
  gridStrength: 100,
  crosshair: { color: null, dash: "dashed", magnet: false },
  textSize: 11,
};

export const SCHEMES: { key: CandleScheme; name: string }[] = [
  { key: "arena", name: "Arena 18" },
  { key: "theme", name: "Black & white" },
  { key: "slide", name: "Slide" },
  { key: "classic", name: "Green & red" },
  { key: "hollow", name: "Hollow" },
  { key: "custom", name: "Your own" },
];

/** Ready-made styles: a click puts the whole look on, everything not named staying as the default */
export const PRESETS: { name: string; style: ChartStyle }[] = [
  { name: "Arena 18", style: DEFAULT_STYLE },
  { name: "Clean", style: { ...DEFAULT_STYLE, scheme: "theme" } },
  { name: "Slide", style: { ...DEFAULT_STYLE, scheme: "slide", roundness: 45, priceLine: { ...DEFAULT_STYLE.priceLine, dash: "dashed" } } },
  { name: "TradingView", style: { ...DEFAULT_STYLE, scheme: "classic", borders: false } },
  { name: "Hollow", style: { ...DEFAULT_STYLE, scheme: "hollow" } },
  { name: "Soft pills", style: { ...DEFAULT_STYLE, scheme: "classic", borders: false, roundness: 100, gridStrength: 0 } },
];

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const color = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const DASHES: LineDash[] = ["solid", "dashed", "dotted"];
const dashOf = (value: unknown, fallback: LineDash): LineDash => (DASHES.includes(value as LineDash) ? (value as LineDash) : fallback);

/** A saved style read whole: anything missing or out of range takes the default, so older or hand-edited saves still work */
export function styleOf(saved: unknown): ChartStyle {
  const s = (saved && typeof saved === "object" ? saved : {}) as Partial<Record<keyof ChartStyle, unknown>>;
  const d = DEFAULT_STYLE;
  const line = (s.priceLine && typeof s.priceLine === "object" ? s.priceLine : {}) as Partial<Record<keyof PriceLineStyle, unknown>>;
  const cross = (s.crosshair && typeof s.crosshair === "object" ? s.crosshair : {}) as Record<string, unknown>;
  const custom = (s.custom && typeof s.custom === "object" ? s.custom : {}) as Partial<Record<keyof CandleColors, unknown>>;
  return {
    scheme: SCHEMES.some((x) => x.key === s.scheme) ? (s.scheme as CandleScheme) : d.scheme,
    custom: Object.fromEntries(Object.entries(d.custom).map(([k, v]) => [k, color(custom[k as keyof CandleColors]) ?? v])) as unknown as CandleColors,
    borders: typeof s.borders === "boolean" ? s.borders : d.borders,
    roundness: clamp(num(s.roundness, d.roundness), 0, 100),
    priceLine: {
      show: typeof line.show === "boolean" ? line.show : d.priceLine.show,
      color: line.color === null ? null : (color(line.color) ?? d.priceLine.color),
      dash: dashOf(line.dash, d.priceLine.dash),
      width: Math.round(clamp(num(line.width, d.priceLine.width), 1, 4)),
      label: typeof line.label === "boolean" ? line.label : d.priceLine.label,
    },
    countdown: typeof s.countdown === "boolean" ? s.countdown : d.countdown,
    background: color(s.background),
    gridColor: color(s.gridColor),
    gridStrength: clamp(num(s.gridStrength, d.gridStrength), 0, 100),
    crosshair: { color: color(cross.color), dash: dashOf(cross.dash, d.crosshair.dash), magnet: cross.magnet === true },
    textSize: Math.round(clamp(num(s.textSize, d.textSize), 10, 14)),
  };
}

/** The candles' colours for a style on this theme */
export function candleColorsOf(style: ChartStyle, theme: ThemeColors): CandleColors {
  switch (style.scheme) {
    case "slide":
      return {
        upBody: theme.slideUpBody,
        upBorder: theme.slideUpBorder,
        upWick: theme.slideUpBorder,
        downBody: theme.slideDownBody,
        downBorder: theme.slideDownBorder,
        downWick: theme.slideDownBorder,
      };
    case "arena":
      return {
        upBody: theme.arenaUpBody,
        upBorder: theme.arenaUpBorder,
        upWick: theme.arenaUpBorder,
        downBody: theme.arenaDownBody,
        downBorder: theme.arenaDownBorder,
        downWick: theme.arenaDownBorder,
      };
    case "classic":
      return CLASSIC_COLORS;
    case "hollow":
      return { ...CLASSIC_COLORS, upBody: CLEAR };
    case "custom":
      return style.custom;
    default:
      return {
        upBody: theme.upBody,
        upBorder: theme.upBorder,
        upWick: theme.upBorder,
        downBody: theme.downBody,
        downBorder: theme.downBorder,
        downWick: theme.downBorder,
      };
  }
}

/** Red, green, blue and alpha of a colour written as hex or rgb(a); null for anything else */
export function rgbaOf(value: string): [number, number, number, number] | null {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const parts = h.match(/../g)!.map((p) => parseInt(p, 16));
    return [parts[0], parts[1], parts[2], parts.length === 4 ? parts[3] / 255 : 1];
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(v);
  if (!fn) return null;
  const a = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? Number(fn[4].slice(0, -1)) / 100 : Number(fn[4]);
  return [Number(fn[1]), Number(fn[2]), Number(fn[3]), a];
}

/** Luminances worked out, by colour: the price tag asks for its colours every frame (10 Dec 2026) */
const luminances = new Map<string, number>();

/** Relative luminance, 0 black to 1 white */
export function luminance(value: string): number {
  let known = luminances.get(value);
  if (known === undefined) {
    if (luminances.size > 500) luminances.clear();
    luminances.set(value, (known = luminanceOf(value)));
  }
  return known;
}

function luminanceOf(value: string): number {
  const rgb = rgbaOf(value);
  if (!rgb) return 0.5;
  const [r, g, b] = rgb.slice(0, 3).map((c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const seen = (value: string) => (rgbaOf(value)?.[3] ?? 1) > 0.2;

/**
 * The colour that stands for a candle against the background: of its body, outline and wick, the one that shows
 * most. A down candle's body on a dark theme is the background's own colour, so the price line and its tag took it
 * and all but vanished.
 */
export function candleInk(up: boolean, colors: CandleColors, background: string): string {
  const options = up ? [colors.upBody, colors.upBorder, colors.upWick] : [colors.downBody, colors.downBorder, colors.downWick];
  const shown = options.filter(seen);
  if (!shown.length) return options[1];
  return shown.reduce((best, c) => (contrast(c, background) > contrast(best, background) + 0.01 ? c : best));
}

/** Dark or white text on a tag of this colour, whichever reads better (by contrast, so a mid grey takes dark text) */
export function inkOn(background: string): string {
  return contrast(background, "#18181b") >= contrast(background, "#ffffff") ? "#18181b" : "#ffffff";
}

/** A colour at this share of its own alpha, as rgba(); left as it is when it cannot be read */
export function withAlpha(value: string, share: number): string {
  const rgb = rgbaOf(value);
  if (!rgb) return value;
  const a = Math.round(rgb[3] * clamp(share, 0, 1) * 1000) / 1000;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/** Canvas dash pattern for a line style, scaled by its width */
export function dashPattern(dash: LineDash, width: number): number[] {
  if (dash === "dashed") return [4 * width + 2, 3 * width + 1];
  if (dash === "dotted") return [width, 2 * width + 1];
  return [];
}

/**
 * A candle body's corner radius in device pixels: none while the body is too narrow to show it, else a share of the
 * most it can take (half its width, or half its height for a flat candle).
 */
export function candleRadius(width: number, height: number, roundness: number): number {
  if (roundness <= 0 || width < 3) return 0;
  return (Math.min(width, Math.max(height, 0)) / 2) * (clamp(roundness, 0, 100) / 100);
}

/**
 * The body's width in device pixels for a bar spacing, as the chart library works out its own candles (so turning
 * roundness on does not make the candles jump): about four fifths of the slot, narrowing a little as they grow.
 */
export function candleBodyWidth(barSpacing: number, pixelRatio: number): number {
  if (barSpacing >= 2.5 && barSpacing <= 4) return Math.floor(3 * pixelRatio);
  const coeff = 1 - (0.2 * Math.atan(Math.max(4, barSpacing) - 4)) / (Math.PI * 0.5);
  const width = Math.min(Math.floor(barSpacing * coeff * pixelRatio), Math.floor(barSpacing * pixelRatio));
  return Math.max(Math.floor(pixelRatio), width);
}

/** Two styles the same (the open one is ticked in the saved list) */
export const sameStyle = (a: ChartStyle, b: ChartStyle) => JSON.stringify(styleOf(a)) === JSON.stringify(styleOf(b));
