import { describe, expect, it } from "vitest";
import { roomyChips } from "@/components/replay/playback";
import { currentSession, currentSessionId, runSession, switchSession, type BacktestRun } from "@/lib/backtest/run";
import { BACKTEST_SESSIONS, sessionChips, sessionOn, sessionPreset } from "@/lib/practice/sessions";
import type { PracticeOrder } from "@/lib/practice/simulate";

// Tuesday 6 Oct 2026: its sessions' times, each counted from Monday's 18:00 New York open
const DATE = "2026-10-06";
const on = (id: Parameters<typeof sessionPreset>[0]) => sessionOn(Date.parse(`${DATE}T00:00:00Z`) / 86_400_000, sessionPreset(id))!;
const ny = on("ny");
const asia = on("asia");
const day = on("day");
/** A moment of the day by its New York clock, from the whole day's 18:00 start */
const clock = (hours: number) => day.start + ((hours - 18 + 24) % 24) * 3600;
const LATER = day.end + 86_400;
const order = (at: number) => ({ id: `o${at}`, at }) as unknown as PracticeOrder;
type Run = Pick<BacktestRun, "session" | "current" | "honest">;
const live = (at: number, furthest = at) => ({ now: LATER, at, furthest });

describe("the times to jump to", () => {
  it("has 10:00 on New York's timeline, where it sits", () => {
    const chips = sessionChips(ny);
    expect(chips.find((c) => c.label === "10:00")?.at).toBe(clock(10));
    expect(chips.find((c) => c.label === "09:30")?.at).toBe(ny.bell);
  });

  it("offers every session, New York's afternoon too", () => {
    expect(BACKTEST_SESSIONS).toEqual(["ny", "ny-am", "ny-pm", "london", "asia", "day"]);
  });

  it("keeps them all on a wide timeline and drops the less important where they would sit on each other", () => {
    const span = { from: ny.start, to: ny.end };
    const chips = sessionChips(ny);
    expect(roomyChips(chips, span, 1400).map((c) => c.label)).toEqual(chips.map((c) => c.label));
    // A phone: 340px for nine hours, 19px a half hour: 10:00 gives way to 09:30
    const narrow = roomyChips(chips, span, 340).map((c) => c.label);
    expect(narrow).toContain("09:30");
    expect(narrow).not.toContain("10:00");
    // The whole day on a laptop: 10:00 is 32px from 09:30, too close
    const whole = roomyChips(sessionChips(day), { from: day.start, to: day.end }, 1480).map((c) => c.label);
    expect(whole).toEqual(expect.arrayContaining(["18:00", "20:00", "03:00", "08:00", "09:30", "12:00", "16:00"]));
    expect(whole).not.toContain("10:00");
    // Before the width is known, all of them
    expect(roomyChips(chips, span, 0)).toHaveLength(chips.length);
  });
});

describe("a run on another session", () => {
  it("is on it from the next day when changed between days", () => {
    const { run, when } = switchSession<Run>({ current: null }, "london", live(0));
    expect(when).toBe("next");
    expect(run.session).toBe("london");
    // New York is the run's own when nothing is kept
    expect(switchSession<Run>({ session: "london", current: null }, "ny", live(0)).run.session).toBeUndefined();
    expect(switchSession<Run>({ current: null }, "ny", live(0)).when).toBe("same");
  });

  it("starts an untraded day again at the new session's start", () => {
    const was: Run = { current: { date: DATE, at: clock(10.25), orders: [], furthest: clock(10.25) } };
    const { run, when } = switchSession(was, "asia", live(clock(10.25)));
    expect(when).toBe("now");
    expect(run.session).toBe("asia");
    expect(run.current).toEqual({ date: DATE, at: asia.start, orders: [] });
    expect(currentSession(run)?.end).toBe(asia.end);
  });

  it("keeps the moment and the trades when both lie inside the new session", () => {
    const orders = [order(clock(9.75))];
    const was: Run = { current: { date: DATE, at: clock(10.25), orders, furthest: clock(10.5) } };
    const { run, when } = switchSession(was, "day", live(clock(10.25), clock(10.5)));
    expect(when).toBe("now");
    expect(run.current).toEqual({ date: DATE, at: clock(10.25), orders, furthest: clock(10.5) });
    expect(currentSession(run)).toMatchObject({ start: day.start, end: day.end });
  });

  it("leaves a day with trades outside the new session as it is, the change from the next day", () => {
    const was: Run = { current: { date: DATE, at: clock(10.25), orders: [order(clock(9.75))] } };
    const { run, when } = switchSession(was, "asia", live(clock(10.25)));
    expect(when).toBe("next");
    expect(run.session).toBe("asia");
    expect(currentSessionId(run)).toBe("ny");
    expect(currentSession(run)?.start).toBe(ny.start);
    // …and going back to New York takes the day's own mark off
    const back = switchSession(run, "ny", live(clock(10.25)));
    expect(back.when).toBe("now");
    expect(back.run.session).toBeUndefined();
    expect(back.run.current?.session).toBeUndefined();
  });

  it("never lets Honest mode start a day again before what was seen", () => {
    const seen: Run = { honest: true, current: { date: DATE, at: clock(10.25), orders: [], furthest: clock(10.25) } };
    // Asia is behind what was seen: from the next day
    expect(switchSession(seen, "asia", live(clock(10.25))).when).toBe("next");
    // New York's afternoon is ahead of it: at once
    const pm = switchSession(seen, "ny-pm", live(clock(10.25)));
    expect(pm.when).toBe("now");
    expect(pm.run.current?.at).toBe(on("ny-pm").start);
    // The whole day holds the moment shown, so nothing is taken back: at once, the furthest seen kept
    expect(switchSession(seen, "day", live(clock(10.25))).run.current?.furthest).toBe(clock(10.25));
  });

  it("waits for the next day when the new session of that date is not over yet", () => {
    const was: Run = { current: { date: DATE, at: asia.start, orders: [] }, session: "asia" };
    expect(switchSession(was, "ny", { now: clock(9), at: asia.start, furthest: asia.start }).when).toBe("next");
  });

  it("reads a played day's own session", () => {
    expect(runSession({ session: "asia" }, DATE, "ny")?.start).toBe(ny.start);
    expect(runSession({ session: "asia" }, DATE)?.start).toBe(asia.start);
  });
});
