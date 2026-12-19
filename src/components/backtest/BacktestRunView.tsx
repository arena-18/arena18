"use client";

import { note as logNote } from "@/lib/perfWatch";

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PriceAsk } from "@/components/chart/tradeChart";
import { DrawingKit } from "@/components/chart/DrawingKit";
import { drawingsKey } from "@/lib/drawings/store";
import { ChartGrid, useChartGrid, useWide } from "@/components/trade/chartGrid";
import { AppBarEnd, PageLinks } from "@/components/AppShell";
import { Brand } from "@/components/Brand";
import { useFitBar } from "@/components/trade/fitBar";
import { useToolbarHoldsAppBar } from "@/components/appBarPlace";
import { PanelTab, useSlideDefault, useSlidePanel } from "@/components/trade/slidePanel";
import { TimeframeBar } from "@/components/trade/TimeframeBar";
import type { PaneHooks } from "@/components/trade/ChartPane";
import { IndicatorMenu } from "@/components/trade/IndicatorMenu";
import { LayoutsMenu } from "@/components/trade/LayoutsMenu";
import { chartsOf, type SavedLayout } from "@/lib/market/layouts";
import { PriceMenu } from "@/components/trade/PriceMenu";
import { tradeSettings } from "@/components/trade/TradeScreen";
import { WorkspaceMenu } from "@/components/trade/WorkspaceMenu";
import { SetupsBar } from "@/components/trade/SetupsBar";
import { peekDown, peekUp, type Peek } from "@/components/trade/marketPeek";
import type { PositionBox } from "@/components/chart/positionBox";
import {
  hasLucidFlex,
  bufferOf,
  daysOf,
  isRiskSync,
  runCopies,
  placementOf,
  RUN_ACCOUNT,
  standings,
  outcomesByMarket,
  currentSession,
  currentSessionId,
  switchSession,
  dayWord,
  eventWords,
  nextSession,
  randomSession,
  runSession,
  sessionFrom,
  sessionIdOf,
  historyOf,
  riskNow,
  type standing,
  tradeResults,
  planOf,
  policyOf,
  type BacktestRun,
} from "@/lib/backtest/run";
import { formatMoney } from "@/lib/journal/stats";
import { groupContaining, PRESET_GROUPS } from "@/lib/market/marketGroup";
import { setupShown, sizeOf, type Setup } from "@/lib/market/setups";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { etMinuteOfDay, formatBarTime } from "@/lib/market/time";
import { timeframeSeconds, type Timeframe } from "@/lib/market/types";
import { changePane, countOf, linkPanes, panesFor, resizePanes, setupLayout, setupPanes, type Layout, type Link, type Pane } from "@/lib/market/workspace";
import { usePersistentStore } from "@/lib/persistentStore";
import { BACKTEST_SESSIONS, sessionChips, sessionPreset, weekdayName, type SessionId } from "@/lib/practice/sessions";
import { useReplayMinutes, useReplayMinutesOf, useSessions } from "@/lib/market/replayHistory";
import { HTF_DEFAULT } from "@/lib/htf/panels";
import { milestoneOf } from "@/lib/backtest/milestone";
import { boughtAfter, boughtByLeg, legName, runTrades } from "@/lib/backtest/report";
import { consistencyWait, payoutWait, type AccountRun, type ConsistencyWait } from "@/lib/practice/prop/account";
import { LUCID_ADD_ON_SHARE } from "@/lib/practice/prop/firms";
import type { AccountDay } from "@/lib/practice/prop/day";
import type { PropPlan } from "@/lib/practice/prop/rules";
import type { DeskLeg } from "@/components/replay/practiceDesk";
import { backtestStore, updateRun } from "./backtestStore";
import { MilestoneCard } from "./MilestoneCard";
import { UpdatesPrompt } from "@/components/UpdatesPrompt";
import { RunResults } from "./RunResults";
import { usePracticeDesk } from "@/components/replay/practiceDesk";
import { ReplayStrip } from "@/components/replay/ReplayStrip";
import { ARROW_STEPS, arrowStep, candleCloses, candleStep, FAST_SPEED, QUARTER_STEPS_UP_TO, usePlayback, type ArrowStep } from "@/components/replay/playback";
import { rewindCost, rewindOrders } from "@/lib/practice/rewind";
import { getRuntime } from "@/lib/runtime";

// A backtest run's day: a past session replayed on up to three charts at one moment, traded as the Trade page trades
// live (practiceDesk.tsx), the prop account beside it. Each trade plays out on the 1-minute candles; the day ends at
// the session's end (or by hand), and goes through the firm's rules.

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** The run's charts as kept, read the same way everywhere: one chart of its market when it has kept none */
function workspaceOf(run: BacktestRun, timeframe: Timeframe): { panes: Pane[]; layout: Layout; active: number; link: Link } {
  const kept = run.workspace;
  const layout = kept?.layout ?? "1";
  const panes = panesFor(kept?.panes?.length ? kept.panes : [{ symbol: run.symbol, timeframe }], countOf(layout));
  return { panes, layout, active: Math.min(kept?.active ?? 0, panes.length - 1), link: kept?.link ?? "none" };
}

export function BacktestRunView({ run }: { run: BacktestRun }) {
  const settings = usePersistentStore(backtestStore);
  const trade = usePersistentStore(tradeSettings);
  const wide = useWide();
  const slideByWidth = useSlideDefault();
  // One row above the charts on a wide screen: the app's bar sits in this toolbar
  useToolbarHoldsAppBar(wide);
  const plan = planOf(run);
  const history = historyOf(run);
  // Each account of the run, one a leg in a Risk-Sync run (leg 1's leads: its stage, its card, its milestones)
  const reports = useMemo(() => standings(run), [run]);
  // A growing run's bought accounts by leg (each pass and payout buys one), said under the leg's own account
  const boughtLegs = useMemo(() => boughtByLeg(run), [run.mornings, run.growth, run.cushion]); // eslint-disable-line react-hooks/exhaustive-deps
  const copiesBySlot = useMemo(() => runCopies(run), [run.legs]); // eslint-disable-line react-hooks/exhaustive-deps
  const boughtLine = (slot: number) => {
    const leg = boughtLegs.get(slot);
    // The accounts copying this one from the start (copy trading, or a leg's copies)
    const copies = copiesBySlot.filter((c) => c.slot === slot).length;
    if (!leg && !copies) return null;
    return (
      <p className="-mt-1.5 text-[11px] text-muted" title="Each takes your trades at its own stage's risk, by its own firm's rules. Results · Accounts lists them">
        {copies ? `+ ${copies} cop${copies === 1 ? "y" : "ies"} of every trade` : ""}
        {copies && leg ? " · " : ""}
        {leg ? `+ ${leg.bought} bought${leg.funded ? ` · ${leg.funded} funded` : ""}${leg.bought - leg.funded ? ` · ${leg.bought - leg.funded} in evaluation` : ""}` : ""}
      </p>
    );
  };
  const report = reports[0].report;
  const riskSync = isRiskSync(run);
  // Each stage trades at its own risk: the evaluation's while the account is in one, the funded risk after
  const risk = riskNow(run, report.stage === "evaluation" ? "evaluation" : "funded");
  const current = run.current;
  const date = current?.date ?? null;
  // The day being traded is on its own session where the run's was changed after it had trades (12 Dec 2026)
  const sessionId = currentSessionId(run);
  const word = dayWord({ session: sessionId });
  const dayKey = current ? `${current.date}:${sessionId}` : null;
  // Worked out once a day: the timer below restarts whenever it changes
  const session = useMemo(() => currentSession(run), [dayKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The day's minutes: the feed's while they reach it, else the kept window around it (the last day's between days)
  const lastDate = run.mornings[run.mornings.length - 1]?.date ?? null;
  const dayStart = session?.start ?? (lastDate ? (runSession(run, lastDate, run.mornings[run.mornings.length - 1]?.session)?.start ?? null) : null);
  const { minutes, error } = useReplayMinutes(run.symbol, dayStart, history);
  const [at, setAt] = useState(current?.at ?? 0);
  const [playing, setPlaying] = useState(false);
  const [fast, setFast] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [menu, setMenu] = useState<PriceAsk | null>(null);

  // The charts: up to three, each its own market and timeframe, the one worked on drawn on and stepped by
  const workspace = workspaceOf(run, settings.timeframe);
  const { panes, layout, link, active } = workspace;
  const slots = wide ? panes.map((_, i) => i) : [active];
  const sync = settings.sync !== false;
  const saveWorkspace = (change: (w: ReturnType<typeof workspaceOf>) => Partial<ReturnType<typeof workspaceOf>>) =>
    updateRun(run.id, (r) => {
      const was = workspaceOf(r, settings.timeframe);
      const next = { ...was, ...change(was) };
      const shown = panesFor(next.panes, countOf(next.layout));
      return { ...r, workspace: { panes: shown, layout: next.layout, active: Math.min(next.active, shown.length - 1), link: next.link } };
    });
  // A saved layout opened here (12 Dec 2026): its charts become the run's, as they were left; its indicators and
  // higher-timeframe candles are the ones every screen shares, which opening it has already put on
  const takeLayout = (saved: SavedLayout) => {
    saveWorkspace(() => chartsOf(saved));
    backtestStore.set((s) => ({ ...s, sync: saved.sync }));
  };
  const setShown = (patch: Partial<Pane>) => saveWorkspace((w) => ({ panes: changePane(w.panes, w.active, patch, w.link) }));
  const shown = panes[active];
  const timeframe = shown.timeframe;
  const grid = useChartGrid({ panes, slots, active, sync, layout });
  const { charts, overlays } = grid;
  // The chart worked on trades its own market, whichever it is (5 Dec 2026, a user: only the run's market could be
  // traded, from its chart); each trade plays out on its own market's minutes and counts on the run's one account
  const deskSymbol = panes[active].symbol;
  const deskInfo = getSymbol(deskSymbol);
  const deskChart = charts[active] ?? null;
  const htf = trade.htf ?? { on: true, tfs: HTF_DEFAULT };
  const group = groupContaining(PRESET_GROUPS, shown.symbol, null);

  // A new day (or the day moved to another session) starts the replay where the run has it
  useEffect(() => {
    if (current) setAt(current.at);
    setPlaying(false);
    setFast(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey]);

  // Honest mode hides the date on every chart's time axis too
  useEffect(() => {
    for (const c of charts) c?.setBlind(!!run.honest);
  }, [charts, run.honest]);

  // Playing: `speed` minutes a second to the session's end, stopping at each candle's close if asked; fast runs through
  usePlayback({
    playing,
    speed: fast ? FAST_SPEED : speed,
    end: session?.end ?? null,
    setAt,
    stop: () => {
      setPlaying(false);
      setFast(false);
    },
    pauseEvery: settings.pauseAtClose && !fast ? candleCloses(timeframe) : null,
    quarters: settings.quarters !== false,
  });

  // The furthest moment seen this day, which Honest mode lets the replay go back from by a candle at most
  const furthest = useRef(current?.furthest ?? current?.at ?? 0);
  useEffect(() => {
    furthest.current = Math.max(current?.furthest ?? current?.at ?? 0, current?.at ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey]);
  if (at > furthest.current) furthest.current = at;
  const honestFloor = run.honest ? candleStep(furthest.current, timeframe, -1) : null;
  const step: ArrowStep = settings.arrowStep ?? "candle";

  // The replay's moment is kept with the run when it pauses, so a reload carries on from there
  useEffect(() => {
    if (playing || !current || (current.at === at && (current.furthest ?? 0) >= furthest.current)) return;
    updateRun(run.id, (r) => (r.current ? { ...r, current: { ...r.current, at, furthest: Math.max(r.current.furthest ?? 0, furthest.current) } } : r));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, at]);

  const [note, setNote] = useState<string | null>(null);
  /** Going back before a trade asks first, as it takes the trade back; Honest mode holds it to a candle */
  const [pending, setPending] = useState<{ at: number; trades: number; changes: number } | null>(null);
  const goTo = (next: number) => {
    if (!session || !current) return;
    let to = Math.max(session.start, Math.min(session.end, next));
    if (honestFloor !== null && to < honestFloor) {
      if (at <= honestFloor) return setNote("Honest mode: a candle back at most from what you've seen.");
      to = honestFloor;
    }
    if (to < at) {
      const cost = rewindCost(current.orders, to);
      if (cost.trades || cost.changes) {
        setPlaying(false);
        return setPending({ at: to, ...cost });
      }
    }
    setPending(null);
    setNote(null);
    setAt(to);
  };
  const rewind = () => {
    if (!pending) return;
    const to = pending.at;
    updateRun(run.id, (r) => (r.current ? { ...r, current: { ...r.current, orders: rewindOrders(r.current.orders, to), at: to } } : r));
    setAt(to);
    setPending(null);
  };

  const orders = current?.orders ?? [];
  const end = session?.end ?? at;
  // Every market on the charts and every market traded today, each trade read on its own
  const minutesBy = useReplayMinutesOf([run.symbol, ...slots.map((i) => panes[i].symbol), ...orders.map((o) => o.symbol)], dayStart, history);
  // The group's other markets' minutes kept ready too (11 Dec 2026), so a key switches the chart to one at once
  useReplayMinutesOf(group?.symbols ?? [], dayStart, history);
  const todays = useMemo(() => daysOf(orders, minutesBy, at, end, run.symbol), [minutesBy, orders, at, end, run.symbol]);
  const today: AccountDay | null = todays[RUN_ACCOUNT] ?? null;
  const allOutcomes = useMemo(() => outcomesByMarket(orders, minutesBy, at, end), [orders, minutesBy, at, end]);

  // The account as the day began, and where today has taken it
  const micro = deskInfo.name.startsWith("Micro");
  const maxContracts = report.lots * (micro ? 10 : 1);
  const balanceNow = report.balance + (today?.pnl ?? 0);
  const roomAtStart = report.balance - report.floor;
  const firmDaily = report.dailyLimit;
  const block =
    report.stage === "done"
      ? "This account is finished."
      : session && at >= session.end
        ? `The session is over. End the ${word.toLowerCase()}.`
        : today && today.low <= -roomAtStart
          ? "This account reached its max loss today."
          : today && firmDaily !== null && today.low <= -firmDaily
            ? "The firm's daily loss limit is reached for today."
            : null;

  // A Risk-Sync run's legs, each its own account at its own stage's risk and its firm's contract limit
  const deskLegs: DeskLeg[] | undefined = riskSync
    ? reports.map(({ slot, key, plan: legPlan, report: r }) => {
        const day = todays[key] ?? null;
        const why =
          r.stage === "done"
            ? "finished"
            : day && day.low <= -(r.balance - r.floor)
              ? "past its max loss today"
              : day && r.dailyLimit !== null && day.low <= -r.dailyLimit
                ? "at its daily loss limit"
                : null;
        return {
          slot,
          account: key,
          name: legName(slot, legPlan.id),
          risk: riskNow(run, r.stage === "evaluation" ? "evaluation" : "funded"),
          max: r.lots * (micro ? 10 : 1),
          block: why ? `${legName(slot, legPlan.id)} is ${why}` : null,
        };
      })
    : undefined;

  const desk = usePracticeDesk({
    info: deskInfo,
    chart: deskChart,
    orders,
    setOrders: (change) => updateRun(run.id, (r) => (r.current ? { ...r, current: { ...r.current, orders: change(r.current.orders) } } : r)),
    at,
    minutes: minutesBy.get(deskSymbol) ?? null,
    end,
    risk,
    buffer: bufferOf(run),
    targetR: trade.targetR,
    max: maxContracts,
    block,
    planName: plan.name,
    timeframe,
    oneClick: settings.oneClick === true,
    sound: trade.sound !== false,
    pictures: true,
    ...(deskLegs ? { legs: deskLegs, placement: placementOf(run), style: run.style } : {}),
  });
  // Every trade, whatever its market: the firm's rules close them all
  const outcomes = allOutcomes;

  // The firm closes everything once the account is past its floor or its daily limit: open trades are flattened and
  // resting ones cancelled at the moment it is seen, so a trade never runs on after the account has failed
  const breached = !!today && (today.low <= -roomAtStart || (firmDaily !== null && today.low <= -firmDaily));
  useEffect(() => {
    if (!breached || !current) return;
    const live = current.orders.filter((o) => {
      const outcome = outcomes.get(o.id);
      return o.flattenedAt === undefined && outcome && (outcome.status === "open" || outcome.status === "waiting");
    });
    if (!live.length) return;
    setPlaying(false);
    setNote(today && today.low <= -roomAtStart ? "The account went past its max loss, so the firm closed the trade." : "The firm's daily loss limit was hit, so the trade was closed.");
    const ids = new Set(live.map((o) => o.id));
    updateRun(run.id, (r) => (r.current ? { ...r, current: { ...r.current, orders: r.current.orders.map((o) => (ids.has(o.id) ? { ...o, flattenedAt: at } : o)) } } : r));
  }, [breached, current, outcomes, at, run.id, today, roomAtStart]);

  // What the charts tell the page: the one worked on trades through the desk, and all follow each other
  const live = useRef({ desk });
  const barRef = useRef<HTMLDivElement>(null);
  useFitBar(barRef);
  live.current = { desk };
  const hooks = useRef<PaneHooks>(null!);
  hooks.current = {
    onPhase: () => {},
    onLast: () => {},
    onBox: (next) => live.current.desk.setBox(next),
    orderDragTitle: (key, level) => live.current.desk.title(key, level),
    onOrderMove: (key, level) => live.current.desk.move(key, level),
    onOrderClose: (key) => live.current.desk.close(key),
    onPriceMenu: (ask) => setMenu(ask),
    ...grid.follow,
  };

  // The markets traded today whose minutes are not in yet: the day cannot be counted without them
  const waitingOn = current ? [...new Set(current.orders.map((o) => o.symbol))].filter((s) => !minutesBy.has(s)) : [];
  /**
   * End morning waits for those minutes and then ends by itself, saying so over the replay strip (13 Dec 2026: it said
   * "try again" only in the side panel, which is out of sight while it slides, so the press seemed to do nothing)
   */
  const [ending, setEnding] = useState(false);
  // What End morning does goes to the stall log (13 Dec 2026: a user saw the chart, not the day's results, until they
  // reloaded; not reproduced), and so does the day coming back after it ended, which only a sync could do
  const endedDate = useRef<string | null>(null);
  const endDay = () => {
    logNote(`end ${word.toLowerCase()} pressed: ${!current ? "no day on" : !session ? "no session" : waitingOn.length ? `waiting on ${waitingOn.join(", ")}` : "ending"}`);
    if (!current || !session) return;
    setPlaying(false);
    setFast(false);
    if (waitingOn.length) return setEnding(true);
    finishDay();
  };
  useEffect(() => {
    if (current && endedDate.current === current.date) logNote(`end ${word.toLowerCase()}: ${current.date} came back after it was ended`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.date]);
  useEffect(() => setEnding(false), [dayKey]);
  useEffect(() => {
    if (ending && !waitingOn.length) {
      setEnding(false);
      finishDay();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ending, waitingOn.length]);
  const finishDay = () => {
    if (!current || !session) return;
    const days = daysOf(current.orders, minutesBy, session.end, session.end, run.symbol);
    const day = days[RUN_ACCOUNT] ?? null;
    const results = tradeResults(current.orders, minutesBy, session.end, run.symbol);
    const kept = riskSync && Object.keys(days).length ? { days } : {};
    updateRun(run.id, (r) => ({ ...r, mornings: [...r.mornings, { date: current.date, session: sessionId, orders: current.orders, day, results, ...kept }], current: null }));
    endedDate.current = current.date;
    const saved = backtestStore.get().runs.find((r) => r.id === run.id);
    logNote(`end ${word.toLowerCase()} saved: ${saved?.mornings.length ?? "?"} days played, day on ${saved?.current ? saved.current.date : "none"}`);
  };

  /**
   * Another session (12 Dec 2026): the days still to play are on it, and today too when that takes nothing back
   * (switchSession); else today stays as it is, which the bar says
   */
  const changeSession = (id: SessionId) => {
    const live = { now: Date.now() / 1000, at, furthest: furthest.current };
    if (switchSession(run, id, live).when === "same") return;
    setPending(null);
    setNote(null);
    setPlaying(false);
    setFast(false);
    updateRun(run.id, (r) => switchSession(r, id, live).run);
  };
  const sessionPicker = (
    <label className="flex shrink-0 items-center gap-1 text-muted" title="The part of the day this run trades. Days already played keep theirs">
      <select
        value={sessionIdOf(run)}
        onChange={(e) => changeSession(e.target.value as SessionId)}
        className="h-6 rounded-md border border-line bg-surface px-1 text-xs text-text"
        aria-label="Session this run trades"
      >
        {BACKTEST_SESSIONS.map((id) => {
          const p = sessionPreset(id);
          return (
            <option key={id} value={id} title={p.hours}>
              {p.name}
            </option>
          );
        })}
      </select>
      {current && sessionId !== sessionIdOf(run) && (
        <span className="text-[11px]" title={`Today has trades on ${sessionPreset(sessionId).name}, or has been played past where ${sessionPreset(sessionIdOf(run)).name} starts, so it stays as it is`}>
          from the next day
        </span>
      )}
    </label>
  );

  /** The day after the last one played, one at random not played yet, or the first from a date */
  const sessions = useSessions(run.symbol, sessionIdOf(run), history) ?? [];
  const startDay = (how: "next" | "random" | { from: string }) => {
    const next = how === "next" ? nextSession(sessions, run) : how === "random" ? randomSession(sessions, run, Math.random()) : sessionFrom(sessions, run, how.from);
    if (!next) return setNote(how === "next" ? "No more sessions in the history yet. More are added each day the app runs." : "No session left there that this run has not played.");
    setNote(null);
    endedDate.current = null;
    updateRun(run.id, (r) => ({ ...r, current: { date: next.date, at: next.start, orders: [] } }));
  };

  // Space plays and pauses, ← and → a candle of the chart worked on (Shift: five), ⌥L / ⌥S drop a box, ⌥1-3 a chart
  // 1-4 the group's markets on the chart worked on: a quick press switches, a held one is a look (marketPeek.ts)
  const keys = useRef({ toggle: () => setPlaying((p) => !p), goTo, at, timeframe, drop: desk.drop, group, symbol: deskSymbol, setShown, box: desk.box });
  keys.current = { toggle: () => setPlaying((p) => !p), goTo, at, timeframe, drop: desk.drop, group, symbol: deskSymbol, setShown, box: desk.box };
  const peek = useRef<Peek<PositionBox | null> | null>(null);
  // The box planned on the market a look came from, put back with it: after the desk has cleared its own for the switch
  const carried = useRef<{ symbol: string; box: PositionBox } | null>(null);
  useEffect(() => {
    const carry = carried.current;
    carried.current = null;
    if (carry && carry.symbol === deskSymbol) desk.setBox(carry.box);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deskSymbol]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || typing(event.target)) return;
      // The results cover the charts: Esc goes back to them, and nothing else reaches the replay
      if (backtestStore.get().results) {
        if (event.key === "Escape") backtestStore.set((s) => ({ ...s, results: false }));
        return;
      }
      if (event.altKey) {
        const slot = ["Digit1", "Digit2", "Digit3"].indexOf(event.code);
        if (slot >= 0 && slot < slots.length) {
          event.preventDefault();
          return saveWorkspace(() => ({ active: slot }));
        }
        if (event.code === "KeyL" || event.code === "KeyS") {
          event.preventDefault();
          return keys.current.drop(event.code === "KeyL" ? "long" : "short");
        }
        return;
      }
      if (event.key === " ") {
        event.preventDefault();
        return keys.current.toggle();
      }
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const k = keys.current;
        return k.goTo(arrowStep(k.at, k.timeframe, event.key === "ArrowLeft" ? -1 : 1, event.shiftKey, backtestStore.get().arrowStep ?? "candle"));
      }
      if (event.key === "Escape") return setPending(null);
      const k = keys.current;
      const pick = event.shiftKey ? undefined : k.group?.symbols[Number(event.key) - 1];
      if (!pick || event.repeat) return;
      if (pick === k.symbol && !peek.current) return;
      peek.current = peekDown(peek.current, event.code, k.symbol, event.timeStamp, k.box);
      if (pick !== k.symbol) k.setShown({ symbol: pick });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const ended = peekUp(peek.current, event.code, event.timeStamp);
      peek.current = ended.peek;
      const back = ended.back;
      const k = keys.current;
      if (!back || back.from === k.symbol) return;
      if (back.kept) carried.current = { symbol: back.from, box: back.kept };
      k.setShown({ symbol: back.from });
    };
    // A key still down as the window loses the keyboard never comes up here: the chart stays where it is
    const onBlur = () => {
      peek.current = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots.length]);

  const lastMorning = run.mornings.length ? run.mornings[run.mornings.length - 1] : null;
  const onScreen = setupShown(panes.map((p) => p.symbol));
  const size = onScreen?.size ?? sizeOf(panes.map((p) => p.symbol)) ?? "micro";
  const pickSetup = (setup: Setup) =>
    saveWorkspace((w) => {
      const next = setupPanes(setup, w.panes, w.active);
      return { panes: next.panes, layout: setupLayout(next.panes.length, w.layout), active: 0, link: w.link === "market" || w.link === "none" ? "timeframe" : w.link };
    });
  // The panel slides in over the charts as on the Trade page, by the same choice (tradeSettings.panel)
  const sliding = wide && (trade.panel ?? (slideByWidth ? "slide" : "docked")) === "slide";
  const panel = useSlidePanel(sliding, desk.box !== null);
  // The sliding panel stops above the replay strip, so play, Fast to the end and End stay in reach while it is out
  const footRef = useRef<HTMLDivElement>(null);
  const [footHeight, setFootHeight] = useState(0);
  useEffect(() => {
    const foot = footRef.current;
    if (!foot) return;
    const watch = new ResizeObserver(() => setFootHeight(foot.offsetHeight));
    watch.observe(foot);
    return () => watch.disconnect();
  }, []);
  const chip = (on: boolean) => `rounded-md px-1.5 py-0.5 font-mono text-[11px] ${on ? "bg-accent text-accent-text" : "text-muted hover:text-text"}`;

  return (
    <div className="relative flex h-full flex-col bg-surface">
      {settings.results && <RunResults run={run} onClose={() => backtestStore.set((s) => ({ ...s, results: false }))} />}
        <div ref={barRef} className="group/bar flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b data-[t5]:h-auto data-[t5]:min-h-9 data-[t5]:flex-wrap data-[t5]:gap-y-1 data-[t5]:py-1 border-line px-3 text-xs no-scrollbar">
          {wide && (
            <>
              <Brand size={15} solo className="text-accent" />
              <PageLinks compact />
              <span className="h-4 w-px shrink-0 bg-line" />
            </>
          )}
          <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, open: null }))} className="shrink-0 text-muted hover:text-text">
            ‹ Runs
          </button>
          <span className="h-4 w-px shrink-0 bg-line" />
          {group ? (
            <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label={group.name}>
              {group.symbols.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={s === shown.symbol}
                  onClick={() => setShown({ symbol: s })}
                  title={`${getSymbol(s).name} · ${s === run.symbol ? "the run's market" : "traded on the run's account too"} · key ${i + 1}, held to look`}
                  className={chip(s === shown.symbol)}
                >
                  {s}
                  {s === run.symbol && slots.length > 1 ? " ●" : ""}
                </button>
              ))}
            </div>
          ) : (
            <span className="shrink-0 font-mono font-semibold">{shown.symbol}</span>
          )}
          {/* Folded into the Charts menu on a narrower bar, as on the Trade page */}
          {wide && (
            <div className="flex shrink-0 items-center gap-2 group-data-[t3]/bar:hidden">
              <span className="h-4 w-px shrink-0 bg-line" />
              <SetupsBar shown={onScreen?.setup.key ?? null} size={size} onSetup={pickSetup} keys={!settings.results} />
            </div>
          )}
          <span className="h-4 w-px shrink-0 bg-line" />
          <TimeframeBar timeframe={timeframe} onPick={(tf) => setShown({ timeframe: tf })} chartKey={`bt:${run.id}:${active}`} seconds />
          <span className="h-4 w-px shrink-0 bg-line" />
          <IndicatorMenu slot={active} slots={slots} chartName={slots.length > 1 ? `Chart ${active + 1} · ${shown.symbol} ${timeframe}` : null} />
          <LayoutsMenu onto={takeLayout} />
          {wide && (
            <WorkspaceMenu
              layout={layout}
              link={link}
              sync={sync}
              shown={onScreen}
              size={size}
              onLayout={(next) => saveWorkspace(() => ({ layout: next }))}
              onLink={(next) => saveWorkspace((w) => ({ link: next, panes: linkPanes(w.panes, w.active, next) }))}
              onSync={(on) => backtestStore.set((s) => ({ ...s, sync: on }))}
              htf={htf}
              onHtf={(next) => tradeSettings.set((s) => ({ ...s, htf: next }))}
              onSetup={pickSetup}
              onSize={(next) => saveWorkspace((w) => ({ panes: resizePanes(w.panes, next) }))}
            />
          )}
          <span className="flex-1" />
          {run.prices && (
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${run.prices === "simulated" ? "bg-warn-bg text-warn" : "bg-surface-2 text-muted"}`}
              title={run.prices === "simulated" ? "This run's sessions are generated prices, not the real market's" : "This run's sessions are the real market's minutes"}
            >
              {run.prices === "simulated" ? "Simulated prices" : "Real prices"}
            </span>
          )}
          {sessionPicker}
          {session && (
            <span className="shrink-0 text-muted">
              {word} {run.mornings.length + 1} · {weekdayName(session.weekday)}
              {!run.honest && (
                <>
                  {" "}
                  · <span className="tabular font-mono text-text">{formatBarTime(at, "1m")}</span>
                </>
              )}
            </span>
          )}
          {wide && (
            <>
              <span className="h-4 w-px shrink-0 bg-line" />
              <AppBarEnd compact />
              <button
                type="button"
                aria-pressed={!sliding}
                onClick={() => tradeSettings.set((s) => ({ ...s, panel: sliding ? "docked" : "slide" }))}
                title={sliding ? "Panel slides in from the right (T) · click to dock it" : "Panel docked · click to let it slide in from the right, for wider charts"}
                aria-label={sliding ? "Dock the panel" : "Let the panel slide in"}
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

        {/* A run's drawings are its own: marking up a past day never puts lines on today's chart */}
        <DrawingKit
          chart={charts[active] ?? null}
          drawingsKey={drawingsKey(shown.symbol, `bt:${run.id}`)}
          barSeconds={timeframeSeconds(timeframe)}
          onPosition={(side) => desk.drop(side)}
          overlay={slots.length > 1 ? overlays[active] : null}
        >
          {minutes && (
            <ChartGrid
              panes={panes}
              slots={slots}
              active={active}
              layout={layout}
              wide={wide}
              hooks={hooks}
              onChart={grid.onChart}
              onOverlay={grid.onOverlay}
              onActivate={(slot) => saveWorkspace(() => ({ active: slot }))}
              htf={htf.on ? htf.tfs : null}
              htfCandles={htf.candles}
              replayAt={at}
              history={history}
              drawingsScope={`bt:${run.id}`}
            />
          )}
          {!minutes && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface text-xs text-muted">{error ?? `Loading ${run.symbol}'s history…`}</div>
          )}
          {!current && lastMorning && <DaySummary run={run} reports={reports} onNext={startDay} note={note} sessions={sessions} />}
          {sliding && !panel.open && <PanelTab tabProps={panel.tabProps} label="Trade" hint="Account and trading panel · rest the pointer here, click, or T" />}
        </DrawingKit>

        <div ref={footRef} className="flex shrink-0 flex-col">
        {ending && current && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface-2 px-3 py-2 text-xs" role="status">
            <span className="flex-1">
              Ending the {word.toLowerCase()} as soon as {waitingOn.join(" and ")}&apos;s minutes are in, to count {waitingOn.length === 1 ? "its" : "their"} trades…
            </span>
            <button type="button" onClick={() => setEnding(false)} className="rounded-md border border-line px-2 py-1 text-text">
              Cancel
            </button>
          </div>
        )}
        {pending && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-warn-bg px-3 py-2 text-xs text-warn" role="alert">
            <span className="flex-1">
              Going back to {clockOf(pending.at)} takes back{" "}
              {pending.trades ? `${pending.trades === 1 ? "a trade" : `${pending.trades} trades`} you took after it` : "what you did to a trade after it"}.
            </span>
            <button type="button" onClick={rewind} className="rounded-md bg-accent px-2 py-1 font-medium text-accent-text">
              Go back
            </button>
            <button type="button" onClick={() => setPending(null)} className="rounded-md border border-line px-2 py-1 text-text" title="Esc">
              Stay
            </button>
          </div>
        )}
        {current && session && (
          <ReplayStrip
            at={at}
            playing={playing}
            speed={speed}
            earliest={honestFloor !== null ? Math.max(session.start, honestFloor) : session.start}
            latest={session.end}
            span={{ from: session.start, to: session.end }}
            chips={sessionChips(session)}
            clock={run.honest ? `${weekdayName(session.weekday)} ${clockOf(at - 60)}` : undefined}
            backHeld={honestFloor !== null && at <= honestFloor ? "Honest mode: a candle back at most from what you've seen" : null}
            onPlay={() => {
              setFast(false);
              setPlaying((p) => !p);
            }}
            onSpeed={setSpeed}
            onStep={(direction, big) => goTo(arrowStep(at, timeframe, direction, big, step))}
            onSeek={goTo}
            marks={orders.flatMap((o) => {
              if (o.partOf) return [];
              const out = outcomes.get(o.id);
              const marks = [{ at: o.at, kind: "in" as const, title: `${o.side === "long" ? "Long" : "Short"} taken` }];
              const exit = out?.legs[0].exitTime;
              return typeof exit === "number" ? [...marks, { at: exit + 60, kind: "out" as const, title: "Out" }] : marks;
            })}
            lead={run.honest ? <span className="rounded bg-surface-2 px-1.5 py-0.5 font-medium">Honest</span> : undefined}
            tail={
              <>
                <label className="flex items-center gap-1 text-muted" title="What ← and → step by (Shift: five of them)">
                  ← →
                  <select
                    value={String(step)}
                    onChange={(e) => backtestStore.set((s) => ({ ...s, arrowStep: (e.target.value === "candle" ? "candle" : Number(e.target.value)) as ArrowStep }))}
                    className="rounded border border-line bg-surface px-1 py-0.5 text-text"
                    aria-label="Arrow keys step by"
                  >
                    {ARROW_STEPS.map((s) => (
                      <option key={String(s)} value={String(s)}>
                        {s === "candle" ? `A candle (${timeframe})` : `${s} min`}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  className="flex items-center gap-1 text-muted"
                  title={`Each minute plays in four 15-second steps, price walking to its high and low (at up to ${QUARTER_STEPS_UP_TO} minutes a second). No seconds data is kept: the path inside the minute is a guess, so fills and results stay on whole minutes, and anything done inside a minute takes effect at its end`}
                >
                  <input type="checkbox" checked={settings.quarters !== false} onChange={(e) => backtestStore.set((s) => ({ ...s, quarters: e.target.checked }))} />
                  15s steps
                </label>
                <label className="flex items-center gap-1 text-muted" title={`Playing stops as each ${timeframe} candle closes`}>
                  <input type="checkbox" checked={settings.pauseAtClose === true} onChange={(e) => backtestStore.set((s) => ({ ...s, pauseAtClose: e.target.checked }))} />
                  Pause at closes
                </label>
                <button
                  type="button"
                  disabled={at >= session.end}
                  onClick={() => {
                    setFast(true);
                    setPlaying(true);
                  }}
                  className={`h-7 rounded-md border px-2 font-medium hover:bg-surface-2 disabled:opacity-40 ${fast ? "border-accent text-accent" : "border-line"}`}
                  title={`Plays to the session's end at ${FAST_SPEED} minutes a second, trades playing out as it goes`}
                >
                  Fast to the end
                </button>
                <button type="button" onClick={endDay} className="h-7 rounded-md border border-line px-2 font-medium hover:bg-surface-2">
                  End {word.toLowerCase()}
                </button>
              </>
            }
          />
        )}
        {desk.bar}
        </div>
      </div>
      {menu && (
        <PriceMenu
          ask={menu}
          choices={[
            ...desk.choices(menu.price),
            ...(menu.closedAt && menu.closedAt < at ? [{ kind: "replay" as const, label: "Go back to this candle", hint: "Its close" }] : []),
          ]}
          priceText={formatPrice(menu.price, getSymbol(shown.symbol))}
          onPick={(choice) => {
            setMenu(null);
            if (choice.kind === "replay") return menu.closedAt && goTo(menu.closedAt);
            desk.pick(choice, menu.price);
          }}
          onClose={() => setMenu(null)}
        />
      )}

      <aside
        aria-label="Account"
        {...(sliding ? panel.panelProps : {})}
        inert={sliding && !panel.open}
        style={sliding ? { bottom: footHeight } : undefined}
        className={`flex flex-col gap-4 overflow-y-auto p-3 text-[13px] ${
          sliding
            ? `absolute top-0 right-0 z-30 w-[280px] border-b border-l border-line bg-surface shadow-2xl transition-transform duration-150 ease-out ${panel.open ? "translate-x-0" : "translate-x-full"}`
            : "shrink-0 border-t border-line md:w-[280px] md:border-l md:border-t-0"
        }`}
      >
        {sliding && panel.open === "kept" && (
          <button
            type="button"
            onClick={panel.hide}
            title="Put the panel away · T or Esc"
            aria-label="Put the panel away"
            className="absolute right-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text"
          >
            ×
          </button>
        )}
        {riskSync ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
                Risk-Sync · {reports.length} legs{run.style && run.style !== "building" ? ` · ${run.style === "equal" ? "equal division" : "decreasing"}` : ""}
              </span>
              <SyncRisk run={run} />
            </div>
            {reports.map(({ slot, key, plan: legPlan, report: r }) => {
              const day = todays[key] ?? null;
              const legRisk = riskNow(run, r.stage === "evaluation" ? "evaluation" : "funded");
              return (
                <Fragment key={key}>
                  <AccountCard plan={legPlan} label={`L${slot}`} report={r} today={day?.pnl ?? null} balanceNow={r.balance + (day?.pnl ?? 0)} risk={legRisk} cushion={policyOf(run)?.cushion ?? 0} compact />
                  {boughtLine(slot)}
                </Fragment>
              );
            })}
          </div>
        ) : (
          <>
            <AccountCard plan={plan} report={report} today={today?.pnl ?? null} balanceNow={balanceNow} risk={risk} cushion={policyOf(run)?.cushion ?? 0} riskField={<RunRisk run={run} stage={report.stage} risk={risk} />} />
            {boughtLine(1)}
          </>
        )}
        {hasLucidFlex(run) && <LucidShare run={run} />}
        {run.mornings.length > 0 && (
          <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, results: true }))} className="rounded-md border border-line py-1.5 text-xs font-medium hover:bg-surface-2">
            Results · stats, business, six months ahead
          </button>
        )}
        {current && (
          <>
            {block && <p className="rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">{block}</p>}
            {desk.panel({ title: `This ${word.toLowerCase()}` })}
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={settings.oneClick === true} onChange={(e) => backtestStore.set((s) => ({ ...s, oneClick: e.target.checked }))} />
              One-click: Long and Short place at market
            </label>
            {note && <p className="text-xs text-loss">{note}</p>}
          </>
        )}
        <p className="mt-auto text-[11px] text-muted">A backtest. Nothing is sent to a broker.</p>
      </aside>
      </div>
    </div>
  );
}

function AccountCard({
  plan,
  label,
  report,
  today,
  balanceNow,
  risk,
  riskField,
  cushion = 0,
  compact = false,
}: {
  plan: PropPlan;
  /** Its leg in a Risk-Sync run */
  label?: string;
  report: AccountRun;
  today: number | null;
  balanceNow: number;
  risk: number;
  riskField?: ReactNode;
  /** The run's payout cushion, dollars kept above the floor */
  cushion?: number;
  /** A Risk-Sync run's card: balance, losses left and today in a line under the bar */
  compact?: boolean;
}) {
  const stage = report.stage === "done" ? "Finished" : report.stage === "funded" ? "Funded" : "Evaluation";
  // A consistency rule can put the pass above the target (Lucid's 40%): the bar and "To pass" run to where it passes
  const wait = consistencyWait(plan, report);
  const passAt = wait?.passAt ?? report.target;
  const payout = payoutWait(plan, report, cushion);
  const low = report.floor;
  const high = passAt ?? Math.max(report.balance, report.floor) + risk * 10;
  const share = (value: number) => Math.min(100, Math.max(0, ((value - low) / Math.max(1, high - low)) * 100));
  const lossesLeft = Math.floor((balanceNow - report.floor) / Math.max(1, risk));
  const paid = report.payouts.reduce((sum, p) => sum + p.toTrader, 0);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">
          {label && <span className="mr-1 font-mono text-muted">{label}</span>}
          {plan.firm} · {plan.name.split(",")[0]}
        </span>
        <span className={`rounded px-1.5 font-mono text-[10px] uppercase tracking-wider ${report.stage === "funded" ? "bg-gain-bg text-on-gain" : "bg-warn-bg text-warn"}`}>{stage}</span>
      </div>
      <div className="relative h-1.5 rounded bg-surface-2" aria-hidden>
        <i className="absolute inset-y-0 left-0 rounded bg-text" style={{ width: `${share(balanceNow)}%` }} />
        <u className="absolute -inset-y-1 w-px bg-muted" style={{ left: `${share(report.balance)}%` }} />
      </div>
      {compact ? (
        <div className="tabular flex justify-between gap-2 font-mono text-[11px]">
          <span>{formatMoney(balanceNow)}</span>
          <span className={lossesLeft <= 2 ? "text-loss" : "text-muted"} title={`At ${formatMoney(risk)} a trade`}>
            {Math.max(0, lossesLeft)} losses left
          </span>
          {today !== null && <span className={today > 0 ? "text-gain" : today < 0 ? "text-loss" : "text-muted"}>{formatMoney(today, true)}</span>}
        </div>
      ) : (
        <div className="flex justify-between text-[11px] text-muted">
          <span>Floor {formatMoney(report.floor)}</span>
          {report.target !== null && <span>Target {formatMoney(report.target)}</span>}
        </div>
      )}
      {riskField}
      {!compact && <dl className="grid grid-cols-[1fr_auto] gap-y-0.5 text-xs">
        <dt className="text-muted">Balance</dt>
        <dd className="tabular text-right font-mono">{formatMoney(balanceNow)}</dd>
        {report.target !== null && (
          <>
            <dt className="text-muted">To pass</dt>
            <dd className="tabular text-right font-mono">{formatMoney(Math.max(0, (passAt ?? report.target) - balanceNow))}</dd>
          </>
        )}
        <dt className="text-muted">Losses left</dt>
        <dd className={`tabular text-right font-mono ${lossesLeft <= 2 ? "text-loss" : ""}`}>{Math.max(0, lossesLeft)}</dd>
        {today !== null && (
          <>
            <dt className="text-muted">Today</dt>
            <dd className={`tabular text-right font-mono ${today > 0 ? "text-gain" : today < 0 ? "text-loss" : ""}`}>{formatMoney(today, true)}</dd>
          </>
        )}
        {paid > 0 && (
          <>
            <dt className="text-muted">Paid to you</dt>
            <dd className="tabular text-right font-mono text-gain">{formatMoney(paid)}</dd>
          </>
        )}
        {report.failures > 0 && (
          <>
            <dt className="text-muted">Failed</dt>
            <dd className="tabular text-right font-mono">{report.failures}×</dd>
          </>
        )}
      </dl>}
      {wait && <ConsistencyLine wait={wait} firm={plan.firm} />}
      {payout && <PayoutLine wait={payout} />}
      {compact && (paid > 0 || report.failures > 0) && (
        <p className="text-[11px] text-muted">
          {paid > 0 && <span className="text-gain">Paid {formatMoney(paid)}</span>}
          {paid > 0 && report.failures > 0 && " · "}
          {report.failures > 0 && `failed ${report.failures}×`}
        </p>
      )}
    </div>
  );
}

/** Why an evaluation past (or short of) its target waits: its best day is too large a share of the profit */
function ConsistencyLine({ wait, firm }: { wait: ConsistencyWait; firm: string }) {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const why = `${firm} passes an evaluation only when its best day is at most ${pct(wait.limit)} of the profit. The best day of this one, ${formatMoney(wait.bestDay)}, is within it once the balance reaches ${formatMoney(wait.passAt)}, if no bigger day comes first.`;
  return (
    <p className={`text-[11px] ${wait.atTarget ? "text-warn" : "text-muted"}`} title={why}>
      {wait.atTarget
        ? `Target reached · best day ${wait.share !== null ? pct(wait.share) : "—"} of profit, over ${pct(wait.limit)} · passes at ${formatMoney(wait.passAt)}`
        : `Passes at ${formatMoney(wait.passAt)} · best day ${formatMoney(wait.bestDay)}, ${pct(wait.limit)} rule`}
    </p>
  );
}

/** What a funded account's next payout waits on: the firm's rules still short, its least and the run's cushion */
function PayoutLine({ wait }: { wait: NonNullable<ReturnType<typeof payoutWait>> }) {
  if (!wait.waits.length) return null;
  return (
    <p className="text-[11px] text-muted" title={wait.waits.map((w) => w.detail).join("\n")}>
      Next payout: {wait.waits.map((w) => w.text).join(" · ")}
    </p>
  );
}

/** Lucid's consistency for the run's LucidFlex evaluations: 40%, or 50% with the add-on; changing it reads the run's days again */
function LucidShare({ run }: { run: BacktestRun }) {
  const on = run.lucidAddOn === true;
  const chip = (value: boolean, text: string) => (
    <button
      type="button"
      aria-pressed={on === value}
      onClick={() => updateRun(run.id, (r) => ({ ...r, lucidAddOn: value || undefined }))}
      className={`rounded px-1.5 py-0.5 font-mono ${on === value ? "bg-text text-bg" : "text-muted hover:bg-surface-2"}`}
    >
      {text}
    </button>
  );
  return (
    <div className="flex items-center justify-between gap-2 text-[11px]" title="Lucid's evaluation consistency: a best day of at most 40% of the profit, or 50% with the add-on bought at checkout. Changing it reads this run's days again.">
      <span className="text-muted">Lucid consistency</span>
      <span className="flex gap-0.5">
        {chip(false, "40%")}
        {chip(true, `${Math.round(LUCID_ADD_ON_SHARE * 100)}% add-on`)}
      </span>
    </div>
  );
}

/** A Risk-Sync run's risk a trade, each account at its stage's: one field, or the evaluation's and funded's apart */
function SyncRisk({ run }: { run: BacktestRun }) {
  const apart = run.evalRisk !== undefined && run.evalRisk !== run.risk;
  if (!apart) return <RunRisk run={run} stage="funded" risk={run.risk} label="Risk a trade · each account" />;
  return (
    <>
      <RunRisk run={run} stage="evaluation" risk={run.evalRisk!} />
      <RunRisk run={run} stage="funded" risk={run.risk} />
    </>
  );
}

/**
 * The dollars a trade risks, typed here at any time (5 Dec 2026, a user: there was nowhere obvious to enter it once a
 * backtest was under way, only on its setup). It sets the risk of the stage the account is in: an evaluation's own when
 * the run keeps one apart from the funded risk, else the one risk the run trades at. Trades already taken keep theirs.
 */
function RunRisk({ run, stage, risk, label }: { run: BacktestRun; stage: ReturnType<typeof standing>["stage"]; risk: number; label?: string }) {
  const [text, setText] = useState(String(risk));
  useEffect(() => setText(String(risk)), [risk]);
  const apart = run.evalRisk !== undefined && run.evalRisk !== run.risk;
  const commit = (value: string) => {
    const next = Math.round(Number(value.replace(/[$,\s]/g, "")));
    if (!(Number.isFinite(next) && next > 0)) return setText(String(risk));
    if (next === risk) return;
    updateRun(run.id, (r) => {
      if (stage === "evaluation" && apart) return { ...r, evalRisk: next };
      // One risk for both stages, or a funded account's own: the run's risk
      const kept = { ...r, risk: next };
      if (stage !== "evaluation" && apart) return kept;
      delete kept.evalRisk;
      return kept;
    });
  };
  return (
    <label className="flex items-center gap-2 text-xs" title="Dollars a trade risks at its stop: each new box is sized to it">
      <span className="text-muted">{label ?? `Risk a trade${apart ? (stage === "evaluation" ? " · evaluation" : " · funded") : ""}`}</span>
      <span className="ml-auto flex w-[96px] items-center rounded-md border border-line px-1.5 focus-within:border-accent">
        <span className="text-muted">$</span>
        <input
          aria-label="Risk a trade"
          inputMode="numeric"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            if (event.key === "Escape") {
              setText(String(risk));
              (event.target as HTMLInputElement).blur();
            }
          }}
          className="tabular w-full min-w-0 bg-transparent py-1 pl-0.5 text-right font-mono text-[13px] outline-none"
        />
      </span>
    </label>
  );
}

type NextDay = "next" | "random" | { from: string };

function DaySummary({
  run,
  reports,
  onNext,
  note,
  sessions,
}: {
  run: BacktestRun;
  reports: ReturnType<typeof standings>;
  onNext(how: NextDay): void;
  note: string | null;
  sessions: readonly { date: string }[];
}) {
  useEffect(() => logNote(`day summary shown: ${run.mornings[run.mornings.length - 1]?.date ?? "?"}`), []); // eslint-disable-line react-hooks/exhaustive-deps
  const report = reports[0].report;
  const index = run.mornings.length - 1;
  const morning = run.mornings[index];
  const sync = reports.length > 1;
  // A Risk-Sync run's day is every account's together, each leg's own on a line under it
  const step = sync ? { pnl: reports.reduce((sum, r) => sum + (r.report.steps[index]?.pnl ?? 0), 0), balance: null } : report.steps[index];
  // A Risk-Sync run's morning leads with its ideas in R, each one trade (5 Dec 2026); the accounts' dollars under it
  const ideasR = sync ? runTrades(run).filter((t) => t.morning === index).reduce((sum, t) => sum + t.r, 0) : 0;
  const events = sync ? [] : eventWords(report, index);
  const session = runSession(run, morning.date);
  // The first leg whose account a milestone happened to (leg 1's alone in a run of one account)
  const marked = reports.map((r) => ({ ...r, milestone: milestoneOf(run, r.report, index, riskNow(run, r.report.steps[index]?.stage === "evaluation" ? "evaluation" : "funded")) })).find((r) => r.milestone);
  const milestone = marked?.milestone ?? null;
  // A growing run: what this morning's passes and payouts bought, trading from the next morning
  const boughtNow = milestone && milestone.kind !== "failed" ? boughtAfter(run, index) : [];
  const cost = formatMoney(run.growth?.evalCost ?? 0);
  const bought =
    !run.growth || !milestone || milestone.kind === "failed" || (milestone.kind === "passed" && run.growth.onPass === false)
      ? null
      : boughtNow.length
        ? `Bought ${boughtNow.length === 1 ? "a new evaluation" : `${boughtNow.length} new evaluations`} (${cost}${boughtNow.length === 1 ? "" : " each"}): ${boughtNow.map((a) => a.name).join(", ")}. ${boughtNow.length === 1 ? "It trades" : "They trade"} your trades from the next ${dayWord(run).toLowerCase()}.`
        : `No new evaluation bought: ${(marked?.plan ?? planOf(run)).firm} already holds all the accounts it allows.`;
  const word = dayWord(run);
  const others = <OtherDays run={run} onNext={onNext} sessions={sessions} />;
  const legRows = sync ? (
          <dl className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-2 gap-y-1 text-xs">
            {reports.map(({ slot, key, plan: legPlan, report: r }) => {
              const legStep = r.steps[index];
              const said = eventWords(r, index);
              return (
                <div key={key} className="contents">
                  <dt className="font-mono text-muted">L{slot}</dt>
                  <dd className="min-w-0 truncate">
                    {legPlan.firm}
                    {said.length > 0 && <span className="font-medium"> · {said.join(" · ")}</span>}
                  </dd>
                  <dd className={`tabular text-right font-mono ${(legStep?.pnl ?? 0) > 0 ? "text-gain" : (legStep?.pnl ?? 0) < 0 ? "text-loss" : "text-muted"}`}>
                    {formatMoney(legStep?.pnl ?? 0, true)}
                  </dd>
                </div>
              );
            })}
          </dl>
  ) : null;
  if (milestone) {
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-surface/80 p-4 backdrop-blur-[2px]">
        <div className="flex w-full max-w-md flex-col gap-2">
          <MilestoneCard
            milestone={milestone}
            plan={marked?.plan ?? planOf(run)}
            date={`${sync && marked ? `L${marked.slot} · ` : ""}${session ? `${weekdayName(session.weekday)} ${morning.date}` : morning.date}`}
            bought={bought}
            onNext={() => onNext("next")}
          />
          <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface px-4 py-3">
            {legRows}
            {others}
          </div>
          <UpdatesPrompt className="bg-surface" />
          {note && <p className="rounded-md bg-surface px-3 py-2 text-xs text-loss">{note}</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-surface/80 p-4 backdrop-blur-[2px]">
      <div className="flex w-full max-w-sm flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-sm">
        <span className="text-xs text-muted">
          {word} {index + 1}
          {session && ` · ${weekdayName(session.weekday)} ${morning.date}`}
        </span>
        {sync ? (
          <div className={`text-2xl font-semibold tracking-tight ${ideasR >= 0.05 ? "text-gain" : ideasR <= -0.05 ? "text-loss" : ""}`}>
            {ideasR >= 0 ? "+" : "−"}
            {Math.abs(ideasR).toFixed(2)}R
          </div>
        ) : (
          <div className={`text-2xl font-semibold tracking-tight ${(step?.pnl ?? 0) > 0 ? "text-gain" : (step?.pnl ?? 0) < 0 ? "text-loss" : ""}`}>
            {step ? formatMoney(step.pnl, true) : "$0.00"}
          </div>
        )}
        <span className="text-sm text-muted">
          {morning.orders.length ? `${morning.day?.trades ?? 0} ${sync ? "idea" : "trade"}${morning.day?.trades === 1 ? "" : "s"}` : "No trades"}
          {sync ? ` · ${formatMoney(step?.pnl ?? 0, true)} across ${reports.length} accounts` : ` · balance ${formatMoney(step?.balance ?? report.balance)}`}
        </span>
        {legRows}
        {events.map((e) => (
          <p key={e} className="rounded-md bg-surface-2 px-3 py-2 text-sm font-medium">
            {e}
          </p>
        ))}
        {note && <p className="text-xs text-loss">{note}</p>}
        <button type="button" onClick={() => onNext("next")} className="rounded-lg bg-accent py-2.5 font-semibold text-accent-text">
          Next {word.toLowerCase()}
        </button>
        <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, results: true }))} className="text-left text-xs font-medium text-muted hover:text-text">
          Results so far →
        </button>
        {others}
        <UpdatesPrompt />
      </div>
    </div>
  );
}

/** Another day than the next: one at random not played yet, or the first from a date */
function OtherDays({ run, onNext, sessions }: { run: BacktestRun; onNext(how: NextDay): void; sessions: readonly { date: string }[] }) {
  const first = sessions[0]?.date;
  const last = sessions[sessions.length - 1]?.date;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted">Or</span>
      <button type="button" onClick={() => onNext("random")} className="rounded-md border border-line px-2 py-1 font-medium hover:bg-surface-2">
        A random day
      </button>
      {!run.honest && first && (
        <label className="flex items-center gap-1 text-muted">
          from
          <input
            type="date"
            min={first}
            max={last}
            onChange={(e) => e.target.value && onNext({ from: e.target.value })}
            className="h-7 rounded-md border border-line bg-surface px-1 font-mono text-text"
            aria-label="Play the first day from a date"
          />
        </label>
      )}
    </div>
  );
}

/** "09:45", New York time */
/** "09:31", or "09:31:15" inside a minute */
function clockOf(at: number): string {
  const minute = etMinuteOfDay(at);
  const second = Math.round(at - Math.floor(at / 60) * 60);
  const hm = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return second ? `${hm}:${String(second).padStart(2, "0")}` : hm;
}
