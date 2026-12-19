import { describe, expect, it } from "vitest";
import {
  candleBodyWidth,
  candleColorsOf,
  candleInk,
  candleRadius,
  CLASSIC_COLORS,
  DEFAULT_STYLE,
  inkOn,
  PRESETS,
  sameStyle,
  styleOf,
  withAlpha,
  type ThemeColors,
} from "@/lib/chartStyle";

const DARK: ThemeColors = {
  background: "#131315",
  grid: "#1c1c1f",
  text: "#f4f4f5",
  muted: "#a1a1aa",
  upBody: "#f4f4f5",
  upBorder: "#f4f4f5",
  downBody: "#131315",
  downBorder: "#a1a1aa",
  slideUpBody: "#ececee",
  slideUpBorder: "#ececee",
  slideDownBody: "#1c1d21",
  slideDownBorder: "#9d9da6",
  arenaUpBody: "#c8ff00",
  arenaUpBorder: "#c8ff00",
  arenaDownBody: "#11130f",
  arenaDownBorder: "#a3a796",
};
const LIGHT: ThemeColors = { ...DARK, background: "#ffffff", upBody: "#ffffff", upBorder: "#000000", downBody: "#000000", downBorder: "#000000" };
/** The theme's black and white candles */
const PLAIN = { ...DEFAULT_STYLE, scheme: "theme" as const };

describe("chart style", () => {
  it("reads a missing or broken save as the default", () => {
    expect(styleOf(undefined)).toEqual(DEFAULT_STYLE);
    expect(styleOf({ roundness: 400, textSize: 3, priceLine: { width: 9, dash: "wavy" }, scheme: "nope", background: "  " })).toEqual({
      ...DEFAULT_STYLE,
      roundness: 100,
      textSize: 10,
      priceLine: { ...DEFAULT_STYLE.priceLine, width: 4 },
    });
  });

  it("keeps what was set, an explicit candle colour for the price line included", () => {
    const s = styleOf({ scheme: "classic", roundness: 40, priceLine: { color: "#2962ff", dash: "solid" }, crosshair: { magnet: true } });
    expect(s.scheme).toBe("classic");
    expect(s.roundness).toBe(40);
    expect(s.priceLine).toMatchObject({ color: "#2962ff", dash: "solid", show: true });
    expect(s.crosshair.magnet).toBe(true);
    expect(styleOf({ priceLine: { color: null } }).priceLine.color).toBeNull();
  });

  it("gives each scheme its candle colours", () => {
    expect(candleColorsOf(DEFAULT_STYLE, DARK)).toMatchObject({ upBody: "#c8ff00", downBody: "#11130f" });
    expect(candleColorsOf(PLAIN, DARK)).toMatchObject({ upBody: "#f4f4f5", downBody: "#131315", downWick: "#a1a1aa" });
    expect(candleColorsOf({ ...DEFAULT_STYLE, scheme: "classic" }, DARK)).toEqual(CLASSIC_COLORS);
    expect(candleColorsOf({ ...DEFAULT_STYLE, scheme: "hollow" }, DARK).upBody).toBe("rgba(0, 0, 0, 0)");
    expect(candleColorsOf({ ...DEFAULT_STYLE, scheme: "slide" }, DARK).downBorder).toBe("#9d9da6");
    expect(candleColorsOf({ ...DEFAULT_STYLE, scheme: "arena" }, DARK)).toMatchObject({ upBody: "#c8ff00", upWick: "#c8ff00", downBody: "#11130f", downWick: "#a3a796" });
    const custom = { ...CLASSIC_COLORS, upBody: "#123456" };
    expect(candleColorsOf({ ...DEFAULT_STYLE, scheme: "custom", custom }, DARK).upBody).toBe("#123456");
  });

  it("colours the price line with whatever of the candle shows on the background", () => {
    // A down candle's body on the dark theme is the background itself: its outline stands for it
    expect(candleInk(false, candleColorsOf(PLAIN, DARK), DARK.background)).toBe("#a1a1aa");
    // An up candle's body on the light theme is white on white: its black outline stands for it
    expect(candleInk(true, candleColorsOf(PLAIN, LIGHT), LIGHT.background)).toBe("#000000");
    // A hollow body is see-through, so its outline
    expect(candleInk(true, candleColorsOf({ ...DEFAULT_STYLE, scheme: "hollow" }, DARK), DARK.background)).toBe("#089981");
    expect(candleInk(false, CLASSIC_COLORS, DARK.background)).toBe("#f23645");
  });

  it("puts readable text on a tag", () => {
    expect(inkOn("#ffffff")).toBe("#18181b");
    expect(inkOn("#131315")).toBe("#ffffff");
    expect(inkOn("#a1a1aa")).toBe("#18181b");
  });

  it("fades a colour", () => {
    expect(withAlpha("#1c1c1f", 0.5)).toBe("rgba(28, 28, 31, 0.5)");
    expect(withAlpha("rgba(10, 20, 30, 0.8)", 0.5)).toBe("rgba(10, 20, 30, 0.4)");
    expect(withAlpha("var(--x)", 0.5)).toBe("var(--x)");
  });

  it("rounds a body's corners by the roundness, never past half the body", () => {
    expect(candleRadius(20, 40, 0)).toBe(0);
    expect(candleRadius(20, 40, 100)).toBe(10);
    expect(candleRadius(20, 40, 50)).toBe(5);
    // A flat candle takes half its height at most
    expect(candleRadius(20, 4, 100)).toBe(2);
    // Too narrow to show a corner
    expect(candleRadius(2, 40, 100)).toBe(0);
  });

  it("makes bodies as wide as the chart library's", () => {
    expect(candleBodyWidth(3, 1)).toBe(3);
    expect(candleBodyWidth(6, 2)).toBe(Math.floor(6 * (1 - (0.2 * Math.atan(2)) / (Math.PI / 2)) * 2));
    expect(candleBodyWidth(1, 2)).toBe(2);
  });

  it("knows which look is on", () => {
    expect(sameStyle(DEFAULT_STYLE, PRESETS[0].style)).toBe(true);
    expect(sameStyle({ ...DEFAULT_STYLE, roundness: 5 }, DEFAULT_STYLE)).toBe(false);
    // Every preset reads back as itself
    for (const p of PRESETS) expect(styleOf(p.style)).toEqual(p.style);
  });
});
