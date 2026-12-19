import type { Bar } from "../market/types";
import type { CardView } from "./card";

// The replay (8 Dec 2026): a trade's cards as one short film. Each card is a scene: its candles grow in, each mark
// arrives with its candle, its numbered steps are walked through one at a time with what each says, and it zooms into
// the stretch of its candles the next card shows. The last card is the trade's own: it builds to the fill, the trade
// plays out candle by candle, and the result counts up. A result card closes it.
//
// The film is paced by itself, or by a voice take: while the trade is talked through, each press moves the film on (the
// next step, the zoom into the next card, the trade going in, the result card), and those presses are the take's cuts.
// This file lays the scenes out in time and says what each shows at a moment; components/share/paintReel.ts draws that.

/** Seconds a scene takes to zoom into the next */
export const REEL_CUT = 1.1;
/**
 * The share of its candles the film's first scene opens with already in place, under its header: its first frame is
 * what an app shows before it plays, so it is never an empty card
 */
export const REEL_OPENING = 0.35;
/**
 * The share a later scene comes up with, as the scene before zooms into it: enough of its candles that the stretch
 * zoomed into is seen turning into the finer chart, the rest growing in as the zoom lands
 */
export const REEL_ARRIVING = 0.55;
/** Seconds the result card holds at the end */
export const REEL_FINALE = 2.8;
export const REEL_FPS = 60;
/** A moment that has not come: while a voice take is being recorded, what waits for a press sits here */
export const REEL_WAIT = 1e6;
/** Seconds from the trade going in to it starting to run: the fill's rings, its risk and reward, its tags */
const ARM = 0.9;

/** A card as the plan needs it: `reelCards` reads these off the cards' views */
export interface ReelCard {
  id: string;
  /** "4H", "15m": named when a press would zoom into it */
  tf: string;
  candles: number;
  /** Candles from the trade's entry to its exit: how long its run wants (the trade's own card) */
  held: number;
  steps: {
    id: string;
    n: number;
    caption: string;
    /**
     * On the trade's own card, a step on a candle after the entry: how far through the trade's run its candle comes
     * (0 to 1, and past it for one after the exit). It arrives with that candle. Null is a step the film stops on.
     */
    late: number | null;
  }[];
}

export interface ReelStep {
  id: string;
  n: number;
  caption: string;
  /** When it appears */
  at: number;
  late: boolean;
}

export interface ReelScene {
  /** The card's id */
  card: string;
  kind: "context" | "entry";
  /** When it starts coming in (as the scene before zooms into it), and when its candles are all in (the trade's card: as far as the fill's candle) */
  start: number;
  built: number;
  steps: ReelStep[];
  /** When it starts zooming into the next card, and when it has gone. The trade's card: both are when the result card takes over */
  cut: number;
  end: number;
  /** The trade's card: the trade goes in, starts to run, and comes out */
  fill: number;
  run: number;
  hit: number;
}

/** A moment the film moves on at: with a voice take, a press */
export interface ReelStop {
  at: number;
  kind: "step" | "cut" | "fill" | "finale";
  /** The scene it belongs to, and for a step which of its steps */
  scene: number;
  step?: number;
}

export interface ReelPlan {
  seconds: number;
  scenes: ReelScene[];
  finale: { start: number; end: number };
  stops: ReelStop[];
}

/** A voice take's pacing: its length and when each press came, in seconds from its start */
export interface VoiceCuts {
  seconds: number;
  cuts: readonly number[];
  /** Still being recorded: what has not been pressed yet waits */
  open?: boolean;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const seg = (t: number, a: number, b: number) => (b <= a ? (t >= b ? 1 : 0) : clamp((t - a) / (b - a), 0, 1));

/** Seconds a step holds by itself: long enough to read what it says, at about three words a second */
export function beatSeconds(caption: string): number {
  const words = caption.trim() ? caption.trim().split(/\s+/).length : 0;
  return words ? clamp(1.2 + words * 0.33, 1.8, 7) : 1.1;
}

/** The cards as the plan needs them, in the order they play, the trade's own last. Before cards are left out by the caller */
export function reelCards(views: readonly Pick<CardView, "id" | "tf" | "bars" | "trade" | "marks">[]): ReelCard[] {
  return views.map((view, i) => {
    const own = i === views.length - 1;
    const entry = view.trade ? view.trade.entryIdx : view.bars.length - 1;
    const exit = view.trade ? Math.max(view.trade.exitIdx, entry) : entry;
    const steps = view.marks
      .flatMap((m) => (m.type === "step" ? [{ id: m.id, n: m.n, caption: (m.caption ?? "").trim(), index: Math.floor(m.i1) }] : []))
      .sort((a, b) => a.n - b.n || a.index - b.index)
      .map(({ index, ...step }) => ({ ...step, late: own && index > entry ? (index - entry) / Math.max(1, exit - entry) : null }));
    return { id: view.id, tf: view.tf, candles: view.bars.length, held: exit - entry, steps };
  });
}

/** Seconds a card's candles take to come in when nothing hurries them */
const buildSeconds = (card: ReelCard, first: boolean) => (first ? 1.3 : 1.3 + REEL_CUT * 0.6) + Math.min(1.2, card.candles * 0.012);

function lateSteps(card: ReelCard, run: number, hit: number): ReelStep[] {
  return card.steps.flatMap((s) => (s.late === null ? [] : [{ id: s.id, n: s.n, caption: s.caption, at: s.late <= 1 ? run + (hit - run) * s.late : hit + 0.3 + (s.late - 1) * 0.5, late: true }]));
}

/**
 * The film paced by itself. Every part has a least length (a step, the time to read what it says); what is left of the
 * length asked for is shared out, most of it to the trade running. With many steps the film runs longer than asked.
 */
function autoPlan(cards: readonly ReelCard[], seconds: number): ReelPlan {
  const last = cards.length - 1;
  const parts = cards.map((card, i) => {
    const own = i === last;
    const beats = card.steps.filter((s) => s.late === null).map((s) => beatSeconds(s.caption));
    const build = { least: i === 0 ? 1.1 : 1.1 + REEL_CUT * 0.6, weight: own ? 2.5 : 2 };
    // A card with no steps holds long enough for the frame round the next card's stretch to be seen
    const hold = own ? { least: 1.4, weight: 1.2 } : { least: beats.length ? 0.3 : 1.1, weight: 0.6 };
    const run = own ? { least: 1.8, weight: 4 } : { least: 0, weight: 0 };
    return { beats, build, hold, run, least: build.least + beats.reduce((a, b) => a + b, 0) + hold.least + run.least + (own ? ARM : 0), weight: build.weight + hold.weight + run.weight };
  });
  const least = parts.reduce((a, p) => a + p.least, 0);
  const body = Math.max(seconds - REEL_FINALE, least);
  const unit = (body - least) / parts.reduce((a, p) => a + p.weight, 0);
  const scenes: ReelScene[] = [];
  const stops: ReelStop[] = [];
  let at = 0;
  cards.forEach((card, i) => {
    const part = parts[i];
    const own = i === last;
    const built = at + part.build.least + part.build.weight * unit;
    let beat = built;
    const steps: ReelStep[] = [];
    card.steps
      .filter((s) => s.late === null)
      .forEach((s, k) => {
        steps.push({ id: s.id, n: s.n, caption: s.caption, at: beat, late: false });
        stops.push({ at: beat, kind: "step", scene: i, step: k });
        beat += part.beats[k];
      });
    if (!own) {
      const cut = beat + part.hold.least + part.hold.weight * unit;
      scenes.push({ card: card.id, kind: "context", start: at, built, steps, cut, end: cut + REEL_CUT, fill: cut, run: cut, hit: cut });
      stops.push({ at: cut, kind: "cut", scene: i });
      at = cut;
      return;
    }
    const fill = beat;
    const run = fill + ARM;
    const hit = run + part.run.least + part.run.weight * unit;
    const end = hit + part.hold.least + part.hold.weight * unit;
    scenes.push({ card: card.id, kind: "entry", start: at, built, steps: [...steps, ...lateSteps(card, run, hit)], cut: end, end, fill, run, hit });
    stops.push({ at: fill, kind: "fill", scene: i }, { at: end, kind: "finale", scene: i });
    at = end;
  });
  return { seconds: at + REEL_FINALE, scenes, finale: { start: at, end: at + REEL_FINALE }, stops };
}

/**
 * The film paced by a voice take. Its presses, in order, are the film's stops: each step of a card, then the zoom into
 * the next card; on the trade's card each step up to the entry, then the trade going in, and once it is out the result
 * card. Candles come in and the trade runs at their own pace between presses. A stop with no press (the story changed
 * since the take, or the take ended first) follows at its own pace; while the take is still being recorded it waits.
 */
function voicedPlan(cards: readonly ReelCard[], voice: VoiceCuts): ReelPlan {
  const last = cards.length - 1;
  const scenes: ReelScene[] = [];
  const stops: ReelStop[] = [];
  let used = 0;
  let prev = 0;
  /** The next stop's moment: its press, never sooner than `least` after `from`; with none, `pace` after it, or waiting */
  const take = (from: number, least: number, pace: number): number => {
    const pressed = used < voice.cuts.length ? voice.cuts[used] : null;
    used++;
    if (from >= REEL_WAIT) return from;
    if (pressed !== null) return Math.max(pressed, from + least);
    return voice.open ? REEL_WAIT : from + pace;
  };
  cards.forEach((card, i) => {
    const own = i === last;
    const start = prev;
    const build = buildSeconds(card, i === 0);
    const held = card.steps.filter((s) => s.late === null);
    const steps: ReelStep[] = [];
    // The first stop of the scene: its first step, else what ends it
    let at = take(start, 0.6, build + (held.length ? 0.4 : 1.5));
    const built = Math.min(start + build, Math.max(start + 0.4, at - 0.1));
    held.forEach((s, k) => {
      steps.push({ id: s.id, n: s.n, caption: s.caption, at, late: false });
      stops.push({ at, kind: "step", scene: i, step: k });
      at = take(at, 0.4, beatSeconds(s.caption) + (k === held.length - 1 ? 0.3 : 0));
    });
    if (!own) {
      scenes.push({ card: card.id, kind: "context", start, built, steps, cut: at, end: at + REEL_CUT, fill: at, run: at, hit: at });
      stops.push({ at, kind: "cut", scene: i });
      prev = at;
      return;
    }
    const fill = at;
    const run = fill + ARM;
    const hit = run + clamp(card.held * 0.14, 2.6, 6);
    const pressed = used < voice.cuts.length ? voice.cuts[used] : null;
    used++;
    // The result card: at its press once the trade is out, else under the voice's last words; while recording it waits
    const end = fill >= REEL_WAIT ? fill : pressed !== null ? Math.max(pressed, hit + 0.8) : voice.open ? REEL_WAIT : Math.max(hit + 1.4, voice.seconds - 2.2);
    scenes.push({ card: card.id, kind: "entry", start, built, steps: [...steps, ...lateSteps(card, run, hit)], cut: end, end, fill, run, hit });
    stops.push({ at: fill, kind: "fill", scene: i }, { at: end, kind: "finale", scene: i });
    prev = end;
  });
  const finaleEnd = prev >= REEL_WAIT ? prev : Math.max(prev + REEL_FINALE, voice.open ? 0 : voice.seconds + 0.2);
  return { seconds: finaleEnd, scenes, finale: { start: prev, end: finaleEnd }, stops };
}

/** The scenes in time: paced by a voice take's presses when there is one, else by itself over about `seconds` */
export function planReel(cards: readonly ReelCard[], seconds: number, voice?: VoiceCuts | null): ReelPlan {
  return voice ? voicedPlan(cards, voice) : autoPlan(cards, seconds);
}

/** The stop the film is waiting at, or will come to next: what the next press does */
export function nextStop(plan: ReelPlan, t: number): ReelStop | null {
  return plan.stops.find((stop) => stop.at > t) ?? null;
}

/** How much of a scene's candles are in: every scene starts part built, the film's first and those zoomed into */
const grown = (first: boolean, share: number) => {
  const opening = first ? REEL_OPENING : REEL_ARRIVING;
  return opening + (1 - opening) * share;
};
/** When the rest of a scene's candles start coming in: at once in the first, a little into the zoom that brings it in after */
const buildFrom = (scene: ReelScene, first: boolean) => scene.start + (first ? 0.3 : REEL_CUT * 0.35);
const headIn = (scene: ReelScene, t: number, first: boolean) => (first ? 1 : seg(t, scene.start + REEL_CUT * 0.3, scene.start + REEL_CUT));
/** A slow push in while a scene is on, whatever it waits for */
const drift = (scene: ReelScene, t: number) => 1 + 0.03 * clamp((t - scene.start) / 9, 0, 1);

/** How far in each of a scene's steps is, by its mark's id: none before the film reaches it */
export function stepAlphas(scene: ReelScene, t: number): Record<string, number> {
  const alphas: Record<string, number> = {};
  for (const step of scene.steps) alphas[step.id] = seg(t, step.at, step.at + 0.35);
  return alphas;
}

/** The step the film is on, how far its words are in (0 to 1) and its mark's ring (0 to 1, once); null between steps */
export function captionAt(scene: ReelScene, t: number): { step: ReelStep; p: number; pulse: number } | null {
  const order = [...scene.steps].sort((a, b) => a.at - b.at);
  let k = -1;
  order.forEach((step, i) => {
    if (t >= step.at) k = i;
  });
  if (k < 0) return null;
  const step = order[k];
  const next = order[k + 1];
  // Its words stay until the next step, until the scene moves on, or a few seconds for one passed while the trade runs
  const until = step.late ? Math.min(next ? next.at : Infinity, step.at + 3.4) : next && !next.late ? next.at : scene.kind === "entry" ? scene.fill + 0.1 : scene.cut + 0.2;
  if (t >= until) return null;
  return { step, p: seg(t, step.at, step.at + 0.3) * (1 - seg(t, until - 0.25, until)), pulse: seg(t, step.at, step.at + 0.9) };
}

export interface ContextState {
  headP: number;
  /** Candles shown, running on a little past the last so the marks at the right edge arrive */
  reveal: number;
  drift: number;
  /** 0 to 1 as it zooms into the next card */
  cut: number;
  /** 0 to 1: the frame round the stretch the next card shows, before the zoom */
  frame: number;
}

/** What a context card shows at a moment */
export function contextState(scene: ReelScene, candles: number, t: number, first: boolean): ContextState {
  const settled = scene.steps.length ? scene.steps[scene.steps.length - 1].at : scene.built;
  // The frame comes up a second before the zoom, or a moment after the last step while a press is waited for
  const from = Math.max(settled + 0.5, Math.min(scene.cut - 1, settled + 2.2));
  const cut = seg(t, scene.cut, scene.end);
  return {
    headP: headIn(scene, t, first),
    reveal: candles * grown(first, seg(t, buildFrom(scene, first), scene.built)) + 7 * seg(t, scene.built, scene.built + 0.5),
    drift: drift(scene, t),
    cut,
    frame: seg(t, from, from + 0.4) * (1 - seg(cut, 0.35, 0.8)),
  };
}

export interface EntryState {
  zoom: number;
  headP: number;
  reveal: number;
  /** The entry's candle as it is drawn now: as it stood at the fill until the trade runs, then finishing */
  entryBar: Bar | null;
  boxP: number;
  tagsP: number;
  /** The path is drawn, and while the trade runs where it ends */
  path: boolean;
  live: { index: number; price: number } | null;
  /** The price the trade stands at, and its R (null with no stop to count against) */
  price: number;
  liveR: number | null;
  /** 0 to 1: the fill's rings, the gauge, the hit's burst, the result's count */
  rings: number;
  gauge: number;
  burst: number;
  hit: boolean;
  share: number;
  resultP: number;
}

/** What the trade's card shows at a moment: built to the fill, the trade running candle by candle, then the result */
export function entryState(scene: ReelScene, view: Pick<CardView, "bars" | "trade">, t: number, first: boolean): EntryState {
  const { fill, run, hit } = scene;
  const trade = view.trade;
  const n = view.bars.length;
  const entryIdx = trade ? trade.entryIdx : n - 1;
  const exitIdx = trade ? Math.max(trade.exitIdx, entryIdx) : n - 1;
  // To the fill's candle as it stood at the fill (14 Dec 2026: it was built whole, so it printed what came after the
  // entry before the trade showed); once the trade runs it finishes, then the rest come to the exit's
  const built = (entryIdx + 1) * grown(first, seg(t, buildFrom(scene, first), scene.built));
  const whole = trade ? view.bars[entryIdx] : undefined;
  const atFill = whole && trade ? (trade.atFill ?? { ...whole, high: Math.max(whole.open, trade.entry), low: Math.min(whole.open, trade.entry), close: trade.entry }) : null;
  const units = exitIdx - entryIdx + 1;
  const u = units * seg(t, run, hit);
  const finish = clamp(u, 0, 1);
  const reveal = t < run || !trade ? built : entryIdx + 1 + Math.max(0, u - 1);
  let entryBar: Bar | null = null;
  if (whole && atFill) {
    const close = atFill.close + (whole.close - atFill.close) * finish;
    entryBar = {
      ...whole,
      close,
      high: Math.max(whole.open, close, atFill.high + (whole.high - atFill.high) * finish),
      low: Math.min(whole.open, close, atFill.low + (whole.low - atFill.low) * finish),
    };
  }
  const out = t >= hit;
  const k = Math.min(n - 1, Math.floor(reveal));
  const part = clamp(reveal - k, 0, 1);
  let price = trade ? trade.entry : 0;
  let index = entryIdx;
  if (trade && t > run) {
    if (!out && u < 1 && atFill) {
      // The entry's candle finishing: from the fill on to its close, or to the exit when the trade ends in it
      price = atFill.close + ((exitIdx === entryIdx ? trade.exit : whole!.close) - atFill.close) * finish;
      index = entryIdx;
    } else if (out || reveal >= exitIdx + 1) {
      price = trade.exit;
      index = exitIdx;
    } else if (part <= 0) {
      price = k > 0 ? view.bars[k - 1].close : trade.entry;
      index = Math.max(entryIdx, k - 1);
    } else {
      // The candle forming: on its way from its open to its close, or to the exit on the trade's last candle
      const bar = view.bars[k];
      price = bar.open + ((k === exitIdx ? trade.exit : bar.close) - bar.open) * part;
      index = k;
    }
  }
  const risk = trade && trade.stop !== null ? Math.abs(trade.entry - trade.stop) : 0;
  return {
    zoom: drift(scene, t) + 0.035 * Math.sin(Math.PI * seg(t, fill, fill + 0.5)),
    headP: headIn(scene, t, first),
    reveal,
    entryBar,
    boxP: seg(t, fill + 0.1, fill + 0.7),
    tagsP: seg(t, fill + 0.15, fill + 1.0),
    path: t >= fill + 0.3,
    live: trade && !out && t >= fill + 0.3 ? { index, price } : null,
    price,
    liveR: trade && risk > 0 ? ((trade.side === "long" ? 1 : -1) * (price - trade.entry)) / risk : null,
    rings: seg(t, fill, fill + 1.1),
    gauge: seg(t, fill + 0.3, fill + 0.9) * (1 - seg(t, hit, hit + 0.4)),
    burst: seg(t, hit, hit + 1.0),
    hit: out,
    share: 1 - Math.pow(1 - seg(t, hit, hit + 0.8), 3),
    resultP: seg(t, hit, hit + 0.5),
  };
}

/** The scene on screen at a moment (the later of two while one zooms into the next), for the player's list */
export function sceneAt(plan: ReelPlan, t: number): number {
  let index = 0;
  plan.scenes.forEach((scene, i) => {
    if (t >= scene.start) index = i;
  });
  return t >= plan.finale.start ? plan.scenes.length : index;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The zoom from one card into the next: the stretch of the first card's plot the next card shows (`from`, in pixels)
 * grows to fill the next card's plot (`to`), the two cards moving as one so the next comes up exactly where its
 * candles were. Gives each card's scale, the point of each that is pinned, and where on the canvas that pin sits.
 */
export function zoomCut(from: Rect, to: Rect, p: number): { out: number; into: number; at: [number, number]; outPin: [number, number]; inPin: [number, number]; outAlpha: number; inAlpha: number } {
  const c = clamp(p, 0, 1);
  const e = c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
  // How far it zooms: the smaller of the two ways the stretch fits the plot, so nothing of it is pushed off the card
  const whole = clamp(Math.min(to.w / from.w, to.h / from.h), 1.4, 14);
  const out = Math.pow(whole, e);
  const outPin: [number, number] = [from.x + from.w / 2, from.y + from.h / 2];
  const inPin: [number, number] = [to.x + to.w / 2, to.y + to.h / 2];
  return {
    out,
    into: out / whole,
    at: [outPin[0] + (inPin[0] - outPin[0]) * e, outPin[1] + (inPin[1] - outPin[1]) * e],
    outPin,
    inPin,
    outAlpha: 1 - seg(e, 0.5, 0.95),
    inAlpha: seg(e, 0.2, 0.8),
  };
}
