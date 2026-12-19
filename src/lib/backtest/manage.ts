import { aggregateBars } from "../market/aggregate";
import { firstAtOrAfter } from "../market/replay";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { levelsAt, simulate, type PracticeMove, type PracticeOrder, type TrailSpell } from "../practice/simulate";
import type { OpenTrade } from "../trading/manageTrade";
import { trailByR, trailBySwing, type SplitTarget, type TrailRule } from "../trading/scaling";

// Managing a practice trade as the Trade page manages a live one (3 Dec 2026, a backtest "traded as live"): closing
// part of it, half at 1R and the rest left to run, a trailing stop, and moving its stop and target. Everything is kept
// as what was done and when, so the replay plays it the same way every time and rewinding undoes it (practice/rewind.ts).

/** The contracts a practice trade holds (its one account's) */
export const contractsOf = (order: PracticeOrder): number => order.riskSync?.accounts[0]?.contracts ?? 0;

function withContracts(order: PracticeOrder, contracts: number): PracticeOrder {
  if (!order.riskSync) return order;
  return { ...order, riskSync: { ...order.riskSync, accounts: order.riskSync.accounts.map((a, i) => (i === 0 ? { ...a, contracts } : a)) } };
}

/** A part of `order` split off at `at`, `contracts` of its own: it fills and exits with the trade until told otherwise */
function partOf(orders: readonly PracticeOrder[], order: PracticeOrder, contracts: number, at: number): PracticeOrder {
  const n = orders.filter((o) => o.partOf?.id === order.id).length + 1;
  return { ...withContracts(order, contracts), id: `${order.id}~${n}`, partOf: { id: order.id, at } };
}

/** `qty` of the trade's contracts closed at `at`, the rest left on; unchanged where it holds no more than that */
export function closePart(orders: readonly PracticeOrder[], id: string, qty: number, at: number): PracticeOrder[] {
  const order = orders.find((o) => o.id === id);
  const held = order ? contractsOf(order) : 0;
  if (!order || qty < 1 || qty >= held) return [...orders];
  const closed: PracticeOrder = { ...partOf(orders, order, qty, at), flattenedAt: at };
  return orders.flatMap((o) => (o.id === id ? [withContracts(o, held - qty), closed] : [o]));
}

/** `qty` contracts closed at `at` across the trades `ids` (an entry and its adds), the newest first */
export function closeQty(orders: readonly PracticeOrder[], ids: readonly string[], qty: number, at: number): PracticeOrder[] {
  let next = [...orders];
  let left = qty;
  for (const id of [...ids].reverse()) {
    const order = next.find((o) => o.id === id);
    if (!order || left < 1) break;
    const held = contractsOf(order);
    if (held <= left) {
      next = next.map((o) => (o.id === id ? { ...o, flattenedAt: at } : o));
      left -= held;
    } else {
      next = closePart(next, id, left, at);
      left = 0;
    }
  }
  return next;
}

/** Half (`split.first`) taken off at 1R and the rest (`split.runner`) left to run to its own target, from `at` */
export function splitAtR(orders: readonly PracticeOrder[], id: string, split: SplitTarget, at: number): PracticeOrder[] {
  const order = orders.find((o) => o.id === id);
  if (!order || split.first.qty + split.runner.qty !== contractsOf(order)) return [...orders];
  const move = (target: number): PracticeMove => ({ at, target });
  const first = partOf(orders, order, split.first.qty, at);
  return orders.flatMap((o) =>
    o.id === id
      ? [
          { ...withContracts(o, split.runner.qty), moves: [...(o.moves ?? []), move(split.runner.price)] },
          { ...first, moves: [...(first.moves ?? []), move(split.first.price)] },
        ]
      : [o],
  );
}

/** The trail in force at `at` */
export function trailAt(order: Pick<PracticeOrder, "trails">, at: number): TrailRule {
  let rule: TrailRule = "off";
  for (const t of order.trails ?? []) if (t.at <= at) rule = t.rule;
  return rule;
}

/** The trail switched to `rule` from `at`, swings read on `timeframe` */
export function setTrail(order: PracticeOrder, rule: TrailRule, timeframe: Timeframe, at: number): PracticeOrder {
  const kept = (order.trails ?? []).filter((t) => t.at < at);
  return { ...order, trails: [...kept, { at, rule, timeframe }] };
}

const byTime = (a: PracticeMove, b: PracticeMove) => a.at - b.at;

/**
 * The trade with its trailing stop's moves written in, as they would have been made minute by minute up to `now`: from
 * the minute after the fill, each closed minute the trail in force (1R behind the best price, or under each new swing
 * of its timeframe's closed candles) tightens the stop from the next minute, as the Trade page's keeper does live. A
 * trade with no trail is returned as it is.
 */
export function withTrails(order: PracticeOrder, minutes: readonly Bar[], now: number, tickSize: number, end: number | null = null): PracticeOrder {
  const spells = (order.trails ?? []).filter((t) => t.at <= now);
  if (!spells.some((t) => t.rule !== "off")) return order;
  const base = simulate(order, minutes, now, tickSize, end, end);
  const lead = base.legs[0];
  if (lead.fill === null || lead.fillTime === null) return order;
  const long = order.side === "long";
  const added: PracticeMove[] = [];
  const auto = base.autoBe ? [base.autoBe] : [];
  const stopAt = (t: number) => levelsAt({ stop: order.stop, target: order.target, moves: [...(order.moves ?? []), ...auto, ...added].sort(byTime) }, t).stop;
  // Whole minutes, as simulate reads them: nothing of a minute still under way, a close inside a minute at its end
  const until = Math.min(Math.floor(now / 60) * 60, order.flattenedAt === undefined ? Infinity : Math.ceil(order.flattenedAt / 60) * 60, end ?? Infinity);
  const from = firstAtOrAfter(minutes, lead.fillTime) + 1;
  const to = firstAtOrAfter(minutes, until - 59);
  // Swings are read on the candles of each trail's timeframe that had closed by then
  const candles = new Map<Timeframe, Bar[]>();
  const candlesOf = (spell: TrailSpell) => {
    let bars = candles.get(spell.timeframe);
    if (!bars) {
      const seconds = timeframeSeconds(spell.timeframe);
      const start = firstAtOrAfter(minutes, lead.fillTime! - seconds * 12);
      bars = aggregateBars(minutes.slice(start, to) as Bar[], spell.timeframe);
      candles.set(spell.timeframe, bars);
    }
    return bars;
  };
  const qty = contractsOf(order);
  let best = lead.fill;
  for (let i = from; i < to; i++) {
    const m = minutes[i];
    const stop = stopAt(m.time);
    // Out on its stop in this minute: nothing after it matters
    if (long ? m.low <= stop : m.high >= stop) break;
    best = long ? Math.max(best, m.high) : Math.min(best, m.low);
    const t = m.time + 60;
    const spell = spells.filter((s) => s.at <= t).pop();
    if (!spell || spell.rule === "off") continue;
    const trade: OpenTrade = { side: order.side, qty, avg: lead.fill, stop: stopAt(t), target: null, firstStop: order.stop };
    let level: number | null = null;
    if (spell.rule === "r") level = trailByR(trade, best, m.close, tickSize);
    else {
      const seconds = timeframeSeconds(spell.timeframe);
      const bars = candlesOf(spell);
      const closed = bars.slice(0, firstAtOrAfter(bars, t - seconds + 1));
      level = trailBySwing(trade, closed, lead.fillTime, m.close, tickSize);
    }
    if (level !== null) added.push({ at: t, stop: level });
  }
  if (!added.length) return order;
  return { ...order, moves: [...(order.moves ?? []), ...added].sort(byTime) };
}
