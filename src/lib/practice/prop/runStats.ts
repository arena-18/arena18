import { getSymbol } from "../../market/symbols";
import { etMinuteOfDay } from "../../market/time";
import type { NewsNear } from "../../news/news";
import { legEntries, legStops, THIRDS, type RiskStyle } from "../../risksync/sizing";
import { GRADES, type Grade, type TradeKind } from "../../risksync/types";
import { targetAtR } from "../../trading/positionPlan";
import { WEEKDAYS, type Weekday } from "../sessions";
import type { ExitReason, PracticeOrder } from "../simulate";
import { newsRow, NEWS_ROWS } from "../newsRows";

// A prop run's trading in numbers (25 Oct 2026). From each
// morning's trades and their orders as armed:
//   - each idea as one plain trade (`oneR`): in at leg 1's fill, out where the idea ended (the deepest filled leg's exit,
//     where a trade ends in every style), R against its stop as armed, so a 1:1 idea wins +1R or loses −1R however many
//     legs filled. Its coin flip is a random walk's chance of the target before the stop: 1 / (1 + its target in R);
//   - each leg on its own: fills, wins per fill against its own coin flip (from its fill to its own stop, over its stop to
//     the target: 50%, 33%, 17% building at thirds; 25%, 20%, 17% in equal division), R, losing runs and its worst fall;
//   - the ideas cut by time, side, kind, the idea of the morning, legs filled and more.
// "As traded" is every leg's R as the journal counts it, and dollars across the accounts, the account kept at the invalidation
// (`PracticeOrder.wide`, armed with the idea from the same moment) counted with its idea as one more part (29 Oct 2026: its
// wins were left out, so a run read L1's losses and none of them). A run shown replayed in another
// risk style (restyle.ts) puts that style's legs and R in their place; the 1:1 idea stays as traded, as a style changes
// how the legs are sized and stopped, not where price went. The readings (an "early" ending, the 90% ranges) are this app's.

/** A practice trade as the stats read it (practiceStore's PracticeTradeRecord) */
export interface StatTrade {
  id: string;
  symbol: string;
  side: "long" | "short";
  entry: "market" | "limit" | "stop";
  /** Unix seconds: armed, and out */
  at: number;
  exitTime: number | null;
  r: number;
  pnl?: number;
  exitReason: ExitReason | null;
  uncertain: boolean;
  legs: readonly { slot: number; fill: number | null; exit: number | null; r: number | null }[];
  grade?: Grade;
  kind?: TradeKind;
  tag?: "clean" | "mistake" | "aplus";
  news?: NewsNear;
  structure?: { news?: NewsNear };
}

/** A morning of the run as practice keeps it */
export interface StatMorning {
  day: number;
  date: string;
  weekday: Weekday;
  trades: readonly StatTrade[];
  orders?: readonly PracticeOrder[];
}

/** How an idea ended as one trade: at its target, at its stop (a loss), or otherwise (break-even, by hand, the close) */
export type IdeaEnding = "target" | "stop" | "early";

export interface StatLeg {
  slot: 1 | 2 | 3;
  /** The idea had an account on this leg */
  planned: boolean;
  filled: boolean;
  /** Its R as the journal counts it; null when it did not fill */
  r: number | null;
  /** A random walk's chance of this leg reaching the target from its fill before its own stop */
  coin: number | null;
}

/** The account kept at the invalidation beside an idea: its own stop and target, armed from the same moment */
export interface StatInv {
  /** It went in with at least one contract (before 29 Oct 2026 practice armed it with none where one was too much) */
  filled: boolean;
  noContract: boolean;
  /** Its R as the journal counts it, and dollars; null while it did not go in */
  r: number | null;
  pnl: number | null;
  ending: IdeaEnding | null;
  /** A random walk's chance of its target before its stop, from its fill */
  coin: number | null;
}

export interface StatIdea {
  id: string;
  /** The run's morning (from 0) and its trade date */
  day: number;
  date: string;
  weekday: Weekday;
  symbol: string;
  dir: 1 | -1;
  at: number;
  exitTime: number | null;
  entry: StatTrade["entry"];
  style: RiskStyle;
  /** Its place among the morning's ideas, from 1 */
  nth: number;
  kind?: TradeKind;
  grade?: Grade;
  tag?: StatTrade["tag"];
  news?: NewsNear;
  /** The idea as one trade, in R of leg 1's fill to its stop as armed; null without its order */
  oneR: number | null;
  /** Its target in that R */
  targetR: number | null;
  /** A random walk's chance of its target before its stop */
  coin: number | null;
  ending: IdeaEnding;
  /** As traded (or replayed): every leg's R as the journal counts it, and dollars across its accounts, the invalidation's in */
  r: number;
  pnl: number | null;
  legs: [StatLeg, StatLeg, StatLeg];
  /** The account kept at the invalidation beside it, as traded; absent without one or in a replayed style */
  inv?: StatInv;
  uncertain: boolean;
}

/** One trade played again another way: its R as the journal counts it, its dollars across the accounts, and each leg's */
export interface ReplayedTrade {
  id: string;
  day: number;
  r: number;
  pnl: number;
  legs: { slot: number; r: number; pnl: number }[];
  exitReason: string | null;
  uncertain: boolean;
}

/** A replayed run's trades, in its style */
export interface StatReplay {
  style: RiskStyle;
  trades: readonly ReplayedTrade[];
}

const SLOTS = [1, 2, 3] as const;
/** Under this many R either way, a leg or a day is even */
const EVEN = 0.05;
/** An idea out at its stop for less than this is not a full loss: a stop moved to break-even */
const LOST = -0.1;

/** A random walk's chance of reaching `target` from `from` before `stop`; null when they are not in that order */
export function coinFlip(from: number, stop: number, target: number): number | null {
  const down = Math.abs(from - stop);
  const up = Math.abs(target - from);
  if (!(down > 0) || !(up > 0) || Math.sign(target - from) === Math.sign(stop - from)) return null;
  return down / (up + down);
}

/** Wilson score interval for k of n, 90% by default */
export function wilsonRange(k: number, n: number, z = 1.645): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Where a coin flip's rate sits against a rate's 90% range */
export type AgainstCoin = "above" | "within" | "below";
const against = (range: [number, number] | null, coin: number | null): AgainstCoin | null =>
  range === null || coin === null ? null : coin < range[0] ? "above" : coin > range[1] ? "below" : "within";

const mean = (values: readonly number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);
const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

/** The deepest fall from a high of a running total, as a positive number */
export function worstFall(values: readonly number[]): number {
  let total = 0;
  let peak = 0;
  let fall = 0;
  for (const v of values) {
    total += v;
    peak = Math.max(peak, total);
    fall = Math.max(fall, peak - total);
  }
  return round(fall);
}

const running = (values: readonly number[]) => {
  let total = 0;
  return values.map((v) => round((total += v)));
};

/** The run's ideas in order, morning by morning: those that went in, as traded or in a replayed style */
export function statIdeas(mornings: readonly StatMorning[], replay: StatReplay | null = null): StatIdea[] {
  const again = replay ? new Map(replay.trades.map((t) => [t.id, t])) : null;
  const out: StatIdea[] = [];
  for (const morning of [...mornings].sort((a, b) => a.day - b.day)) {
    // The account kept at the invalidation beside a trade (`PracticeOrder.wide`) is the same idea: counted with it, not again
    const wideOf = invPartners(morning);
    const trades = [...morning.trades]
      .filter((t) => t.legs.some((l) => l.slot === 1 && l.fill !== null) && !morning.orders?.find((o) => o.id === t.id)?.wide)
      .sort((a, b) => a.at - b.at);
    trades.forEach((trade, index) => {
      const replayed = again?.get(trade.id);
      // A trade the replay could not play (no minutes kept for its day) is left out of that view
      if (again && !replayed) return;
      const order = morning.orders?.find((o) => o.id === trade.id) ?? null;
      const idea = ideaOf(trade, order, morning, index + 1, replay?.style ?? null, replayed ?? null);
      const wide = replayed ? null : (wideOf.get(trade.id) ?? null);
      out.push(wide ? withInv(idea, invOf(wide.order, morning.trades.find((t) => t.id === wide.order.id) ?? null)) : idea);
    });
  }
  return out;
}

/** Each idea's order id to the account kept at the invalidation armed with it: same market and side, from the same moment */
function invPartners(morning: StatMorning): Map<string, { order: PracticeOrder }> {
  const out = new Map<string, { order: PracticeOrder }>();
  const orders = morning.orders ?? [];
  for (const wide of orders.filter((o) => o.wide)) {
    const main = orders.find((o) => !o.wide && !out.has(o.id) && o.symbol === wide.symbol && o.side === wide.side && o.at === wide.at);
    if (main) out.set(main.id, { order: wide });
  }
  return out;
}

const endingOf = (trade: StatTrade, r: number): IdeaEnding => (trade.exitReason === "target" ? "target" : trade.exitReason === "stop" && r < LOST ? "stop" : "early");

/** The invalidation account's part, from its order and its trade record (none while it never filled) */
function invOf(order: PracticeOrder, trade: StatTrade | null): StatInv {
  const noContract = !(order.riskSync?.accounts.some((a) => a.contracts > 0) ?? true);
  const fill = trade?.legs.find((l) => l.slot === 1)?.fill ?? null;
  if (!trade || fill === null || noContract) return { filled: false, noContract, r: null, pnl: null, ending: null, coin: null };
  const tick = getSymbol(order.symbol).tickSize;
  const target = order.targetR ? targetAtR(fill, order.stop, order.targetR, tick) : order.target;
  return { filled: true, noContract, r: trade.r, pnl: trade.pnl ?? null, ending: endingOf(trade, trade.r), coin: coinFlip(fill, order.stop, target) };
}

/** An idea with the invalidation's part counted in its R and dollars as traded */
function withInv(idea: StatIdea, inv: StatInv): StatIdea {
  if (!inv.filled) return { ...idea, inv };
  return {
    ...idea,
    inv,
    r: round(idea.r + (inv.r ?? 0)),
    pnl: idea.pnl === null && inv.pnl === null ? null : Math.round(((idea.pnl ?? 0) + (inv.pnl ?? 0)) * 100) / 100,
  };
}

function ideaOf(trade: StatTrade, order: PracticeOrder | null, morning: StatMorning, nth: number, style: RiskStyle | null, replayed: ReplayedTrade | null): StatIdea {
  const dir = trade.side === "long" ? 1 : -1;
  const legStyle = style ?? order?.style ?? "building";
  const fill1 = trade.legs.find((l) => l.slot === 1)?.fill ?? null;
  // Where the idea ended: the deepest filled leg's exit
  const deepest = [...trade.legs].filter((l) => l.fill !== null && l.exit !== null).sort((a, b) => b.slot - a.slot)[0];
  let oneR: number | null = null;
  let targetR: number | null = null;
  let coin: number | null = null;
  let entries: number[] | null = null;
  let stops: number[] | null = null;
  let target: number | null = null;
  const used = order?.riskSync ? new Set<number>(order.riskSync.accounts.map((a) => a.slot)) : new Set<number>(SLOTS);
  if (order && fill1 !== null && Math.abs(fill1 - order.stop) > 0) {
    const tick = getSymbol(order.symbol).tickSize;
    const risk = Math.abs(fill1 - order.stop);
    target = order.targetR ? targetAtR(fill1, order.stop, order.targetR, tick) : order.target;
    targetR = round((dir * (target - fill1)) / risk);
    coin = coinFlip(fill1, order.stop, target);
    if (deepest?.exit != null) oneR = round((dir * (deepest.exit - fill1)) / risk);
    entries = legEntries(fill1, order.stop, tick, order.placement ?? THIRDS);
    stops = legStops(entries, order.stop, [...used], legStyle);
  }
  const lost = oneR !== null ? oneR < LOST : trade.r < 0;
  const ending: IdeaEnding = trade.exitReason === "target" ? "target" : trade.exitReason === "stop" && lost ? "stop" : "early";
  const legs = SLOTS.map((slot): StatLeg => {
    const traded = trade.legs.find((l) => l.slot === slot);
    const again = replayed?.legs.find((l) => l.slot === slot);
    const filled = replayed ? again !== undefined : traded?.fill != null;
    const r = replayed ? (again?.r ?? null) : (traded?.r ?? null);
    // A replay's legs 2 and 3 rest where planned; as traded, where they filled
    const at = (replayed ? null : traded?.fill) ?? entries?.[slot - 1] ?? null;
    const legCoin = filled && at !== null && stops && target !== null ? coinFlip(at, stops[slot - 1], target) : null;
    return { slot, planned: used.has(slot), filled, r: filled ? r : null, coin: legCoin };
  }) as [StatLeg, StatLeg, StatLeg];
  const news = trade.news ?? trade.structure?.news;
  return {
    id: trade.id,
    day: morning.day,
    date: morning.date,
    weekday: morning.weekday,
    symbol: trade.symbol,
    dir,
    at: trade.at,
    exitTime: trade.exitTime,
    entry: trade.entry,
    style: legStyle,
    nth,
    ...(trade.kind ? { kind: trade.kind } : {}),
    ...(trade.grade ? { grade: trade.grade } : {}),
    ...(trade.tag ? { tag: trade.tag } : {}),
    ...(news ? { news } : {}),
    oneR,
    targetR,
    coin,
    ending,
    r: replayed ? replayed.r : trade.r,
    pnl: replayed ? replayed.pnl : (trade.pnl ?? null),
    legs,
    uncertain: replayed ? replayed.uncertain : trade.uncertain,
  };
}

/** Armed ideas whose leg 1 never went in */
export function unfilledIdeas(mornings: readonly StatMorning[]): number {
  let count = 0;
  for (const m of mornings) {
    const went = new Set(m.trades.filter((t) => t.legs.some((l) => l.slot === 1 && l.fill !== null)).map((t) => t.id));
    for (const o of m.orders ?? []) if (!went.has(o.id)) count += 1;
  }
  return count;
}

export interface IdeaSummary {
  /** Ideas that went in, armed ones that never did, mornings played and those with an idea */
  ideas: number;
  unfilled: number;
  mornings: number;
  traded: number;
  /** As one trade: out at the target, at the stop, and otherwise */
  targets: number;
  stops: number;
  early: number;
  /** Targets of the ideas decided (target or stop), its 90% range, and a coin flip's rate for them */
  winRate: number | null;
  range: [number, number] | null;
  coin: number | null;
  vsCoin: AgainstCoin | null;
  /** R an idea as one trade, in all, and the target's R on average */
  oneR: number | null;
  oneTotal: number;
  targetR: number | null;
  /** As traded: R in all and an idea, dollars, wins against losses */
  r: number;
  avgR: number | null;
  pnl: number | null;
  profitFactor: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** The deepest falls, as traded and as one trade, in R */
  fall: number;
  oneFall: number;
  /** Ideas stopped in a row now and at most, and targets in a row at most */
  losingNow: number;
  losingWorst: number;
  winningBest: number;
  /** Mornings by R as traded: green, red, the best and worst, and R a morning played */
  green: number;
  red: number;
  best: { day: number; r: number } | null;
  worst: { day: number; r: number } | null;
  dayR: number | null;
}

export function summarize(ideas: readonly StatIdea[], mornings: number, unfilled: number): IdeaSummary {
  const targets = ideas.filter((i) => i.ending === "target");
  const stops = ideas.filter((i) => i.ending === "stop");
  const decided = [...targets, ...stops];
  const winRate = decided.length ? targets.length / decided.length : null;
  const range = decided.length ? wilsonRange(targets.length, decided.length) : null;
  const coins = decided.flatMap((i) => (i.coin === null ? [] : [i.coin]));
  const coin = mean(coins);
  const ones = ideas.flatMap((i) => (i.oneR === null ? [] : [i.oneR]));
  const rs = ideas.map((i) => i.r);
  const wins = rs.filter((r) => r > EVEN);
  const losses = rs.filter((r) => r < -EVEN);
  const won = wins.reduce((s, r) => s + r, 0);
  const lost = -losses.reduce((s, r) => s + r, 0);
  const pnls = ideas.flatMap((i) => (i.pnl === null ? [] : [i.pnl]));
  let losingNow = 0;
  let losingWorst = 0;
  let winningNow = 0;
  let winningBest = 0;
  for (const idea of ideas) {
    losingNow = idea.ending === "stop" ? losingNow + 1 : 0;
    winningNow = idea.ending === "target" ? winningNow + 1 : 0;
    losingWorst = Math.max(losingWorst, losingNow);
    winningBest = Math.max(winningBest, winningNow);
  }
  const byDay = new Map<number, number>();
  for (const idea of ideas) byDay.set(idea.day, (byDay.get(idea.day) ?? 0) + idea.r);
  const days = [...byDay].map(([day, r]) => ({ day, r: round(r) }));
  const best = days.length ? days.reduce((a, b) => (b.r > a.r ? b : a)) : null;
  const worst = days.length ? days.reduce((a, b) => (b.r < a.r ? b : a)) : null;
  const total = rs.reduce((s, r) => s + r, 0);
  return {
    ideas: ideas.length,
    unfilled,
    mornings,
    traded: byDay.size,
    targets: targets.length,
    stops: stops.length,
    early: ideas.length - decided.length,
    winRate,
    range,
    coin,
    vsCoin: against(range, coin),
    oneR: mean(ones),
    oneTotal: round(ones.reduce((s, r) => s + r, 0)),
    targetR: mean(ideas.flatMap((i) => (i.targetR === null ? [] : [i.targetR]))),
    r: round(total),
    avgR: mean(rs),
    pnl: pnls.length ? Math.round(pnls.reduce((s, p) => s + p, 0) * 100) / 100 : null,
    profitFactor: lost > 0 ? round(won / lost, 2) : null,
    avgWin: mean(wins),
    avgLoss: mean(losses),
    fall: worstFall(rs),
    oneFall: worstFall(ones),
    losingNow,
    losingWorst,
    winningBest,
    green: days.filter((d) => d.r > EVEN).length,
    red: days.filter((d) => d.r < -EVEN).length,
    best,
    worst,
    dayR: mornings ? total / mornings : null,
  };
}

export type LegMark = "W" | "L" | "B";

export interface LegStat {
  slot: 1 | 2 | 3;
  /** The account kept at the invalidation (`invStat`), not a Risk-Sync leg */
  inv?: true;
  /** Its ideas where it went in with no contract, one being more than its risk (practice before 29 Oct 2026) */
  noContract?: number;
  /** Ideas with an account on this leg, and those where it filled */
  planned: number;
  filled: number;
  fillRate: number | null;
  wins: number;
  losses: number;
  /** Wins per fill, its 90% range, and a coin flip's rate for those fills */
  hitRate: number | null;
  range: [number, number] | null;
  coin: number | null;
  vsCoin: AgainstCoin | null;
  /** R per fill and in all */
  avgR: number | null;
  totalR: number;
  /** Losses in a row now and at most, and its deepest fall in R */
  losingNow: number;
  losingWorst: number;
  fall: number;
  /** The last fills, newest first */
  recent: LegMark[];
  /** Its running R after each idea (0 where it did not fill), to set beside the ideas' */
  curve: number[];
}

/** Each leg on its own, over the ideas in order */
export function legStats(ideas: readonly StatIdea[], recent = 10): [LegStat, LegStat, LegStat] {
  return SLOTS.map((slot) => statOf(slot, ideas.map((i) => i.legs[slot - 1]), recent)) as [LegStat, LegStat, LegStat];
}

/** The account kept at the invalidation on its own, as a leg is read; null for a run with none */
export function invStat(ideas: readonly StatIdea[], recent = 10): LegStat | null {
  const withInv = ideas.filter((i) => i.inv);
  if (!withInv.length) return null;
  const parts = ideas.map((i): Omit<StatLeg, "slot"> => ({ planned: Boolean(i.inv), filled: Boolean(i.inv?.filled), r: i.inv?.r ?? null, coin: i.inv?.coin ?? null }));
  const noContract = withInv.filter((i) => i.inv!.noContract).length;
  return { ...statOf(1, parts, recent), inv: true, ...(noContract ? { noContract } : {}) };
}

/** One leg's fills read in order: wins against its coin flip, R, its losing runs and its fall */
function statOf(slot: 1 | 2 | 3, legs: readonly Omit<StatLeg, "slot">[], recent: number): LegStat {
  const fills = legs.filter((l) => l.filled && l.r !== null);
  const rs = fills.map((l) => l.r!);
  const wins = rs.filter((r) => r > EVEN).length;
  const losses = rs.filter((r) => r < -EVEN).length;
  let losingNow = 0;
  let losingWorst = 0;
  for (const r of rs) {
    losingNow = r < -EVEN ? losingNow + 1 : r > EVEN ? 0 : losingNow;
    losingWorst = Math.max(losingWorst, losingNow);
  }
  const planned = legs.filter((l) => l.planned).length;
  const range = fills.length ? wilsonRange(wins, fills.length) : null;
  const coin = mean(fills.flatMap((l) => (l.coin === null ? [] : [l.coin])));
  return {
    slot,
    planned,
    filled: fills.length,
    fillRate: planned ? fills.length / planned : null,
    wins,
    losses,
    hitRate: fills.length ? wins / fills.length : null,
    range,
    coin,
    vsCoin: against(range, coin),
    avgR: mean(rs),
    totalR: round(rs.reduce((s, r) => s + r, 0)),
    losingNow,
    losingWorst,
    fall: worstFall(rs),
    recent: rs
      .slice(-recent)
      .reverse()
      .map((r) => (r > EVEN ? "W" : r < -EVEN ? "L" : "B")),
    curve: running(legs.map((l) => (l.filled && l.r !== null ? l.r : 0))),
  };
}

/** The ideas' running R, as traded and as one trade, after each idea */
export function ideaCurves(ideas: readonly StatIdea[]): { traded: number[]; one: number[] } {
  return { traded: running(ideas.map((i) => i.r)), one: running(ideas.map((i) => i.oneR ?? 0)) };
}

export type StatCut = "time" | "side" | "kind" | "nth" | "legs" | "entry" | "weekday" | "grade" | "tag" | "news";
export const STAT_CUTS: { key: StatCut; label: string }[] = [
  { key: "time", label: "Time" },
  { key: "side", label: "Long · short" },
  { key: "kind", label: "Reversal · continuation" },
  { key: "nth", label: "Idea of the morning" },
  { key: "legs", label: "Legs filled" },
  { key: "entry", label: "Entry" },
  { key: "weekday", label: "Weekday" },
  { key: "grade", label: "Grade" },
  { key: "tag", label: "Your tag" },
  { key: "news", label: "Red news" },
];

export interface CutRow {
  label: string;
  ideas: number;
  targets: number;
  stops: number;
  /** Targets of those decided */
  winRate: number | null;
  /** R an idea as one trade, and as traded in all and an idea */
  oneR: number | null;
  r: number;
  avgR: number;
}

function rowOf(label: string, ideas: readonly StatIdea[]): CutRow {
  const targets = ideas.filter((i) => i.ending === "target").length;
  const stops = ideas.filter((i) => i.ending === "stop").length;
  const r = ideas.reduce((s, i) => s + i.r, 0);
  return {
    label,
    ideas: ideas.length,
    targets,
    stops,
    winRate: targets + stops ? targets / (targets + stops) : null,
    oneR: mean(ideas.flatMap((i) => (i.oneR === null ? [] : [i.oneR]))),
    r: round(r),
    avgR: ideas.length ? r / ideas.length : 0,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The ideas cut one way, in that cut's own order; a row only where there are ideas */
export function cutIdeas(ideas: readonly StatIdea[], by: StatCut): CutRow[] {
  const groups = (list: { label: string; of: (i: StatIdea) => boolean }[]) =>
    list.map((g) => rowOf(g.label, ideas.filter(g.of))).filter((row) => row.ideas > 0);
  switch (by) {
    case "time": {
      // The half hour it was armed in, New York time
      const halves = [...new Set(ideas.map((i) => Math.floor(etMinuteOfDay(i.at) / 30) * 30))].sort((a, b) => a - b);
      return groups(halves.map((m) => ({ label: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, of: (i) => Math.floor(etMinuteOfDay(i.at) / 30) * 30 === m })));
    }
    case "side":
      return groups([
        { label: "Long", of: (i) => i.dir === 1 },
        { label: "Short", of: (i) => i.dir === -1 },
      ]);
    case "kind":
      return groups([
        { label: "Reversal", of: (i) => i.kind === "reversal" },
        { label: "Continuation", of: (i) => i.kind === "continuation" },
        { label: "Not called", of: (i) => !i.kind },
      ]);
    case "nth":
      return groups([
        { label: "First of the morning", of: (i) => i.nth === 1 },
        { label: "Second", of: (i) => i.nth === 2 },
        { label: "Third or later", of: (i) => i.nth >= 3 },
      ]);
    case "legs":
      return groups([1, 2, 3].map((n) => ({ label: n === 1 ? "Leg 1 only" : n === 2 ? "Legs 1 and 2" : "All three", of: (i: StatIdea) => i.legs.filter((l) => l.filled).length === n })));
    case "entry":
      return groups([
        { label: "At market", of: (i) => i.entry === "market" },
        { label: "Limit", of: (i) => i.entry === "limit" },
        { label: "Stop", of: (i) => i.entry === "stop" },
      ]);
    case "weekday":
      return groups(WEEKDAYS.map((day) => ({ label: day, of: (i: StatIdea) => i.weekday === day })));
    case "grade":
      return groups([...GRADES.map((g) => ({ label: `${g} setups`, of: (i: StatIdea) => i.grade === g })), { label: "Not graded", of: (i) => !i.grade }]);
    case "tag":
      return groups([
        { label: "A+", of: (i) => i.tag === "aplus" },
        { label: "Clean", of: (i) => i.tag === "clean" },
        { label: "Mistake", of: (i) => i.tag === "mistake" },
        { label: "Not tagged", of: (i) => !i.tag },
      ]);
    case "news":
      return groups(NEWS_ROWS.map((label) => ({ label, of: (i: StatIdea) => newsRow(i.news) === label })));
  }
}
