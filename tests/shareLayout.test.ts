import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE, PRESETS } from "@/lib/chartStyle";
import type { ChartLook } from "@/lib/chartLook";
import { createInstance, getIndicator, INDICATORS } from "@/lib/indicators/registry";
import { addLayout, type LayoutSnapshot } from "@/lib/market/layouts";
import { foldedWith, freeName, lookToShare, readLayoutCode, sameLook, takeLook, writeLayoutCode, type SharedLayout, type SharedLook } from "@/lib/market/shareLayout";

const look: SharedLook = { grid: "none", style: { ...PRESETS[1].style, roundness: 15 } };
const boom = { ...createInstance(getIndicator("boom")!), opacity: 0.6 };
const ema = { ...createInstance(getIndicator("ema")!), visible: false, lines: { ema: { color: "#ff0000", width: 3 as const, dashed: false } } };
const snap: LayoutSnapshot = {
  panes: [
    { symbol: "MNQ", timeframe: "5m" },
    { symbol: "MES", timeframe: "90m" },
    { symbol: "MYM", timeframe: "1D" },
  ],
  layout: "1+2",
  active: 1,
  link: "none",
  sync: false,
  htf: { on: true, tfs: ["15m", "4h"], candles: 8 } as LayoutSnapshot["htf"],
  indicators: [[boom], [ema], []],
};

/** Any object packed as a code, as someone's hand-made one would be */
async function pack(value: unknown): Promise<string> {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return `[sinktrades-layout:${Buffer.from(await new Response(stream).arrayBuffer()).toString("base64")}]`;
}
const opened = async (text: string): Promise<SharedLayout> => {
  const r = await readLayoutCode(text);
  if (!r.ok) throw new Error(r.why);
  return r.shared;
};
const bare = (i: { instanceId: string }) => ({ ...i, instanceId: "" });

describe("a layout shared as a code", () => {
  it("is written under the app's name, and one from before the rename still opens", async () => {
    const code = await writeLayoutCode("Triad", snap, look);
    expect(code.startsWith("[arena18-layout:")).toBe(true);
    expect((await opened(code.replace("[arena18-layout:", "[sinktrades-layout:"))).name).toBe("Triad");
  });

  it("comes back exactly, each indicator under an id of its own", async () => {
    const back = await opened(await writeLayoutCode("Triad", snap, look));
    expect(back.name).toBe("Triad");
    expect(back.missing).toBe(0);
    expect({ ...back.snap, indicators: back.snap.indicators.map((l) => l.map(bare)) }).toEqual({ ...snap, indicators: snap.indicators.map((l) => l.map(bare)) });
    expect(back.snap.indicators[0][0].instanceId).not.toBe(boom.instanceId);
    expect(sameLook(back.look!, look)).toBe(true);
  });

  it("keeps every indicator's settings, changed ones too", async () => {
    for (const def of INDICATORS) {
      const params = { ...def.defaults };
      for (const input of def.inputs) {
        if (input.type === "boolean") params[input.key] = !params[input.key];
        if (input.type === "select") params[input.key] = input.options[input.options.length - 1].value;
      }
      const one: LayoutSnapshot = { ...snap, panes: [snap.panes[0]], layout: "1", active: 0, indicators: [[{ ...createInstance(def), params }]] };
      const back = await opened(await writeLayoutCode("x", one, null));
      expect(back.snap.indicators[0][0].params, def.id).toEqual(params);
      expect(back.look).toBeNull();
    }
  });

  it("carries which of its indicators' tables are folded, leaving the others' alone", async () => {
    const back = await opened(await writeLayoutCode("Triad", snap, look, ["boom", "patty-swing"]));
    expect(back.folded).toEqual(["boom"]);
    expect(foldedWith(["boom-dash", "ict-setup-builder"], back)).toEqual(["ict-setup-builder", "boom"]);
  });

  it("is found in a message, broken over lines, and says when part of it is missing", async () => {
    const code = await writeLayoutCode("Triad", snap, look);
    const wrapped = code.replace(/(.{60})/g, "$1\n");
    expect((await opened(`here you go:\n${wrapped}\nlmk`)).name).toBe("Triad");
    for (const cut of [code.slice(0, -40), `${code.slice(0, code.length / 2)}]`]) {
      expect(await readLayoutCode(cut)).toMatchObject({ ok: false, why: expect.stringContaining("missing") });
    }
    expect(await readLayoutCode("hello")).toMatchObject({ ok: false, why: "That isn't an Arena 18 layout code." });
  });

  it("holds no accounts, risk or ids, only what the layout shows", async () => {
    const code = await writeLayoutCode("Triad", { ...snap, risk: 200, accounts: ["1"], indicators: [...snap.indicators, [boom]] } as LayoutSnapshot, look);
    const text = await new Response(new Blob([Buffer.from(code.slice("[arena18-layout:".length, -1), "base64")]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    const sent = JSON.parse(text);
    expect(Object.keys(sent).sort()).toEqual(["active", "folded", "htf", "indicators", "layout", "link", "look", "name", "panes", "sync", "v"]);
    expect(text).not.toContain(boom.instanceId);
    expect(sent.indicators).toHaveLength(3);
  });

  it("leaves out indicators this version does not have and puts settings it cannot hold back to their defaults", async () => {
    const def = getIndicator("ema")!;
    const back = await opened(
      await pack({
        v: 1,
        name: "  ",
        panes: [{ symbol: "MNQ", timeframe: "5m" }],
        layout: "1",
        active: 9,
        indicators: [[{ definitionId: "from-the-future" }, { definitionId: "ema", params: Object.fromEntries(Object.keys(def.defaults).map((k) => [k, { bad: 1 }])), opacity: 40, lines: { a: { color: 5, width: 99 } } }]],
      }),
    );
    expect(back).toMatchObject({ name: "Shared layout", missing: 1, look: null });
    expect(back.snap.active).toBe(0);
    expect(back.snap.indicators[0]).toHaveLength(1);
    expect(back.snap.indicators[0][0]).toMatchObject({ params: def.defaults, opacity: 1, visible: true });
    expect(back.snap.indicators[0][0].lines).toBeUndefined();
  });

  it("refuses a newer code, a market it does not have and one too large", async () => {
    expect(await readLayoutCode(await pack({ v: 2 }))).toMatchObject({ ok: false, why: expect.stringContaining("newer") });
    expect(await readLayoutCode(await pack({ v: 1, layout: "1", panes: [{ symbol: "NOPE", timeframe: "5m" }] }))).toMatchObject({ ok: false });
    expect((await readLayoutCode(await pack({ v: 1, name: "a".repeat(3_000_000) }))).ok).toBe(false);
  });
});

describe("taking a shared layout", () => {
  it("gives it a name of its own", () => {
    const book = addLayout({ layouts: [], open: null }, snap, "Layout 1");
    expect(freeName(book, "layout 1")).toBe("layout 1 (shared)");
    const two = addLayout(book, snap, "Layout 1 (shared)");
    expect(freeName(two, "Layout 1")).toBe("Layout 1 (shared 2)");
    expect(freeName(two, "Layout 1 (shared)")).toBe("Layout 1 (shared 2)");
    expect(freeName(book, "Triad")).toBe("Triad");
  });

  it("saves the look it replaces, once, with its grid", () => {
    const mine: ChartLook = { grid: "both", style: { ...DEFAULT_STYLE, roundness: 70 }, news: { sound: false } };
    const next = takeLook(mine, look, "Triad");
    expect(sameLook(lookToShare(next), look)).toBe(true);
    expect(next.news).toEqual({ sound: false });
    expect(next.saved).toMatchObject([{ name: "Before Triad", grid: "both", style: { roundness: 70 } }]);
    expect(takeLook({ grid: "both" }, look, "Triad").saved).toBeUndefined();
    expect(takeLook(next, look, "Again")).toBe(next);
    expect(takeLook({ ...next, style: mine.style, grid: "both" }, look, "Again").saved).toHaveLength(1);
  });
});
