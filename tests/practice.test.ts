import { describe, expect, it } from "vitest";
import { dealSession, PRACTICE_SESSIONS, practicePreset, sessionKey, sessionOn, sessionPreset, sessionsIn } from "@/lib/practice/sessions";
import { simulate, type PracticeOrder } from "@/lib/practice/simulate";
import type { Bar } from "@/lib/market/types";

const DAY = 86_400;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000 / DAY;
/** New York wall clock in EDT to UTC seconds */
const et = (iso: string, h: number, m = 0) => Date.parse(`${iso}T00:00:00Z`) / 1000 + (h + 4) * 3600 + m * 60;

describe("practice sessions", () => {
  it("places a session by its trade date's 18:00 open", () => {
    const am = sessionOn(day("2026-09-25"), sessionPreset("ny-am"))!;
    expect(am.weekday).toBe("Fri");
    expect([am.start, am.bell, am.end]).toEqual([et("2026-09-25", 8), et("2026-09-25", 9, 30), et("2026-09-25", 12)]);
    // Asia belongs to the next trade date: Friday's is Thursday evening
    const asia = sessionOn(day("2026-09-25"), sessionPreset("asia"))!;
    expect(asia.bell).toBe(et("2026-09-24", 20));
    expect(sessionOn(day("2026-09-26"), sessionPreset("ny-am"))).toBeNull();
  });

  it("lists the whole, traded sessions on the weekdays asked for, and deals fresh ones first", () => {
    // Minutes from Mon 21 Sep 07:00 to Fri 25 Sep 13:00 ET, but none on Wednesday (a holiday here)
    const minutes: Bar[] = [];
    for (let t = et("2026-09-21", 7); t < et("2026-09-25", 13); t += 60) {
      if (t >= et("2026-09-23", 0) && t < et("2026-09-24", 0)) continue;
      minutes.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    }
    const all = sessionsIn(minutes, sessionPreset("ny-am"), ["Mon", "Tue", "Wed", "Thu", "Fri"], et("2026-09-26", 0));
    expect(all.map((s) => s.date)).toEqual(["2026-09-21", "2026-09-22", "2026-09-24", "2026-09-25"]);
    expect(sessionsIn(minutes, sessionPreset("ny-am"), ["Fri"], et("2026-09-26", 0)).map((s) => s.date)).toEqual(["2026-09-25"]);
    // Not before it has finished
    expect(sessionsIn(minutes, sessionPreset("ny-am"), ["Fri"], et("2026-09-25", 11)).length).toBe(0);
    const practised = new Set([sessionKey("MNQ", all[0]), sessionKey("MNQ", all[1]), sessionKey("MNQ", all[2])]);
    expect(dealSession(all, "MNQ", practised, 0.99)?.date).toBe("2026-09-25");
    expect(dealSession(all, "MNQ", new Set(all.map((s) => sessionKey("MNQ", s))), 0)?.date).toBe("2026-09-21");
  });

  it("plays the whole New York session to the 17:00 close, on the days NY AM counts", () => {
    const ny = sessionOn(day("2026-09-25"), sessionPreset("ny"))!;
    expect([ny.start, ny.bell, ny.end]).toEqual([et("2026-09-25", 8), et("2026-09-25", 9, 30), et("2026-09-25", 17)]);
    expect(PRACTICE_SESSIONS.map((s) => s.id)).not.toContain("ny-am");
    expect(practicePreset("ny-am")).toBe("ny");
    // A half day closing at 13:15 still counts (its morning traded); Wednesday, with no minutes, does not
    const minutes: Bar[] = [];
    for (let t = et("2026-09-21", 7); t < et("2026-09-26", 0); t += 60) {
      if (t >= et("2026-09-23", 0) && t < et("2026-09-24", 0)) continue;
      if (t >= et("2026-09-25", 13, 15) && t < et("2026-09-25", 18)) continue;
      minutes.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    }
    const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;
    const whole = sessionsIn(minutes, sessionPreset("ny"), weekdays, et("2026-09-26", 0));
    expect(whole.map((s) => s.date)).toEqual(sessionsIn(minutes, sessionPreset("ny-am"), weekdays, et("2026-09-26", 0)).map((s) => s.date));
    expect(whole.map((s) => s.date)).toEqual(["2026-09-21", "2026-09-22", "2026-09-24", "2026-09-25"]);
    // Not before 17:00
    expect(sessionsIn(minutes, sessionPreset("ny"), ["Thu"], et("2026-09-24", 16, 59)).length).toBe(0);
    // A morning practised before counts as its day's New York session
    const morning = sessionOn(day("2026-09-21"), sessionPreset("ny-am"))!;
    expect(sessionKey("MNQ", morning)).toBe(sessionKey("MNQ", whole[0]));
  });
});

/** Minutes from `start`, each [open, high, low, close] */
function candles(start: number, rows: [number, number, number, number][]): Bar[] {
  return rows.map(([open, high, low, close], i) => ({ time: start + i * 60, open, high, low, close, volume: 1 }));
}

const T = et("2026-09-25", 9, 30);
const order = (change: Partial<PracticeOrder> = {}): PracticeOrder => ({
  id: "p1",
  symbol: "MNQ",
  side: "long",
  entry: { kind: "market" },
  stop: 94,
  target: 112,
  placement: [1 / 3, 2 / 3],
  at: T,
  ...change,
});

describe("a practice trade", () => {
  it("goes in at the next open, places legs 2 and 3 at thirds from the fill, and closes every leg at the target", () => {
    const bars = candles(T, [
      [100, 101, 99, 100.5], // leg 1 fills at 100; legs 2 and 3 rest at 98 and 96
      [100.5, 101, 97.5, 98], // leg 2 fills at 98
      [98, 105, 98, 104],
      [104, 113, 103, 112], // target
    ]);
    const midway = simulate(order(), bars, T + 3 * 60, 0.25);
    expect(midway.status).toBe("open");
    expect(midway.legs.map((l) => [l.slot, l.price, l.fill])).toEqual([
      [1, 100, 100],
      [2, 98, 98],
      [3, 96, null],
    ]);
    // Standing at the last close (104): leg 1 +4/6, leg 2 +6/4
    expect(midway.r).toBeCloseTo(4 / 6 + 6 / 4, 10);
    const done = simulate(order(), bars, T + 10 * 60, 0.25);
    expect(done.status).toBe("closed");
    expect(done.exitReason).toBe("target");
    expect(done.legs.map((l) => l.exit)).toEqual([112, 112, null]);
    expect(done.r).toBeCloseTo(12 / 6 + 14 / 4, 10);
    expect(done.uncertain).toBe(false);
  });

  it("takes the stop when a minute reaches both, and says it was uncertain", () => {
    const bars = candles(T, [
      [100, 101, 99, 100],
      [100, 113, 93, 100],
    ]);
    const done = simulate(order(), bars, T + 5 * 60, 0.25);
    expect(done.exitReason).toBe("stop");
    expect(done.uncertain).toBe(true);
    // Legs 2 and 3 filled on the way down: every leg loses its full R
    expect(done.legs.map((l) => l.fill)).toEqual([100, 98, 96]);
    expect(done.r).toBeCloseTo(-3, 10);
  });

  it("rests a limit until price reaches it, and calls it off at the session's end if it never does", () => {
    const bars = candles(T, [
      [100, 101, 99.5, 100],
      [100, 100.5, 99.25, 99.5],
    ]);
    const limit = order({ entry: { kind: "limit", price: 99 } });
    expect(simulate(limit, bars, T + 2 * 60, 0.25).status).toBe("waiting");
    expect(simulate(limit, bars, T + 2 * 60, 0.25, T + 2 * 60).status).toBe("cancelled");
    const touched = candles(T, [[100, 100, 98.5, 99]]);
    const filled = simulate(limit, touched, T + 60, 0.25);
    expect(filled.legs[0].fill).toBe(99);
  });

  it("lets a trade in at the session's end run on to its target or the day's close, but never fills leg 1 after the end", () => {
    // In at 100 at T, session ends at T + 2m; the target is hit at T + 4m
    const bars = candles(T, [
      [100, 101, 99.5, 100.5],
      [100.5, 102, 100, 101],
      [101, 104, 100.5, 103],
      [103, 106, 102.5, 105],
      [105, 113, 104, 112],
    ]);
    const end = T + 2 * 60;
    const ranOn = simulate(order(), bars, T + 5 * 60, 0.25, end, T + 10 * 60);
    expect([ranOn.status, ranOn.exitReason, ranOn.exitTime]).toEqual(["closed", "target", T + 4 * 60]);
    // Without a run-on it closes at the session's end, as before
    expect(simulate(order(), bars, T + 5 * 60, 0.25, end).exitReason).toBe("end");
    // Still on at the day's close: closed there at the last minute's close
    const atClose = simulate(order({ target: 200 }), bars, T + 5 * 60, 0.25, end, T + 4 * 60);
    expect([atClose.exitReason, atClose.legs[0].exit]).toEqual(["end", 105]);
    // A resting leg 1 reached only after the session's end never fills
    const late = simulate(order({ entry: { kind: "limit", price: 99 } }), candles(T, [[100, 100, 99.5, 100], [100, 100, 99.5, 100], [100, 100, 98, 99]]), T + 3 * 60, 0.25, end, T + 10 * 60);
    expect(late.status).toBe("cancelled");
  });

  it("closes at the last price when the trader flattens it, and works for shorts", () => {
    const bars = candles(T, [
      [100, 100.5, 99, 99.5],
      [99.5, 99.75, 97, 97.5],
      [97.5, 98, 96, 96.5],
    ]);
    const short = order({ side: "short", stop: 106, target: 88, flattenedAt: T + 2 * 60 });
    const done = simulate(short, bars, T + 10 * 60, 0.25);
    expect(done.exitReason).toBe("flat");
    expect(done.legs[0].exit).toBe(97.5);
    expect(done.r).toBeCloseTo(2.5 / 6, 10);
  });
});
