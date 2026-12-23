"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoxLabels, PositionBox } from "@/components/chart/positionBox";
import type { ChartPhase, PriceAsk, TradeChart } from "@/components/chart/tradeChart";
import { openAlertDialog } from "@/components/alerts/Alerts";
import { DrawingKit } from "@/components/chart/DrawingKit";
import { newAlertId, useAlerts } from "@/lib/alerts/client";
import { lineTarget } from "@/lib/alerts/fromDrawing";
import { drawingsKey } from "@/lib/drawings/store";
import { preloadBars } from "@/lib/market/barBook";
import { groupContaining, PRESET_GROUPS } from "@/lib/market/marketGroup";
import { favouritesOf, keysOf, timeframeStore } from "@/lib/market/timeframeChoices";
import { setupShown, sizeOf, type ContractSize, type Setup } from "@/lib/market/setups";
import { changePane, countOf, linkPanes, panesFor, resizePanes, setupLayout, setupPanes, type Layout, type Link, type Pane } from "@/lib/market/workspace";
import { formatPrice, getSymbol, pnlForMove, roundToTick, SYMBOLS, type SymbolInfo } from "@/lib/market/symbols";
import { timeframeSeconds, type Bar, type Timeframe } from "@/lib/market/types";
import { usePersistentStore } from "@/lib/persistentStore";
import { currentBroker, loadAccounts, PAPER, selectAccount, useAccounts, useTrading } from "@/lib/broker/activeAccount";
import type { ManagedPlan } from "@/lib/broker/types";
import { getRuntime, useBrokerState } from "@/lib/runtime";
import { widensStop } from "@/lib/trading/liveKeeper";
import { newBox, startingStop, withPinnedTarget } from "@/lib/trading/boxDrag";
import { lossLimitBlock, type OpenTrade, type TradePlan } from "@/lib/trading/manageTrade";
import { formatMoney } from "@/lib/journal/stats";
import { addSize } from "@/lib/trading/scaling";
import { planStats, restingEntry } from "@/lib/trading/positionPlan";
import { betterContract, MICRO_OF, sizeOne } from "@/lib/trading/oneSize";
import { firmLimit } from "@/lib/risksync/firmLimits";
import { MINI_OF } from "@/lib/risksync/sizing";
import { accountSetups } from "@/lib/accounts/accountSetups";
import { PAPER_DEFAULT } from "@/lib/accounts/accounts";
import { soundFor, type Held } from "@/lib/trading/fillSound";
import { playFillSound } from "@/lib/sound";
import { HTF_DEFAULT } from "@/lib/htf/panels";
import type { PaneHooks } from "./ChartPane";
import { ChartGrid, useChartGrid, useWide } from "./chartGrid";
import { TimeframeBar } from "./TimeframeBar";
import { IndicatorMenu } from "./IndicatorMenu";
import { startLayoutKeeper } from "./layoutKeeper";
import { LayoutsMenu } from "./LayoutsMenu";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { DEFAULT_BUFFER, riskFor, setRiskFor, tradeSettings, type TradeSettings } from "./tradeSettings";
import { SetupsBar } from "./SetupsBar";
import { HOLD_TO_LOOK_MS, peekDown, peekUp, type Peek } from "./marketPeek";
import { useFitBar } from "./fitBar";
import { useLiveConfirm, useOneClick, setOneClick, type LiveAsk } from "./ConfirmLive";
import { OrderCard, orderWords, type BoxOrder } from "./OrderCard";
import { RiskSyncCard, type ArmBridge } from "./RiskSyncCard";
import { copyRoleOf, followerSizes, useCopier } from "@/lib/copy/client";
import { PriceMenu } from "./PriceMenu";
import { useRunReminder } from "./runReminder";
import { useRuleWatch } from "./ruleWatch";
import { dayNotes, todayTradeDate } from "@/lib/journal/days";
import { ReplayDesk, type ReplayLineActions } from "./ReplayDesk";
import { tradeReplay, useTradeReplay } from "./tradeReplay";
import { ReplayStrip } from "@/components/replay/ReplayStrip";
import { candleStep, usePlayback } from "@/components/replay/playback";
import { useMinutes } from "@/lib/market/minutes";
import { useKeptCatalog, useReplayMinutes, type HistorySource } from "@/lib/market/replayHistory";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { createPortal } from "react-dom";
import { OrderStrip, StripChoices, type StripButton, type StripState } from "./OrderStrip";
import { ideaMoves, tradeMoves, type Move, type TradeMoves } from "./tradeMoves";
import { groupIdeas, ideaResult } from "@/lib/risksync/ideaGroups";
import { AUTO_BE_CHOICES, autoBeName, rAt, type AutoBreakEven } from "@/lib/trading/manageTrade";
import { closeHalfQty, splitTarget, TRAIL_CHOICES } from "@/lib/trading/scaling";
import { AppBarEnd, PageLinks } from "@/components/AppShell";
import { Brand } from "@/components/Brand";
import { PanelTab, useSlideDefault, useSlidePanel } from "./slidePanel";
import { useTradePictures } from "./tradePictures";
import { chartFocus } from "./chartFocus";
import { closeAccountAsk, dragTitle, executionMarks, liveTradeBox, orderLines, PASS_KEY, passKey, passLines, priceChoices, readRiskSyncKey, riskSyncBoxes, riskSyncDragOthers, riskSyncDragTitle, riskSyncLines, tighterStop } from "./tradeLines";
import { isLive } from "@/lib/risksync/ideaGroups";
import { useRiskSyncIdeas } from "@/lib/risksync/client";
import type { Idea } from "@/lib/risksync/types";
import { riskSyncActions } from "@/lib/risksync/client";
import type { PassRead } from "@/lib/risksync/passLine";
import { fateRows, fatesShort, ideaStanding, movedNote, stopFates } from "@/lib/risksync/stopFates";
import { setFinishedVenue, toggleFinished, useFinishedTrades, withoutBoxed } from "./finishedTrades";
import { MarkupLead, MarkupPanel, MarkupTail } from "@/components/share/MarkupBar";
import { bringLiveDrawings, holdMarkup, markupReturn, markupScope, markupSession, markupStage, saveFromChart, unsaveCard, useMarkup } from "@/components/share/markupSession";
import { afterMoment, entryMoment } from "@/lib/share/markup";
import { useRouter } from "next/navigation";
import {
  takeOff,
  openResult,
  manageSettings,
  markBreakEven,
  moveStop,
  moveTarget,
  openTradeOf,
  patchPlan,
  setTrail,
  splitTargetNow,
  todayOf,
  tradePlans,
  useTradeKeeper,
} from "./tradeManager";


export { tradeSettings };

/** After a switch of account or market, the position read in this long is what was already there, not a fill */
const SOUND_SETTLE_MS = 3_000;

const known = (symbol: string) => SYMBOLS.some((s) => s.symbol === symbol);

const pnlFor = (info: SymbolInfo, trade: OpenTrade, level: number) => pnlForMove(info, trade.side, trade.avg, level, trade.qty);

/** A real account's trade as its server keeps it, read as a plan; one with no first stop has no R */
const planOfManaged = (m: ManagedPlan | undefined): TradePlan | undefined =>
  m && m.firstStop !== null ? { side: m.side, firstStop: m.firstStop, autoBe: m.autoBe, beDone: m.beDone, placedAt: m.placedAt, trail: m.trail } : undefined;

/**
 * The box as an order: contracts within the risk, the figures, and the kind of order that enters it. A box the open
 * trade's way is an add, sized so the whole trade loses no more than the risk at the box's stop, which becomes the
 * trade's one stop.
 */
/** How a new trade is sized on the account traded: its buffer and its firm's limits, in this market and in micros */
interface Sizer {
  buffer: number;
  cap: number | null;
  microCap: number | null;
}

/** `own`: the trader's own number of contracts in place of the size the risk gives, never past the account's limit */
function boxOrder(info: SymbolInfo, box: PositionBox, risk: number, last: number | null, trade: OpenTrade | null, sizer: Sizer, own: number | null = null): BoxOrder {
  const plan = { side: box.side, entry: box.entry, stop: box.stop, target: box.target };
  const type = box.market ? "market" : last === null ? "limit" : restingEntry(plan, last).type;
  if (trade && trade.side === box.side) {
    const add = addSize(info, trade, box.entry, box.stop, risk);
    // The whole trade stays within the account's limit, as it does within the risk
    const room = sizer.cap === null ? add.qty : Math.min(add.qty, Math.max(0, sizer.cap - trade.qty));
    const qty = own === null ? room : Math.min(room, Math.max(1, own));
    const stats = planStats(info, plan, Math.max(1, qty));
    const full = add.qty > 0 && room < 1 ? `${trade.qty} is already your account's limit` : null;
    return { box, qty, most: room, stats: { ...stats, problem: stats.problem ?? add.block ?? full }, type, add: { held: trade.qty, ...add, qty } };
  }
  // Closest to the risk within the buffer, held to the account's firm limit (8 Dec 2026), as Risk-Sync sizes an account
  const sized = sizeOne(info, plan, risk, sizer.buffer, sizer.cap);
  const most = Math.min(100, sizer.cap ?? 100);
  const qty = own === null ? Math.min(100, sized.qty) : Math.min(most, Math.max(1, own));
  return {
    box,
    qty,
    most,
    stats: planStats(info, plan, qty),
    type,
    ...(sized.capped && own === null ? { capped: qty } : {}),
    better: betterContract(info, plan, risk, sizer.buffer, sizer.microCap),
  };
}

/** What the pills on the box's lines say */
function labelsOf(info: SymbolInfo, order: BoxOrder): BoxLabels {
  const price = (value: number) => formatPrice(value, info);
  const { box, qty, stats } = order;
  const verb = order.add ? "ADD" : box.side === "long" ? "BUY" : "SELL";
  const kind = order.type === "market" ? "MKT" : order.type === "limit" ? "LMT" : "STP";
  const dollars = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
  return {
    entry: `${verb} ${kind}${qty > 0 ? ` ${qty}` : ""} · ${price(box.entry)}`,
    stop: `SL · −${dollars(stats.risk)}`,
    target: `TP · +${dollars(stats.reward)} · ${Number(stats.rr.toFixed(2))}R`,
  };
}

/** The charts as saved, read the same way everywhere: those the layout shows, each on a market the app knows */
function workspaceOf(s: TradeSettings): { panes: Pane[]; layout: Layout; active: number; link: Link } {
  const layout = s.layout ?? "1";
  const kept = (s.panes?.length ? s.panes : [{ symbol: s.symbol, timeframe: s.timeframe }]).map((p) => (known(p.symbol) ? p : { ...p, symbol: "MNQ" }));
  const panes = panesFor(kept, countOf(layout));
  return { panes, layout, active: Math.min(s.active ?? 0, panes.length - 1), link: s.link ?? "none" };
}

/** The charts changed: saved with the one worked on mirrored, which other pages read */
function saveWorkspace(change: (w: ReturnType<typeof workspaceOf>) => Partial<ReturnType<typeof workspaceOf>>) {
  tradeSettings.set((s) => {
    const was = workspaceOf(s);
    const next = { ...was, ...change(was) };
    const panes = panesFor(next.panes, countOf(next.layout));
    const active = Math.min(next.active, panes.length - 1);
    return { ...s, panes, layout: next.layout, active, link: next.link, symbol: panes[active].symbol, timeframe: panes[active].timeframe };
  });
}

/** The chart worked on shows another market or timeframe (with the link carrying it to the others) */
function setShown(patch: Partial<Pane>) {
  saveWorkspace((w) => ({ panes: changePane(w.panes, w.active, patch, w.link) }));
}

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** The engine's running trades, read only while Risk-Sync is switched on: the page draws them on every chart */
function RunningIdeas({ onRunning }: { onRunning(ideas: Idea[]): void }) {
  const view = useRiskSyncIdeas();
  const running = useMemo(() => view.ideas.filter(isLive), [view.ideas]);
  useEffect(() => onRunning(running), [running, onRunning]);
  useEffect(() => () => onRunning([]), [onRunning]);
  return null;
}

export function TradeScreen() {
  const settings = usePersistentStore(tradeSettings);
  const wide = useWide();
  const slideByWidth = useSlideDefault();
  // The open layout keeps what is on screen
  useEffect(() => startLayoutKeeper(), []);
  const workspace = workspaceOf(settings);
  const { panes, layout, link } = workspace;
  const active = workspace.active;
  const sync = settings.sync !== false;
  const htf = settings.htf ?? { on: true, tfs: HTF_DEFAULT };
  const htfShown = htf.on ? htf.tfs : null;
  /** The charts drawn: every one the layout holds on a wide screen, else the one worked on */
  const slots = wide ? panes.map((_, i) => i) : [active];
  const symbol = panes[active].symbol;
  const timeframe = panes[active].timeframe;
  const info = getSymbol(symbol);
  const group = groupContaining(PRESET_GROUPS, symbol, null);
  // The paper account always runs here (its break-even and trail live in this page); the page trades it or a real one
  const paper = useBrokerState();
  const trading = useTrading();
  const accounts = useAccounts();
  const real = trading.account;
  const broker = trading.state;
  const accountKey = real?.key ?? PAPER;
  const copier = useCopier();
  const copyRole = copyRoleOf(copier.status, accountKey);
  /** This account's own risk a trade, else the default */
  const risk = riskFor(settings, accountKey);
  // The account's firm limit (8 Dec 2026): its plan on the Accounts page, the paper account as its plan, else read from a
  // real account's name; a funded plan's tier from the day's opening balance. In this market, and in micros for the mini
  const planSetups = usePersistentStore(accountSetups).accounts;
  const sizer = useMemo((): Sizer => {
    const account = real
      ? { venue: real.venue, name: real.name, balance: real.balance }
      : // The paper account's balance as its profit, as firmLimit reads a paper account
        { venue: "paper" as const, name: paper.accountName || "Paper account", balance: paper.realizedPnl };
    const setup = planSetups[account.name] ?? (real ? null : PAPER_DEFAULT);
    const dayStart = real && real.balance !== null && typeof real.today === "number" ? real.balance - real.today : null;
    const micro = MINI_OF[symbol] ? symbol : MICRO_OF[symbol];
    return {
      buffer: settings.buffer ?? DEFAULT_BUFFER,
      cap: firmLimit(account, symbol, setup, dayStart)?.contracts ?? null,
      microCap: micro ? (firmLimit(account, micro, setup, dayStart)?.contracts ?? null) : null,
    };
  }, [real, paper.accountName, paper.realizedPnl, planSetups, symbol, settings.buffer]);
  const manage = usePersistentStore(manageSettings);
  const plans = usePersistentStore(tradePlans);
  const barsOf = useCallback((market: string) => chartsRef.current.find((c) => c?.shownSymbol() === market)?.closedBars() ?? null, []);
  useTradeKeeper(paper, barsOf);
  const managed = real ? broker.managed?.[symbol] : undefined;
  // Paper keeps its plans in this page by market; a real account's is the server's only
  const plan = real ? planOfManaged(managed) : plans[symbol];
  const trail = real ? (managed?.trail ?? "off") : (plan?.trail ?? "off");
  const trade = openTradeOf(info, broker, plan);
  const lastPrice = broker.lastPrices[symbol] ?? null;
  // A real account's day is the server's reading of its balance against the 18:00 open, which its orders are checked by
  const today = real ? (real.today ?? 0) : todayOf(paper, manage.day);
  const limitBlock = lossLimitBlock(today, manage.lossLimit);
  const beDone = real ? (managed?.beDone ?? false) : (plan?.beDone ?? false);
  const confirm = useLiveConfirm();
  const liveOneClick = useOneClick();
  // One-click on paper is saved; on a real account it lasts the page's life, so a real account always starts asking
  const oneClick = real ? liveOneClick : settings.oneClick === true;
  /** A paper trade's plan, kept in this page; a real account's went with its order to the server */
  const savePlan = (market: string, next: TradePlan) => {
    if (!live.current.real) tradePlans.set((p) => ({ ...p, [market]: next }));
  };
  /** What the server keeps a real account's new trade by, sent with its order */
  const planToKeep = (side: "long" | "short", firstStop: number) =>
    real ? { side, firstStop, autoBe: manageSettings.get().autoBe, trail: manageSettings.get().trail ?? "off", timeframe } : undefined;
  const [note, setNote] = useState<string | null>(null);
  /** What a move just did to the legs still to go in ("L2's entry was cancelled"): said calmly, as nothing went wrong */
  const [done, setDone] = useState<string | null>(null);
  // It goes by itself: the trade's standing on the bar keeps saying where things are
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 15_000);
    return () => clearTimeout(timer);
  }, [done]);
  const live = useRef({ broker, trade, info, symbol, real, ask: confirm.ask });
  live.current = { broker, trade, info, symbol, real, ask: confirm.ask };

  /** Every chart by its slot; the one worked on is traded and drawn on */
  const grid = useChartGrid({ panes, slots, active, sync, layout });
  const { charts, chartsRef, overlays } = grid;
  const chartApi = charts[active] ?? null;
  const chart = useRef<TradeChart | null>(null);
  chart.current = chartApi;
  const [phase, setPhase] = useState<ChartPhase>({ state: "loading" });
  const [last, setLast] = useState<{ bar: Bar | null; change: number | null }>({ bar: null, change: null });
  const [box, setBox] = useState<PositionBox | null>(null);
  /** The trader's own number of contracts for this box (− and + on the strip); null for the size the risk gives */
  const [ownQty, setOwnQty] = useState<number | null>(null);
  const boxSide = box?.side ?? null;
  useEffect(() => setOwnQty(null), [boxSide]);
  /** Several accounts' card, as the strip arms it with the panel away */
  const [bridge, setBridge] = useState<ArmBridge | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useFitBar(barRef);
  /** Several accounts trading the card now: a box is one idea across the group's legs, armed there */
  const riskSyncOn = settings.riskSyncMode === true;
  const [riskLabels, setRiskLabels] = useState<BoxLabels | null>(null);
  /** Where each account in a running Risk-Sync trade passes (the card works them out; src/lib/risksync/passLine.ts) */
  const [passes, setPasses] = useState<PassRead[]>([]);
  const passesRef = useRef(passes);
  passesRef.current = passes;
  /** The running Risk-Sync trades the card shows, drawn on the chart with their stop and target to drag (11 Dec 2026) */
  const [running, setRunning] = useState<Idea[]>([]);
  const runningRef = useRef(running);
  runningRef.current = running;
  /** The account picked is in a trade drawn in this market: its own orders are the trade's, so they are not drawn twice */
  const twice = real !== null && running.some((i) => i.symbol === info.symbol && i.legs.some((l) => l.account === real.key));
  // The journal's rules, read against the day on the account, or accounts, this page trades now
  const ideasLive = riskSyncOn ? bridge?.venue === "live" : real !== null;
  const rule = useRuleWatch({
    symbol,
    live: ideasLive,
    open: riskSyncOn ? new Set(running.filter((i) => !i.paper === ideasLive).map((i) => `${i.symbol}|${i.side}`)).size : Object.values(broker.positions).filter((p) => p.qty !== 0).length,
    planning: box !== null,
  });
  const forToday = usePersistentStore(dayNotes)[todayTradeDate()]?.focus ?? null;
  const inRun = useRunReminder(ideasLive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<PriceAsk | null>(null);
  // The lines with an alert on, for their bar's bell
  const alertsState = useAlerts();
  const alerted = useMemo(
    () => new Set(alertsState.alerts.flatMap((a) => (a.target.kind === "line" && a.target.drawingsKey === drawingsKey(symbol, "live") ? [a.target.drawingId] : []))),
    [alertsState.alerts, symbol],
  );
  const infoRef = useRef(info);
  infoRef.current = info;

  // The rewind: every chart at one moment of the past, practice trades on it (tradeReplay.ts). Nothing live is traded
  // while it shows: the order card gives way to the replay's desk, and the keys and one-click that send orders hold.
  const replay = useTradeReplay();
  const replaying = replay.at !== null;
  const replayingRef = useRef(replaying);
  // The journal's pictures of each paper trade, as it goes in and as it comes out
  useTradePictures(chartsRef, active, replaying);
  // A trade the journal asked to see: its market on the chart worked on, replayed from the minute it went in
  // A trade being marked up for its share cards (markupSession.ts): its market on the chart worked on, replayed with
  // the whole trade on screen. The session lasts while this page is up and the replay runs
  const marking = useMarkup();
  const drawScope = marking ? markupScope(marking.trade.id) : "live";
  const router = useRouter();
  const [markSaid, setMarkSaid] = useState<string | null>(null);
  useEffect(() => holdMarkup(), []);
  useEffect(() => {
    const session = markupSession.get();
    if (!session) return;
    setShown({ symbol: session.trade.symbol });
    tradeReplay.start(afterMoment(session.trade));
  }, []);
  useEffect(() => {
    const focus = chartFocus.peek();
    if (!focus) return;
    setShown({ symbol: focus.symbol });
    tradeReplay.start(focus.at);
    // Taken once the page has settled: a second setting up (React in development) ends the replay and starts it again
    const settled = setTimeout(chartFocus.done, 0);
    return () => clearTimeout(settled);
  }, []);
  replayingRef.current = replaying;
  // With live prices the rewind reaches as far back as the kept minutes do (an old day loaded a window at a time); with
  // simulated ones only as far as the simulator's, so real and generated prices never meet
  const feedState = useFeedStatus().state;
  const history: HistorySource = feedState === "live" || feedState === "reconnecting" ? "any" : "feed";
  const { minutes: feedMinutes } = useMinutes(replaying ? symbol : null);
  const catalog = useKeptCatalog(replaying && history === "any" ? symbol : null);
  const { minutes: replayMinutes } = useReplayMinutes(replaying ? symbol : null, replay.at, history);
  const feedFirst = feedMinutes?.length ? feedMinutes[0].time : null;
  const keptFirst = history === "any" ? (catalog?.span?.first ?? null) : null;
  const first = keptFirst !== null && (feedFirst === null || keptFirst < feedFirst) ? keptFirst : feedFirst;
  const earliest = first !== null ? first + 60 : (replay.at ?? 0);
  const latest = feedMinutes?.length ? feedMinutes[feedMinutes.length - 1].time + 60 : (replay.at ?? 0);
  // A moment the market's minutes do not reach is moved to the nearest they do, once both have said how far that is
  const reachKnown = !!feedMinutes?.length && (history === "feed" || catalog !== null);
  useEffect(() => {
    if (!reachKnown || replay.at === null) return;
    if (replay.at < earliest || replay.at > latest) tradeReplay.moveTo(() => Math.max(earliest, Math.min(latest, replay.at!)));
  }, [reachKnown, replay.at, earliest, latest]);
  usePlayback({ playing: replay.playing, speed: replay.speed, end: replaying ? latest : null, setAt: tradeReplay.moveTo, stop: () => tradeReplay.play(false) });
  const replayLines = useRef<ReplayLineActions | null>(null);
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const [barHost, setBarHost] = useState<HTMLDivElement | null>(null);
  // Picking the candle to start from: a click on any chart
  useEffect(() => {
    for (const c of charts) c?.pickMoment(replay.picking ? (closedAt) => tradeReplay.start(closedAt) : null);
  }, [charts, replay.picking]);
  // Another page: the rewind ends with it
  useEffect(() => () => tradeReplay.end(), []);
  // Back to live prices ends a mark-up too: its drawings are the trade's, not the live chart's
  const markedReplay = useRef(false);
  useEffect(() => {
    if (marking && replaying) markedReplay.current = true;
    else if (marking && markedReplay.current) markupSession.end();
    if (!marking) markedReplay.current = false;
  }, [marking, replaying]);
  const markSave = (every: boolean) => {
    const at = tradeReplay.get().at;
    const list = every ? chartsRef.current.filter((c): c is TradeChart => !!c).slice(0, slots.length) : chart.current ? [chart.current] : [];
    const results = list.map((c) => saveFromChart(c, at));
    const failed = results.find((r) => !r.ok);
    setMarkSaid(failed && !failed.ok ? failed.why : results.map((r) => (r.ok ? r.said : "")).join(" · ") || null);
  };
  const markSaveRef = useRef(markSave);
  markSaveRef.current = markSave;
  const markDone = () => {
    const session = markupSession.get();
    if (!session) return;
    markupReturn.set(session.trade.id);
    markupSession.end();
    tradeReplay.end();
    router.push("/journal");
  };

  const onActivate = useCallback((slot: number) => saveWorkspace(() => ({ active: slot })), []);

  /** What the charts tell the page, read through a ref so each chart is made once */
  const hooks = useRef<PaneHooks>(null!);
  hooks.current = {
    onPhase: setPhase,
    onLast: (bar, change) => {
      setLast({ bar, change });
      // A box taken at market follows the price until it is placed
      if (bar)
        setBox((b) =>
          b && b.market && b.entry !== bar.close ? withPinnedTarget(infoRef.current, { ...b, entry: roundToTick(bar.close, infoRef.current.tickSize) }) : b,
        );
    },
    onBox: (next) => {
      if (replayingRef.current) return replayLines.current?.setBox(next);
      setError(null);
      setBox(next);
    },
    orderDragTitle: (key, at, snap) =>
      replayingRef.current
        ? (replayLines.current?.title(key, at) ?? "")
        : (riskSyncDragTitle(getSymbol(runningRef.current.find((i) => i.id === readRiskSyncKey(key)?.ideaId)?.symbol ?? live.current.symbol), runningRef.current, key, at, snap) ??
          dragTitle(live.current.info, live.current.broker, live.current.trade, key, at, snap)),
    orderDragOthers: (key, at) =>
      replayingRef.current ? [] : riskSyncDragOthers(getSymbol(runningRef.current.find((i) => i.id === readRiskSyncKey(key)?.ideaId)?.symbol ?? live.current.symbol), runningRef.current, key, at),
    onOrderMove: (key, at) => (replayingRef.current ? replayLines.current?.move(key, at) : void actions.current.moveLine(key, at)),
    onOrderClose: (key) => (replayingRef.current ? replayLines.current?.close(key) : void actions.current.closeLine(key)),
    // (not while a trade is marked up for its cards: nothing is ordered there)
    onPriceMenu: (ask) => {
      if (!markupSession.get()) setMenu(ask);
    },
    ...grid.follow,
  };

  // The box is planned in its market: it stays through a switch of timeframe or of chart on the same market, so a
  // target can be set on a longer timeframe (5 Dec 2026, a user), and goes with another market
  // …unless it is carried to the market's micro or mini ("Trade ES" on the order card), at the same prices
  const carried = useRef<{ symbol: string; box: PositionBox } | null>(null);
  useEffect(() => {
    const carry = carried.current;
    carried.current = null;
    setBox(carry && carry.symbol === symbol ? carry.box : null);
  }, [symbol]);
  // The group's other markets kept loaded on the timeframe worked on (11 Dec 2026, one chart on a 14" screen, the
  // markets switched by key to check for SMTs): behind the chart's own loads, so a switch has its candles at once
  useEffect(() => {
    if (replaying || !group) return;
    const feed = getRuntime().feed;
    const releases = group.symbols.filter((s) => s !== symbol).map((s) => preloadBars(feed, s, timeframe));
    return () => releases.forEach((release) => release());
  }, [group, symbol, timeframe, replaying]);
  // …and this market on the trader's timeframes (the bar's and the keys 5 to 0), so a timeframe key has its candles at
  // once too. One list whatever is shown, so a switch neither lets any go nor asks for them again
  const timeframeChoices = usePersistentStore(timeframeStore);
  const readyKey = [...new Set([...favouritesOf(timeframeChoices), ...keysOf(timeframeChoices).filter((t): t is Timeframe => t !== null)])].join(",");
  useEffect(() => {
    if (replaying) return;
    const feed = getRuntime().feed;
    const releases = (readyKey ? (readyKey.split(",") as Timeframe[]) : []).map((tf) => preloadBars(feed, symbol, tf));
    return () => releases.forEach((release) => release());
  }, [readyKey, symbol, replaying]);
  /** A market key held: the market to go back to once it is let go, with the box planned there (marketPeek.ts) */
  const peek = useRef<Peek<PositionBox | null> | null>(null);
  /** When X went down, to tell a tap from a hold */
  const xDown = useRef<number | null>(null);
  const boxRef = useRef(box);
  boxRef.current = box;
  useEffect(() => {
    setError(null);
    setMenu(null);
  }, [symbol, timeframe, active]);

  // The account traded keeps this market's position, orders and price fresh while it shows
  useEffect(() => {
    getRuntime().broker.watch(symbol);
    const stop = currentBroker().watch?.(symbol);
    return () => {
      if (typeof stop === "function") stop();
    };
  }, [symbol, accountKey]);

  // The chart's own last price, the one a box is dropped at, so the box and the order it makes never disagree
  const order = useMemo(
    () => (box ? boxOrder(info, box, risk, last.bar ? (chart.current?.lastPrice() ?? last.bar.close) : null, riskSyncOn ? null : trade, sizer, ownQty) : null),
    // The trade only matters for its side, size, average and stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [info, box, risk, last.bar, trade?.side, trade?.qty, trade?.avg, trade?.stop, sizer, ownQty, riskSyncOn],
  );

  // The box, order lines and fills go on the chart worked on, and come off the one worked on before
  useEffect(() => {
    if (!chartApi || replaying) return;
    chartApi.setBox(order?.box ?? null, order ? (riskSyncOn ? riskLabels : null) ?? labelsOf(info, order) : null);
    return () => chartApi.setBox(null, null);
  }, [chartApi, info, order, replaying, riskSyncOn, riskLabels]);

  useEffect(() => {
    if (!chartApi || replaying) return;
    // Running Risk-Sync trades are drawn whatever the panel shows: One account or Risk-Sync, Paper or Live
    const ideaLines = riskSyncLines(info, running, lastPrice);
    chartApi.setOrderLines([...(twice ? [] : orderLines(info, broker, trade, chartApi.usualStop())), ...ideaLines, ...passLines(info, passes)]);
    return () => chartApi.setOrderLines([]);
  }, [chartApi, info, broker, trade, phase, replaying, passes, running, lastPrice, twice]);

  // The trade on as a box that stays up while it runs, with where it stands
  const liveBox = useMemo(() => liveTradeBox(info, broker, trade, lastPrice), [info, broker, trade, lastPrice]);
  const ideaBoxes = useMemo(() => riskSyncBoxes(info, running, lastPrice), [info, running, lastPrice]);
  useEffect(() => {
    if (!chartApi || replaying) return;
    chartApi.setTradeBoxes([...(liveBox && !twice ? [liveBox] : []), ...ideaBoxes]);
    return () => chartApi.setTradeBoxes([]);
  }, [chartApi, liveBox, ideaBoxes, twice, phase, replaying]);

  // The other charts on screen show a running trade in their market too, with the same lines to drag
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (running.length === 0) return;
    const timer = setInterval(() => setBeat((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [running.length]);
  const paneMarkets = panes.map((p) => p.symbol).join(",");
  useEffect(() => {
    if (replaying || running.length === 0) return;
    const markets = paneMarkets.split(",");
    const others = charts.flatMap((c, i) => (c && i !== active && markets[i] ? [{ c, market: getSymbol(markets[i]) }] : []));
    for (const { c, market } of others) {
      const price = c.lastPrice();
      c.setOrderLines(riskSyncLines(market, running, price));
      c.setTradeBoxes(riskSyncBoxes(market, running, price));
    }
    return () => {
      for (const { c } of others) {
        c.setOrderLines([]);
        c.setTradeBoxes([]);
      }
    };
  }, [charts, active, paneMarkets, running, replaying, beat, phase]);

  // The day's finished trades stay up as boxes on each chart (finishedTrades.ts, which each chart reads for its own
  // market): whose they are goes by what this page trades now
  useEffect(() => setFinishedVenue(ideasLive), [ideasLive]);
  useEffect(() => () => setFinishedVenue(null), []);
  const finished = useFinishedTrades(info, !replaying);
  const marks = useMemo(() => executionMarks(info, broker), [info, broker.fills]);
  useEffect(() => {
    if (!chartApi || replaying) return;
    // X hides the fills with the finished trades; a trade drawn as a box needs no line of its own from entry to exit
    if (settings.doneHidden) chartApi.setExecutions([], []);
    else chartApi.setExecutions(marks.fills, withoutBoxed(marks.paths, finished.all));
    return () => chartApi.setExecutions([], []);
  }, [chartApi, marks, phase, replaying, settings.doneHidden, finished.all]);
  // A box made live is not taken into the replay, nor one made there out of it
  useEffect(() => setBox(null), [replaying]);

  useEffect(() => setNote(null), [symbol, trade === null, box === null]);

  // A sound as this market's position opens, grows or closes on the account traded
  const heard = useRef<{ key: string; since: number; held: Held | null; fills: number }>({ key: "", since: 0, held: null, fills: 0 });
  const position = broker.positions[symbol];
  useEffect(() => {
    const key = `${accountKey}|${symbol}`;
    const held = position && position.qty !== 0 ? { qty: position.qty, avg: position.avgPrice } : null;
    const fills = broker.fills.filter((f) => f.symbol === symbol);
    const was = heard.current;
    heard.current = { key, since: was.key === key ? was.since : Date.now(), held, fills: fills.length };
    if (was.key !== key || Date.now() - was.since < SOUND_SETTLE_MS || tradeSettings.get().sound === false) return;
    // Judged at the newest fill when one came with the change, else the price
    const exit = fills.length > was.fills ? fills[fills.length - 1].price : (broker.lastPrices[symbol] ?? null);
    const kind = soundFor(was.held, held, exit, info.tickSize);
    if (kind) playFillSound(kind);
    // Only the position's own change sounds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey, symbol, position?.qty, position?.avgPrice]);
  // A real account's balance, which its day against the loss limit is read from, again as a trade opens or closes
  useEffect(() => {
    if (real) void loadAccounts(true);
  }, [real?.key, trade === null]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A working order's line let go somewhere new */
  const moveLine = async (key: string, at: number) => {
    const moved = readRiskSyncKey(key);
    if (moved) return moveRiskSync(moved, at);
    const { broker: state, symbol: market, trade: open } = live.current;
    const b = currentBroker();
    // A handle dragged into place: the stop or target the position did not have
    if (key === "add:sl" || key === "add:tp") {
      const added = await b.addProtection(market, key === "add:sl" ? { stopPrice: at } : { targetPrice: at });
      return setNote(added.ok ? null : added.error);
    }
    const [id, part] = key.split(":");
    const order = state.orders.find((o) => o.id === id);
    if (!order) return;
    // A real stop moved further away adds risk, so it asks, one-click or not
    if (order.role === "stop-loss" && open && !(await askWiden(open, at))) return;
    // Orders holding one level are one line (tradeLines.ts): they move together
    if (!part && order.role !== "entry") {
      const level = state.orders.filter((o) => o.symbol === market && o.status === "working" && o.role === order.role && o.price === order.price);
      for (const o of level) {
        const moved = await b.modifyOrder(o.id, { price: at });
        if (!moved.ok) return setNote(moved.error);
      }
      return setNote(null);
    }
    const result =
      part === "sl" ? await b.modifyOrder(id, { stopPrice: at }) : part === "tp" ? await b.modifyOrder(id, { targetPrice: at }) : await b.modifyOrder(id, { price: at });
    if (!result.ok) return setNote(result.error);
    setNote(null);
    // A resting trade's stop moved before it fills is still its first stop, which 1R is measured to
    if (part === "sl") patchPlan(market, { firstStop: at });
  };

  /** A running Risk-Sync trade's stop or target let go somewhere new: the engine moves it on every account */
  const moveRiskSync = async (moved: NonNullable<ReturnType<typeof readRiskSyncKey>>, at: number) => {
    const idea = runningRef.current.find((i) => i.id === moved.ideaId);
    if (!idea || moved.part === "pos" || moved.part === "entry") return;
    const { ask } = live.current;
    const market = getSymbol(idea.symbol);
    const level = roundToTick(at, market.tickSize);
    const target = moved.part === "tp";
    const was = target ? idea.target : moved.part === "own" ? (idea.legs.find((l) => l.slot === moved.slot && l.stop !== undefined)?.stop ?? idea.stop) : idea.stop;
    if (was === level) return;
    // A leg's own stop is the next leg's entry: the engine keeps the tighter of it and the trade's stop, so it only moves in
    if (moved.part === "own" && !tighterStop(idea.side, was ?? level, level)) {
      return setNote(`Leg ${moved.slot}'s stop is the next leg's entry, so it only moves closer. Drag the trade's own stop (RS SL) to move the last stop.`);
    }
    // What the move does to the legs still to go in, said before it is sent and again once it is done (stopFates.ts)
    const fates = target ? [] : stopFates(idea, level);
    const gone = fates.filter((f) => f.fate === "cancelled").map((f) => `L${f.slot}`).join(" and ");
    if (!idea.paper) {
      const widens = !target && was !== null && !tighterStop(idea.side, was, level);
      const words = target ? "Move the target" : widens ? "Widen the stop" : gone ? `Move the stop, cancel ${gone}` : "Move the stop";
      const go = await ask({
        title: `${target ? "Move the target" : widens ? "Widen the stop" : gone ? `Move the stop and cancel ${gone}` : "Move the stop"} on ${idea.side} ${idea.symbol}?`,
        lines: [
          [target ? "Target" : "Stop", `${was === null ? "none" : formatPrice(was, market)} → ${formatPrice(level, market)}`],
          ...fateRows(idea, fates, market),
          ["Accounts", `${new Set(idea.legs.map((l) => l.account)).size}`],
        ],
        action: words,
        tone: "warn",
      });
      if (!go) return;
    }
    const result = await riskSyncActions.reprice(idea.id, target ? { target: level } : { stop: level });
    setNote(result.ok ? null : result.error);
    setDone(result.ok ? movedNote(fates, level, market) : null);
  };

  /** Asks before a real account's stop is moved further from the price; true to go ahead */
  const askWiden = async (open: OpenTrade, at: number): Promise<boolean> => {
    const { real: account, info: market, ask } = live.current;
    if (!account || !widensStop(open.side, open.stop, at)) return true;
    const loss = (level: number) => formatMoney(Math.abs(pnlFor(market, open, level)));
    return ask({
      title: `Widen the stop on ${account.name}?`,
      lines: [
        ["Stop", `${formatPrice(open.stop!, market)} → ${formatPrice(at, market)}`],
        ["Loss at the stop", `${loss(open.stop!)} → ${loss(at)}`],
      ],
      action: "Widen the stop",
      tone: "warn",
    });
  };

  /** The × on a line's tag: the position flattens, an order is cancelled, a pass line closes its account out of the trade */
  const closeLine = async (key: string) => {
    if (key.startsWith(PASS_KEY)) {
      const read = passesRef.current.find((r) => passKey(r) === key);
      if (!read) return;
      if (!read.paper && !(await confirm.ask(closeAccountAsk(read)))) return;
      const result = await riskSyncActions.closeAccount(read.ideaId, read.account);
      return setNote(result.ok ? null : result.error);
    }
    const closed = readRiskSyncKey(key);
    if (closed) {
      const idea = runningRef.current.find((i) => i.id === closed.ideaId);
      if (!idea || closed.part !== "pos") return;
      if (!idea.paper && !(await confirm.ask({ title: `Flatten ${idea.side} ${idea.symbol}`, lines: [["Accounts", `${new Set(idea.legs.map((l) => l.account)).size}`]], action: idea.legs.every((l) => l.slot === 1) ? "Flatten every account" : "Flatten every leg", tone: "warn" }))) return;
      const result = await riskSyncActions.flatten(idea.id);
      return setNote(result.ok ? null : result.error);
    }
    const b = currentBroker();
    if (key === "position") {
      const result = await b.flatten(live.current.symbol);
      return setNote(result.ok ? null : result.error);
    }
    await b.cancelOrder(key);
    setNote(null);
  };
  const actions = useRef({ moveLine, closeLine });
  actions.current = { moveLine, closeLine };

  /** Every resting entry in this market cancelled; the position and what protects it are left alone */
  const cancelEntries = async () => {
    const b = currentBroker();
    const entries = live.current.broker.orders.filter((o) => o.symbol === symbol && o.status === "working" && o.role === "entry");
    for (const o of entries) await b.cancelOrder(o.id);
    setNote(entries.length ? null : "No resting orders to cancel");
  };

  /** Out of the position and into the same size the other way at market, its stop as far away as this trade's was */
  const reverse = async () => {
    const { trade: open } = live.current;
    const price = chart.current?.lastPrice() ?? lastPrice;
    if (!open || price == null || busy) return;
    if (limitBlock) return setNote(limitBlock);
    // Turning the trade round is a new one; getting out is never held
    const ruled = rule.holds();
    if (ruled) return setNote(`${ruled} Flatten gets you out.`);
    const b = currentBroker();
    const tick = info.tickSize;
    const firstAway = open.firstStop === null ? 0 : Math.abs(open.avg - open.firstStop);
    const away = Math.max(4 * tick, roundToTick(firstAway || chart.current?.usualStop() || 10 * tick, tick));
    const d = open.side === "long" ? -1 : 1;
    if (real) {
      const go = await confirm.ask({
        title: `Reverse on ${real.name}?`,
        lines: [
          ["Now", `${open.side === "long" ? "Long" : "Short"} ${open.qty} ${symbol}`],
          ["Then", `${d === 1 ? "Buy" : "Sell"} ${open.qty} at market`],
          ["Stop", `${formatPrice(roundToTick(price - d * away, tick), info)}`],
        ],
        action: `Reverse to ${d === 1 ? "long" : "short"}`,
        tone: d === 1 ? "gain" : "loss",
        entry: true,
      });
      if (!go) return;
    }
    setBusy(true);
    const flat = await b.flatten(symbol);
    if (!flat.ok) {
      setBusy(false);
      return setNote(flat.error);
    }
    const stop = roundToTick(price - d * away, tick);
    const side = d === 1 ? "long" : "short";
    const result = await b.placeOrder({
      symbol,
      side: d === 1 ? "buy" : "sell",
      qty: open.qty,
      type: "market",
      bracket: { stopPrice: stop, targetPrice: roundToTick(price + d * away * settings.targetR, tick) },
      plan: planToKeep(side, stop),
    });
    setBusy(false);
    if (!result.ok) return setNote(`Flat, but the reverse was not placed: ${result.error}`);
    setNote(null);
    savePlan(symbol, { side, firstStop: stop, firstTarget: roundToTick(price + d * away * settings.targetR, tick), autoBe: manageSettings.get().autoBe, beDone: false, placedAt: Date.now() });
  };

  /** A box resting at a price picked on the chart: a limit behind the price, a stop order beyond it */
  /**
   * A new box. While a trade is on, a box its way is an add, starting on the trade's own stop and target; a box the
   * other way is refused, as it would only close or turn the trade (Flatten and Reverse do that).
   */
  const buildBox = (side: "long" | "short", price: number, open: OpenTrade | null): { box: PositionBox } | { why: string } | null => {
    const c = chart.current;
    const from = c?.lastTime();
    if (!c || from == null) return null;
    if (open && open.side !== side) return { why: `You're ${open.side} ${open.qty}: Reverse or Flatten to go ${side}` };
    // Its stop starts no further than one contract fits the risk (a Risk-Sync idea is sized by its accounts' own)
    const fresh = newBox(info, side, price, startingStop(info, c.usualStop(), riskSyncOn ? null : risk), from, settings.targetR);
    if (!open) return { box: fresh };
    const d = side === "long" ? 1 : -1;
    const stop = open.stop !== null && d * (fresh.entry - open.stop) > 0 ? open.stop : fresh.stop;
    const target = open.target !== null && d * (open.target - fresh.entry) > 0 ? open.target : null;
    return { box: target === null ? withPinnedTarget(info, { ...fresh, stop }) : { ...fresh, stop, target, targetR: null } };
  };

  const boxFor = (side: "long" | "short", price: number): PositionBox | null => {
    // A Risk-Sync idea is never an add to the account's own trade
    const built =
      replayingRef.current || riskSyncOn ? buildBox(side, price, null) : buildBox(side, price, live.current.trade);
    if (!built) return null;
    if ("why" in built) {
      setNote(built.why);
      return null;
    }
    return built.box;
  };

  /** With one-click on, the order a box at this price makes, placed at once; else the box to confirm */
  const boxAt = (side: "long" | "short", price: number, market = false) => {
    const next = boxFor(side, price);
    if (!next) return;
    setError(null);
    // In the rewind a box always waits to be placed there, never an order sent
    // Nor is one-click: a Risk-Sync idea is armed from its card
    if (!oneClick || replayingRef.current || riskSyncOn) return setBox(market ? { ...next, market: true } : next);
    // A rule that stops a new trade: one-click leaves the box to be let through, rather than sending it
    if (!live.current.trade && rule.holds()) return setBox(market ? { ...next, market: true } : next);
    const now = chart.current?.lastPrice() ?? lastPrice;
    const made = boxOrder(info, market ? { ...next, market: true } : next, risk, now, live.current.trade, sizer);
    if (made.stats.problem || made.qty < 1) return setNote(made.stats.problem ?? "Too little risk for one contract at that stop");
    void placeBox(made);
  };

  const stopTo = async (level: number, breakEven: boolean) => {
    if (trade && !(await askWiden(trade, level))) return;
    const error = await moveStop(symbol, broker, level);
    setNote(error);
    if (!error && breakEven) markBreakEven(symbol);
  };
  const targetTo = async (level: number) => setNote(await moveTarget(symbol, broker, level));

  /** Long or Short at the price: a box to confirm, or with one-click on a market order at once */
  const dropBox = (side: "long" | "short") => {
    if (replayingRef.current) return replayLines.current?.drop(side);
    const price = chart.current?.lastPrice();
    // Long and Short mean now: the box is in at market and follows the price until it is sent, and rests where its entry
    // is dragged to (a price picked on the chart, below, always rests there)
    if (price != null) boxAt(side, price, true);
  };

  /** What Long and Short would send right now with one-click on, shown on the buttons */
  const quickOrder = (side: "long" | "short"): BoxOrder | { why: string } | null => {
    const now = chart.current?.lastPrice() ?? last.bar?.close ?? null;
    if (now == null) return null;
    const built = buildBox(side, now, trade);
    if (!built) return null;
    if ("why" in built) return built;
    return boxOrder(info, { ...built.box, market: true }, risk, now, trade, sizer);
  };
  const quick = oneClick && !box ? { long: quickOrder("long"), short: quickOrder("short") } : null;

  /** What a real account's entry asks before it is sent */
  const entryAsk = (o: BoxOrder): LiveAsk => ({
    title: `${orderWords(info, o)} on ${real?.name ?? "this account"}?`,
    lines: [
      ["Account", real ? `${real.name} · ${real.platform}` : ""],
      ["Entry", o.type === "market" ? "at market" : `${o.type} ${formatPrice(o.box.entry, info)}`],
      ["Stop", `${formatPrice(o.box.stop, info)} · −${formatMoney(o.stats.risk)}`],
      ["Target", `${formatPrice(o.box.target, info)} · +${formatMoney(o.stats.reward)}`],
      ...(!o.add && rule.names() ? [["Your rule", rule.names()!] as [string, string]] : []),
      ...(copyRole?.role === "leader"
        ? [["Copied to", copyRole.followers.map((f, i) => `${f.name} ${followerSizes(copyRole.followers, o.qty)[i]}`).join(", ")] as [string, string]]
        : copyRole?.role === "follower"
          ? [["Copying", `Follows ${copyRole.leader}: this order is not copied`] as [string, string]]
          : []),
    ],
    action: orderWords(info, o),
    tone: o.box.side === "long" ? "gain" : "loss",
    entry: true,
  });

  // Several accounts: the card arms it, whether or not the panel is out
  const place = () => (replayingRef.current || !box ? undefined : riskSyncOn ? (bridge && !bridge.block ? bridge.arm() : undefined) : order ? placeBox(order) : undefined);
  const placeBox = async (order: BoxOrder) => {
    if (order.stats.problem || order.qty < 1 || busy) return;
    if (limitBlock) return setError(limitBlock);
    const ruled = order.add ? null : rule.holds();
    if (ruled) return setError(ruled);
    const { box: b, qty, type } = order;
    if (real) {
      // One-click on for this page's life lets an entry go without asking (ConfirmLive)
      const go = await confirm.ask(entryAsk(order));
      if (!go) return;
    }
    setBusy(true);
    setError(null);
    // Read before placing: a market order fills, and the page re-renders with its position, before the order returns
    const open = live.current.trade;
    const addingTo = open !== null;
    // An add's stop is the trade's one stop: the trade's own goes there first, so the add's joins it; a single target too
    if (open && order.add) {
      const state = live.current.broker;
      if (open.stop !== null && open.stop !== b.stop) {
        const moved = await moveStop(symbol, state, b.stop);
        if (moved) {
          setBusy(false);
          return setError(`The add was not placed: the stop could not move (${moved})`);
        }
      }
      const targets = state.orders.filter((o) => o.symbol === symbol && o.status === "working" && o.role === "take-profit");
      if (new Set(targets.map((o) => o.price)).size === 1 && targets[0].price !== b.target) await moveTarget(symbol, live.current.broker, b.target);
    }
    const result = await currentBroker().placeOrder({
      symbol,
      side: b.side === "long" ? "buy" : "sell",
      qty,
      type,
      ...(type === "market" ? {} : { price: b.entry }),
      bracket: { stopPrice: b.stop, targetPrice: b.target },
      ...(open ? { addTo: open.qty } : { plan: planToKeep(b.side, b.stop) }),
    });
    setBusy(false);
    if (real) void loadAccounts(true);
    if (!result.ok) return setError(result.error);
    setBox(null);
    // Remembered for 1R and auto break-even; a trade added to keeps the plan it started with
    if (!addingTo) {
      savePlan(symbol, {
        side: b.side,
        firstStop: b.stop,
        firstTarget: b.target,
        autoBe: manageSettings.get().autoBe,
        beDone: false,
        placedAt: Date.now(),
        trail: manageSettings.get().trail ?? "off",
      });
    }
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  const dropRef = useRef(dropBox);
  dropRef.current = dropBox;
  const hasBox = box !== null;
  /** The trade panel slides in over the charts (a wide screen only), kept as chosen or by the screen's width */
  const sliding = wide && (settings.panel ?? (slideByWidth ? "slide" : "docked")) === "slide";
  const panel = useSlidePanel(sliding, hasBox);
  const asking = useRef(false);
  asking.current = confirm.open;
  /** The idea running in this market that the strip and the keys manage: the newest, where several accounts trade it */
  const idea = riskSyncOn || twice || !trade ? (groupIdeas(running.filter((i) => i.symbol === symbol))[0]?.main ?? null) : null;
  const managing = idea ? null : trade;
  const off = async (part: "half" | "one") => {
    if (idea) {
      const on = idea.legs.filter((l) => l.status === "filled" && l.contracts >= 2);
      // Every account at once, so it asks as the idea's Flatten does; One account's own does not
      if (!idea.paper && on.length) {
        const words = part === "half" ? "Take half off" : "Take one contract off";
        const go = await confirm.ask({ title: `${words} ${idea.side} ${symbol}`, lines: [["Accounts", String(new Set(on.map((l) => l.account)).size)]], action: words, tone: "loss" });
        if (!go) return;
      }
      const done = await riskSyncActions.scaleOut(idea.id, part);
      return setNote(done.ok ? null : done.error);
    }
    setBusy(true);
    const problem = await takeOff(symbol, live.current.broker, part === "half" ? "half" : 1);
    setBusy(false);
    setNote(problem);
  };
  const half = () => off("half");
  const flattenNow = () => actions.current.closeLine(idea ? `rs|${idea.id}|pos` : "position");
  const shiftKeys = useRef({ cancelEntries, reverse, half, flatten: flattenNow });
  shiftKeys.current = { cancelEntries, reverse, half, flatten: flattenNow };
  const keysRef = useRef<((kind: "be" | "r", shift: boolean) => void) | null>(null);
  const moves: TradeMoves | null = idea ? ideaMoves(info, idea, lastPrice) : managing ? tradeMoves(info, managing, lastPrice) : null;
  /** A stop or target pressed or keyed: on the account, or by the engine on every account of the idea */
  const makeMove = (kind: "be" | "r", move: Move) => {
    if (move.block || move.level === null) return setNote(move.block);
    if (idea) {
      const level = move.level;
      // Break-even is a stop moved too: a leg still to go in that it is past is cancelled, and the page says so
      const fates = kind === "be" ? stopFates(idea, level) : [];
      return void riskSyncActions.reprice(idea.id, kind === "be" ? { stop: level } : { target: level }, kind === "be" ? "be" : "target").then((r) => {
        setNote(r.ok ? null : r.error);
        setDone(r.ok ? movedNote(fates, level, info) : null);
      });
    }
    if (kind === "be") void stopTo(move.level, true);
    else void targetTo(move.level);
  };
  keysRef.current = moves ? (kind, shift) => makeMove(kind, kind === "be" ? (shift ? moves.be1 : moves.be) : shift ? moves.r2 : moves.r1) : null;

  // The order strip under the chart: what it says and does now (OrderStrip.tsx)
  const onMarket = (market: boolean) =>
    setBox((b) => (b ? withPinnedTarget(info, { ...b, market, entry: market && last.bar ? roundToTick(chart.current?.lastPrice() ?? last.bar.close, info.tickSize) : b.entry }) : b));
  const onTargetR = (targetR: number) => {
    tradeSettings.set((s) => ({ ...s, targetR }));
    setBox((b) => (b ? withPinnedTarget(info, { ...b, targetR }) : b));
  };
  const whole = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const same = (a: AutoBreakEven | null, b: AutoBreakEven | null) => (a === null || b === null ? a === b : a.at === b.at && a.ticks === b.ticks);
  const runsItself = (now: AutoBreakEven | null, rule: typeof trail) => {
    const words = [now ? `BE ${autoBeName(now)}` : "", rule === "off" ? "" : "Trail"].filter(Boolean);
    return words.length ? words.join(" · ") : "More";
  };
  /** Break-even by itself and the trail, for the trade on or the next one */
  const autoParts = (now: AutoBreakEven | null, done: boolean, rule: typeof trail, onAuto: (next: AutoBreakEven | null) => void, onTrail: ((next: typeof trail) => void) | null) => (
    <>
      <StripChoices
        name="Break-even by itself"
        hint={done ? "already in" : undefined}
        choices={AUTO_BE_CHOICES.map((c) => ({ label: autoBeName(c), title: c ? `The stop goes to the entry${c.ticks ? ` and ${plural(c.ticks, "tick")}` : ""} once price is ${c.at}R your way` : "Only when you move it", block: done ? "Break-even is already in" : null, on: same(now, c), act: () => onAuto(c) }))}
      />
      {onTrail && <StripChoices name="Trail the stop" choices={TRAIL_CHOICES.map((c) => ({ label: c.name, title: c.hint, on: rule === c.rule, act: () => onTrail(c.rule) }))} />}
    </>
  );
  const strip: StripState = (() => {
    if (box) {
      const name = `${trade && !riskSyncOn ? "Add to " : ""}${box.side === "long" ? "Long" : "Short"}`.replace(/^Add to L/, "Add to l").replace(/^Add to S/, "Add to s");
      const common = { kind: "plan" as const, side: box.side, market: box.market, onMarket, targetR: box.targetR, onTargetR, onRemove: () => setBox(null), onPlace: () => void place() };
      if (riskSyncOn) {
        return {
          ...common,
          title: `${name} ${symbol} · ${plural(bridge?.accounts ?? 0, "account")}`,
          risk: bridge?.loss ? `−${whole(bridge.loss)}` : "−",
          reward: bridge?.win ? `+${whole(bridge.win)}` : "+",
          block: bridge ? bridge.block : "Reading the accounts…",
          rule: rule.read,
          busy: bridge?.busy,
          action: `Arm ${box.side} · ${bridge?.venue === "live" ? "live" : "paper"}`,
        };
      }
      if (!order) return { ...common, title: `${name} ${symbol}`, risk: "−", reward: "+", block: "No price yet", action: "Place" };
      const { qty, most, stats } = order;
      const sized = { n: qty, own: ownQty !== null, onOwn: () => setOwnQty(null), onLess: qty > 1 ? () => setOwnQty(qty - 1) : null, onMore: qty < (most ?? 100) ? () => setOwnQty(qty + 1) : null };
      const loses = order.add ? order.add.heldRisk + stats.risk : stats.risk;
      const over = loses > risk + sizer.buffer + 0.5;
      return {
        ...common,
        title: order.add && trade ? `${name.replace(/ (long|short)$/, "")} ${trade.side} ${trade.qty} ${symbol}` : `${name} ${symbol}`,
        qty: sized,
        risk: `−${whole(loses)}${order.add ? " in all" : over ? ` of ${whole(risk)}` : ""}`,
        reward: `+${whole(stats.reward)}`,
        over,
        block: limitBlock ?? stats.problem ?? (qty < 1 ? "Too little risk for one contract at that stop" : null),
        rule: order.add ? null : rule.read,
        busy,
        action: orderWords(info, order),
        ...(order.add ? {} : { more: autoParts(manage.autoBe, false, manage.trail ?? "off", (autoBe) => manageSettings.set((s) => ({ ...s, autoBe })), (next) => manageSettings.set((s) => ({ ...s, trail: next }))) }),
      };
    }
    const button = (label: string, title: string, kind: "be" | "r", move: Move): StripButton => ({ label, title, block: move.block, act: () => makeMove(kind, move) });
    // On a trade with legs still to go in, break-even says what it does to them before it is pressed
    const beSays = (move: Move) => {
      const said = idea && move.level !== null ? fatesShort(stopFates(idea, move.level)) : null;
      return said ? ` · ${said}` : "";
    };
    const steps = moves && {
      stops: [button("BE", `The stop to your entry${beSays(moves.be)} · J`, "be", moves.be), button("+1t", `The stop a tick past your entry${beSays(moves.be1)} · Shift+J`, "be", moves.be1)],
      targets: [button("1R", "The target to 1R · U", "r", moves.r1), button("2R", "The target to 2R · Shift+U", "r", moves.r2)],
    };
    if (idea && steps) {
      const result = ideaResult(idea, info, lastPrice);
      const inNow = idea.legs.filter((l) => l.status === "filled");
      const can = inNow.filter((l) => l.contracts >= 2).length;
      const block = idea.status === "closing" ? "The trade is closing" : !inNow.length ? "No account is in yet" : !can ? "Every account holds one contract: Flatten closes them" : null;
      const keeps = inNow.length - can;
      const said = `${plural(can, "account")}${keeps ? `, ${keeps} with one contract keeping it` : ""}`;
      const rule = idea.autoBe ? ({ at: idea.autoBe.atR, ticks: idea.autoBe.ticks } as AutoBreakEven) : null;
      const unfilled = idea.legs.some((l) => l.status === "resting" || l.status === "waiting");
      const accountsOn = new Set(idea.legs.map((l) => l.account)).size;
      const standing = ideaStanding(idea, info);
      return {
        kind: "trade",
        side: idea.side,
        title: `${idea.side.toUpperCase()} ${symbol} · ${plural(accountsOn, idea.paper ? "paper account" : "account")}${idea.status === "armed" ? " · resting" : ""}`,
        r: result.r,
        dollars: null,
        hover: result.dollars === null ? `${plural(accountsOn, "account")}` : `${formatMoney(result.dollars, true)} across ${plural(accountsOn, "account")}`,
        standing: standing && { text: standing.text, detail: standing.detail, warn: standing.cancelled },
        ...steps,
        outs: [
          { label: "−1", title: `One contract off at market on ${said}`, block, act: () => void off("one") },
          { label: "½", title: `Half off at market on ${said} · Shift+H`, block, act: () => void off("half") },
        ],
        moreLabel: runsItself(idea.autoBe?.doneAt ? null : rule, "off"),
        more: (
          <>
            {autoParts(rule, Boolean(idea.autoBe?.doneAt), "off", (next) => void riskSyncActions.autoBe(idea.id, next ? { atR: next.at, ticks: next.ticks } : null).then((r) => setNote(r.ok ? null : r.error)), null)}
            {unfilled && idea.status === "active" && (
              <StripChoices name="Entries still resting" choices={[{ label: "Cancel them", title: "The accounts already in stay in", act: () => void riskSyncActions.cancelUnfilled(idea.id).then((r) => setNote(r.ok ? null : r.error)) }]} />
            )}
          </>
        ),
        flatten: { label: idea.status === "armed" ? "Cancel" : "Flatten", title: "Every account out · Shift+F", block: idea.status === "closing" ? "Closing now" : null, act: () => void actions.current.closeLine(`rs|${idea.id}|pos`) },
      };
    }
    if (managing && steps) {
      const price = lastPrice;
      const r = price === null ? null : rAt(managing, price);
      const split = splitTarget(managing, price, info.tickSize);
      const n = closeHalfQty(managing.qty);
      const one = n === null ? "One contract: use Flatten" : null;
      return {
        kind: "trade",
        side: managing.side,
        title: `${managing.side.toUpperCase()} ${managing.qty} ${symbol}`,
        r,
        dollars: price === null ? null : formatMoney(openResult(info, managing, price), true).replace("-", "−"),
        ...steps,
        outs: [
          { label: "−1", title: "One contract off at market", block: busy ? "Sending…" : one, act: () => void off("one") },
          { label: "½", title: `${n ?? 0} off at market · Shift+H`, block: busy ? "Sending…" : one, act: () => void off("half") },
        ],
        add: { label: "Add", title: `A box to add within your ${whole(risk)} · ⌥${managing.side === "long" ? "L" : "S"}`, block: limitBlock, act: () => dropBox(managing.side) },
        moreLabel: runsItself(beDone ? null : (plan?.autoBe ?? null), trail),
        more: (
          <>
            {managing.firstStop === null ? (
              <p className="text-muted">Break-even by itself and the trail need a trade placed from the box: this one has no 1R.</p>
            ) : (
              autoParts(
                plan?.autoBe ?? null,
                beDone,
                trail,
                (autoBe) => {
                  manageSettings.set((s) => ({ ...s, autoBe }));
                  patchPlan(symbol, { autoBe });
                },
                (rule) => setTrail(symbol, rule),
              )
            )}
            <StripChoices
              name="The whole trade"
              choices={[
                { label: "½ at 1R", title: "block" in split ? "" : `${split.first.qty} off at 1R, ${split.runner.qty} left to run`, block: "block" in split ? split.block : null, act: () => !("block" in split) && void splitTargetNow(symbol, broker, split).then(setNote) },
                { label: "Reverse", title: "Out, and the same size the other way at market with a stop · Shift+R", act: () => void reverse() },
              ]}
            />
          </>
        ),
        flatten: { label: "Flatten", title: "Out of all of it at market · Shift+F", act: () => void actions.current.closeLine("position") },
      };
    }
    const entries = broker.orders.filter((o) => o.symbol === symbol && o.status === "working" && o.role === "entry");
    const first = entries[0];
    return {
      kind: "idle",
      lead: riskSyncOn
        ? `${bridge?.venue === "live" ? "Live" : "Paper"} · ${plural(bridge?.accounts ?? 0, "account")}`
        : `${real ? real.name : "Paper account"} · ${whole(risk)} a trade · ${settings.targetR}R`,
      ...(sliding ? { onLead: () => panel.show("kept") } : {}),
      block: riskSyncOn ? (bridge?.block ?? null) : limitBlock,
      say: rule.read ? { text: rule.read.text, warn: true } : forToday || inRun ? { text: [inRun, forToday && `Today: ${forToday}`].filter(Boolean).join(" · "), warn: false } : null,
      quick: quick && !riskSyncOn ? { long: quick.long && !("why" in quick.long) ? orderWords(info, quick.long) : null, short: quick.short && !("why" in quick.short) ? orderWords(info, quick.short) : null } : null,
      resting:
        first && !riskSyncOn
          ? {
              text: entries.length > 1 ? `${entries.length} entries resting` : `${first.side === "buy" ? "BUY" : "SELL"} ${first.type === "limit" ? "LMT" : "STP"} ${first.qty} · ${first.price === undefined ? "" : formatPrice(first.price, info)} resting`,
              onCancel: () => void cancelEntries(),
            }
          : null,
      onNew: dropBox,
    };
  })();
  const problem = note ?? error ?? (riskSyncOn ? (bridge?.error ?? null) : null) ?? (managing ? (managed?.problem ?? null) : null);
  const stripNote = problem ?? done;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // ⌘↵ saves the chart worked on as a share card while a trade is marked up; with Shift, every chart on screen
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && markupSession.get() && !typing(event.target)) {
        event.preventDefault();
        return markSaveRef.current(event.shiftKey);
      }
      if (event.metaKey || event.ctrlKey || typing(event.target) || asking.current) return;
      // ⌥L and ⌥S by the key's place, as Option changes the letter on a Mac
      if (event.altKey) {
        // ⌥1-3 picks the chart worked on, by the key's place
        const slot = ["Digit1", "Digit2", "Digit3"].indexOf(event.code);
        if (slot >= 0 && slot < countOf(workspaceOf(tradeSettings.get()).layout)) {
          event.preventDefault();
          return saveWorkspace(() => ({ active: slot }));
        }
        if (event.code === "KeyL" || event.code === "KeyS") {
          event.preventDefault();
          dropRef.current(event.code === "KeyL" ? "long" : "short");
        }
        return;
      }
      // The rewind's keys: Space plays, ← and → a candle (Shift: five), Esc stops picking; R picks the candle to start from
      const { picking, at: replayAt } = tradeReplay.get();
      if (picking && event.key === "Escape") return tradeReplay.pick(false);
      if (replayAt !== null) {
        if (event.key === " ") {
          event.preventDefault();
          return tradeReplay.play(!tradeReplay.get().playing);
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const tf = timeframeRef.current;
          return tradeReplay.moveTo((at) => candleStep(at, tf, event.key === "ArrowLeft" ? -1 : 1, event.shiftKey));
        }
        // Nothing below may reach an account while the past is shown; the replay's desk keeps its own keys
        if (event.key === "Escape" || event.key === "Enter" || event.shiftKey || event.code === "KeyJ" || event.code === "KeyU") return;
      } else if (event.code === "KeyR" && !event.shiftKey) {
        event.preventDefault();
        return tradeReplay.pick(!picking);
      } else if (event.code === "KeyX" && !event.shiftKey) {
        // X shows and hides the day's finished trades and the fills; held, only while held
        event.preventDefault();
        if (event.repeat) return;
        xDown.current = event.timeStamp;
        return toggleFinished();
      } else if (event.code === "KeyZ" && !event.shiftKey && !event.altKey) {
        // Z frames the prices on the trade planned or on; again puts the fit back (the rewind's desk has the key there)
        if (chart.current?.frameTrade()) event.preventDefault();
        return;
      }
      // Esc, Delete or Backspace takes the box away (a selected drawing takes Delete first, in DrawingKit)
      if ((event.key === "Escape" || event.key === "Delete" || event.key === "Backspace") && hasBox) {
        event.preventDefault();
        return setBox(null);
      }
      // Shift with a letter for what closes or turns a trade, so a slip of one key never does it
      if (event.shiftKey && (event.code === "KeyF" || event.code === "KeyC" || event.code === "KeyR" || event.code === "KeyH")) {
        event.preventDefault();
        if (event.code === "KeyF") return void shiftKeys.current.flatten();
        if (event.code === "KeyC") return void shiftKeys.current.cancelEntries();
        if (event.code === "KeyH") return void shiftKeys.current.half();
        return void shiftKeys.current.reverse();
      }
      // ↑ and ↓ move the level last pressed on the chart a tick (Shift: five), for an exact stop on a long timeframe
      if ((event.key === "ArrowUp" || event.key === "ArrowDown") && chart.current?.nudge((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 5 : 1))) {
        event.preventDefault();
        return;
      }
      const manageKey = event.code === "KeyJ" ? "be" : event.code === "KeyU" ? "r" : null;
      if (manageKey && keysRef.current) {
        event.preventDefault();
        return keysRef.current(manageKey, event.shiftKey);
      }
      if (event.key === "Enter" && hasBox && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        return void placeRef.current();
      }
      // 1-4: the group's markets on the chart worked on. A quick press switches; held, it is a look, and letting go
      // puts the chart back on its market with the box planned there
      const pick = event.shiftKey ? undefined : group?.symbols[Number(event.key) - 1];
      if (!pick || event.repeat) return;
      const w = workspaceOf(tradeSettings.get());
      const shown = w.panes[w.active].symbol;
      if (pick === shown && !peek.current) return;
      peek.current = peekDown(peek.current, event.code, shown, event.timeStamp, boxRef.current);
      if (pick !== shown) setShown({ symbol: pick });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "KeyX" && xDown.current !== null) {
        const held = event.timeStamp - xDown.current;
        xDown.current = null;
        if (held >= HOLD_TO_LOOK_MS) toggleFinished();
        return;
      }
      const ended = peekUp(peek.current, event.code, event.timeStamp);
      peek.current = ended.peek;
      const back = ended.back;
      if (!back) return;
      const w = workspaceOf(tradeSettings.get());
      if (w.panes[w.active].symbol === back.from) return;
      if (back.kept) carried.current = { symbol: back.from, box: back.kept };
      setShown({ symbol: back.from });
    };
    // A key still down as the window loses the keyboard never comes up here: the chart stays where it is
    const onBlur = () => {
      peek.current = null;
      xDown.current = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [group, hasBox]);

  const price = (value: number) => formatPrice(value, info);
  const onScreen = setupShown(panes.slice(0, countOf(layout)).map((p) => p.symbol));
  const size: ContractSize = onScreen?.size ?? sizeOf(panes.map((p) => p.symbol)) ?? "micro";
  const pickSetup = (setup: Setup) =>
    saveWorkspace((w) => {
      const next = setupPanes(setup, w.panes, w.active);
      return {
        panes: next.panes,
        layout: setupLayout(next.panes.length, w.layout, tradeSettings.get().arranged?.[setup.key]),
        active: 0,
        link: w.link === "market" ? "timeframe" : w.link === "none" ? "timeframe" : w.link,
      };
    });

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* One row on a wide screen: the app's pages, the chart's controls, then where prices come from, alerts and Settings */}
      {/* Its parts tighten until they fit rather than scroll (fitBar.ts): names shorten, words become icons, then parts fold away */}
      <div ref={barRef} className="group/bar flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b data-[t5]:h-auto data-[t5]:min-h-9 data-[t5]:flex-wrap data-[t5]:gap-y-1 data-[t5]:py-1 border-line px-3 no-scrollbar">
          {wide && (
            <>
              <Brand size={15} solo className="text-accent" />
              <PageLinks compact />
              <span className="h-4 w-px shrink-0 bg-line" />
            </>
          )}
          <label className="sr-only" htmlFor="market">
            Market
          </label>
          <select
            id="market"
            value={symbol}
            onChange={(event) => setShown({ symbol: event.target.value })}
            className="h-6 shrink-0 rounded-md border border-line bg-surface px-1.5 font-mono text-[12px] font-semibold"
          >
            {/* Each market once, under the first group holding it: RB, HO and SI sit in two groups each */}
            {PRESET_GROUPS.map((g, i) => {
              const fresh = g.symbols.filter((s) => !PRESET_GROUPS.slice(0, i).some((before) => before.symbols.includes(s)));
              return (
                <optgroup key={g.name} label={g.name}>
                  {fresh.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          {/* Gone from the narrowest bar: keys 1-4 still switch, and the market picker beside them holds every market */}
          {group && (
            <div className="flex shrink-0 items-center gap-0.5 group-data-[t4]/bar:hidden" role="group" aria-label={group.name}>
              {group.symbols.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  title={`${getSymbol(s).name} · key ${i + 1}`}
                  aria-pressed={s === symbol}
                  onClick={() => setShown({ symbol: s })}
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] ${s === symbol ? "bg-accent text-accent-text" : "text-muted hover:text-text"}`}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          {/* Folded into the Charts menu on a narrower bar, F1-F4 and ] [ still pressing them */}
          {wide && (
            <div className="flex shrink-0 items-center gap-2 group-data-[t3]/bar:hidden">
              <span className="h-4 w-px shrink-0 bg-line" />
              <SetupsBar shown={onScreen?.setup.key ?? null} size={size} onSetup={pickSetup} keys={!confirm.open} />
            </div>
          )}
          <span className="h-4 w-px shrink-0 bg-line" />
          <TimeframeBar timeframe={timeframe} onPick={(tf) => setShown({ timeframe: tf })} chartKey={`trade:${active}`} />
          <span className="h-4 w-px shrink-0 bg-line" />
          <button
            type="button"
            aria-pressed={replaying || replay.picking}
            onClick={() => (replaying ? tradeReplay.end() : tradeReplay.pick(!replay.picking))}
            title={replaying ? "Back to live prices" : replay.picking ? "Click a candle to replay from it · Esc to stop" : "Replay the past from a candle · R"}
            className={`flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] ${replaying || replay.picking ? "bg-accent/15 text-accent" : "text-muted hover:bg-surface-2 hover:text-text"}`}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2.5 8a5.5 5.5 0 1 0 1.7-4" />
              <path d="M2 2.5v3h3" />
              <path d="M8 5.5V8l1.8 1.2" />
            </svg>
            <span className="group-data-[t2]/bar:hidden">{replaying ? "Live" : replay.picking ? "Pick a candle" : "Replay"}</span>
          </button>
          <IndicatorMenu slot={active} slots={slots} chartName={slots.length > 1 ? `Chart ${active + 1} · ${symbol} ${timeframe}` : null} />
          <LayoutsMenu />
          {wide && (
            <>
              <span className="h-4 w-px shrink-0 bg-line" />
              <WorkspaceMenu
                layout={layout}
                link={link}
                sync={sync}
                shown={onScreen}
                size={size}
                onLayout={(next) => {
                  // Kept for the setup on screen, so pressing it again arranges it so
                  if (onScreen && countOf(next) === countOf(layout)) {
                    const key = onScreen.setup.key;
                    tradeSettings.set((s) => ({ ...s, arranged: { ...s.arranged, [key]: next } }));
                  }
                  saveWorkspace(() => ({ layout: next }));
                }}
                onLink={(next) => saveWorkspace((w) => ({ link: next, panes: linkPanes(w.panes, w.active, next) }))}
                onSync={(on) => tradeSettings.set((s) => ({ ...s, sync: on }))}
                htf={htf}
                onHtf={(next) => tradeSettings.set((s) => ({ ...s, htf: next }))}
                onSetup={pickSetup}
                onSize={(next) => saveWorkspace((w) => ({ panes: resizePanes(w.panes, next) }))}
              />
            </>
          )}
          {wide && (
            <>
              <div className="min-w-2 flex-1" />
              <AppBarEnd compact />
              <button
                type="button"
                aria-pressed={!sliding}
                onClick={() => tradeSettings.set((s) => ({ ...s, panel: sliding ? "docked" : "slide" }))}
                title={sliding ? "Trade panel slides in from the right (T) · click to dock it" : "Trade panel docked · click to let it slide in from the right, for wider charts"}
                aria-label={sliding ? "Dock the trade panel" : "Let the trade panel slide in"}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text aria-pressed:text-text"
              >
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
                  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
                  <path d="M10.25 2.75v10.5" />
                  {!sliding && <path d="M11.5 5h1.5M11.5 7h1.5" strokeLinecap="round" />}
                </svg>
              </button>
            </>
          )}
      </div>
      {/* Clipped, as the sliding panel waits just past its right edge and would widen the page */}
      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row md:overflow-hidden">
      <div className="relative flex min-h-[60%] min-w-0 flex-1 flex-col md:min-h-0">

        <DrawingKit
          chart={chartApi}
          drawingsKey={drawingsKey(symbol, drawScope)}
          barSeconds={timeframeSeconds(timeframe)}
          onPosition={(side) => dropRef.current(side)}
          overlay={slots.length > 1 ? overlays[active] : null}
          alerted={alerted}
          onAlert={(d) => {
            const key = drawingsKey(symbol, "live");
            const target = lineTarget(d, key);
            if (!target) return;
            const kept = alertsState.alerts.find((a) => a.target.kind === "line" && a.target.drawingId === d.id && a.target.drawingsKey === key);
            openAlertDialog(
              kept ?? { id: newAlertId(), symbol, target, condition: "cross", repeat: false, note: "", created: Date.now(), active: true, fired: 0 },
            );
          }}
        >
          <ChartGrid
            panes={panes}
            slots={slots}
            active={active}
            layout={layout}
            wide={wide}
            hooks={hooks}
            onChart={grid.onChart}
            onOverlay={grid.onOverlay}
            onActivate={onActivate}
            htf={htfShown}
            htfCandles={htf.candles}
            replayAt={replay.at}
            history={history}
            drawingsScope={drawScope}
          />
          {sliding && !panel.open && <PanelTab tabProps={panel.tabProps} label={replaying ? "Replay" : "Trade"} hint="Trade panel · rest the pointer here, click, or T" />}
        </DrawingKit>
        {replaying && replay.at !== null && (
          <ReplayStrip
            at={replay.at}
            playing={replay.playing}
            speed={replay.speed}
            earliest={earliest}
            latest={latest}
            days
            onPlay={() => tradeReplay.play(!replay.playing)}
            onSpeed={tradeReplay.speed}
            onStep={(direction, big) => tradeReplay.moveTo((at) => candleStep(at, timeframe, direction, big))}
            onSeek={(at) => tradeReplay.moveTo(() => at)}
            marks={replay.orders
              .filter((o) => o.symbol === symbol)
              .map((o) => ({ at: o.at, kind: "in" as const, title: `${o.side === "long" ? "Long" : "Short"} taken` }))}
            lead={marking ? <MarkupLead session={marking} /> : <span className="rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">Replay</span>}
            tail={
              marking ? (
                <MarkupTail
                  stage={markupStage(marking.trade, replay.at)}
                  several={slots.length}
                  clean={marking.clean}
                  onClean={markupSession.setClean}
                  onEntry={() => tradeReplay.moveTo(() => entryMoment(marking.trade))}
                  onAfter={() => tradeReplay.moveTo(() => afterMoment(marking.trade))}
                  onSave={() => markSave(false)}
                  onSaveAll={() => markSave(true)}
                  onDone={markDone}
                />
              ) : (
                <button type="button" onClick={tradeReplay.end} className="h-7 rounded-md border border-line px-2 font-medium hover:bg-surface-2" title="Back to live prices">
                  Live
                </button>
              )
            }
          />
        )}
        <div ref={setBarHost} />
        {!replaying && <OrderStrip state={strip} note={stripNote} calm={!problem} onNote={() => { setNote(null); setError(null); setDone(null); }} />}
      </div>
      {menu && (
        <PriceMenu
          ask={menu}
          choices={
            replaying
              ? [
                  ...(replayLines.current?.choices(menu.price) ?? []),
                  ...(menu.closedAt && replay.at !== null && menu.closedAt < replay.at ? [{ kind: "replay" as const, label: "Go back to this candle", hint: "Its close" }] : []),
                ]
              : [
                  ...priceChoices(info, menu.price, chart.current?.lastPrice() ?? lastPrice, trade).map((c) =>
                    oneClick && (c.kind === "long" || c.kind === "short") ? { ...c, hint: "One-click: places now" } : c,
                  ),
                  ...(menu.closedAt ? [{ kind: "replay" as const, label: "Replay from here", hint: "This candle's close" }] : []),
                ]
          }
          priceText={price(menu.price)}
          onPick={(choice) => {
            setMenu(null);
            if (choice.kind === "replay") {
              if (!menu.closedAt) return;
              if (replaying) tradeReplay.moveTo(() => menu.closedAt!);
              else tradeReplay.start(menu.closedAt);
            } else if (replaying) replayLines.current?.pick(choice, menu.price);
            else if (choice.kind === "alert") {
              const last = chart.current?.lastPrice() ?? lastPrice;
              openAlertDialog({
                id: newAlertId(),
                symbol,
                target: { kind: "price", price: menu.price },
                condition: last === null ? "cross" : menu.price > last ? "up" : "down",
                repeat: false,
                note: "",
                created: Date.now(),
                active: true,
                fired: 0,
              });
            } else if (choice.kind === "long" || choice.kind === "short") boxAt(choice.kind, menu.price);
            else if (choice.kind === "stop") void stopTo(menu.price, false);
            else void targetTo(menu.price);
          }}
          onClose={() => setMenu(null)}
        />
      )}

      <aside
        aria-label="Order"
        {...(sliding ? panel.panelProps : {})}
        inert={sliding && !panel.open}
        className={
          sliding
            ? `absolute bottom-[41px] right-0 top-0 z-30 w-[280px] overflow-y-auto border-l border-line bg-surface shadow-2xl transition-transform duration-150 ease-out ${panel.open ? "translate-x-0" : "translate-x-full"}`
            : "shrink-0 border-t border-line md:min-h-0 md:w-[280px] md:overflow-y-auto md:border-l md:border-t-0"
        }
      >
        {sliding && panel.open === "kept" && (
          <button
            type="button"
            onClick={panel.hide}
            title="Put the panel away · T or Esc"
            aria-label="Put the trade panel away"
            className="absolute right-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text"
          >
            ×
          </button>
        )}
        {replaying && marking ? (
          <MarkupPanel
            session={marking}
            symbol={symbol}
            said={markSaid}
            onBring={() => {
              const n = bringLiveDrawings(symbol, marking.trade.id);
              setMarkSaid(n ? `Brought in ${n} of ${symbol}'s own ${n === 1 ? "drawing" : "drawings"}.` : `${symbol} has no drawings of its own to bring in that are not here already.`);
            }}
            onRemove={unsaveCard}
            onDone={markDone}
          />
        ) : replaying ? (
          <ReplayDesk
            info={info}
            chart={chartApi}
            risk={settings.risk}
            buffer={settings.buffer ?? DEFAULT_BUFFER}
            targetR={settings.targetR}
            timeframe={timeframe}
            minutes={replayMinutes}
            latest={latest}
            oneClick={settings.oneClick === true}
            sound={settings.sound !== false}
            lines={replayLines}
            barSlot={(node) => (barHost ? createPortal(node, barHost) : null)}
          />
        ) : (
        <>
        {/* One account, or several: accounts on a leg copy it, and with accounts on leg 2 it is Risk-Sync (15 Dec 2026:
            the tabs were behind a switch in Settings, and copying was set up on the Accounts page) */}
        {(
          <div className="flex gap-1 p-3 pb-0">
            {([false, true] as const).map((on) => (
              <button
                key={String(on)}
                type="button"
                onClick={() => {
                  // `riskSync` marks that several accounts have been used here, which keeps their running trades read
                  tradeSettings.set((s) => ({ ...s, riskSyncMode: on, ...(on ? { riskSync: true } : {}) }));
                  setBox(null);
                }}
                className={`flex-1 rounded-md border px-2 py-1 text-[11px] font-semibold ${riskSyncOn === on ? "border-accent bg-accent text-accent-text" : "border-line hover:bg-surface-2"}`}
              >
                {on ? "Copy trading" : "One account"}
              </button>
            ))}
          </div>
        )}
        {riskSyncOn ? (
          <div className="p-3">
            <RiskSyncCard
              info={info}
              box={box}
              last={last.bar ? (chart.current?.lastPrice() ?? last.bar.close) : null}
              accounts={accounts.accounts}
              enabled={trading.enabled}
              ask={confirm.ask}
              onLabels={setRiskLabels}
              onPass={setPasses}
              onArmed={() => setBox(null)}
              rule={rule.read}
              ruleHolds={rule.holds}
              onBridge={setBridge}
              onNew={dropBox}
              onMarket={(market) =>
                setBox((b) => (b ? withPinnedTarget(info, { ...b, market, entry: market && last.bar ? roundToTick(last.bar.close, info.tickSize) : b.entry }) : b))
              }
              onRemove={() => setBox(null)}
            />
          </div>
        ) : (
        <OrderCard
          info={info}
          state={broker}
          order={order}
          risk={risk}
          ownRisk={real && settings.riskByAccount?.[accountKey] !== undefined ? { default: settings.risk, onDefault: () => setRiskFor(accountKey, null) } : null}
          targetR={settings.targetR}
          busy={busy}
          error={error}
          day={{ today, limit: manage.lossLimit, block: limitBlock }}
          rule={rule.read}
          quick={quick}
          sound={settings.sound !== false}
          onSound={(sound) => tradeSettings.set((s) => ({ ...s, sound }))}
          onLossLimit={(lossLimit) => manageSettings.set((s) => ({ ...s, lossLimit }))}
          onNew={dropBox}
          onMarket={(market) =>
            setBox((b) => (b ? withPinnedTarget(info, { ...b, market, entry: market && last.bar ? roundToTick(last.bar.close, info.tickSize) : b.entry }) : b))
          }
          onRisk={(next) => setRiskFor(accountKey, next)}
          buffer={settings.buffer ?? DEFAULT_BUFFER}
          onBuffer={(buffer) => tradeSettings.set((s) => ({ ...s, buffer }))}
          onSwitch={(next) => {
            if (box) carried.current = { symbol: next, box };
            setShown({ symbol: next });
          }}
          onTargetR={(targetR) => {
            tradeSettings.set((s) => ({ ...s, targetR }));
            setBox((b) => (b ? withPinnedTarget(info, { ...b, targetR }) : b));
          }}
          onPlace={() => void place()}
          onRemove={() => setBox(null)}
          onCancel={(id) => void currentBroker().cancelOrder(id)}
          copy={copyRole?.role === "leader" ? { role: "leader", followers: copyRole.followers } : copyRole}
          account={{
            key: accountKey,
            real,
            accounts: accounts.accounts,
            enabled: trading.enabled,
            oneClick,
            onPick: selectAccount,
            onOneClick: (on) => (real ? setOneClick(on) : tradeSettings.set((s) => ({ ...s, oneClick: on }))),
          }}
        />
        )}
        </>
        )}
      </aside>
      </div>
      {confirm.dialog}
      {settings.riskSync === true && <RunningIdeas onRunning={setRunning} />}
    </div>
  );
}
