import { describe, expect, it } from "vitest";
import { getSymbol } from "@/lib/market/symbols";
import type { Bar } from "@/lib/market/types";
import { cardBars, cardView, fillCandle, newCard, type Mark, type ShareTrade } from "@/lib/share/card";
import { beatSeconds, captionAt, contextState, entryState, nextStop, planReel, reelCards, REEL_ARRIVING, REEL_CUT, REEL_FINALE, REEL_OPENING, REEL_WAIT, sceneAt, stepAlphas, zoomCut, type ReelCard } from "@/lib/share/reel";

// The replay (8 Dec 2026): a trade's cards as scenes on one clock, each zooming into the next, its steps walked through
// with what they say, the trade's own card last and played out candle by candle to its result; paced by itself or by
// the presses of a voice take

const MNQ = getSymbol("MNQ");
const OPEN = Date.UTC(2026, 11, 8, 14, 30) / 1000;
const minutes: Bar[] = Array.from({ length: 240 }, (_, i) => {
  const open = 25_000 + i;
  return { time: OPEN - 120 * 60 + i * 60, open, high: open + 2, low: open - 1, close: open + 1, volume: 100 };
});
const trade: ShareTrade = { id: "t1", symbol: "MNQ", side: "long", entryTime: OPEN + 17 * 60, exitTime: OPEN + 43 * 60, entry: 25_137.5, exit: 25_163, stop: 25_125, target: 25_162.5, contracts: 4, pnl: 204, r: 2.04 };
const card = newCard(trade, "1m");
const view = cardView(card, cardBars(minutes, card), trade, MNQ, { handle: "" }, false);

const plain = (id: string, steps: ReelCard["steps"] = []): ReelCard => ({ id, tf: "1m", candles: 60, held: 26, steps });
const step = (id: string, n: number, caption = "", late: number | null = null) => ({ id, n, caption, late });

describe("the replay's scenes", () => {
  it("gives a lone card the whole film before the result, at the length asked for", () => {
    const plan = planReel([plain("a")], 15);
    expect(plan.seconds).toBeCloseTo(15);
    expect(plan.scenes).toHaveLength(1);
    const scene = plan.scenes[0];
    expect(scene.kind).toBe("entry");
    expect(scene.start).toBe(0);
    expect(scene.end).toBeCloseTo(15 - REEL_FINALE);
    expect(plan.finale.start).toBeCloseTo(15 - REEL_FINALE);
    expect(plan.finale.end).toBeCloseTo(15);
    // Its moments in order: built to the fill, the trade in, running, out, the result card
    expect(scene.built).toBeGreaterThan(scene.start);
    expect(scene.fill).toBeGreaterThanOrEqual(scene.built);
    expect(scene.run).toBeGreaterThan(scene.fill);
    expect(scene.hit).toBeGreaterThan(scene.run);
    expect(scene.end).toBeGreaterThan(scene.hit);
  });
  it("plays context cards first, each zooming into the next, and gives the trade's card the most of the film", () => {
    for (const count of [2, 3, 4]) {
      const plan = planReel(Array.from({ length: count }, (_, i) => plain(`c${i}`)), 20);
      expect(plan.seconds).toBeCloseTo(20);
      expect(plan.scenes.map((s) => s.kind)).toEqual([...Array(count - 1).fill("context"), "entry"]);
      const entry = plan.scenes[count - 1];
      expect(entry.end - entry.start).toBeGreaterThanOrEqual((20 - REEL_FINALE) * 0.4);
      for (const scene of plan.scenes.slice(0, -1)) expect(entry.end - entry.start).toBeGreaterThan((scene.cut - scene.start) * 2);
      // Each scene comes up as the one before starts zooming into it, and the one before is gone a cut later
      for (let i = 1; i < count; i++) {
        expect(plan.scenes[i].start).toBe(plan.scenes[i - 1].cut);
        expect(plan.scenes[i - 1].end).toBeCloseTo(plan.scenes[i - 1].cut + REEL_CUT);
        expect(plan.scenes[i].built).toBeGreaterThan(plan.scenes[i - 1].end);
      }
    }
  });
  it("names the scene on screen", () => {
    const plan = planReel([plain("a"), plain("b")], 15);
    expect(sceneAt(plan, 0)).toBe(0);
    expect(sceneAt(plan, plan.scenes[1].start + 0.01)).toBe(1);
    expect(sceneAt(plan, plan.finale.start + 0.1)).toBe(2);
  });
});

describe("steps", () => {
  it("holds each long enough to read what it says", () => {
    expect(beatSeconds("")).toBeCloseTo(1.1);
    expect(beatSeconds("Swept the low")).toBeCloseTo(2.19);
    expect(beatSeconds(Array(40).fill("word").join(" "))).toBe(7);
  });
  it("walks a card's steps in order after its candles are in, then zooms on", () => {
    const plan = planReel([plain("a", [step("s1", 1, "The four hour took the high"), step("s2", 2, "Then closed back under it")]), plain("b")], 10);
    const scene = plan.scenes[0];
    expect(scene.steps.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(scene.steps[0].at).toBeCloseTo(scene.built);
    expect(scene.steps[1].at - scene.steps[0].at).toBeCloseTo(beatSeconds("The four hour took the high"));
    expect(scene.cut).toBeGreaterThan(scene.steps[1].at + beatSeconds("Then closed back under it"));
    // Each mark is hidden until the film reaches it
    expect(stepAlphas(scene, scene.steps[0].at - 0.01)).toEqual({ s1: 0, s2: 0 });
    expect(stepAlphas(scene, scene.steps[1].at - 0.01)).toEqual({ s1: 1, s2: 0 });
    expect(stepAlphas(scene, scene.cut).s2).toBe(1);
    // And its words are on from then until the next step
    expect(captionAt(scene, scene.built - 0.1)).toBeNull();
    expect(captionAt(scene, scene.steps[0].at + 1)!.step.id).toBe("s1");
    expect(captionAt(scene, scene.steps[0].at + 1)!.p).toBe(1);
    expect(captionAt(scene, scene.steps[1].at + 1)!.step.id).toBe("s2");
    expect(captionAt(scene, scene.cut + 0.3)).toBeNull();
  });
  it("runs longer than asked rather than rush the steps", () => {
    const long = Array(30).fill("word").join(" ");
    const plan = planReel([plain("a", [step("s1", 1, long), step("s2", 2, long)]), plain("b")], 10);
    expect(plan.seconds).toBeGreaterThan(10 + beatSeconds(long));
  });
  it("stops on the trade's steps before the entry, and passes those after it with their candle", () => {
    const plan = planReel([plain("a", [step("s1", 1, "The sweep"), step("s2", 2, "Halfway there", 0.5)])], 15);
    const scene = plan.scenes[0];
    const [before, after] = scene.steps;
    expect(before.late).toBe(false);
    expect(before.at).toBeCloseTo(scene.built);
    expect(scene.fill).toBeCloseTo(before.at + beatSeconds("The sweep"));
    expect(after.late).toBe(true);
    expect(after.at).toBeCloseTo((scene.run + scene.hit) / 2);
    // Its words go a few seconds on, without holding the trade up
    expect(captionAt(scene, after.at + 1)!.step.id).toBe("s2");
    expect(captionAt(scene, after.at + 3.5)).toBeNull();
  });
  it("reads the steps off the cards: in number order, those after the entry by how far through the trade they come", () => {
    const at = (minute: number): Mark["a"] => ({ t: OPEN + minute * 60 + 30, p: 25_100 });
    const marked = { ...card, marks: [{ id: "late", type: "step", n: 3, a: at(30), caption: " Running " }, { id: "two", type: "step", n: 2, a: at(10) }, { id: "one", type: "step", n: 1, a: at(2) }, { id: "line", type: "level", a: at(1) }] as Mark[] };
    const v = cardView(marked, view.bars, trade, MNQ, { handle: "" }, false);
    const [only] = reelCards([v]);
    expect(only.steps.map((s) => s.id)).toEqual(["one", "two", "late"]);
    expect(only.steps.map((s) => s.late)).toEqual([null, null, 0.5]);
    expect(only.steps[2].caption).toBe("Running");
    expect(only.held).toBe(26);
    // On a card before the trade's own every step is one the film stops on
    const [context] = reelCards([v, v]);
    expect(context.steps.every((s) => s.late === null)).toBe(true);
  });
});

describe("a voice take's pacing", () => {
  const cards = [plain("a", [step("s1", 1, "One"), step("s2", 2, "Two")]), plain("b")];
  // The stops, in order: a's first step, its second, the zoom into b, the trade going in, the result card
  it("puts each stop at its press", () => {
    const plan = planReel(cards, 15, { seconds: 40, cuts: [4, 9, 15, 22, 34] });
    expect(plan.stops.map((s) => s.kind)).toEqual(["step", "step", "cut", "fill", "finale"]);
    expect(plan.stops.map((s) => s.at)).toEqual([4, 9, 15, 22, 34]);
    const [a, b] = plan.scenes;
    expect(a.steps.map((s) => s.at)).toEqual([4, 9]);
    expect(a.built).toBeLessThan(4);
    expect(a.cut).toBe(15);
    expect(b.start).toBe(15);
    expect(b.fill).toBe(22);
    expect(b.hit).toBeGreaterThan(b.run);
    expect(plan.finale.start).toBe(34);
    // The film is as long as the voice, at least
    expect(plan.seconds).toBeCloseTo(40.2);
  });
  it("never moves on sooner than a moment after the stop before, however fast the presses", () => {
    const plan = planReel(cards, 15, { seconds: 30, cuts: [0.1, 0.2, 0.3, 0.4, 0.5] });
    const at = plan.stops.map((s) => s.at);
    for (let i = 1; i < at.length; i++) expect(at[i]).toBeGreaterThan(at[i - 1] + 0.3);
    // The result card waits for the trade to be out
    expect(plan.finale.start).toBeGreaterThan(plan.scenes[1].hit);
  });
  it("carries on at its own pace where the take has no press, and brings the result card up under the voice's last words", () => {
    const plan = planReel(cards, 15, { seconds: 60, cuts: [4, 9] });
    const [a, b] = plan.scenes;
    expect(a.cut).toBeCloseTo(9 + beatSeconds("Two") + 0.3);
    expect(b.fill).toBeGreaterThan(a.cut);
    expect(b.fill).toBeLessThan(REEL_WAIT);
    expect(plan.finale.start).toBeCloseTo(60 - 2.2);
    expect(plan.seconds).toBeCloseTo(60 - 2.2 + REEL_FINALE);
  });
  it("waits at the next stop while the take is being recorded", () => {
    const open = planReel(cards, 15, { seconds: 0, cuts: [4], open: true });
    const [a, b] = open.scenes;
    expect(a.steps[0].at).toBe(4);
    expect(a.steps[1].at).toBe(REEL_WAIT);
    expect(a.cut).toBeGreaterThanOrEqual(REEL_WAIT);
    expect(b.start).toBeGreaterThanOrEqual(REEL_WAIT);
    expect(nextStop(open, 6)).toMatchObject({ kind: "step", scene: 0, step: 1 });
    // The card holds meanwhile: all its candles in, nothing zooming
    const held = contextState(a, 60, 500, true);
    expect(held.reveal).toBeGreaterThanOrEqual(60);
    expect(held.cut).toBe(0);
    // Nothing pressed at all: it waits on its first step with its candles in
    const fresh = planReel(cards, 15, { seconds: 0, cuts: [], open: true });
    expect(fresh.scenes[0].built).toBeLessThan(5);
    expect(nextStop(fresh, 100)).toMatchObject({ kind: "step", scene: 0, step: 0 });
    // Pressed through to the trade: it runs by itself, and the result card waits for its press
    const through = planReel(cards, 15, { seconds: 0, cuts: [4, 9, 15, 22], open: true });
    expect(through.scenes[1].hit).toBeLessThan(40);
    expect(through.finale.start).toBe(REEL_WAIT);
    expect(nextStop(through, 30)).toMatchObject({ kind: "finale" });
  });
});

describe("a context scene", () => {
  const plan = planReel([plain("a"), plain("b")], 15);
  const scene = plan.scenes[0];
  it("grows its candles in, frames where the next card is, then zooms into it", () => {
    // The film's first frame is never an empty card: its header and a share of its candles are there
    const opening = contextState(scene, 60, scene.start, true);
    expect(opening.reveal).toBeCloseTo(60 * REEL_OPENING);
    expect(opening.headP).toBe(1);
    // A later scene comes up out of the zoom with over half its candles in
    expect(contextState(scene, 60, scene.start, false).reveal).toBeCloseTo(60 * REEL_ARRIVING);
    const built = contextState(scene, 60, scene.built + 0.5, true);
    expect(built.reveal).toBeGreaterThanOrEqual(60);
    expect(built.cut).toBe(0);
    expect(contextState(scene, 60, scene.cut - 0.1, true).frame).toBe(1);
    const leaving = contextState(scene, 60, scene.end - 0.05, true);
    expect(leaving.cut).toBeGreaterThan(0.9);
    expect(leaving.frame).toBe(0);
  });
});

describe("the zoom from a card into the next", () => {
  const from = { x: 600, y: 400, w: 100, h: 80 };
  const to = { x: 60, y: 250, w: 830, h: 900 };
  it("starts on the stretch and ends on the next card's plot, the two cards moving as one", () => {
    const start = zoomCut(from, to, 0);
    expect(start.out).toBe(1);
    expect(start.at).toEqual([650, 440]);
    expect(start.outAlpha).toBe(1);
    expect(start.inAlpha).toBe(0);
    const end = zoomCut(from, to, 1);
    // It zooms as far as the stretch fits the plot the tighter way
    expect(end.out).toBeCloseTo(8.3);
    expect(end.into).toBeCloseTo(1);
    expect(end.at).toEqual([475, 700]);
    expect(end.outAlpha).toBe(0);
    expect(end.inAlpha).toBe(1);
    for (const p of [0.2, 0.5, 0.8]) {
      const z = zoomCut(from, to, p);
      // The next card is always the stretch's size on the card before: one scale apart by the whole zoom
      expect(z.out / z.into).toBeCloseTo(8.3);
    }
  });
  it("keeps the zoom gentle for a wide stretch and bounded for a tiny one", () => {
    expect(zoomCut({ x: 60, y: 250, w: 800, h: 880 }, to, 1).out).toBeCloseTo(1.4);
    expect(zoomCut({ x: 600, y: 400, w: 4, h: 4 }, to, 1).out).toBe(14);
  });
});

describe("the trade's scene", () => {
  const plan = planReel(reelCards([view]), 15);
  const scene = plan.scenes[0];
  const t = view.trade!;

  it("opens part built when it is the film's only scene", () => {
    const opening = entryState(scene, view, scene.start, true);
    expect(opening.reveal).toBeCloseTo((t.entryIdx + 1) * REEL_OPENING);
    expect(opening.headP).toBe(1);
    expect(opening.boxP).toBe(0);
  });
  it("builds to the fill's candle and holds there with the box drawn before the trade runs", () => {
    const held = entryState(scene, view, scene.run - 0.01, true);
    expect(held.reveal).toBeCloseTo(t.entryIdx + 1);
    expect(held.price).toBe(t.entry);
    expect(held.liveR).toBe(0);
    expect(held.hit).toBe(false);
    expect(entryState(scene, view, scene.fill + 0.75, true).boxP).toBe(1);
  });
  it("runs the price candle by candle and never shows the result early", () => {
    let last = -Infinity;
    for (let at = scene.run + 0.05; at < scene.hit; at += 0.1) {
      const state = entryState(scene, view, at, true);
      expect(state.hit).toBe(false);
      expect(state.resultP).toBe(0);
      expect(state.live).not.toBeNull();
      expect(state.reveal).toBeGreaterThanOrEqual(last);
      // No candle past the one the price is on
      expect(state.live!.index).toBeLessThanOrEqual(Math.floor(state.reveal));
      last = state.reveal;
    }
  });
  it("comes out at the trade's exit and counts the result up", () => {
    const hit = entryState(scene, view, scene.hit, true);
    expect(hit.hit).toBe(true);
    expect(hit.price).toBe(t.exit);
    expect(hit.liveR).toBeCloseTo(2.04, 2);
    expect(hit.live).toBeNull();
    expect(hit.share).toBe(0);
    const done = entryState(scene, view, scene.hit + 0.8, true);
    expect(done.share).toBe(1);
    expect(done.resultP).toBe(1);
    expect(done.reveal).toBeCloseTo(t.exitIdx + 1);
  });
  it("builds the entry's candle only as far as the fill until the trade runs, then finishes it (14 Dec 2026)", () => {
    const atFill = fillCandle(minutes, card, trade)!;
    expect(atFill.close).toBe(trade.entry);
    const filled = cardView(card, view.bars, trade, MNQ, { handle: "" }, false, 0, [], atFill);
    expect(filled.trade!.atFill).toEqual(atFill);
    const whole = view.bars[t.entryIdx];
    // Built and waiting for the fill, the entry's candle stands where it stood then
    const atIt = entryState(scene, filled, scene.fill, true);
    expect(atIt.reveal).toBeCloseTo(t.entryIdx + 1);
    expect(atIt.entryBar).toMatchObject({ open: whole.open, close: trade.entry, high: atFill.high, low: atFill.low });
    // Running, it finishes, then the next candles come
    const going = entryState(scene, filled, scene.run + 0.01, true);
    expect(going.entryBar!.close).toBeGreaterThan(trade.entry - 0.01);
    expect(going.entryBar!.close).toBeLessThan(whole.close);
    expect(going.live!.index).toBe(t.entryIdx);
    const later = entryState(scene, filled, scene.hit, true);
    expect(later.entryBar).toMatchObject({ close: whole.close, high: whole.high, low: whole.low });
  });
  it("has no R to ride the price with for a trade that had no stop", () => {
    const bare = cardView(card, view.bars, { ...trade, stop: null, r: null }, MNQ, { handle: "" }, false);
    expect(entryState(scene, bare, scene.hit - 0.2, true).liveR).toBeNull();
  });
  it("holds on its steps while a take waits for the press that takes the trade", () => {
    const waiting = planReel(reelCards([view]), 15, { seconds: 0, cuts: [], open: true });
    const held = entryState(waiting.scenes[0], view, 300, true);
    expect(held.reveal).toBeCloseTo(t.entryIdx + 1);
    expect(held.boxP).toBe(0);
    expect(held.hit).toBe(false);
  });
});
