import { describe, expect, it } from "vitest";
import { applyTemplate, copyIndicators, deleteTemplate, resetIndicator, saveTemplate, type TemplateBook } from "@/lib/indicators/chartIndicators";
import { styledLines, withLineStyle } from "@/lib/indicators/lineStyle";
import { createInstance, getIndicator } from "@/lib/indicators/registry";
import type { IndicatorInstance, PlotLine } from "@/lib/indicators/types";

const make = (id: string, patch: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ ...createInstance(getIndicator(id)!), ...patch });
const empty: TemplateBook = { templates: [] };

describe("indicator line styles", () => {
  const lines: PlotLine[] = [
    { id: "a", title: "A", color: "#111111", values: [1], dashed: true },
    { id: "v", title: "Volume", color: "#222222", values: [1], style: "histogram", colors: ["#00ff00"] },
    { id: "b", title: "B", color: "#333333", values: [1] },
  ];

  it("draws lines as the indicator does until the trader sets something", () => {
    expect(styledLines(lines, undefined)).toEqual(lines);
  });

  it("applies colour, thickness and dashes, leaves hidden lines out, and paints every column one colour", () => {
    const out = styledLines(lines, { a: { width: 4, dashed: false }, v: { color: "#ff0000" }, b: { hidden: true } });
    expect(out.map((l) => l.id)).toEqual(["a", "v"]);
    expect(out[0]).toMatchObject({ width: 4, dashed: false, color: "#111111" });
    expect(out[1].color).toBe("#ff0000");
    expect(out[1].colors).toBeUndefined();
  });

  it("keeps a dashed line made solid, drops a style put back, and an empty list", () => {
    expect(withLineStyle(undefined, "a", { dashed: false })).toEqual({ a: { dashed: false } });
    expect(withLineStyle({ a: { hidden: true } }, "a", { hidden: undefined })).toBeUndefined();
    expect(withLineStyle({ a: { color: "#fff", width: 3 } }, "a", { color: undefined })).toEqual({ a: { width: 3 } });
  });
});

describe("indicator templates", () => {
  it("saves a chart's indicators without their ids, replacing one of the same name", () => {
    const rsi = make("rsi", { params: { ...getIndicator("rsi")!.defaults, length: 9 }, lines: { rsi: { color: "#ff0000" } } });
    const book = saveTemplate(empty, "  Momentum ", [rsi, make("volume")]);
    expect(book.templates).toHaveLength(1);
    expect(book.templates[0].name).toBe("Momentum");
    expect(book.templates[0].indicators[0]).not.toHaveProperty("instanceId");
    expect(book.templates[0].indicators[0].params.length).toBe(9);
    const again = saveTemplate(book, "momentum", [make("macd")]);
    expect(again.templates).toHaveLength(1);
    expect(again.templates[0].id).toBe(book.templates[0].id);
    expect(again.templates[0].indicators.map((i) => i.definitionId)).toEqual(["macd"]);
    expect(saveTemplate(empty, "   ", [rsi])).toBe(empty);
    expect(deleteTemplate(again, again.templates[0].id).templates).toEqual([]);
  });

  it("puts a template on a chart in place of its own, each a fresh copy with its look", () => {
    const rsi = make("rsi", { opacity: 0.5, lines: { rsi: { width: 3 } } });
    const book = saveTemplate(empty, "Mine", [rsi]);
    const charts = applyTemplate([[make("ema")], [make("sma")]], 1, book.templates[0]);
    expect(charts[0].map((i) => i.definitionId)).toEqual(["ema"]);
    expect(charts[1].map((i) => i.definitionId)).toEqual(["rsi"]);
    expect(charts[1][0].instanceId).not.toBe(rsi.instanceId);
    expect(charts[1][0]).toMatchObject({ opacity: 0.5, lines: { rsi: { width: 3 } } });
  });

  it("leaves out indicators this version no longer has, and fills in settings added since", () => {
    const tpl = {
      id: "t",
      name: "Old",
      indicators: [
        { definitionId: "gone", params: {}, visible: true },
        { definitionId: "rsi", params: {}, visible: true },
      ],
    };
    const [list] = applyTemplate([], 0, tpl);
    expect(list.map((i) => i.definitionId)).toEqual(["rsi"]);
    expect(list[0].params).toEqual(getIndicator("rsi")!.defaults);
  });

  it("copies and resets line styles with the rest of the settings", () => {
    const rsi = make("rsi", { lines: { rsi: { color: "#ff0000" } } });
    expect(copyIndicators([[rsi]], 0, [1])[1][0].lines).toEqual({ rsi: { color: "#ff0000" } });
    expect(resetIndicator([[rsi]], 0, rsi.instanceId)[0][0].lines).toBeUndefined();
  });
});

describe("colour settings moved to the Style section", () => {
  it("name only lines their indicator plots, every switch on", async () => {
    const { INDICATORS } = await import("@/lib/indicators/registry");
    const { context, flatBars } = await import("./helpers");
    const bars = flatBars([1, 2], 100, {});
    for (const def of INDICATORS) {
      const named = def.inputs.flatMap((i) => (i.type === "color" ? (i.lines ?? []) : []));
      if (!named.length) continue;
      const allOn = Object.fromEntries(Object.entries(def.defaults).map(([k, v]) => [k, typeof v === "boolean" ? true : v]));
      const plotted = new Set((def.compute(context(bars, "MNQ", "5m"), allOn).lines ?? []).map((l) => l.id));
      for (const id of named) expect(plotted, `${def.id} plots ${id}`).toContain(id);
    }
  });
});
