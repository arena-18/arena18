import { describe, expect, it } from "vitest";
import { boomIndicator, boomPairs, boomTimeframes } from "@/lib/indicators/boom";
import { modelMarks, modelTimeframe } from "@/lib/indicators/boom/chartModel";
import { dayMapIndicator } from "@/lib/indicators/dayMap";
import { getSymbol } from "@/lib/market/symbols";
import { liquidityDrawings } from "@/lib/indicators/boom/liquidity";
import { autoLadder, collectCandles, drawPanelCandles, drawPanelCLabels, panelFeatures, placeCandles } from "@/lib/indicators/boom/panels";
import { findCisdLevel, runModel, type ModelOptions } from "@/lib/indicators/boom/model";
import { runSequence, scoreGrade, scorePoints, type SequenceOptions } from "@/lib/indicators/boom/sequence";
import type { LabelDrawing } from "@/lib/indicators/types";
import type { Bar } from "@/lib/market/types";
import { context, et, flatBars } from "./helpers";

// Boom° (No SMT) on 1-minute bars from 08:00 ET, so its model is 1H:
//   08:00 warm-up, flat at 105;
//   09:00 C1: 100-110;
//   10:00 C2: five bearish minutes from 104 sweep C1's low to 98 (10:30-10:34), then a close back above 104 at 10:36,
//         its CISD (the open of that bearish run), and it closes at 104.5, back inside;
//   11:00 C3: opens 105, dips to 104.0 at 11:16 (sweeping the 15m candle before) and closes back up at 11:20;
//   12:00 C4: at 106.
type Row = [number, number, number, number];
const flat = (p: number, w = 0.3): Row => [p, p + w, p - w, p];
const hour = (fill: (m: number) => Row): Row[] => Array.from({ length: 60 }, (_, m) => fill(m));

const WARM = hour(() => flat(105, 0.5));
const C1 = hour((m) => (m === 10 ? [105, 105.5, 100, 105] : m === 20 ? [105, 110, 104.5, 105] : flat(105, 0.5)));
const C2 = hour((m) => {
  if (m < 30) return flat(104, 0.5);
  const run: Row[] = [
    [104, 104.1, 102.9, 103],
    [103, 103.1, 101.9, 102],
    [102, 102.1, 100.9, 101],
    [101, 101.1, 99.9, 100],
    [100, 100.1, 98, 98.5],
    [98.5, 101.2, 98.4, 101],
    [101, 104.6, 100.9, 104.5],
  ];
  return run[m - 30] ?? flat(104.5);
});
const C3 = hour((m) => {
  if (m < 16) return flat(105);
  if (m === 16) return [105, 105, 104, 104.2];
  if (m < 20) return [104.2, 104.3, 104.1, 104.2];
  if (m === 20) return [104.2, 105.6, 104.1, 105.5];
  return flat(105.5, 0.1);
});
const C4 = hour(() => flat(106, 0.2)).slice(0, 10);

function barsOf(rows: Row[]): Bar[] {
  const start = et(29, 8, 0);
  return rows.map(([open, high, low, close], k) => ({ time: start + k * 60, open, high, low, close, volume: 100 }));
}
const ALL = barsOf([...WARM, ...C1, ...C2, ...C3, ...C4]);
const upTo = (h: number, m: number) => ALL.filter((b) => b.time <= et(29, h, m));
/** 5-minute bars built from the minutes */
function fiveOf(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = b.time - (b.time % 300);
    const last = out[out.length - 1];
    if (!last || last.time !== t) out.push({ ...b, time: t });
    else {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    }
  }
  return out;
}
const OPTS: ModelOptions = { htf: "1h", maxDisplay: 6, history: 4, projWick: true, maxCandle: 6, tspotHistory: 1 };

describe("Boom° model", () => {
  it("finds the CISD level: the open of the opposite run into the extreme, dojis skipped", () => {
    // The bearish run 10:30-10:34 into the low; the flat candles before it are dojis
    expect(findCisdLevel(ALL, 120 + 34, -1)).toEqual({ price: 104, idx: 150 });
  });

  it("takes C1's low in C2, confirms back inside, and triggers the CISD on a close through it", () => {
    const r = runModel(upTo(10, 59), "1m", OPTS);
    const s = r.liveBull!;
    expect(s).toMatchObject({ sweepPrice: 100, sweepFromIdx: 70, trackedExtreme: 98, extremeIdx: 154, cisdLevel: 104, cisdStartIdx: 150, cisdEndIdx: 156, cisdTriggered: true, confirmed: true, postC2: false });
    expect(r.liveBear).toBeNull();
  });

  it("drops a setup whose C2 closes outside", () => {
    const rows = [...WARM, ...C1, ...C2.slice(0, 35), ...hour(() => flat(97.5)).slice(0, 25), ...C3.slice(0, 5)];
    expect(runModel(barsOf(rows), "1m", OPTS).liveBull).toBeNull();
  });

  it("draws the C3 zone from C2's middle, to the CISD bodies' middle when C2's middle sits inside them", () => {
    const s = runModel(upTo(11, 5), "1m", OPTS).liveBull!;
    expect(s.postC2).toBe(true);
    expect(s.c2Extreme).toBe(98);
    expect(s.c2Mid).toBeCloseTo((104.8 + 98) / 2);
    // C2's middle, 101.4, is inside the run's bodies (98.5 to 104): the zone ends at their middle, 101.25
    expect(s.ez3).toEqual({ top: expect.closeTo(101.4), bot: 101.25 });
    expect(s.ez3Left).toBe(180);
  });

  it("keeps the setup at C4 with its C4 zone (C3's middle to C4's open)", () => {
    const r = runModel(ALL, "1m", OPTS);
    expect(r.liveBull).toBeNull();
    const [s] = r.setups;
    expect(s.ez3Right).toBe(240);
    expect(s.c3Mid).toBeCloseTo((105.6 + 104) / 2);
    expect(s.c3Extreme).toBe(104);
    expect(s.ez4).toEqual({ top: 106, bot: expect.closeTo(104.8) });
    expect(s.ez4Invalid).toBe(false);
  });

  it("marks C4 invalid when it trades past C3's extreme", () => {
    const rows = [...WARM, ...C1, ...C2, ...C3, ...hour((m) => (m === 3 ? [106, 106, 103.5, 104] : flat(106, 0.2))).slice(0, 10)];
    expect(runModel(barsOf(rows), "1m", OPTS).setups[0].ez4Invalid).toBe(true);
  });

  it("makes C3 a new C2 when it trades past C2's extreme, the old setup invalid", () => {
    const rows = [...WARM, ...C1, ...C2, ...C3.slice(0, 10), [105, 105, 97, 97.5] as Row, ...hour(() => flat(99)).slice(0, 5)];
    const r = runModel(barsOf(rows), "1m", OPTS);
    expect(r.setups[0]).toMatchObject({ invalid: true, bull: true });
    expect(r.liveBull).toMatchObject({ sweepPrice: 98, postC2: false });
  });

  it("marks the protected swing after the CISD (IC-CISD)", () => {
    const r = runModel(upTo(11, 30), "1m", OPTS);
    expect(r.ics).toHaveLength(1);
    expect(r.ics[0]).toMatchObject({ bull: true, level: 105, extreme: 104, extremeIdx: 196, visible: true, taken: false });
  });

  it("draws the Fractal Model's T-Spots from C2's middle to each candle's open, C3 then C4", () => {
    const [t] = runModel(ALL, "1m", OPTS).tspots;
    expect(t).toMatchObject({ bull: true, extreme: 98, dead: false, phase: 2 });
    expect(t.stages.map((s) => s.stage)).toEqual([3, 4]);
    expect(t.stages[0]).toMatchObject({ left: 180, right: 240, top: 105, bot: expect.closeTo(101.4) });
    expect(t.stages[1]).toMatchObject({ left: 240, top: 106, bot: expect.closeTo(104.8) });
  });

  it("kills a T-Spot setup past C2's extreme (XC2)", () => {
    const rows = [...WARM, ...C1, ...C2, ...C3.slice(0, 10), [105, 105, 97, 97.5] as Row];
    const [t] = runModel(barsOf(rows), "1m", OPTS).tspots;
    expect(t).toMatchObject({ dead: true, deadInPhase: 1 });
  });
});

describe("Boom° sequence", () => {
  const base: SequenceOptions = { classic: false, dirTf: "1h", c2ExecTf: "5m", graceInC3: false, c3Only: true, fine: null, smtTimes: { bull: [], bear: [] }, biasOk: () => true, ticker: "CL", alerts: { c2: true, c1: true, entry: true } };
  const seq = (bars: Bar[], o: Partial<SequenceOptions> = {}) => runSequence(bars, "1m", { ...base, ...o });

  it("takes a valid C2 (its 5m CISD inside it) as the bias, and grades it", () => {
    // At 10:59 C2's last bar is still forming, so it is graded once it closes (here on C3's first bar)
    expect(seq(upTo(10, 59)).bias).toBe(0);
    const v = seq(upTo(11, 0));
    expect(v.bias).toBe(1);
    expect(v.dNum).toBe(3);
    expect(v.qualityIsC2).toBe(true);
    expect(v.quality.flags).toEqual([true, true, false, false, false]);
    expect(scorePoints(v.quality)).toBe(80);
    expect(scoreGrade(v.quality)).toBe("LOW");
  });

  it("runs the C3 lanes: a 15m sweep, then the 3m and 1m entries", () => {
    const v = seq(upTo(11, 25));
    expect(v.dNum).toBe(3);
    expect(v.lanes.map((l) => [l.name, l.sweep, l.entry])).toEqual([
      ["A", true, true],
      ["B", true, true],
    ]);
    expect(seq(upTo(11, 10)).lanes.map((l) => l.sweep)).toEqual([false, false]);
  });

  it("reads a lane's entry candles from 1-minute bars where the chart does not divide them ('--' without them)", () => {
    const five = fiveOf(ALL);
    const without = runSequence(five, "5m", { ...base, dirTf: "4h", c2ExecTf: "15m" });
    expect(without.lanes.map((l) => [l.name, l.sweepOk, l.entryOk])).toEqual([
      ["A", true, true],
      ["B", true, false],
    ]);
    const withFine = runSequence(five, "5m", { ...base, dirTf: "4h", c2ExecTf: "15m", fine: ALL });
    expect(withFine.lanes.map((l) => [l.name, l.sweepOk, l.entryOk])).toEqual([
      ["A", true, true],
      ["B", true, true],
    ]);
  });
});

describe("Boom° indicator", () => {
  it("picks the model's timeframe as Boom° does", () => {
    expect(boomTimeframes(boomIndicator.defaults, "1m")).toMatchObject({ htf: "1h", ltf: "5m" });
    expect(boomTimeframes(boomIndicator.defaults, "5m")).toMatchObject({ htf: "4h", ltf: "15m" });
    expect(boomTimeframes(boomIndicator.defaults, "4h")).toMatchObject({ htf: "4h" });
    expect(boomTimeframes({ ...boomIndicator.defaults, sequence: "classic" }, "5m")).toMatchObject({ htf: "1h", ltf: "5m" });
  });

  it("draws C2, C3 and C4 with their zones, or the T-Spots in their place", () => {
    const run = (zones: string) => boomIndicator.compute(context(ALL, "CL", "1m"), { ...boomIndicator.defaults, zones });
    const texts = (zones: string) => (run(zones).drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label").map((l) => l.text);
    expect(texts("boom")).toEqual(expect.arrayContaining(["C2", "C3", "C4", "●"]));
    expect(texts("tspot")).toEqual(expect.arrayContaining(["C2", "C3", "C4"]));
    expect(run("boom").tables?.[1].rows[0][0].text).toBe("◆ SEQUENCE");
  });

  it("folds its table to one line: the model, its bias and where execution stands", () => {
    const table = boomIndicator.compute(context(ALL, "CL", "1m"), boomIndicator.defaults).tables?.[1];
    expect(table?.fold?.key).toBe("boom");
    const [name, bias, standing] = table!.fold!.rows[0];
    expect(name.text).toBe("Boom° · 1H");
    expect(bias).toBe(table!.rows[1][1]);
    expect(standing).toBe(table!.rows.find((row) => row[0].text === "EXECUTION")![1]);
  });
});

describe("Boom°'s model on the Day map (15 Dec 2026)", () => {
  const look = { cisd: true, dots: true, zones: true, names: true, bull: "#0c3299", bear: "#b22833", ink: "#111111" };
  const CL = getSymbol("CL");
  const texts = (list: { kind: string }[]) => list.filter((d): d is LabelDrawing => d.kind === "label").map((l) => l.text);

  it("uses Boom°'s model timeframe: 1H on a 1m chart, 4H under 4H, none from 4H up", () => {
    expect(modelTimeframe("1m")).toBe("1h");
    expect(modelTimeframe("5m")).toBe("4h");
    expect(modelTimeframe("4h")).toBeNull();
    expect(modelMarks(ALL, "4h", CL, look)).toEqual([]);
  });

  it("draws the CISD line, the dot and the C2, C3 and C4 zones where Boom° itself draws them", () => {
    const marks = modelMarks(ALL, "1m", CL, look);
    expect(texts(marks)).toEqual(expect.arrayContaining(["C2", "C3", "C4", "●"]));
    const boom = boomIndicator.compute(context(ALL, "CL", "1m"), boomIndicator.defaults).drawings ?? [];
    const at = (d: (typeof marks)[number]) =>
      d.kind === "label" ? `${d.text} ${d.x} ${d.y}` : d.kind === "box" ? `box ${d.x1} ${d.x2} ${d.top} ${d.bottom}` : d.kind === "line" ? `line ${d.x1} ${d.y1} ${d.x2} ${d.y2}` : "";
    const boomAt = new Set(boom.map(at));
    // Every mark sits where one of Boom°'s own does: the same model, drawn by the same rules
    expect(marks.map(at).filter((m) => !boomAt.has(m))).toEqual([]);
    expect(marks.filter((d) => d.kind === "box")).toHaveLength(2);
    expect(marks.filter((d) => d.kind === "line").length).toBeGreaterThanOrEqual(1);
  });

  it("each part has its switch, and the Day map draws them with the rest", () => {
    expect(texts(modelMarks(ALL, "1m", CL, { ...look, dots: false }))).not.toContain("●");
    expect(modelMarks(ALL, "1m", CL, { ...look, zones: false }).filter((d) => d.kind === "box")).toEqual([]);
    expect(texts(modelMarks(ALL, "1m", CL, { ...look, names: false }))).toEqual(["●"]);
    expect(modelMarks(ALL, "1m", CL, { ...look, cisd: false }).filter((d) => d.kind === "line")).toEqual([]);
    expect(modelMarks(ALL, "1m", CL, { ...look, cisd: false, dots: false, zones: false })).toEqual([]);
    const map = (params = {}) => texts(dayMapIndicator.compute(context(ALL, "CL", "1m"), { ...dayMapIndicator.defaults, ...params }).drawings ?? []);
    expect(map()).toEqual(expect.arrayContaining(["C2", "C3", "C4", "●"]));
    const off = map({ cisd: false, cisdDots: false, czones: false });
    expect(off).not.toContain("C4");
    expect(off).not.toContain("●");
  });
});

describe("Boom° sequence, 3 Nov 2026 version", () => {
  const base: SequenceOptions = { classic: false, dirTf: "1h", c2ExecTf: "5m", graceInC3: false, c3Only: true, fine: null, smtTimes: { bull: [], bear: [] }, biasOk: () => true, ticker: "MNQ", alerts: { c2: true, c1: true, entry: true } };
  const seq = (bars: Bar[], o: Partial<SequenceOptions> = {}) => runSequence(bars, "1m", { ...base, ...o });

  it("scores an SMT on C2: any SMT its way detected from C2's open", () => {
    const v = seq(upTo(11, 0), { smtTimes: { bull: [et(29, 10, 33)], bear: [] } });
    expect(v.quality.flags).toEqual([true, true, false, true, false]);
    expect(scorePoints(v.quality)).toBe(85);
    expect(scoreGrade(v.quality)).toBe("HIGH");
    // One before the C2 opened does not count
    expect(seq(upTo(11, 0), { smtTimes: { bull: [et(29, 9, 50)], bear: [] } }).quality.flags[3]).toBe(false);
  });

  it("invalidates the C2 when C3 takes its protected low, and stops the count (WAITING C2)", () => {
    const rows = [...WARM, ...C1, ...C2, ...C3.slice(0, 10), [105, 105, 97, 97.5] as Row, ...hour(() => flat(99)).slice(0, 5)];
    const v = seq(barsOf(rows));
    expect(v).toMatchObject({ bias: 1, dNum: 3, broke: true, c2Dead: true });
  });

  it("raises its alerts: the valid C2 close, then each lane's C1 sweep and entry CISD in C3", () => {
    const texts = seq(upTo(11, 25)).alerts.map((a) => a.text);
    expect(texts[0]).toBe("MNQ Boom 1H · ▲ Bullish C2 closed + 5m CISD (C2 10:00)");
    expect(texts).toEqual(expect.arrayContaining([expect.stringMatching(/C3 · Lane A: 15m C1 sweep \(C1 11:00\)$/), expect.stringMatching(/C3 · Lane B: 1m entry CISD/)]));
  });

  it("keeps the last 10 valid C2s for the model panel's ●", () => {
    expect(seq(upTo(11, 0)).c2History).toEqual([et(29, 10, 0)]);
  });
});

describe("Boom° panels", () => {
  it("follows the Classic ladder", () => {
    expect(autoLadder(60)).toEqual(["5m", "15m", "60m"]);
    expect(autoLadder(180)).toEqual(["30m", "60m", "240m"]);
    expect(autoLadder(300)).toEqual(["15m", "60m", "240m"]);
    expect(autoLadder(900)).toEqual(["60m", "240m", "D"]);
    expect(autoLadder(3600)).toEqual(["240m", "D", "W"]);
  });

  it("builds its candles from the chart's bars, newest first, with their times", () => {
    const c = collectCandles(ALL, "60m", 3, 0);
    expect(c.map((x) => x.dow)).toEqual(["12:00", "11:00", "10:00"]);
    expect(c[2]).toMatchObject({ o: 104, l: 98 });
  });

  it("marks a PSP where pair 1's candle closed the other colour, an SMT where only one took the low", () => {
    const own = collectCandles(ALL, "60m", 4, 0);
    // The pair's 10:00 candle closes down and holds 09:00's low
    const pair = ALL.map((b) => (b.time >= et(29, 10, 0) && b.time < et(29, 11, 0) ? { ...b, open: 104, close: 103, low: Math.max(b.low, 100.5) } : b));
    panelFeatures(ALL, own, [{ bars: pair }], { smt: true, psp: true });
    const c2 = own.find((c) => c.dow === "10:00")!;
    // Boom°'s PSP is the colours alone; GXV's (the glow) an SMT with them, and this C2 closed up while the pair closed down
    expect(c2).toMatchObject({ psp: true, smtBull: true, pspBull: true });
  });

  it("draws the SMT lines in its own colours, with no glow", () => {
    const own = collectCandles(ALL, "60m", 4, 0);
    const pair = ALL.map((b) => (b.time >= et(29, 10, 0) && b.time < et(29, 11, 0) ? { ...b, open: 104, close: 103, low: Math.max(b.low, 100.5) } : b));
    panelFeatures(ALL, own, [{ bars: pair }], { smt: true, psp: true });
    placeCandles(own, 300, 2);
    const look = {
      width: 2, bullBody: "#b2bfbe", bearBody: "#434651", bullBorder: "#000", bearBorder: "#000", bullWick: "#000", bearWick: "#000",
      dow: { on: false, color: "#000", size: 10, position: "Bottom" as const },
      label: { on: false, color: "#000", size: 14, position: "Top" as const, timer: false },
      fvg: { on: false, bull: "#0c3299", bear: "#b22833" }, smt: { on: true, bull: "#0096ff", bear: "#de5c5c", alpha: 1 }, psp: true,
      sweep: { on: false, live: true, color: "#000", width: 1 },
      clabel: { size: 10, color: "#000", c2: true, c3: true, c4: true, dotColor: "#388e3c", dot: "Medium" as const },
      bullOk: true, bearOk: true, hideSetups: false, tick: 0.25, now: et(29, 12, 9),
    };
    const out = drawPanelCandles(own, "60m", look);
    const c2 = own.find((c) => c.dow === "10:00")!;
    expect(out.filter((d) => d.kind === "line" && d.glow)).toEqual([]);
    expect(out).toContainEqual(expect.objectContaining({ kind: "line", y2: c2.l }));
  });

  it("labels C1 to C4 on the latest standing sweep, with the ● on a C2 the table confirmed", () => {
    const arr = collectCandles(ALL, "60m", 4, 0);
    placeCandles(arr, 300, 2);
    const look = {
      width: 2, bullBody: "#b2bfbe", bearBody: "#434651", bullBorder: "#000", bearBorder: "#000", bullWick: "#000", bearWick: "#000",
      dow: { on: true, color: "#000", size: 10, position: "Bottom" as const },
      label: { on: true, color: "#000", size: 14, position: "Top" as const, timer: false },
      fvg: { on: true, bull: "#0c3299", bear: "#b22833" }, smt: { on: true, bull: "#000", bear: "#000", alpha: 1 }, psp: true,
      sweep: { on: true, live: true, color: "#000", width: 1 },
      clabel: { size: 10, color: "#000", c2: true, c3: true, c4: true, dotColor: "#388e3c", dot: "Medium" as const },
      bullOk: true, bearOk: true, hideSetups: false, tick: 0.25, now: et(29, 12, 9),
    };
    const texts = drawPanelCLabels(arr, look, [et(29, 10, 0)], 3600, true, -1).map((d) => (d as LabelDrawing).text.trim());
    expect(texts).toEqual(["C1", "C2", "●", "C3", "C4"]);
  });
});

describe("Boom° liquidity suite", () => {
  it("draws the previous day's high and low from their bars, its EQ from the last body through it, and the TDO", () => {
    const bars = flatBars([28, 29], 100, { "29 10:00": { high: 110 }, "29 12:00": { low: 90 }, "29 14:00": { open: 99, close: 101 } });
    const out = liquidityDrawings(bars, {
      dayOpen: { on: true, mode: "Midnight", color: "#000", width: 1, label: true, below: 3600 },
      pd: { on: true, color: "#000", width: 1, eq: { on: true, color: "#000" } },
      pw: { on: false, color: "#000", width: 1, eq: { on: false, color: "#000" } },
      pm: { on: false, color: "#000", width: 1, eq: { on: false, color: "#000" } },
      chartSec: 300,
    });
    const names = out.filter((d): d is LabelDrawing => d.kind === "label").map((l) => [l.text, l.y]);
    expect(names).toEqual(expect.arrayContaining([["TDO", 100], ["PDH", 110], ["PDL", 90], ["PD-EQ", 100]]));
  });
});

describe("Boom° indicator, whole", () => {
  it("shows its dashboard, the model's panel right of price, and Boom°'s warning on a 4H chart", () => {
    // Boom°'s own panels (the Auto HTF ladder), which carry the model's 1H on a 1m chart
    const out = boomIndicator.compute(context(ALL, "MNQ", "1m"), { ...boomIndicator.defaults, htfSet: "boom" });
    expect(out.tables?.[0].rows.map((r) => r[0].text)).toEqual(["Asset : MNQ", "Alignment : 1m / 1H", "SMT : MES (auto)", expect.stringMatching(/^Date : /)]);
    const labels = (out.drawings ?? []).filter((d): d is LabelDrawing => d.kind === "label");
    expect(labels.find((l) => l.text.startsWith("✦ 1H"))?.x).toBeGreaterThan(ALL.length);
    expect(out.rightPadding).toBeGreaterThan(20);
    const four = boomIndicator.compute(context(flatBars([28, 29], 100), "MNQ", "4h"), boomIndicator.defaults);
    expect(four.tables?.[1].rows[1][0].text).toBe("⚠ Use a chart below 4H");
  });

  it("shows 15m, 30m, 4H and 1D panels when asked, whatever the chart's timeframe", () => {
    const names = (tf: "1m" | "5m" | "15m") =>
      (boomIndicator.compute(context(ALL, "MNQ", tf), { ...boomIndicator.defaults, htfSet: "four" }).drawings ?? [])
        .filter((d): d is LabelDrawing => d.kind === "label" && d.x > ALL.length && /^(✦ )?(15m|30m|4H|1D|D)\b/.test(d.text))
        .map((d) => d.text.replace("✦ ", "").split(/\s/)[0]);
    expect(new Set(names("1m"))).toEqual(new Set(["15m", "30m", "4H", "1D"]));
    expect(new Set(names("5m"))).toEqual(new Set(["15m", "30m", "4H", "1D"]));
    // A panel no longer than the chart's timeframe is left out
    expect(new Set(names("15m"))).toEqual(new Set(["30m", "4H", "1D"]));
  });

  it("asks only for Boom°'s own pairs, and carries no crack radar", () => {
    expect(boomIndicator.relatedSymbols!(context(ALL, "MNQ", "1m").symbol, boomIndicator.defaults)).toEqual(["MES"]);
    const ctx = { ...context(ALL, "MNQ", "1m"), related: { MES: ALL } };
    expect(boomIndicator.compute(ctx, boomIndicator.defaults).radar).toBeUndefined();
  });

  it("pairs as Boom° does: MNQ with MES, NQ with ES, MES with MNQ, YM and YM's library pair in a triad", () => {
    expect(boomPairs("MNQ", boomIndicator.defaults)).toEqual([{ symbol: "MES", inverse: false }]);
    expect(boomPairs("NQ", { ...boomIndicator.defaults, correlationType: "Triad" }).map((p) => p.symbol)).toEqual(["ES", "YM"]);
    expect(boomPairs("MES", boomIndicator.defaults).map((p) => p.symbol)).toEqual(["MNQ"]);
    expect(boomPairs("MES", { ...boomIndicator.defaults, mesMnq: false }).map((p) => p.symbol)).toEqual(["NQ"]);
  });
});
