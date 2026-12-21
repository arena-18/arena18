"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { HistorySource } from "@/lib/market/replayHistory";
import { markupSession } from "./markupSession";
import { formatPrice, getSymbol, type SymbolInfo } from "@/lib/market/symbols";
import { barWallClock, formatClock } from "@/lib/market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import { usePersistentStore } from "@/lib/persistentStore";
import {
  CARD_TIMEFRAMES,
  cardBars,
  cardGeometry,
  cardView,
  beforeCard,
  cardCandles,
  fillCandle,
  defaultCards,
  entryTimeframe,
  showsTool,
  storyCards,
  storyTimeframes,
  FORMATS,
  hitMark,
  indexAt,
  indexOf,
  isBox,
  isSpan,
  MARK_NAMES,
  moveMark,
  newCard,
  newId,
  nextStep,
  paneBoxes,
  panWindow,
  pointAt,
  QUICK_LABELS,
  resultText,
  scaledRange,
  shiftedRange,
  straightened,
  stretchedRange,
  STYLE_NAMES,
  tfLabel,
  THEMES,
  timeAt,
  TONES,
  toneColor,
  tradeFits,
  windowFor,
  withParts,
  xAt,
  xOf,
  yOf,
  zoomWindow,
  type Anchor,
  type CardParts,
  type CardStyle,
  type CardView,
  type Mark,
  type MarkPart,
  type MarkType,
  type Measure,
  type PriceRange,
  type ShareCard,
  type ShareLook,
  type ShareTrade,
  type Tone,
  type ViewMark,
} from "@/lib/share/card";
import type { OtherMarket } from "@/lib/share/smt";
import { ComparePanel, paintPanes, paneLines, pspBox, pspMark, readOf, smtMark, useCompare, useOthers, type Compare, type PaneLine } from "./ComparePanel";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { download } from "./exportVideo";
import { paintCard } from "./paintCard";
import { ReplayTab } from "./ReplayTab";
import { Chips, fileStem, FORMAT_OPTIONS, Group, showFor, Switch, useShareFonts } from "./shareParts";
import { saveCards, shareCards, shareLook, useShareMinutes, shareLegs } from "./shareStore";

// The Share Studio (8 Dec 2026): a finished trade as clean cards for social media, marked up after the fact, and a
// replay of them as a short video. A card is the trade on one timeframe; the marks on it are kept by time and price,
// so they stay on their candles however the card is zoomed or reshaped. Cards save themselves.

/** The PSP tool makes a zone, boxed round the candle clicked */
type Tool = "select" | MarkType | "psp";

const TOOLS: { id: Tool; name: string; key: string; hint: string; icon: ReactNode }[] = [
  { id: "select", name: "Select", key: "V", hint: "Pick, move and resize what is on the card. Drag an empty spot to pan.", icon: <path d="M4 2.5v10l2.8-2.6 1.9 4 1.6-.8-1.9-3.9H12z" /> },
  { id: "line", name: "Line", key: "L", hint: "Drag from one candle to another, or click then click. Hold Shift for a straight line.", icon: <path d="M3 13 13 3" /> },
  { id: "arrow", name: "Arrow", key: "A", hint: "Drag from where it starts to where it points.", icon: <path d="M3 13 13 3M7.5 3H13v5.5" /> },
  { id: "level", name: "Level", key: "H", hint: "Click a candle: a level from there to the right edge.", icon: <path d="M2 8h12M2 8l0 0" strokeDasharray="2.5 2" /> },
  { id: "zone", name: "Zone", key: "R", hint: "Drag corner to corner: a gap, a range, a block.", icon: <rect x="2.5" y="4.5" width="11" height="7" rx="1" /> },
  { id: "half", name: "Halfway", key: "M", hint: "Drag from one end of a range to the other: its middle, with the half you started in shaded.", icon: <><rect x="2.5" y="3.5" width="11" height="9" rx="1" strokeDasharray="2 2" /><path d="M2.5 8h11" /></> },
  { id: "measure", name: "Measure", key: "D", hint: "Drag from one price to another: the move in points, ticks and R.", icon: <path d="M8 3v10M5 3h6M5 13h6" /> },
  { id: "text", name: "Text", key: "T", hint: "Click where the words go, then type them on the right.", icon: <path d="M3.5 4h9M8 4v9" /> },
  { id: "psp", name: "PSP", key: "P", hint: "Click a candle: an amber box round it, from its high to its low, named PSP. With the SMT check open it names the markets that closed the other way.", icon: <><path d="M8 2v12" /><rect x="5.5" y="5" width="5" height="6" rx=".5" /><rect x="2.5" y="3.5" width="11" height="9" rx="1.5" strokeDasharray="2 2" /></> },
  { id: "step", name: "Step", key: "N", hint: "Click a candle to number it: 1, 2, 3 for the story's order.", icon: <><circle cx="8" cy="8" r="5.5" /><path d="M7 6l1.2-.8V11" /></> },
];

const STYLE_OPTIONS = (Object.keys(STYLE_NAMES) as CardStyle[]).map((value) => ({ value, name: STYLE_NAMES[value] }));
const MEASURES: { value: Measure; name: string }[] = [
  { value: "r", name: "R" },
  { value: "ticks", name: "Ticks" },
  { value: "usd", name: "$" },
];

/** What a new mark of each kind starts as; the tone and weight last given to that kind after */
const START: Record<MarkType, Partial<Mark>> = {
  line: { tone: "ink", weight: 2 },
  arrow: { tone: "ink", weight: 2 },
  level: { tone: "ink", weight: 2, dash: true },
  zone: { tone: "blue" },
  half: { tone: "ink", weight: 2 },
  measure: { tone: "ink", weight: 2 },
  text: { tone: "ink", label: "Text" },
  step: { tone: "ink" },
};

export interface ShareStudioProps {
  trade: ShareTrade;
  /**
   * A Risk-Sync idea's legs, each as a trade of its own (15 Dec 2026, asked for: the video showing L1 or L2 alone). With
   * them the studio offers the idea as one trade or a leg; the cards and what is drawn on them stay the same
   */
  legs?: { slot: number; trade: ShareTrade }[];
  /** Where the trade's candles come from, and whether those prices are the simulator's */
  source: HistorySource;
  simulated: boolean;
  onClose(): void;
}

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
};

export function ShareStudio({ trade: idea, legs = [], source, simulated, onClose }: ShareStudioProps) {
  const look = usePersistentStore(shareLook);
  // The idea as one trade, or one of its legs: its own entry, stop, exit and result, on the same cards (kept under the
  // idea's id, so the marks drawn stay whichever is shown)
  const legPicked = usePersistentStore(shareLegs).byTrade[idea.id];
  const leg = legs.find((l) => l.slot === legPicked) ?? null;
  const trade = useMemo(() => (leg ? { ...leg.trade, id: idea.id } : idea), [leg, idea]);
  const showLeg = (slot: number | null) =>
    shareLegs.set((book) => {
      const { [idea.id]: _was, ...rest } = book.byTrade;
      return { byTrade: slot === null ? rest : { ...rest, [idea.id]: slot } };
    });
  const info = getSymbol(trade.symbol);
  const fonts = useShareFonts();
  // The candles are the idea's, whichever leg is shown: no reload on a switch
  const { minutes, error } = useShareMinutes(idea.symbol, idea.entryTime, source);
  const [tab, setTab] = useState<"cards" | "replay">("cards");
  const [cards, setCards] = useState<ShareCard[]>(() => {
    const saved = shareCards.get().byTrade[idea.id];
    return saved?.length ? saved : defaultCards(idea);
  });
  const [activeId, setActiveId] = useState(() => cards[cards.length - 1].id);
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // A found SMT pointed at in the SMT check, shown faintly on the card, and the moment under the pointer for its minis
  const [pointed, setPointed] = useState<string | null>(null);
  // Full screen (21 Dec 2026, asked for "extra space so i can mark the chart well"): the panels at the right and the
  // strip of cards put away, so the card or the bench takes the window, and the browser's own full screen asked for
  // (the whole page, so nothing the studio opens is left behind it). Where the browser says no, the panels still go.
  const [full, setFull] = useState(false);
  const tookScreen = useRef(false);
  const fullScreen = useCallback((on: boolean) => {
    setFull(on);
    if (on) {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().then(() => (tookScreen.current = true), () => undefined);
    } else if (tookScreen.current) {
      tookScreen.current = false;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    }
  }, []);
  useEffect(() => {
    // Esc in the browser's full screen never reaches the page: leaving it there brings the panels back too
    const onChange = () => {
      if (document.fullscreenElement || !tookScreen.current) return;
      tookScreen.current = false;
      setFull(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (tookScreen.current && document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  // The cards as they stand, ahead of the next render, so quick pointer moves build on each other
  const latest = useRef(cards);
  const dirty = useRef(false);
  const history = useRef<{ past: ShareCard[][]; future: ShareCard[][] }>({ past: [], future: [] });
  const [, redraw] = useState(0);

  const remember = useCallback(() => {
    const h = history.current;
    h.past.push(latest.current);
    if (h.past.length > 120) h.past.shift();
    h.future = [];
  }, []);
  const put = useCallback(
    (next: ShareCard[], record = true) => {
      if (record) remember();
      dirty.current = true;
      latest.current = next;
      setCards(next);
    },
    [remember],
  );
  const step = useCallback((back: boolean) => {
    const h = history.current;
    const next = back ? h.past.pop() : h.future.pop();
    if (!next) return;
    (back ? h.future : h.past).push(latest.current);
    dirty.current = true;
    latest.current = next;
    setCards(next);
    setSelected(null);
    redraw((n) => n + 1);
  }, []);

  // Saved a moment after the last change, and as the studio closes
  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => saveCards(trade.id, cards), 300);
    return () => clearTimeout(timer);
  }, [cards, trade.id]);
  useEffect(
    () => () => {
      if (dirty.current) saveCards(trade.id, latest.current);
    },
    [trade.id],
  );

  // Mark up on chart (markupSession.ts): the Trade page replays this trade's day, and what is saved there comes back
  // as cards here. Only where the charts' prices are the trade's kind, real or simulated
  const router = useRouter();
  const feedState = useFeedStatus().state;
  const canMarkUp = simulated !== (feedState === "live" || feedState === "reconnecting");
  const markUp = () => {
    saveCards(trade.id, latest.current);
    dirty.current = false;
    markupSession.start(idea, source, simulated);
    router.push("/");
  };

  const card = cards.find((c) => c.id === activeId) ?? cards[cards.length - 1];
  const own = card.id === cards[cards.length - 1].id;
  const updateCard = useCallback((id: string, change: (card: ShareCard) => ShareCard, record = true) => put(latest.current.map((c) => (c.id === id ? change(c) : c)), record), [put]);
  const updateMark = useCallback((id: string, change: (mark: Mark) => Mark, record = true) => updateCard(card.id, (c) => ({ ...c, marks: c.marks.map((m) => (m.id === id ? change(m) : m)) }), record), [card.id, updateCard]);

  // Cards of other markets (saved from the chart while comparing them, markup.ts) are drawn from those markets' minutes
  const otherKey = [...new Set(cards.map((c) => c.symbol).filter((s): s is string => !!s && s !== idea.symbol))].sort().join(",");
  const otherMarkets = useMemo(() => (otherKey ? otherKey.split(",") : []), [otherKey]);
  const otherMinutes = useOthers(otherMarkets, idea.entryTime, source);
  // Each card's candles, kept by its window so a mark being dragged builds none again
  const barCache = useRef<{ minutes: Bar[] | null; others: Record<string, Bar[]> | null; map: Map<string, { bars: Bar[]; room: number; atFill: Bar | null }> }>({ minutes: null, others: null, map: new Map() });
  const views = useMemo(() => {
    const cache = barCache.current;
    if (cache.minutes !== minutes || cache.others !== otherMinutes) barCache.current = { minutes, others: otherMinutes, map: new Map() };
    const map = barCache.current.map;
    return cards.map((c) => {
      const elsewhere = !!c.symbol && c.symbol !== idea.symbol;
      const from = elsewhere ? (otherMinutes[c.symbol!] ?? null) : minutes;
      const key = `${elsewhere ? c.symbol : ""}:${c.timeframe}:${c.from}:${c.to}:${c.before ? "b" : ""}:${c.until ?? ""}`;
      let held = map.get(key);
      if (!held) {
        // Another market's card is never cut by the trade's own fill, only at its moment
        const cut = elsewhere ? { ...c, before: undefined } : c;
        held = from ? { ...cardCandles(from, cut, trade), atFill: elsewhere || c.before ? null : fillCandle(from, c, trade) } : { bars: [], room: 0, atFill: null };
        if (map.size > 300) map.clear();
        map.set(key, held);
      }
      // Every card is handed the others, for the marks shown on every card
      return cardView(c, held.bars, trade, elsewhere ? getSymbol(c.symbol!) : info, look, simulated, held.room, cards, held.atFill);
    });
  }, [cards, minutes, otherMinutes, idea.symbol, trade, info, look, simulated]);
  const view = views[cards.indexOf(card)] ?? views[views.length - 1];
  // The tick of the card worked on: another market's on its own card
  const tickNow = useRef(view.info.tickSize);
  tickNow.current = view.info.tickSize;
  const fits = useMemo(() => !minutes || tradeFits(minutes, trade, info.tickSize), [minutes, trade, info.tickSize]);

  // The style last given to each kind of mark, for the next of that kind
  const styles = useRef<Record<MarkType, Partial<Mark>>>({ ...START });
  const mark = card.marks.find((m) => m.id === selected) ?? null;
  // The SMT and PSP check: the other markets over this card's candles, what was found, and what is pointed at
  const compare = useCompare(!!look.compare && tab === "cards", view.symbol, idea.entryTime, source, card, view.bars);
  const read = useMemo(() => readOf(mark, view.bars, card.timeframe, compare.others), [mark, view.bars, card.timeframe, compare.others]);
  const pointedSmt = compare.finds.find((f) => f.id === pointed) ?? null;
  const pointedPsp = compare.psps.find((f) => f.id === pointed) ?? null;
  const ghost = useMemo(
    () => (pointedSmt ? smtMark(pointedSmt) : pointedPsp ? pspMark(pointedPsp, card.timeframe) : null),
    [pointedSmt, pointedPsp, card.timeframe],
  );
  const lines = useMemo(() => paneLines(pointedSmt, read), [pointedSmt, read]);
  const bench = useMemo(() => (look.compare && compare.others.length ? { compare, lines } : null), [look.compare, compare, lines]);
  const restyle = (change: Partial<Mark>) => {
    if (!mark) return;
    const keep: Partial<Mark> = {};
    if ("tone" in change) keep.tone = change.tone;
    if ("weight" in change) keep.weight = change.weight;
    if ("dash" in change) keep.dash = change.dash;
    styles.current[mark.type] = { ...styles.current[mark.type], ...keep };
    updateMark(mark.id, (m) => ({ ...m, ...change }) as Mark);
  };
  const removeMark = useCallback(
    (id: string) => {
      updateCard(card.id, (c) => ({ ...c, marks: c.marks.filter((m) => m.id !== id) }));
      setSelected(null);
    },
    [card.id, updateCard],
  );
  const duplicate = useCallback(
    (m: Mark) => {
      const span = timeframeSeconds(card.timeframe) * 3;
      const copy = { ...m, id: newId("m"), a: { ...m.a, t: m.a.t + span }, ...("b" in m ? { b: { ...m.b, t: m.b.t + span } } : {}), ...(m.type === "step" ? { n: nextStep(card.marks) } : {}) } as Mark;
      updateCard(card.id, (c) => ({ ...c, marks: [...c.marks, copy] }));
      setSelected(copy.id);
    },
    [card.id, card.marks, card.timeframe, updateCard],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) {
        if (event.key === "Escape") (event.target as HTMLElement).blur();
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "z") {
        event.preventDefault();
        return step(!event.shiftKey);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (adding) return setAdding(false);
        if (selected) return setSelected(null);
        if (tool !== "select") return setTool("select");
        if (full) return fullScreen(false);
        return onClose();
      }
      if (tab !== "cards") return;
      const current = latest.current.find((c) => c.id === card.id)?.marks.find((m) => m.id === selected);
      if (meta && event.key.toLowerCase() === "d" && current) {
        event.preventDefault();
        return duplicate(current);
      }
      if (meta || event.altKey) return;
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        return shareLook.set((was) => ({ ...was, compare: !was.compare }));
      }
      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        return fullScreen(!full);
      }
      if ((event.key === "Delete" || event.key === "Backspace") && current) {
        event.preventDefault();
        return removeMark(current.id);
      }
      if (current && event.key.startsWith("Arrow")) {
        event.preventDefault();
        const many = event.shiftKey ? 10 : 1;
        const dt = (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0) * timeframeSeconds(card.timeframe) * many;
        const dp = (event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0) * tickNow.current * many;
        return updateMark(current.id, (m) => moveMark(m, "body", { t: dt, p: dp }, { t: 0, p: 0 }));
      }
      const picked = TOOLS.find((t) => t.key.toLowerCase() === event.key.toLowerCase());
      if (picked) {
        event.preventDefault();
        setTool(picked.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [adding, card.id, card.timeframe, duplicate, full, fullScreen, onClose, removeMark, selected, step, tab, tool, updateMark]);

  const setLook = (change: Partial<ShareLook>) => shareLook.set((was) => ({ ...was, ...change }));
  /** Shows or hides a part of the position tool on this card alone */
  const setParts = (change: Partial<CardParts>) => updateCard(card.id, (c) => ({ ...c, parts: withParts(c, change, look, !showsTool(c.timeframe, trade)) }));

  /** The card as a picture, at twice its size so it stays sharp once an app scales it */
  const render = (v: CardView, isOwn: boolean): HTMLCanvasElement => {
    const format = FORMATS[look.format];
    const canvas = document.createElement("canvas");
    canvas.width = format.w * 2;
    canvas.height = format.h * 2;
    paintCard(canvas.getContext("2d")!, canvas.width, canvas.height, v, THEMES[look.style], showFor(look, v, isOwn));
    return canvas;
  };
  const blobOf = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not make the picture"))), "image/png"));
  const say = (words: string) => {
    setSaid(words);
    setTimeout(() => setSaid((was) => (was === words ? null : was)), 2500);
  };
  const copy = async () => {
    try {
      // The picture is handed over as a promise inside the click, as Safari asks
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blobOf(render(view, own)) })]);
      say("Copied");
    } catch {
      say("Could not copy. Use Download.");
    }
  };
  const save = async (which: "one" | "all") => {
    const list = which === "one" ? [view] : views;
    for (const v of list) {
      download(await blobOf(render(v, v.id === views[views.length - 1].id)), `${fileStem(v)}${list.length > 1 ? `-${views.indexOf(v) + 1}` : ""}.png`);
      if (list.length > 1) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    say(list.length > 1 ? `Saved ${list.length} cards` : "Saved");
  };

  const addCard = (timeframe: Timeframe) => {
    const fresh = newCard(trade, timeframe);
    const list = latest.current;
    put([...list.slice(0, -1), fresh, list[list.length - 1]]);
    setActiveId(fresh.id);
    setSelected(null);
    setAdding(false);
  };
  /** A before card beside the trade's own: the same candles stopped at the entry, for a before and after pair */
  const addBefore = () => {
    const list = latest.current;
    const fresh = beforeCard(trade, list[list.length - 1]);
    put([...list.slice(0, -1), fresh, list[list.length - 1]]);
    setActiveId(fresh.id);
    setSelected(null);
    setAdding(false);
  };
  /** The higher timeframes first, each zooming into the next, down to the trade */
  const buildStory = () => {
    const next = storyCards(trade, latest.current);
    const added = next.length - latest.current.length;
    put(next);
    setActiveId(next[0].id);
    setSelected(null);
    setAdding(false);
    say(added ? `Added ${added} higher timeframe ${added === 1 ? "card" : "cards"}` : "Cards put in order, highest timeframe first");
  };
  const removeCard = (id: string) => {
    const list = latest.current;
    if (list.length < 2 || id === list[list.length - 1].id) return;
    const at = list.findIndex((c) => c.id === id);
    put(list.filter((c) => c.id !== id));
    if (activeId === id) setActiveId(list[at + 1]?.id ?? list[at - 1].id);
  };
  const moveCard = (id: string, by: -1 | 1) => {
    const list = [...latest.current];
    const at = list.findIndex((c) => c.id === id);
    const to = at + by;
    // The trade's own card stays last
    if (at < 0 || to < 0 || to >= list.length - 1 || at === list.length - 1) return;
    [list[at], list[to]] = [list[to], list[at]];
    put(list);
  };

  // Every card plays, in the strip's order; a card stopped at the entry plays as it stood then
  const film = views;
  const playable = film.every((v) => v.bars.length > 1) && !!film[film.length - 1]?.trade;
  const storyReady = storyTimeframes(cards[cards.length - 1].timeframe).every((tf) => cards.some((c) => !c.before && c.timeframe === tf));
  const h = history.current;

  return (
    <div role="dialog" aria-modal="true" aria-label="Share studio" className="fixed inset-0 z-50 flex flex-col bg-bg text-text">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line px-4">
        <span className="text-sm font-semibold">Share</span>
        <span className="tabular truncate font-mono text-xs text-muted">
          {trade.symbol} {trade.side} · {resultText(trade, info, look.measure)} · {view.date}
        </span>
        {legs.length > 0 && (
          <div role="group" aria-label="Show the idea or one leg" className="flex shrink-0 rounded-lg bg-surface-2 p-0.5" title="The cards and the video show the idea as one trade, or one leg alone: its own entry, stop, exit and result">
            {[null, ...legs.map((l) => l.slot)].map((slot) => (
              <button
                key={slot ?? "idea"}
                type="button"
                aria-pressed={(leg?.slot ?? null) === slot}
                onClick={() => showLeg(slot)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${(leg?.slot ?? null) === slot ? "bg-surface shadow-sm" : "text-muted hover:text-text"}`}
              >
                {slot === null ? "Idea" : `L${slot}`}
              </button>
            ))}
          </div>
        )}
        <div role="tablist" className="mx-auto flex rounded-lg bg-surface-2 p-0.5">
          {(["cards", "replay"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-md px-4 py-1 text-xs font-medium ${tab === id ? "bg-surface shadow-sm" : "text-muted hover:text-text"}`}>
              {id === "cards" ? "Cards" : "Replay"}
            </button>
          ))}
        </div>
        {said && (
          <span role="status" className="text-xs text-muted">
            {said}
          </span>
        )}
        {tab === "cards" && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canMarkUp}
              title={
                canMarkUp
                  ? "Opens the Trade page on this trade's day: switch markets and timeframes, draw, and save what the chart shows as cards here"
                  : simulated
                    ? "This trade was taken on simulated prices and the charts are on live ones now, so its day cannot be shown there"
                    : "This trade was taken on real prices and the charts are on simulated ones now, so its day cannot be shown there"
              }
              onClick={markUp}
              className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-text disabled:opacity-50"
            >
              Mark up on chart
            </button>
            <button
              type="button"
              aria-pressed={!!look.compare}
              title="Check the other markets of this one's group for SMTs over the card's candles (S)"
              onClick={() => setLook({ compare: !look.compare })}
              className={`mr-2 rounded-md px-2.5 py-1 text-xs ${look.compare ? "bg-accent text-accent-text" : "border border-line hover:border-text"}`}
            >
              SMT · PSP check
            </button>
            <button type="button" onClick={copy} disabled={!minutes} className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-text disabled:opacity-50">
              Copy
            </button>
            <button type="button" onClick={() => save("one")} disabled={!minutes} className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-text disabled:opacity-50">
              Download
            </button>
            {views.length > 1 && (
              <button type="button" onClick={() => save("all")} disabled={!minutes} className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-text disabled:opacity-50">
                All {views.length}
              </button>
            )}
          </div>
        )}
        {tab === "cards" && (
          <button
            type="button"
            aria-pressed={full}
            aria-label={full ? "Leave full screen" : "Full screen"}
            title={full ? "Bring the panels back (F or Esc)" : "Full screen: the panels put away, for room to mark the chart (F)"}
            onClick={() => fullScreen(!full)}
            className={`flex h-7 w-7 items-center justify-center rounded-md ${full ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {full ? <path d="M6 2.5V6H2.5M10 2.5V6h3.5M6 13.5V10H2.5M10 13.5V10h3.5" /> : <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" />}
            </svg>
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close the share studio" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:text-text">
          ×
        </button>
      </header>

      {error ? (
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted">{error}</div>
      ) : !minutes ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">Loading the trade's candles…</div>
      ) : tab === "replay" ? (
        playable ? (
          <ReplayTab views={film} look={look} fonts={fonts} trade={trade.id} />
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted">The last card has to show the trade for the replay to play it out. Open it under Cards and press Fit to trade.</div>
        )
      ) : (
        <>
          {!fits && (
            <p className="border-b border-line bg-surface-2 px-4 py-1.5 text-xs text-muted">
              These candles do not hold this trade's prices: it was taken on other prices than the feed gives now (simulated against real). The cards will not line up.
            </p>
          )}
          <div className="flex min-h-0 flex-1">
            <div role="toolbar" aria-label="Tools" aria-orientation="vertical" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={tool === t.id}
                  title={`${t.name} (${t.key})`}
                  onClick={() => setTool(t.id)}
                  className={`flex h-9 w-9 items-center justify-center rounded-md ${tool === t.id ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {t.icon}
                  </svg>
                </button>
              ))}
              <div className="my-1 h-px w-6 bg-line" />
              <button type="button" title="Undo (⌘Z)" aria-label="Undo" disabled={!h.past.length} onClick={() => step(true)} className="flex h-9 w-9 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text disabled:opacity-30">
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5.5 3 2.5 6l3 3M2.5 6H9a4 4 0 0 1 0 8H6" />
                </svg>
              </button>
              <button type="button" title="Redo (⇧⌘Z)" aria-label="Redo" disabled={!h.future.length} onClick={() => step(false)} className="flex h-9 w-9 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text disabled:opacity-30">
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10.5 3l3 3-3 3M13.5 6H7a4 4 0 0 0 0 8h3" />
                </svg>
              </button>
            </div>

            <Stage
              key={card.id}
              card={card}
              view={view}
              own={own}
              look={look}
              info={view.info}
              fonts={fonts}
              tool={tool}
              selected={selected}
              hint={TOOLS.find((t) => t.id === tool)!.hint}
              startOf={(type) => styles.current[type]}
              onSelect={setSelected}
              onTool={setTool}
              onCard={(change, record) => updateCard(card.id, change, record)}
              onRemember={remember}
              ghost={look.compare ? ghost : null}
              bench={bench}
              symbol={view.symbol}
            />

            {look.compare && !full && (
              <ComparePanel
                symbol={view.symbol}
                card={card}
                compare={compare}
                read={read}
                pointed={pointed}
                onPoint={setPointed}
                onAdd={(found) => {
                  const added = { ...found, id: newId("m") } as Mark;
                  updateCard(card.id, (c) => ({ ...c, marks: [...c.marks, added] }));
                  setSelected(added.id);
                }}
                onName={(label, tone) => restyle({ label, tone })}
                onClose={() => setLook({ compare: false })}
              />
            )}

            <aside className={`w-72 shrink-0 flex-col overflow-y-auto border-l border-line bg-surface ${full ? "hidden" : "flex"}`}>
              {mark ? (
                <Group
                  title={MARK_NAMES[mark.type]}
                  aside={
                    <button type="button" onClick={() => setSelected(null)} className="text-xs text-muted hover:text-text">
                      Done
                    </button>
                  }
                >
                  {mark.type === "step" && (
                    <>
                      <textarea
                        key={mark.id}
                        autoFocus
                        rows={3}
                        value={mark.caption ?? ""}
                        onChange={(e) => restyle({ caption: e.target.value || undefined } as Partial<Mark>)}
                        placeholder="What the replay says at this step"
                        aria-label="What the replay says at this step"
                        className="resize-none rounded-md border border-line bg-bg px-2 py-1.5 text-xs leading-snug outline-none focus:border-text"
                      />
                      <input
                        value={mark.label ?? ""}
                        onChange={(e) => restyle({ label: e.target.value || undefined })}
                        placeholder="A name beside its number (optional)"
                        aria-label="A name beside its number"
                        className="rounded-md border border-line bg-bg px-2 py-1.5 text-xs outline-none focus:border-text"
                      />
                      <p className="text-[11px] leading-snug text-muted">The replay stops on each step in number order and shows its words under the chart. Steps after the entry pass with their candle as the trade runs.</p>
                    </>
                  )}
                  {mark.type !== "step" && (
                    <>
                      <input
                        key={mark.id}
                        autoFocus={mark.type === "text"}
                        onFocus={(e) => mark.type === "text" && e.target.select()}
                        value={mark.label ?? ""}
                        onChange={(e) => restyle({ label: e.target.value || undefined })}
                        placeholder={mark.type === "text" ? "Words" : "Name (optional)"}
                        aria-label="Its words"
                        className="rounded-md border border-line bg-bg px-2 py-1.5 text-xs outline-none focus:border-text"
                      />
                      <div className="flex flex-wrap gap-1">
                        {QUICK_LABELS.map((name) => (
                          <button key={name} type="button" onClick={() => restyle({ label: mark.label === name ? undefined : name })} className={`rounded px-1.5 py-0.5 text-[11px] ${mark.label === name ? "bg-accent text-accent-text" : "border border-line text-muted hover:text-text"}`}>
                            {name}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Colour">
                    {TONES.map((tone: Tone) => (
                      <button
                        key={tone}
                        type="button"
                        role="radio"
                        aria-checked={(mark.tone ?? "ink") === tone}
                        aria-label={tone}
                        title={tone}
                        onClick={() => restyle({ tone })}
                        className={`h-6 w-6 rounded-full border-2 ${(mark.tone ?? "ink") === tone ? "border-text" : "border-transparent"}`}
                      >
                        <span className="block h-full w-full rounded-full border border-line" style={{ background: toneColor(tone, THEMES[look.style]) }} />
                      </button>
                    ))}
                  </div>
                  {mark.type !== "zone" && mark.type !== "step" && (
                    <div className="flex items-center justify-between gap-2">
                      <Chips
                        label={mark.type === "text" ? "Size" : "Thickness"}
                        options={
                          mark.type === "text"
                            ? [
                                { value: 1, name: "Small" },
                                { value: 2, name: "Medium" },
                                { value: 3, name: "Large" },
                              ]
                            : [
                                { value: 1, name: "Thin" },
                                { value: 2, name: "Medium" },
                                { value: 3, name: "Bold" },
                              ]
                        }
                        value={mark.weight ?? 2}
                        onChange={(weight) => restyle({ weight: weight as 1 | 2 | 3 })}
                      />
                    </div>
                  )}
                  {mark.type !== "text" && mark.type !== "step" && (
                    <Switch on={!!mark.dash} onChange={(dash) => restyle({ dash })}>
                      Dashed
                    </Switch>
                  )}
                  {isBox(mark.type) && "extend" in mark && (
                    <Switch on={!!mark.extend} onChange={(extend) => restyle({ extend } as Partial<Mark>)}>
                      Carry to the right edge
                    </Switch>
                  )}
                  {mark.type === "zone" && <p className="text-[11px] leading-snug text-muted">Drag a side to change its width or height alone, a corner for both.</p>}
                  {mark.type === "half" && (
                    <Switch on={!!mark.flip} onChange={(flip) => restyle({ flip } as Partial<Mark>)}>
                      Shade the other half
                    </Switch>
                  )}
                  {mark.type === "line" && (
                    <>
                      <Switch on={!!mark.extend} onChange={(extend) => restyle({ extend } as Partial<Mark>)}>
                        Run on to the right edge
                      </Switch>
                      <button
                        type="button"
                        disabled={mark.a.p === mark.b.p}
                        onClick={() => updateMark(mark.id, (m) => ("b" in m ? { ...m, b: { ...m.b, p: m.a.p } } : m))}
                        title="Puts its second end at its first end's price. While drawing, hold Shift for the same."
                        className="self-start rounded-md border border-line px-2 py-1 text-xs hover:border-text disabled:opacity-50"
                      >
                        {mark.a.p === mark.b.p ? "Level" : "Make it level"}
                      </button>
                    </>
                  )}
                  {mark.type === "step" && (
                    <Switch on={!!mark.below} onChange={(below) => restyle({ below } as Partial<Mark>)}>
                      Under its candle
                    </Switch>
                  )}
                  {mark.type !== "step" && cards.length > 1 && (
                    <Switch on={!!mark.everywhere} onChange={(everywhere) => restyle({ everywhere: everywhere || undefined })}>
                      On every card
                    </Switch>
                  )}
                  {mark.everywhere && <p className="text-[11px] leading-snug text-muted">Drawn on each card where its time and price fall on it. It is changed here, on the card it was drawn on.</p>}
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => duplicate(mark)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                      Duplicate
                    </button>
                    <button type="button" onClick={() => removeMark(mark.id)} className="rounded-md border border-line px-2 py-1 text-xs text-loss hover:border-loss">
                      Delete
                    </button>
                  </div>
                </Group>
              ) : (
                <>
                  <Group title={own ? "This card · the trade" : card.before ? "This card · before" : "This card · context"}>
                    <input value={card.title} onChange={(e) => updateCard(card.id, (c) => ({ ...c, title: e.target.value }))} placeholder="Title" aria-label="Title" className="rounded-md border border-line bg-bg px-2 py-1.5 text-xs outline-none focus:border-text" />
                    <input value={card.sub} onChange={(e) => updateCard(card.id, (c) => ({ ...c, sub: e.target.value }))} placeholder="A line under it (optional)" aria-label="Line under the title" className="rounded-md border border-line bg-bg px-2 py-1.5 text-xs outline-none focus:border-text" />
                    <span className="text-xs text-muted">Timeframe</span>
                    <Chips label="Timeframe" options={CARD_TIMEFRAMES.map((value) => ({ value, name: tfLabel(value) }))} value={card.timeframe} onChange={(timeframe) => updateCard(card.id, (c) => ({ ...c, timeframe, ...windowFor(trade, timeframe) }))} />
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => updateCard(card.id, (c) => ({ ...c, ...windowFor(trade, c.timeframe) }))} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                        Fit to trade
                      </button>
                      <button type="button" aria-label="Fewer candles" title="Zoom in" onClick={() => updateCard(card.id, (c) => ({ ...c, ...zoomWindow(c, (c.from + c.to) / 2, 0.8) }))} className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-text">
                        +
                      </button>
                      <button type="button" aria-label="More candles" title="Zoom out" onClick={() => updateCard(card.id, (c) => ({ ...c, ...zoomWindow(c, (c.from + c.to) / 2, 1.25) }))} className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-text">
                        −
                      </button>
                      <span className="tabular ml-auto font-mono text-[11px] text-muted">{view.bars.length} candles</span>
                    </div>
                    {!own && !view.other && (
                      <>
                        <Switch on={!!card.before} onChange={(before) => updateCard(card.id, (c) => ({ ...c, before: before || undefined }))}>
                          Candles stop at the entry
                        </Switch>
                        {card.before && <p className="text-[11px] leading-snug text-muted">Nothing after the trade went in is shown: the plan, no result. Good for a before and after pair, or a higher timeframe as it stood at the entry.</p>}
                      </>
                    )}
                    {view.other && <p className="border-t border-line pt-2 text-[11px] leading-snug text-muted">A card of {view.symbol}, saved from the chart: the trade was taken on {trade.symbol}, so nothing of it is drawn here.</p>}
                    {!view.other && <span className="border-t border-line pt-2 text-xs text-muted">Position tool on this card</span>}
                    {!view.other && !showsTool(card.timeframe, trade) && (
                      <p className="text-[11px] leading-snug text-muted">Off unless switched on here: this card is not on the trade's entry timeframe, {tfLabel(entryTimeframe(trade))}.</p>
                    )}
                    {!view.other && (
                      <Switch on={view.parts.box} onChange={(box) => setParts({ box })}>
                        Risk and reward
                      </Switch>
                    )}
                    {!view.other && (own || card.before) && (
                      <Switch on={view.parts.tags} onChange={(tags) => setParts({ tags })}>
                        Price tags
                      </Switch>
                    )}
                    {own && (
                      <Switch on={view.parts.path} onChange={(path) => setParts({ path })}>
                        Path to the exit
                      </Switch>
                    )}
                  </Group>
                  <Group title="Look · every card">
                    <Chips label="Style" options={STYLE_OPTIONS} value={look.style} onChange={(style) => setLook({ style })} />
                    <Chips label="Shape" options={FORMAT_OPTIONS} value={look.format} onChange={(format) => setLook({ format })} />
                    <span className="text-xs text-muted">Result in</span>
                    <Chips label="Result in" options={MEASURES} value={look.measure} onChange={(measure) => setLook({ measure })} />
                    <Switch on={look.date} onChange={(date) => setLook({ date })}>
                      Date
                    </Switch>
                    <input value={look.handle} onChange={(e) => setLook({ handle: e.target.value })} placeholder="@yourhandle" aria-label="Your handle" className="rounded-md border border-line bg-bg px-2 py-1.5 text-xs outline-none focus:border-text" />
                  </Group>
                  <Group title="Keys">
                    <p className="text-xs leading-relaxed text-muted">
                      V L A H R M D T P N pick a tool, S opens the SMT check, F is full screen. Ends catch a candle's open, high, low or close; hold ⌘ to place freely, Shift for a straight line. Scroll to zoom, drag an empty spot to pan. ⌫ deletes, ⌘D
                      duplicates, ⌘Z undoes, arrows nudge.
                    </p>
                  </Group>
                </>
              )}
            </aside>
          </div>

          <div className={`h-28 shrink-0 items-center gap-2 overflow-x-auto border-t border-line bg-surface px-3 ${full ? "hidden" : "flex"}`} aria-label="The story: cards in the order they play">
            {views.map((v, i) => {
              const last = i === views.length - 1;
              return (
                <div key={v.id} className={`group relative shrink-0 rounded-md border-2 ${v.id === card.id ? "border-text" : "border-transparent hover:border-line"}`}>
                  <button type="button" onClick={() => (setActiveId(v.id), setSelected(null))} aria-label={`Card ${i + 1}, ${v.other ? `${v.symbol} ` : ""}${v.tf}${last ? ", the trade" : v.before ? ", before the entry" : ""}`} aria-current={v.id === card.id} className="block">
                    <Thumb view={v} look={look} own={last} fonts={fonts} />
                  </button>
                  <span className="pointer-events-none absolute bottom-0.5 left-1 rounded bg-bg/80 px-1 font-mono text-[10px]">
                    {i + 1} · {v.other ? `${v.symbol} ` : ""}
                    {v.tf}
                    {last ? " · trade" : v.before ? " · before" : ""}
                  </span>
                  {!last && (
                    <div className="absolute right-0.5 top-0.5 hidden gap-0.5 group-hover:flex group-focus-within:flex">
                      {i > 0 && (
                        <button type="button" onClick={() => moveCard(v.id, -1)} aria-label="Move earlier" className="rounded bg-bg/90 px-1 text-[10px] hover:bg-bg">
                          ‹
                        </button>
                      )}
                      {i < views.length - 2 && (
                        <button type="button" onClick={() => moveCard(v.id, 1)} aria-label="Move later" className="rounded bg-bg/90 px-1 text-[10px] hover:bg-bg">
                          ›
                        </button>
                      )}
                      <button type="button" onClick={() => removeCard(v.id)} aria-label="Remove this card" className="rounded bg-bg/90 px-1 text-[10px] hover:bg-bg">
                        ×
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {adding ? (
              <div className="flex shrink-0 flex-col gap-1.5 rounded-md border border-line p-2">
                <span className="text-[11px] text-muted">A context card on</span>
                <Chips label="Timeframe of the new card" options={CARD_TIMEFRAMES.map((value) => ({ value, name: tfLabel(value) }))} value={"" as Timeframe} onChange={addCard} />
                <button type="button" onClick={addBefore} className="self-start rounded-md border border-line px-2 py-1 text-[11px] hover:border-text">
                  Or a before card: the trade's candles, stopped at the entry
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setAdding(true)} className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-md border border-dashed border-line text-xs text-muted hover:border-text hover:text-text">
                <span className="text-lg leading-none">+</span>
                Card
              </button>
            )}
            <div className="ml-auto flex max-w-64 shrink-0 flex-col items-start gap-1.5">
              <button
                type="button"
                onClick={buildStory}
                title={`Adds a card for each of ${storyTimeframes(cards[cards.length - 1].timeframe).map(tfLabel).join(", ")} that is not there yet and puts the cards highest timeframe first, so the replay zooms in from each to the next`}
                className={`rounded-md px-2.5 py-1 text-xs ${storyReady ? "border border-line hover:border-text" : "bg-accent font-medium text-accent-text"}`}
              >
                {storyReady ? "Put in story order" : "Build the story"}
              </button>
              <p className="text-[11px] leading-snug text-muted">The replay starts on the first card and zooms into each next one, down to the trade.</p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Thumb({ view, look, own, fonts }: { view: CardView; look: ShareLook; own: boolean; fonts: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const format = FORMATS[look.format];
  const h = 168;
  const w = Math.round((h * format.w) / format.h);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) paintCard(ctx, w, h, view, THEMES[look.style], { ...showFor(look, view, own), show: { ...showFor(look, view, own).show, marks: true } });
  }, [view, look, own, w, fonts]);
  return <canvas ref={ref} width={w} height={h} className="block rounded-sm" style={{ width: w / 2, height: h / 2 }} />;
}

interface StageProps {
  card: ShareCard;
  view: CardView;
  own: boolean;
  look: ShareLook;
  info: SymbolInfo;
  fonts: number;
  tool: Tool;
  selected: string | null;
  hint: string;
  startOf(type: MarkType): Partial<Mark>;
  onSelect(id: string | null): void;
  onTool(tool: Tool): void;
  onCard(change: (card: ShareCard) => ShareCard, record?: boolean): void;
  onRemember(): void;
  /** A mark offered by the SMT and PSP check, shown faintly while it is pointed at */
  ghost: Mark | null;
  /**
   * The check's bench: this market's candles wide, with no card round them, and the other markets stacked under them
   * on the same columns. Null shows the card itself.
   */
  bench: { compare: Compare; lines: Record<string, PaneLine[]> } | null;
  symbol: string;
}

/** The bench's scale: its canvas is twice the size it is shown, so 1 draws the card's 19px words at about 10 */
const BENCH_SCALE = 1;
/** The share of the bench's height this market's candles take, by how many markets are under them */
const BENCH_SHARE = [1, 0.6, 0.48, 0.42];

const CURSORS: Partial<Record<MarkPart, string>> = { body: "move", at: "ew-resize", bt: "ew-resize", ap: "ns-resize", bp: "ns-resize" };

type Drag =
  | { kind: "mark"; id: string; part: MarkPart; from: Anchor; start: Mark; moved: boolean }
  | { kind: "pan"; x: number; y: number; from: number; to: number; moved: boolean; pane: Pane | null; byHand: boolean; way: "time" | "price" | "both" | null }
  | { kind: "scale"; y: number; pane: Pane }
  | { kind: "draw"; x: number; y: number };

/** A market's pane in the bench, on its canvas: where its prices run (the top price's y and the height to the bottom one's) and the prices shown */
interface Pane {
  market: string;
  y: number;
  h: number;
  range: PriceRange;
}

const NO_MARKETS: OtherMarket[] = [];
/** A drag in the bench goes the way it first moves this far (canvas pixels, two a screen pixel) */
const PAN_START = 12;

/** The card being worked on: painted, and drawn on with the pointer */
function Stage({ card, view, own, look, info, fonts, tool, selected, hint, startOf, onSelect, onTool, onCard, onRemember, ghost, bench, symbol }: StageProps) {
  const format = FORMATS[look.format];
  const wrap = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const panes = useRef<HTMLCanvasElement | null>(null);
  const [box, setBox] = useState({ w: 900, h: 640 });
  // The candle the crosshair is on, in the bench
  const [cross, setCross] = useState<number | null>(null);
  const others = bench?.compare.others ?? NO_MARKETS;
  const count = Math.min(3, others.length);
  const benched = !!bench;
  // Each market's price scale once set by hand, by its symbol (card.ts PriceRange): the bench alone, never the card
  const [ranges, setRanges] = useState<Record<string, PriceRange>>({});
  // The pointer is over a price scale: the bench's own, or one of the panes under it
  const [onScale, setOnScale] = useState<"own" | "panes" | null>(null);
  // The bench is as wide as the stage; the card is fitted inside it
  const benchW = Math.max(320, box.w - 32);
  const benchH = Math.max(160, Math.floor((box.h - 44) * BENCH_SHARE[count]));
  const paneH = bench ? Math.max(70, Math.floor(((box.h - 44) * (1 - BENCH_SHARE[count])) / count)) : 0;
  const W = bench ? benchW * 2 : format.w;
  const H = bench ? benchH * 2 : format.h;
  const fit = bench ? 0.5 : Math.max(0.05, Math.min((box.w - 48) / W, (box.h - 64) / H, 1));
  const bare = bench ? BENCH_SCALE : undefined;
  const [draft, setDraft] = useState<Mark | null>(null);
  const [caught, setCaught] = useState<{ index: number; price: number } | null>(null);
  const [hovered, setHovered] = useState<{ id: string; part: MarkPart } | null>(null);
  const drag = useRef<Drag | null>(null);
  const wheeled = useRef(0);
  const ownRange = benched ? (ranges[symbol] ?? null) : null;
  const g = useMemo(() => cardGeometry(view, W, H, bare, ownRange), [view, W, H, bare, ownRange]);
  const panesH = paneH * count * 2;
  // Right of the candles is each pane's price scale
  const scaleX = g.plot.x + g.plot.w + 6 * g.s;
  const ownPane = (): Pane => ({ market: symbol, y: g.plot.y, h: g.plot.h, range: { lo: g.lo, hi: g.hi } });
  const otherPane = (y: number): Pane | null => {
    const found = paneBoxes(panesH, g.s, others.slice(0, count), ranges).find((b) => y >= b.top && y < b.top + b.each);
    return found ? { market: found.symbol, y: found.y, h: found.h, range: found.range } : null;
  };
  /** Sets a market's prices by hand: never fewer than four ticks of them */
  const setRange = (market: string, next: PriceRange) => {
    if (!Number.isFinite(next.lo) || !Number.isFinite(next.hi) || next.hi - next.lo < getSymbol(market).tickSize * 4) return;
    setRanges((was) => ({ ...was, [market]: next }));
  };
  /** Back to fitting its candles, as a double click on the chart's price scale */
  const fitAgain = (market: string) => setRanges(({ [market]: _was, ...rest }) => rest);
  /** A point of the canvas a pointer event is on, in that canvas's own pixels */
  const onCanvas = (event: { clientX: number; clientY: number; currentTarget: EventTarget }) => {
    const el = event.currentTarget as HTMLCanvasElement;
    const rect = el.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) * el.width) / rect.width, y: ((event.clientY - rect.top) * el.height) / rect.height };
  };
  /**
   * A drag on an empty spot. On the card it pans the candles. In the bench it is the chart's: a pane still fitting its
   * candles goes the way the drag first moves, sideways through time or up and down through its prices (which sets its
   * scale by hand); one already set by hand moves both ways at once.
   */
  const panTo = (d: Extract<Drag, { kind: "pan" }>, x: number, y: number) => {
    const dx = x - d.x;
    const dy = y - d.y;
    if (!d.way) {
      if (!d.pane) {
        if (Math.abs(dx) / g.slot < 0.5) return;
        d.way = "time";
      } else {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < PAN_START) return;
        d.way = d.byHand ? "both" : Math.abs(dy) > Math.abs(dx) ? "price" : "time";
      }
      if (d.way !== "price") onRemember();
    }
    d.moved = true;
    if (d.way !== "price") onCard((c) => ({ ...c, ...panWindow({ from: d.from, to: d.to, timeframe: c.timeframe }, -dx / g.slot) }), false);
    if (d.way !== "time" && d.pane) setRange(d.pane.market, shiftedRange(d.pane.range, (dy / d.pane.h) * (d.pane.range.hi - d.pane.range.lo)));
  };
  const scaleTo = (d: Extract<Drag, { kind: "scale" }>, y: number) => setRange(d.pane.market, stretchedRange(d.pane.range, d.pane.h, d.y - d.pane.y, y - d.pane.y));

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setBox((was) => (was.w === el.clientWidth && was.h === el.clientHeight ? was : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A tool put down takes its half-drawn mark with it
  useEffect(() => {
    setDraft(null);
    setCaught(null);
  }, [tool]);

  const placed = (mark: Mark | null): ViewMark | null => {
    if (!mark) return null;
    const i1 = indexAt(view.bars, card.timeframe, mark.a.t);
    const b = "b" in mark ? mark.b : mark.a;
    return { ...mark, i1, p1: mark.a.p, i2: indexAt(view.bars, card.timeframe, b.t), p2: b.p };
  };
  const draftView = useMemo(() => placed(draft), [draft, view.bars, card.timeframe]); // eslint-disable-line react-hooks/exhaustive-deps
  const ghostView = useMemo(() => placed(ghost), [ghost, view.bars, card.timeframe]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    // In the bench, a dot under each candle some market closed the other way on
    const ticks = bench ? bench.compare.splits.flatMap((against, index) => (against.length ? [{ index, color: PSP_DOT }] : [])) : undefined;
    paintCard(ctx, W, H, view, THEMES[look.style], { ...showFor(look, view, own), selected, hovered: hovered?.id ?? null, draft: draftView, ghost: ghostView, caught, bare, ticks, prices: ownRange });
  }, [view, look, own, W, H, selected, hovered, draftView, ghostView, caught, fonts, bare, bench, ownRange]);

  useEffect(() => {
    const ctx = panes.current?.getContext("2d");
    if (!ctx || !bench) return;
    paintPanes(ctx, W, panesH, g, view.bars, card.timeframe, THEMES[look.style], others.slice(0, count), bench.lines, bench.compare.splits, ranges);
  }, [bench, W, paneH, count, g, view.bars, card.timeframe, look.style, fonts, ranges]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The candle column under a pointer, on this market's canvas or the panes under it */
  const columnAt = (event: { clientX: number; currentTarget: Element }): number | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    const column = Math.floor((((event.clientX - rect.left) * W) / rect.width - g.plot.x) / g.slot);
    return column >= 0 && column < view.bars.length ? column : null;
  };

  const at = (event: { clientX: number; clientY: number }) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: ((event.clientX - box.left) * W) / box.width, y: ((event.clientY - box.top) * H) / box.height };
  };
  const point = (x: number, y: number, free: boolean) => pointAt(view, g, x, y, card.timeframe, info.tickSize, free);
  // How near a press counts as on a mark: about 11 pixels on screen, however small the card is shown
  const grab = Math.max(16 * g.s, 11 / fit);
  /**
   * A line's or arrow's moving end, held straight from its other end: level or upright with Shift, and level by itself
   * once it is nearly level (not while ⌘ places it freely)
   */
  const held = (type: MarkType, fixed: Anchor, to: Anchor, x: number, y: number, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): Anchor => {
    if (type !== "line" && type !== "arrow") return to;
    const fx = xAt(g, indexAt(view.bars, card.timeframe, fixed.t));
    return straightened(fixed, to, x - fx, y - yOf(g, fixed.p), event.shiftKey, event.metaKey || event.ctrlKey ? 0 : 9 * g.s);
  };
  /** The PSP box for the candle under an x on the card, or null off the candles */
  const pspAt = (x: number): Mark | null => {
    const index = Math.round(indexOf(g, x));
    const bar = view.bars[index];
    if (!bar) return null;
    return pspBox(newId("m"), bar, card.timeframe, bench?.compare.splits[index] ?? []);
  };
  const add = (mark: Mark) => {
    onCard((c) => ({ ...c, marks: [...c.marks, mark] }));
    onSelect(mark.id);
    onTool("select");
    setDraft(null);
    setCaught(null);
  };

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { x, y } = at(event);
    const free = event.metaKey || event.ctrlKey;
    // In the bench the prices at the right are the chart's price scale: dragged, they stretch the candles
    const overScale = benched && x >= scaleX;
    if (tool === "select") {
      const hit = hitMark(view.marks, g, x, y, selected, grab);
      if (hit) {
        onSelect(hit.id);
        const start = card.marks.find((m) => m.id === hit.id)!;
        drag.current = { kind: "mark", id: hit.id, part: hit.part, from: point(x, y, true).anchor, start, moved: false };
      } else if (overScale) {
        drag.current = { kind: "scale", y, pane: ownPane() };
      } else {
        onSelect(null);
        drag.current = { kind: "pan", x, y, from: card.from, to: card.to, moved: false, pane: benched ? ownPane() : null, byHand: !!ownRange, way: null };
      }
      return;
    }
    if (overScale) {
      drag.current = { kind: "scale", y, pane: ownPane() };
      return;
    }
    if (tool === "psp") {
      const box = pspAt(x);
      if (box) add(box);
      return;
    }
    const p = point(x, y, free);
    const base = { id: newId("m"), ...startOf(tool) };
    if (isSpan(tool)) {
      // A second click ends a mark begun with a click
      if (draft && "b" in draft) return add({ ...draft, b: held(draft.type, draft.a, p.anchor, x, y, event) });
      setDraft({ ...base, type: tool, a: p.anchor, b: p.anchor } as Mark);
      drag.current = { kind: "draw", x, y };
    } else if (tool === "level") add({ ...base, type: "level", a: p.anchor } as Mark);
    else if (tool === "text") add({ ...base, type: "text", a: point(x, y, true).anchor } as Mark);
    else {
      // A number goes under a low and over a high
      const bar = view.bars[Math.max(0, Math.min(view.bars.length - 1, Math.round(p.index)))];
      add({ ...base, type: "step", a: p.anchor, n: nextStep(card.marks), below: bar ? p.anchor.p <= (bar.high + bar.low) / 2 : false } as Mark);
    }
  };

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (bench) setCross(columnAt(event));
    const { x, y } = at(event);
    const free = event.metaKey || event.ctrlKey;
    const d = drag.current;
    if (!d) {
      const overScale = benched && x >= scaleX;
      if (tool === "select") {
        const hit = hitMark(view.marks, g, x, y, selected, grab);
        setHovered((was) => (was?.id === hit?.id && was?.part === hit?.part ? was : hit));
        setOnScale(overScale && !hit ? "own" : null);
        return;
      }
      setOnScale(overScale ? "own" : null);
      if (overScale) return;
      if (tool === "psp") {
        // The box it would make, shown round the candle under the pointer
        setDraft(pspAt(x));
        return;
      }
      const p = point(x, y, free || tool === "text");
      const end = draft && "b" in draft ? held(draft.type, draft.a, p.anchor, x, y, event) : p.anchor;
      setCaught(p.caught && end.p === p.anchor.p ? { index: p.index, price: p.anchor.p } : null);
      if (draft && "b" in draft) setDraft({ ...draft, b: end });
      return;
    }
    if (d.kind === "draw") {
      const p = point(x, y, free);
      setDraft((was) => {
        if (!was || !("b" in was)) return was;
        const end = held(was.type, was.a, p.anchor, x, y, event);
        setCaught(p.caught && end.p === p.anchor.p ? { index: p.index, price: p.anchor.p } : null);
        return { ...was, b: end };
      });
      return;
    }
    if (d.kind === "scale") return scaleTo(d, y);
    if (d.kind === "pan") return panTo(d, x, y);
    if (!d.moved) onRemember();
    d.moved = true;
    const whole = d.part === "body";
    const p = point(x, y, whole || free);
    setCaught(!whole && p.caught ? { index: p.index, price: p.anchor.p } : null);
    // An end of a line or arrow is held straight from its other end
    const other = "b" in d.start ? (d.part === "a" ? d.start.b : d.part === "b" ? d.start.a : null) : null;
    const to = other ? held(d.start.type, other, p.anchor, x, y, event) : p.anchor;
    const next = moveMark(d.start, d.part, to, d.from);
    onCard((c) => ({ ...c, marks: c.marks.map((m) => (m.id === d.id ? next : m)) }), false);
  };

  const onUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "draw") {
      const { x, y } = at(event);
      // A drag ends the mark; a click leaves it open for the click that ends it
      if (Math.hypot(x - d.x, y - d.y) > 12 * g.s && draft && "b" in draft) add({ ...draft, b: held(draft.type, draft.a, point(x, y, event.metaKey || event.ctrlKey).anchor, x, y, event) });
      return;
    }
    setCaught(null);
  };

  // The wheel zooms about the candle under the pointer; sideways, or with Shift, it pans. In the bench it works over
  // the other markets too, and over a price scale, or with ⌥ held, it stretches that market's candles about the pointer
  useEffect(() => {
    const els = [canvas.current, benched ? panes.current : null].filter((el): el is HTMLCanvasElement => !!el);
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const el = event.currentTarget as HTMLCanvasElement;
      const { x, y } = onCanvas(event as WheelEvent & { currentTarget: EventTarget });
      const turn = Math.exp(Math.max(-60, Math.min(60, event.deltaY)) * 0.004);
      if (benched && (event.altKey || x >= scaleX)) {
        const pane = el === canvas.current ? ownPane() : otherPane(y);
        if (pane) setRange(pane.market, scaledRange(pane.range, pane.range.hi - ((y - pane.y) / pane.h) * (pane.range.hi - pane.range.lo), turn));
        return;
      }
      const now = performance.now();
      if (now - wheeled.current > 700) onRemember();
      wheeled.current = now;
      const sideways = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (sideways) {
        const move = (event.shiftKey ? event.deltaY || event.deltaX : event.deltaX) / (g.slot * fit);
        onCard((c) => ({ ...c, ...panWindow(c, Math.abs(move) < 1 ? Math.sign(move) : move) }), false);
        return;
      }
      const about = timeAt(view.bars, card.timeframe, Math.max(0, Math.min(g.n, (x - g.plot.x) / g.slot)));
      onCard((c) => ({ ...c, ...zoomWindow(c, about, turn) }), false);
    };
    for (const el of els) el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      for (const el of els) el.removeEventListener("wheel", onWheel);
    };
  }, [W, card.timeframe, fit, g, onCard, onRemember, view.bars, benched, ranges, panesH, count, others]); // eslint-disable-line react-hooks/exhaustive-deps

  const pointer = onScale === "own" ? "ns-resize" : tool !== "select" ? "crosshair" : hovered ? (CURSORS[hovered.part] ?? "crosshair") : "grab";
  const surface = (
    <canvas
      ref={canvas}
      width={W}
      height={H}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={() => (setCross(null), setOnScale(null), !drag.current && (setHovered(null), tool === "psp" && setDraft(null), !draft && setCaught(null)))}
      onDoubleClick={(event) => benched && at(event).x >= scaleX && fitAgain(symbol)}
      aria-label={bench ? `${symbol}'s candles on ${view.tf}, to mark up. ${hint}` : `The ${view.tf} card. ${hint}`}
      className={`block touch-none ${bench ? "rounded-t-md" : "rounded-md shadow-lg"}`}
      style={{ width: W * fit, height: H * fit, cursor: pointer }}
    />
  );
  const words = <p className="h-4 text-[11px] text-muted">{draft ? "Click where it ends. Esc puts the tool down." : hint}</p>;
  // The same outer box either way, so what measures it stays on it
  const outer = "flex min-w-0 flex-1 flex-col items-center justify-center gap-2 bg-surface-2";
  if (!bench) {
    return (
      <div ref={wrap} className={outer}>
        {surface}
        {words}
      </div>
    );
  }
  const th = THEMES[look.style];
  const bar = cross === null ? null : view.bars[cross];
  const split = cross === null ? [] : (bench.compare.splits[cross] ?? []);
  return (
    <div ref={wrap} className={outer}>
      <div className="relative overflow-hidden rounded-md shadow-lg" style={{ width: benchW }}>
        {surface}
        <canvas
          ref={panes}
          width={W}
          height={panesH}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const { x, y } = onCanvas(event);
            const pane = otherPane(y);
            if (!pane) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = x >= scaleX ? { kind: "scale", y, pane } : { kind: "pan", x, y, from: card.from, to: card.to, moved: false, pane, byHand: pane.market in ranges, way: null };
          }}
          onPointerMove={(event) => {
            setCross(columnAt(event));
            const { x, y } = onCanvas(event);
            const d = drag.current;
            if (!d) return setOnScale(x >= scaleX ? "panes" : null);
            if (d.kind === "scale") scaleTo(d, y);
            else if (d.kind === "pan") panTo(d, x, y);
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onPointerLeave={() => (setCross(null), setOnScale(null))}
          onDoubleClick={(event) => {
            const { x, y } = onCanvas(event);
            const pane = otherPane(y);
            if (pane && x >= scaleX) fitAgain(pane.market);
          }}
          aria-label={`${others
            .slice(0, count)
            .map((o) => o.symbol)
            .join(", ")} on the same candles`}
          className="block touch-none"
          style={{ width: benchW, height: paneH * count, cursor: onScale === "panes" ? "ns-resize" : "crosshair" }}
        />
        {/* One line through the same candle on every market */}
        {cross !== null && <div aria-hidden="true" className="pointer-events-none absolute bottom-0 top-0 w-px" style={{ left: xOf(g, cross) * fit, background: th.ink, opacity: 0.45 }} />}
        <Readout top={6} name={symbol} bar={bar} info={info} theme={th} time={bar ? formatClock(barWallClock(bar.time, "1m")) : null} badge={split.length ? `PSP · ${split.join(" · ")}` : null} />
        {others.slice(0, count).map((other, k) => (
          <Readout
            key={other.symbol}
            top={benchH + k * paneH + 6}
            name={other.symbol}
            bar={bar ? (other.bars.find((b) => b.time === bar.time) ?? null) : null}
            info={getSymbol(other.symbol)}
            theme={th}
            time={null}
            badge={split.includes(other.symbol) ? "closed the other way" : null}
          />
        ))}
      </div>
      {words}
    </div>
  );
}

const PSP_DOT = "#f59e0b";

/** A market's name over its pane, and the candle under the crosshair: which way it closed, its high, low and close */
function Readout({ top, name, bar, info, theme, time, badge }: { top: number; name: string; bar: Bar | null; info: SymbolInfo; theme: (typeof THEMES)[CardStyle]; time: string | null; badge: string | null }) {
  const up = bar ? bar.close > bar.open : false;
  const down = bar ? bar.close < bar.open : false;
  return (
    <div className="pointer-events-none absolute left-2 flex items-center gap-2 rounded px-1.5 py-0.5 font-mono text-[11px]" style={{ top, background: theme.bg, color: theme.ink }}>
      <span className="font-sans font-semibold">{name}</span>
      {bar && (
        <>
          {time && <span style={{ color: theme.muted }}>{time}</span>}
          <span className="tabular" style={{ color: up ? theme.gain : down ? theme.loss : theme.muted }}>
            {up ? "▲ closed up" : down ? "▼ closed down" : "– level"}
          </span>
          <span className="tabular" style={{ color: theme.muted }}>
            H {formatPrice(bar.high, info)} · L {formatPrice(bar.low, info)} · C {formatPrice(bar.close, info)}
          </span>
        </>
      )}
      {bar && badge && (
        <span className="rounded px-1 font-sans text-[10px] font-semibold" style={{ background: PSP_DOT, color: "#111" }}>
          {badge}
        </span>
      )}
    </div>
  );
}
