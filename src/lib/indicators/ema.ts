import { ema } from "./ta";
import type { IndicatorDefinition } from "./types";

export const emaIndicator: IndicatorDefinition = {
  id: "ema",
  name: "EMA",
  kind: "standard",
  description: "Exponential moving average of the close.",
  inputs: [
    { key: "length", label: "Length", type: "number", min: 1, max: 500, step: 1 },
    { key: "color", label: "Color", type: "color", lines: ["ema"] },
  ],
  defaults: { length: 21, color: "#4f46e5" },
  summary: (params) => String(params.length),
  compute(ctx, params) {
    const length = Math.max(1, Math.round(Number(params.length)));
    return {
      lines: [
        {
          id: "ema",
          title: `EMA ${length}`,
          color: String(params.color),
          width: 2,
          values: ema(
            ctx.bars.map((bar) => bar.close),
            length,
          ),
        },
      ],
    };
  },
};
