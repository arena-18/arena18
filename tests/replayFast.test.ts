import { afterEach, describe, expect, it } from "vitest";
import { atLiveEdge, currentReplay, FAST_SPEED, freeReplay, hurryReplay, jumpReplay, lockRewind, pauseSeconds, playReplay, replayCap, seekReplay, seekSetup, setReplayCandle, setReplayInTrade, setReplayPace, setReplaySpeed, setupSeen, startReplay, stepReplay, stopReplay, watchReplay } from "@/components/chart/replayClock";
import { et } from "./helpers";

// A practice session traded at the live pace, its rest played fast after a trade

describe("playing the rest of a session fast", () => {
  afterEach(() => stopReplay());

  const begin = () => {
    // A session from the bell to 12:00 at a minute every 5 s, pausing at 5m closes, now at 10:00
    startReplay(et(1, 9, 30), null, et(1, 12), { pace: { from: et(1, 9, 30), to: et(1, 12), seconds: 5, pauseEvery: 300 } });
    for (let i = 0; i < 30; i++) stepReplay(1);
    const r = currentReplay()!;
    return r;
  };

  it("drops the live edge and its cap, plays at once at the fast speed, and stops only at the session's end", () => {
    const r = begin();
    expect(atLiveEdge(r)).toBe(true);
    expect(replayCap(r)).toBe(r.at);
    hurryReplay(true);
    const fast = currentReplay()!;
    expect(fast.playing).toBe(true);
    expect(fast.speed).toBe(FAST_SPEED);
    expect(fast.step).toBe(60);
    expect(atLiveEdge(fast)).toBe(false);
    expect(replayCap(fast)).toBe(et(1, 12));
    playReplay(false);
    // Steps now go on freely to the session's end
    for (let i = 0; i < 200; i++) stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 12));
  });

  it("takes the live pace up again from the moment shown, with the speed before", () => {
    const r = begin();
    const speed = r.speed;
    hurryReplay(true);
    playReplay(false);
    stepReplay(1);
    stepReplay(1);
    const at = currentReplay()!.at;
    hurryReplay(false);
    const slow = currentReplay()!;
    expect(slow.pace?.fast).toBe(false);
    expect(slow.pace?.seen).toBe(at);
    expect(slow.speed).toBe(speed);
    expect(atLiveEdge(slow)).toBe(true);
  });
});

describe("finding the next setup (9 Oct 2026)", () => {
  afterEach(() => stopReplay());

  it("plays fast past the live pace, and stops where a new ✓ shows with the speed and pace as they were", () => {
    startReplay(et(1, 9, 30), null, et(1, 12), { pace: { from: et(1, 9, 30), to: et(1, 12), seconds: 5, pauseEvery: 300 } });
    setReplaySpeed(3);
    seekSetup(true);
    const seeking = currentReplay()!;
    expect([seeking.seeking, seeking.playing, seeking.speed, seeking.step, seeking.pace?.fast]).toEqual([true, true, FAST_SPEED, 60, true]);
    expect(atLiveEdge(seeking)).toBe(false);
    for (let i = 0; i < 12; i++) stepReplay(1);
    setupSeen();
    const stopped = currentReplay()!;
    expect([stopped.seeking, stopped.playing, stopped.speed, Boolean(stopped.pace?.fast)]).toEqual([false, false, 3, false]);
    // The live pace takes up again from here
    expect(atLiveEdge(stopped)).toBe(true);
    expect(stopped.at).toBe(et(1, 9, 42));
  });

  it("ends when paused by hand, and a ✓ seen while not looking stops nothing", () => {
    startReplay(et(1, 9, 30), null, et(1, 12));
    setupSeen();
    expect(currentReplay()!.playing).toBe(false);
    seekSetup(true);
    playReplay(false);
    expect(currentReplay()!.seeking).toBe(false);
    playReplay(true);
    setupSeen();
    // Playing on its own: a ✓ coming does not pause it
    expect(currentReplay()!.playing).toBe(true);
  });
});

describe("scrubbing a session (9 Oct 2026)", () => {
  afterEach(() => stopReplay());

  it("jumps anywhere up to the session's end, past the live pace's furthest minute, and the pace goes on from there", () => {
    startReplay(et(1, 9, 30), null, et(1, 12), { pace: { from: et(1, 9, 30), to: et(1, 12), seconds: 5, pauseEvery: 300 } });
    // A plain seek stays within what has been seen
    seekReplay(et(1, 10, 30));
    expect(currentReplay()!.at).toBe(et(1, 9, 30));
    jumpReplay(et(1, 10, 30));
    const r = currentReplay()!;
    expect(r.at).toBe(et(1, 10, 30));
    expect(atLiveEdge(r)).toBe(true);
    jumpReplay(et(1, 13));
    expect(currentReplay()!.at).toBe(et(1, 12));
    // And back
    jumpReplay(et(1, 9, 45));
    expect(currentReplay()!.at).toBe(et(1, 9, 45));
  });
});

describe("the live pace's pause on the chart's candles (17 Oct 2026)", () => {
  it("pauses on each candle of the chart, and on its candles when the minutes chosen do not fit them", () => {
    expect(pauseSeconds("candle", 180)).toBe(180);
    expect(pauseSeconds("candle", 60)).toBe(60);
    // 5m on a 3m chart: the 3m candles' closes, not :35 in the middle of one
    expect(pauseSeconds(300, 180)).toBe(180);
    // 5m on a 1m chart fits: every fifth candle, as chosen
    expect(pauseSeconds(300, 60)).toBe(300);
    expect(pauseSeconds(900, 300)).toBe(900);
    expect(pauseSeconds(null, 180)).toBeNull();
    // A chart off the clock's candles (90m, 4H): each candle falls back to 5m, the minutes chosen stand
    expect(pauseSeconds("candle", 5400)).toBe(300);
    expect(pauseSeconds(300, 14400)).toBe(300);
  });
});

describe("a trade that ran on past the session's end closes (19 Oct 2026)", () => {
  afterEach(() => stopReplay());

  it("keeps the replay, paused where it went out, free to play on to the day's close", () => {
    startReplay(et(1, 9, 30), null, et(1, 12), { runOn: et(1, 17) });
    setReplayInTrade(true);
    expect(currentReplay()!.limit).toBe(et(1, 17));
    seekReplay(et(1, 12, 8));
    expect(currentReplay()!.at).toBe(et(1, 12, 8));
    // The trade is out: the chart asks the replay to stay
    setReplayInTrade(false);
    watchReplay();
    const r = currentReplay()!;
    expect(r.watching).toBe(true);
    expect(r.paused).toBe("out");
    expect(r.playing).toBe(false);
    expect(r.limit).toBe(et(1, 17));
    // Playing on goes past the session's end
    stepReplay(1);
    expect(currentReplay()!.at).toBeGreaterThan(et(1, 12, 8));
    setReplayInTrade(false);
    expect(currentReplay()!.limit).toBe(et(1, 17));
  });
});

describe("candle by candle on a 1m chart (25 Oct 2026)", () => {
  afterEach(() => {
    stopReplay();
    setReplayCandle(null);
  });

  // A session from the bell to 12:00 at a minute every 3 s, pausing as each of the chart's candles closes
  const begin = (pauseAt?: number) =>
    startReplay(et(1, 9, 30), null, et(1, 12), { pace: { from: et(1, 9, 30), to: et(1, 12), seconds: 3, pauseEvery: "candle" }, ...(pauseAt ? { pauseAt } : {}) });

  it("→ at the live edge shows the next minute at once, paused, and moves the furthest seen with it", () => {
    setReplayCandle(60);
    begin();
    expect(atLiveEdge(currentReplay()!)).toBe(true);
    stepReplay(1);
    const r = currentReplay()!;
    expect([r.at, r.playing, r.paused, r.pace?.seen]).toEqual([et(1, 9, 31), false, null, et(1, 9, 31)]);
    for (let i = 0; i < 9; i++) stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 9, 40));
    // Back and forward again stay free up to the furthest seen, then it goes on a minute at a time
    stepReplay(-1);
    stepReplay(-1);
    expect(atLiveEdge(currentReplay()!)).toBe(false);
    stepReplay(1);
    stepReplay(1);
    stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 9, 41));
  });

  it("Space at the live edge shows the next candle at once, and on a 1m chart pauses on it", () => {
    setReplayCandle(60);
    begin();
    playReplay(true);
    const r = currentReplay()!;
    expect([r.at, r.playing, r.paused]).toEqual([et(1, 9, 31), false, "close"]);
  });

  it("on a 5m chart the first minute comes at once and it plays on to the candle's close", () => {
    setReplayCandle(300);
    begin();
    playReplay(true);
    const r = currentReplay()!;
    expect([r.at, r.playing, r.paused]).toEqual([et(1, 9, 31), true, null]);
  });

  it("stops by hand where playing stops: the run's entry time, and the window's end", () => {
    setReplayCandle(60);
    begin(et(1, 9, 32));
    stepReplay(1);
    stepReplay(1);
    expect([currentReplay()!.at, currentReplay()!.paused, currentReplay()!.pauseAt]).toEqual([et(1, 9, 32), "entry", null]);
    jumpReplay(et(1, 11, 59));
    stepReplay(1);
    const end = currentReplay()!;
    expect([end.at, end.paused, atLiveEdge(end)]).toEqual([et(1, 12), "window", false]);
  });

  it("takes a new pace from the replay bar", () => {
    begin();
    setReplayPace(1);
    expect(currentReplay()!.pace?.seconds).toBe(1);
  });
});

describe("honest mode: one candle back at most (25 Oct 2026)", () => {
  afterEach(() => {
    stopReplay();
    setReplayCandle(null);
  });

  const begin = (noRewind: boolean) =>
    startReplay(et(1, 9, 30), null, et(1, 12), { pace: { from: et(1, 9, 30), to: et(1, 12), seconds: 3, pauseEvery: null, noRewind } });

  it("steps back one candle of the chart, for an entry a big candle ran through, and no further", () => {
    setReplayCandle(60);
    begin(true);
    for (let i = 0; i < 5; i++) stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 9, 35));
    stepReplay(-1);
    expect(currentReplay()!.at).toBe(et(1, 9, 34));
    stepReplay(-1);
    // A scrub or seek further back is held to the one candle
    jumpReplay(et(1, 9, 31));
    seekReplay(et(1, 9, 32));
    expect(currentReplay()!.at).toBe(et(1, 9, 34));
    // Forward again, and the candle back follows the furthest seen
    stepReplay(1);
    stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 9, 36));
    jumpReplay(et(1, 9, 30));
    expect(currentReplay()!.at).toBe(et(1, 9, 35));
  });

  it("goes back a 5m candle on a 5m chart", () => {
    setReplayCandle(300);
    begin(true);
    for (let i = 0; i < 10; i++) stepReplay(1);
    expect(currentReplay()!.at).toBe(et(1, 9, 40));
    jumpReplay(et(1, 9, 30));
    expect(currentReplay()!.at).toBe(et(1, 9, 35));
    stepReplay(-1);
    expect(currentReplay()!.at).toBe(et(1, 9, 35));
  });

  it("lets the session go on, and looking back is free once it is over", () => {
    begin(true);
    for (let i = 0; i < 5; i++) stepReplay(1);
    // Forward moves as before
    jumpReplay(et(1, 10));
    expect(currentReplay()!.at).toBe(et(1, 10));
    // Once the session is over, looking back is free
    freeReplay();
    stepReplay(-1);
    expect(currentReplay()!.at).toBe(et(1, 9, 59));
  });

  it("locks from the replay bar mid-session, and only on", () => {
    begin(false);
    for (let i = 0; i < 3; i++) stepReplay(1);
    stepReplay(-1);
    expect(currentReplay()!.at).toBe(et(1, 9, 32));
    lockRewind();
    stepReplay(-1);
    expect(currentReplay()!.at).toBe(et(1, 9, 32));
    expect(currentReplay()!.pace?.noRewind).toBe(true);
  });
});
