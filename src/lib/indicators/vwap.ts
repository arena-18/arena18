import { tradeDay } from "../market/time";
import { isDateBar, timeframeSeconds, type Timeframe } from "../market/types";
import type { IndicatorDefinition, PlotLine } from "./types";

// TradingView's VWAP bands (24 Oct 2026, asked for after Cammy Capital's chart showed three lines, "VWAP Session" with
// its first band): its "Standard Deviation" calculation mode, the volume-weighted standard deviation of hlc3 since the
// session's start, each band that many deviations either side, #1 at 1 on by default and #2 at 2 and #3 at 3 off, in
// TradingView's colours. TradingView's faint fill between each pair of bands is not drawn: plotted lines here take no fill.

const BANDS = [
  { n: 1, mult: 1, on: true, color: "#4caf50" },
  { n: 2, mult: 2, on: false, color: "#808000" },
  { n: 3, mult: 3, on: false, color: "#00897b" },
] as const;

// Shown only up to a timeframe (27 Oct 2026: VWAP on the 1, 3 and 5 minute charts only); "all" every intraday one
const SHOW_UP_TO: { value: string; label: string }[] = [
  { value: "all", label: "Every timeframe" },
  { value: "1m", label: "1m only" },
  { value: "3m", label: "Up to 3m" },
  { value: "5m", label: "Up to 5m" },
  { value: "15m", label: "Up to 15m" },
  { value: "1h", label: "Up to 1h" },
];

/** Whether VWAP draws on this chart's timeframe */
export const vwapShownOn = (timeframe: Timeframe, upTo: string) =>
  !isDateBar(timeframe) && (upTo === "all" || timeframeSeconds(timeframe) <= timeframeSeconds(upTo as Timeframe));

export const vwapIndicator: IndicatorDefinition = {
  id: "vwap",
  kind: "standard",
  name: "VWAP",
  description: "Volume-weighted average price, reset at the 18:00 ET session open, with TradingView's standard deviation bands.",
  inputs: [
    { key: "color", label: "Color", type: "color", lines: ["vwap"] },
    { key: "showUpTo", label: "Show on", type: "select", options: SHOW_UP_TO, hint: "Hidden on longer timeframes" },
    ...BANDS.flatMap(({ n }) => [
      { key: `band${n}`, label: `Band #${n}`, type: "boolean" as const, group: "Bands", ...(n === 1 ? { hint: "Standard deviations of price from the VWAP, weighted by volume, as TradingView's" } : {}) },
      { key: `mult${n}`, label: `Multiplier #${n}`, type: "number" as const, min: 0.1, max: 10, step: 0.1, group: "Bands" },
      { key: `bandColor${n}`, label: `Colour #${n}`, type: "color" as const, group: "Bands", lines: [`upper${n}`, `lower${n}`] },
    ]),
  ],
  defaults: {
    color: "#d97706",
    showUpTo: "5m",
    ...Object.fromEntries(BANDS.flatMap(({ n, mult, on, color }) => [[`band${n}`, on], [`mult${n}`, mult], [`bandColor${n}`, color]])),
  },
  compute(ctx, params) {
    if (!vwapShownOn(ctx.timeframe, String(params.showUpTo ?? "5m"))) return {};
    const values: (number | null)[] = [];
    const deviations: (number | null)[] = [];
    const breaks: number[] = [];
    let day = Number.NaN;
    let priceVolume = 0;
    let squareVolume = 0;
    let volume = 0;
    ctx.bars.forEach((bar, i) => {
      if (tradeDay(bar.time) !== day) {
        day = tradeDay(bar.time);
        priceVolume = 0;
        squareVolume = 0;
        volume = 0;
        breaks.push(i);
      }
      const price = (bar.high + bar.low + bar.close) / 3;
      priceVolume += price * bar.volume;
      squareVolume += price * price * bar.volume;
      volume += bar.volume;
      if (volume === 0) {
        values.push(null);
        deviations.push(null);
        return;
      }
      const vwap = priceVolume / volume;
      values.push(vwap);
      deviations.push(Math.sqrt(Math.max(0, squareVolume / volume - vwap * vwap)));
    });
    const lines: PlotLine[] = [{ id: "vwap", title: "VWAP", color: String(params.color), width: 2, values, breaks }];
    for (const { n } of BANDS) {
      if (!params[`band${n}`]) continue;
      const mult = Number(params[`mult${n}`]);
      const color = String(params[`bandColor${n}`]);
      const band = (sign: 1 | -1) => values.map((v, i) => (v === null || deviations[i] === null ? null : v + sign * mult * deviations[i]!));
      lines.push(
        { id: `upper${n}`, title: `Upper band #${n}`, color, width: 1, values: band(1), breaks },
        { id: `lower${n}`, title: `Lower band #${n}`, color, width: 1, values: band(-1), breaks },
      );
    }
    return { lines };
  },
};
