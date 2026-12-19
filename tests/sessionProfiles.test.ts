import { describe, expect, it } from "vitest";
import { firstTapIndex, nyOvernightProfileIndicator, sessionProfilesIndicator, OVERNIGHT_COLOR } from "@/lib/indicators/sessionProfiles";
import type { BoxDrawing, IndicatorContext, LabelDrawing, LineDrawing } from "@/lib/indicators/types";
import { closedSessions, developingSession, etMoment, sessionIndexes, sessionTimeframe } from "@/lib/market/sessionProfiles";
import { getSymbol } from "@/lib/market/symbols";
import { etCalendarDay, etMinuteOfDay } from "@/lib/market/time";
import type { Bar } from "@/lib/market/types";
import { palette } from "./helpers";

// The four profiles' sessions (last week, the overnight, New York, the one developing) and the levels they give

/** October 2026 in New York (EDT, UTC−4): the 18th a Sunday, the 19th a Monday */
const et = (day: number, hour: number, minute = 0) => Date.UTC(2026, 9, day, hour + 4, minute) / 1000;
const spanOf = (w: { start: number; end: number } | null | undefined) => w && [w.start, w.end];

describe("the sessions", () => {
  it("are New York wall times, through a change of the clocks", () => {
    expect(etMoment(etCalendarDay(et(20, 12)), 9 * 60 + 30)).toBe(et(20, 9, 30));
    // 2 Nov 2026 is after the clocks went back (UTC−5)
    expect(etMoment(etCalendarDay(Date.UTC(2026, 10, 2, 17) / 1000), 9 * 60 + 30)).toBe(Date.UTC(2026, 10, 2, 14, 30) / 1000);
  });

  it("are the most recently closed of each", () => {
    // Tuesday noon: Monday's New York session, Tuesday's overnight (from Monday 18:00), last week's Sunday to Friday
    expect(spanOf(closedSessions("ny", et(20, 12))[0])).toEqual([et(19, 9, 30), et(19, 16)]);
    expect(spanOf(closedSessions("overnight", et(20, 12))[0])).toEqual([et(19, 18), et(20, 9, 30)]);
    expect(spanOf(closedSessions("week", et(20, 12))[0])).toEqual([et(11, 18), et(16, 17)]);
    // After Tuesday's close, Tuesday's own
    expect(spanOf(closedSessions("ny", et(20, 16, 30))[0])).toEqual([et(20, 9, 30), et(20, 16)]);
  });

  it("skip the weekend: Monday's overnight starts on Sunday, and before Monday's bell the last session is Friday's", () => {
    expect(spanOf(closedSessions("overnight", et(19, 12))[0])).toEqual([et(18, 18), et(19, 9, 30)]);
    expect(spanOf(closedSessions("ny", et(19, 8))[0])).toEqual([et(16, 9, 30), et(16, 16)]);
    // On Saturday the week just ended is last week
    expect(spanOf(closedSessions("week", et(24, 12))[0])).toEqual([et(18, 18), et(23, 17)]);
  });

  it("develop in New York's session, and with 'any' in the overnight too", () => {
    expect(spanOf(developingSession(et(20, 10), "ny"))).toEqual([et(20, 9, 30), et(20, 16)]);
    expect(developingSession(et(20, 17), "ny")).toBeNull();
    expect(developingSession(et(20, 20), "ny")).toBeNull();
    expect(spanOf(developingSession(et(20, 20), "any"))).toEqual([et(20, 18), et(21, 9, 30)]);
    expect(spanOf(developingSession(et(18, 19), "any"))).toEqual([et(18, 18), et(19, 9, 30)]);
    // Friday evening: the market is shut until Sunday
    expect(developingSession(et(23, 20), "any")).toBeNull();
  });

  it("include the whole trading day, from 18:00 to the 17:00 close (the 5pm settlement)", () => {
    // Tuesday noon: Tuesday's day is still trading, so the last closed is Monday's, from Sunday 18:00
    expect(spanOf(closedSessions("day", et(20, 12))[0])).toEqual([et(18, 18), et(19, 17)]);
    // Developing from 18:00 the evening before, and after the close the next one from 18:00
    expect(spanOf(developingSession(et(20, 12), "day"))).toEqual([et(19, 18), et(20, 17)]);
    expect(developingSession(et(20, 17, 30), "day")).toBeNull();
    expect(spanOf(developingSession(et(20, 19), "day"))).toEqual([et(20, 18), et(21, 17)]);
  });

  it("read the timeframe one below the chart's, at most 30m so the bell falls on a bar's edge", () => {
    expect(sessionTimeframe("5m")).toBe("1m");
    expect(sessionTimeframe("15m")).toBe("5m");
    expect(sessionTimeframe("1h")).toBe("30m");
    expect(sessionTimeframe("4h")).toBe("30m");
    expect(sessionTimeframe("1D")).toBe("30m");
    expect(sessionTimeframe("1m")).toBe("1m");
  });

  it("are none where the bars do not reach back to their start", () => {
    const bars: Bar[] = [10, 11, 12].map((h) => ({ time: et(20, h), open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    expect(sessionIndexes(bars, 3600, { start: et(20, 9, 30), end: et(20, 16) })).toBeNull();
    expect(sessionIndexes(bars, 3600, { start: et(20, 10), end: et(20, 16) })).toEqual([0, 3]);
    // In a replay at 12:00, only the bars closed by then
    expect(sessionIndexes(bars, 3600, { start: et(20, 10), end: et(20, 16) }, et(20, 12))).toEqual([0, 2]);
  });
});

/** Minutes from `from` to `to` while the market trades, priced by `at` (null for none), as bars of `step` seconds */
function bars(from: number, to: number, step: number, at: (time: number) => [number, number, number] | null): Bar[] {
  const out: Bar[] = [];
  for (let t = from; t < to; t += step) {
    const minute = etMinuteOfDay(t);
    if (minute >= 17 * 60 && minute < 18 * 60) continue;
    const price = at(t);
    if (!price) continue;
    const [low, mid, high] = price;
    out.push({ time: t, open: mid, high, low, close: mid, volume: step === 60 ? 10 : 50 });
  }
  return out;
}

describe("the levels", () => {
  // From Thursday evening to Tuesday 10:00: New York sessions trade about 105 (Friday about 95), the overnights at 100,
  // and Tuesday's session at 110; nothing on Monday's session, as if a holiday
  const price = (t: number): [number, number, number] | null => {
    const minute = etMinuteOfDay(t);
    const day = new Date((t - 4 * 3600) * 1000).getUTCDate();
    const ny = minute >= 9 * 60 + 30 && minute < 16 * 60;
    if (day === 17 || day === 18 && minute < 18 * 60) return null;
    if (!ny) return [100, 100, 100];
    if (day === 19) return null;
    if (day === 16) return [94.5, 95, 95.5];
    if (day === 20) return [110, 110, 110];
    return [104.5, 105, 105.5];
  };
  const from = et(15, 18);
  const to = et(20, 10);
  const ctx = (): IndicatorContext => ({
    bars: bars(from, to, 300, price),
    timeframe: "5m",
    symbol: getSymbol("MES"),
    palette,
    lower: { timeframe: "1m", bars: bars(from, to, 60, price) },
    now: to,
  });
  const params = sessionProfilesIndicator.defaults;
  const lineNamed = (out: ReturnType<typeof sessionProfilesIndicator.compute>, name: string) =>
    out.drawings?.find((d): d is LineDrawing => d.kind === "line" && Boolean(d.label?.split(" · ").includes(name)));

  it("carry the last closed New York session's POC and value area on, named as on his chart", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    // Monday's session had no bars, so the last New York session is Friday's: 94.50 to 95.50 evenly, POC in the middle,
    // the value area grown above first on ties
    const pd = (name: string) => lineNamed(out, name)!;
    expect([pd("PD VAL").y1, pd("PD POC").y1, pd("PD VAH").y1]).toEqual([94.75, 95, 95.5]);
    expect(pd("PD POC").extendRight).toBe(true);
    // From Friday's close on
    expect(out.levels?.find((l) => l.name === "PD POC")).toMatchObject({ price: 95, rank: 2 });
  });

  it("read the previous day as the whole day, 5pm to 5pm, when asked", () => {
    const out = sessionProfilesIndicator.compute(ctx(), { ...params, pdSession: "day" });
    // Monday's whole day (from Sunday 18:00) traded at 100 alone, as its New York session had no bars, so its levels share
    // the overnight's line (named in the order the profiles are read: last week, the overnight, the previous day)
    expect(lineNamed(out, "PD POC")?.label).toBe("OPOC · OVAH · OVAL · PD POC · PD VAH · PD VAL");
    expect(out.levels?.find((l) => l.name === "PD POC")?.price).toBe(100);
  });

  it("develop over the whole day, from 18:00", () => {
    const out = sessionProfilesIndicator.compute(ctx(), { ...params, devSession: "day" });
    // From Monday 18:00: the overnight at 100 outweighs Tuesday's half hour at 110
    const poc = out.drawings?.find((d): d is LineDrawing => d.kind === "line" && d.label === "POC");
    expect(poc?.y1).toBe(100);
  });

  it("put levels at one price on one line", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    // Tuesday's overnight traded at 100 alone
    expect(lineNamed(out, "OPOC")!.label).toBe("OPOC · OVAH · OVAL");
  });

  it("make the overnight's levels stand out: its colour, 2px and solid, a filled tag and a tag on the price scale", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    const overnight = lineNamed(out, "OPOC")!;
    expect(overnight).toMatchObject({ color: OVERNIGHT_COLOR, width: 2, labelFill: true, axisTag: true, label: "OPOC · OVAH · OVAL" });
    expect(overnight.dash).toBeUndefined();
    // The previous day's keep their thin dotted lines
    const pd = lineNamed(out, "PD POC")!;
    expect(pd).toMatchObject({ width: 1, dash: [2, 3] });
    expect(pd.labelFill).toBeUndefined();
    expect(pd.axisTag).toBeUndefined();
    // Switched off, the overnight's are as the others
    const plain = lineNamed(sessionProfilesIndicator.compute(ctx(), { ...params, overnightBold: false }), "OPOC")!;
    expect(plain).toMatchObject({ width: 1, dash: [2, 3] });
    expect(plain.axisTag).toBeUndefined();
  });

  it("carry their levels across the chart, or keep them in the strip by the price scale when asked", () => {
    expect(lineNamed(sessionProfilesIndicator.compute(ctx(), params), "OPOC")!.pinnedFrom).toBeUndefined();
    const strip = { ...params, linesRun: "strip" };
    expect(lineNamed(sessionProfilesIndicator.compute(ctx(), strip), "OPOC")!.pinnedFrom).toBeCloseTo(0.75, 10);
    expect(lineNamed(sessionProfilesIndicator.compute(ctx(), { ...strip, stripFrom: 60 }), "PD POC")!.pinnedFrom).toBeCloseTo(0.6, 10);
  });

  it("leave out a profile the bars do not reach back to", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    // Last week began on Sunday the 11th, before these bars
    expect(out.levels?.some((l) => l.name.startsWith("PW"))).toBe(false);
  });

  const boxes = (out: ReturnType<typeof sessionProfilesIndicator.compute>, fill: string) =>
    (out.drawings ?? []).filter((d): d is BoxDrawing => d.kind === "box" && Boolean(d.fill?.startsWith(fill)));
  const GREEN = "rgba(76, 175, 80";
  const AMBER = "rgba(249, 168, 37";
  const OVERNIGHT_RGBA = "rgba(224, 64, 251";

  it("draw the session developing now, its lines named just past price", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    const poc = out.drawings?.find((d): d is LineDrawing => d.kind === "line" && d.label === "POC");
    expect(poc?.y1).toBe(110);
    expect(poc?.labelAt).toBe("after");
    expect(boxes(out, GREEN).length).toBeGreaterThan(0);
  });

  it("draw the developing histogram beside price in room of its own, so it covers no candle (25 Oct 2026)", () => {
    const c = ctx();
    const out = sessionProfilesIndicator.compute(c, params);
    const last = c.bars.length - 1;
    const green = boxes(out, GREEN);
    // Past the last candle, at most its width in bars, and the chart asked to keep that room
    expect(green.every((b) => b.x1 === last + 2 && b.x2 > b.x1 && b.x2 <= last + 2 + 30)).toBe(true);
    expect(out.rightPadding).toBe(2 + 30 + 10);
    // Its lines run through it and are named after it
    const poc = out.drawings?.find((d): d is LineDrawing => d.kind === "line" && d.label === "POC");
    expect(poc?.x2).toBe(last + 2 + 30);
    // Over its own candles when asked, as before: from the session's first bar, and no room asked
    const over = sessionProfilesIndicator.compute(c, { ...params, devPlace: "session" });
    expect(boxes(over, GREEN).every((b) => b.x1 < last)).toBe(true);
    expect(over.rightPadding).toBeUndefined();
    expect(sessionProfilesIndicator.compute(c, { ...params, devBars: 50 }).rightPadding).toBe(62);
  });

  it("draw each closed session's histogram behind the candles at the chart's left edge, side by side, wherever it scrolls", () => {
    const out = sessionProfilesIndicator.compute(ctx(), params);
    const ny = boxes(out, AMBER);
    expect(ny.length).toBeGreaterThan(0);
    expect(ny.every((b) => b.behind && b.pinned)).toBe(true);
    // The previous day's comes after the overnight's: its rows start a histogram's width and a gap in, its longest 20% wide
    const from = Math.min(...ny.map((b) => b.pinned!.from));
    expect(from).toBeGreaterThan(0.2);
    expect(Math.max(...ny.map((b) => b.pinned!.to - b.pinned!.from))).toBeCloseTo(0.2, 5);
    // Narrower when asked
    const narrow = boxes(sessionProfilesIndicator.compute(ctx(), { ...params, histScreenWidth: 10 }), AMBER);
    expect(Math.max(...narrow.map((b) => b.pinned!.to - b.pinned!.from))).toBeCloseTo(0.1, 5);
  });

  it("set the histograms at the right when asked, the most recent nearest the price scale, rows growing leftwards", () => {
    const out = sessionProfilesIndicator.compute(ctx(), { ...params, histPlace: "right" });
    // The previous day's ends at 62% of the chart, 10% wide; the overnight's a width and a gap to its left
    const ny = boxes(out, AMBER);
    expect(ny.length).toBeGreaterThan(0);
    expect(ny.every((b) => b.pinned!.to === 0.62)).toBe(true);
    // Shown and hidden with the other volume bars at the right (V); at the left edge they are not
    expect(ny.every((b) => (b as { part?: string }).part === "volumeBars")).toBe(true);
    expect(boxes(sessionProfilesIndicator.compute(ctx(), params), AMBER).every((b) => (b as { part?: string }).part === undefined)).toBe(true);
    expect(Math.max(...ny.map((b) => b.pinned!.to - b.pinned!.from))).toBeCloseTo(0.1, 5);
    const overnight = boxes(out, OVERNIGHT_RGBA);
    expect(overnight.length).toBeGreaterThan(0);
    expect(overnight.every((b) => Math.abs(b.pinned!.to - 0.51) < 1e-9)).toBe(true);
  });

  it("make every histogram fainter by its strength, the lines left as they are", () => {
    const alpha = (fill?: string) => Number(/,\s*([\d.]+)\)$/.exec(fill ?? "")?.[1]);
    const full = boxes(sessionProfilesIndicator.compute(ctx(), params), AMBER);
    const faint = sessionProfilesIndicator.compute(ctx(), { ...params, histStrength: 40 });
    boxes(faint, AMBER).forEach((d, i) => expect(alpha(d.fill)).toBeCloseTo(alpha(full[i].fill) * 0.4, 5));
    expect(lineNamed(faint, "PD POC")!.color).toBe(lineNamed(sessionProfilesIndicator.compute(ctx(), params), "PD POC")!.color);
  });

  it("draw each closed session's histogram over its own candles when asked, from its first bar", () => {
    const c = ctx();
    const session = { ...params, histPlace: "session" };
    const out = sessionProfilesIndicator.compute(c, session);
    // Friday's New York session in its amber, from its 09:30 bar
    const ny = boxes(out, AMBER);
    expect(ny.length).toBeGreaterThan(0);
    expect(ny.every((b) => b.behind)).toBe(true);
    expect(c.bars[ny[0].x1 + 0.5].time).toBe(et(16, 9, 30));
    // Its longest row 30% of the session (78 five-minute bars)
    expect(Math.max(...ny.map((b) => b.x2 - b.x1))).toBeCloseTo(78 * 0.3, 5);
    // Switched off, none
    expect(boxes(sessionProfilesIndicator.compute(c, { ...session, nyHist: false }), AMBER)).toEqual([]);
  });

  it("draw a wide week row by row, as TradingView draws its profiles at Cammy's 1000 rows", () => {
    // Last week ran from 100 to 300 (800 ticks of MES), the price climbing minute by minute: 800 rows of a tick, each its own
    // band (160 bands until 24 Oct 2026, about five ticks a band here)
    const start = et(11, 18);
    const end = et(16, 17);
    const climb = (t: number): [number, number, number] => {
      const p = 100 + Math.floor(((t - start) / (end - start)) * 800) * 0.25;
      return [p, p, p];
    };
    const wide: IndicatorContext = {
      bars: bars(start, et(19, 10), 300, (t) => (t < end ? climb(t) : [300, 300, 300])),
      timeframe: "5m",
      symbol: getSymbol("MES"),
      palette,
      lower: { timeframe: "1m", bars: bars(start, et(19, 10), 60, (t) => (t < end ? climb(t) : [300, 300, 300])) },
      now: et(19, 10),
    };
    const out = sessionProfilesIndicator.compute(wide, { ...params, overnight: false, ny: false, developing: false });
    const week = boxes(out, "rgba(255, 152, 0");
    expect(week.length).toBeGreaterThan(700);
    expect(Math.max(...week.map((b) => b.top - b.bottom))).toBeCloseTo(0.25, 5);
  });

  it("keep the last session up while nothing develops, drawn once, its lines across it alone", () => {
    const evening = sessionProfilesIndicator.compute({ ...ctx(), now: et(20, 17) }, params);
    // At 17:00 Tuesday's session (its 09:30 to 10:00 here) is the last New York one: in green, not again in amber
    expect(boxes(evening, GREEN).length).toBeGreaterThan(0);
    expect(boxes(evening, AMBER)).toEqual([]);
    const poc = evening.drawings?.find((d): d is LineDrawing => d.kind === "line" && d.color === "#f23645");
    expect(poc?.label).toBeUndefined();
    expect(poc?.extendRight).toBeUndefined();
    // Not kept, Tuesday's comes back as the closed session's
    const notKept = sessionProfilesIndicator.compute({ ...ctx(), now: et(20, 17) }, { ...params, devKeep: false });
    expect(boxes(notKept, GREEN)).toEqual([]);
    expect(boxes(notKept, AMBER).length).toBeGreaterThan(0);
  });

  it("read the chart's own bars until the finer ones are in", () => {
    const out = sessionProfilesIndicator.compute({ ...ctx(), lower: undefined }, params);
    expect(lineNamed(out, "PD POC")?.y1).toBe(95);
  });
});

describe("Cammy Capital's NY Overnight Profile", () => {
  // Monday 19 Oct 18:00 to Tuesday 09:30, every minute one of 98 to 102 in turn (an even profile, its POC the middle, 100);
  // then New York: 103 at 09:30 and 09:35, down through 100 at 09:40, back at 103 after
  const overnight = (t: number) => 98 + (Math.round((t - et(19, 18)) / 60) % 5);
  const price = (t: number): [number, number, number] | null => {
    if (t < et(20, 9, 30)) {
      const p = overnight(t);
      return [p, p, p];
    }
    if (t >= et(20, 9, 40) && t < et(20, 9, 45)) return [99.5, 100, 100.5];
    return [103, 103, 103];
  };
  const from = et(19, 18);
  const to = et(20, 10, 30);
  const ctx = (): IndicatorContext => ({
    bars: bars(from, to, 300, price),
    timeframe: "5m",
    symbol: getSymbol("MES"),
    palette,
    lower: { timeframe: "1m", bars: bars(from, to, 60, price) },
    now: to,
  });

  it("finds a level's first tap from where its session ended", () => {
    const list = bars(et(20, 9, 30), to, 300, price);
    expect(firstTapIndex(list, 0, 100, 0.25)).toBe(2);
    expect(firstTapIndex(list, 3, 100, 0.25)).toBeNull();
    // Half a tick either way counts
    expect(firstTapIndex(list, 0, 100.6, 0.25)).toBe(2);
    expect(firstTapIndex(list, 0, 100.75, 0.25)).toBeNull();
  });

  it("draws the overnight alone, VAH and VAL blue and the POC red as solid lines, and marks the first tap of each", () => {
    const c = ctx();
    const out = nyOvernightProfileIndicator.compute(c, nyOvernightProfileIndicator.defaults);
    const lines = out.drawings?.filter((d): d is LineDrawing => d.kind === "line" && d.extendRight === true) ?? [];
    // Only the overnight's levels: no last week, previous day or developing
    expect(lines.flatMap((l) => l.label!.split(" · ")).sort()).toEqual(["OPOC", "OVAH", "OVAL"]);
    const named = (name: string) => lines.find((l) => l.label!.split(" · ").includes(name))!;
    expect(named("OPOC")).toMatchObject({ y1: 100, color: expect.stringMatching(/^rgba\(242, 54, 69|#f23645/i) });
    expect(named("OVAH").color).toMatch(/^rgba\(41, 98, 255|#2962ff/i);
    expect(lines.every((l) => l.dash === undefined)).toBe(true);
    // From 09:30: the POC first touched by the 09:40 bar; each level's mark on the bar that first touched it
    const marks = out.drawings?.filter((d): d is LabelDrawing => d.kind === "label" && d.text === "1st") ?? [];
    const at930 = c.bars.findIndex((b) => b.time === et(20, 9, 30));
    const poc = marks.find((m) => m.y === 100)!;
    expect(poc.x).toBe(at930 + 2);
    expect(poc.hint?.[0]).toBe("First tap of OPOC");
    for (const m of marks) expect(m.x).toBe(firstTapIndex(c.bars, at930, m.y, 0.25));
    // The overnight's histogram over its candles, and nothing developing
    expect(out.drawings?.some((d): d is BoxDrawing => d.kind === "box")).toBe(true);
  });

  it("before the bell, draws the overnight so far, with no first taps until 09:30", () => {
    const early = et(20, 9, 25);
    const before: IndicatorContext = { ...ctx(), bars: bars(from, early, 300, price), lower: { timeframe: "1m", bars: bars(from, early, 60, price) }, now: early };
    const out = nyOvernightProfileIndicator.compute(before, nyOvernightProfileIndicator.defaults);
    const labels = out.drawings?.filter((d): d is LineDrawing => d.kind === "line" && d.extendRight === true).map((l) => l.label) ?? [];
    expect(labels.join(" · ").split(" · ").sort()).toEqual(["OPOC so far", "OVAH so far", "OVAL so far"]);
    expect(out.drawings?.some((d) => d.kind === "label" && d.text === "1st")).toBe(false);
    // Session Volume Profiles keeps the last overnight closed (none in these bars)
    const plain = sessionProfilesIndicator.compute(before, { ...sessionProfilesIndicator.defaults, week: false, ny: false, developing: false });
    expect(plain.drawings?.filter((d) => d.kind === "line") ?? []).toEqual([]);
  });

  it("marks nothing in Session Volume Profiles unless asked", () => {
    const out = sessionProfilesIndicator.compute(ctx(), sessionProfilesIndicator.defaults);
    expect(out.drawings?.some((d) => d.kind === "label" && d.text === "1st")).toBe(false);
  });
});
