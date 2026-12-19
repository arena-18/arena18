import { formatPrice, getSymbol, type SymbolInfo } from "../market/symbols";
import { restingEntry } from "../trading/positionPlan";
import { legCountOf, tradedSlots, type RiskGroup } from "./client";
import { legRTag } from "./ideaR";
import { evenPlacement, MINI_OF, sizeRiskSync, sizesText, type Limits, type Sizing } from "./sizing";
import type { ArmRequest } from "./types";

// The Trade page's Risk-Sync (5 Dec 2026, the public edition's own setup, switched on in Settings): a position box on the
// chart armed as one Risk-Sync idea across the group's legs, run by the server's engine (src/server/risksync). Legs 2
// and 3 at their even places (thirds, or halfway on two legs), measured again from leg 1's actual fill by the engine.

export interface BoxPlan {
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  /** Taken at market: leg 1 goes in at market, `entry` being the price now */
  market: boolean;
  /** A target pinned at this many R of leg 1's fill */
  targetR: number | null;
}

export interface BoxArm {
  request: ArmRequest;
  sizing: Sizing;
}

/**
 * Minis where they come closer to the risk (8 Dec 2026, a user asked): on unless the trader turned it off, as sizing
 * takes them only when nearer the risk than the micros and within the buffer. The switch shows only on a micro market
 */
export const minisOn = (group: Pick<RiskGroup, "minis">): boolean => group.minis !== false;

/** The idea a box makes on the group: its arm request and every account's size, with what would stop it arming */
export function armFromBox(info: SymbolInfo, group: RiskGroup, box: BoxPlan, last: number | null, limits: Limits, nameOf?: (key: string) => string): BoxArm {
  const leaderType = box.market ? "market" : last === null ? "limit" : restingEntry({ side: box.side, entry: box.entry, stop: box.stop, target: box.target }, last).type;
  const slots = tradedSlots(group);
  const placement = evenPlacement(legCountOf(group));
  const miniSymbol = minisOn(group) ? (MINI_OF[info.symbol] ?? null) : null;
  const sizing = sizeRiskSync({
    mini: miniSymbol ? getSymbol(miniSymbol) : null,
    info,
    side: box.side,
    entry1: box.entry,
    stop: box.stop,
    target: box.target,
    riskPerAccount: group.riskPerAccount,
    buffer: group.buffer,
    slots,
    limits,
    placement,
    style: group.style,
    nameOf,
  });
  const request: ArmRequest = {
    symbol: info.symbol,
    side: box.side,
    leaderType,
    entry: box.entry,
    stop: box.stop,
    target: box.target,
    riskPerAccount: group.riskPerAccount,
    buffer: group.buffer,
    slots,
    limits,
    placement,
    ...(group.style && group.style !== "building" ? { style: group.style } : {}),
    ...(box.targetR ? { targetR: box.targetR } : {}),
    ...(miniSymbol ? { minis: true } : {}),
  };
  return { request, sizing };
}

/**
 * What the idea pays, for the box's tags, the card and the confirmation (8 Dec 2026, a user: the box made no sense in
 * equal division). In equal division only one leg is ever in, as each is stopped where the next goes in, so a win pays
 * the leg in at the target less every leg stopped before it: one amount for each leg that can win, a range. In the other
 * styles the legs stack, so the most is every leg filled. The loss is every leg's risk in all of them: in equal
 * division each leg in and stopped in turn.
 */
export interface IdeaOutcomes {
  equal: boolean;
  /** Every leg stopped */
  loss: number;
  /** Equal division: the least and most a win pays, whichever leg is in; otherwise both every leg filled */
  winLow: number;
  winHigh: number;
}

export function outcomesOf(sizing: Sizing, style: ArmRequest["style"]): IdeaOutcomes {
  const bySlot = (slot: number, field: "risk" | "reward") => sizing.legs.filter((l) => l.slot === slot).reduce((sum, l) => sum + l[field], 0);
  const slots = [...new Set(sizing.legs.map((l) => l.slot))].sort();
  const loss = slots.reduce((sum, slot) => sum + bySlot(slot, "risk"), 0);
  if (style !== "equal") {
    const all = slots.reduce((sum, slot) => sum + bySlot(slot, "reward"), 0);
    return { equal: false, loss, winLow: all, winHigh: all };
  }
  const wins = slots.map((slot, i) => bySlot(slot, "reward") - slots.slice(0, i).reduce((sum, s) => sum + bySlot(s, "risk"), 0));
  return { equal: true, loss, winLow: wins.length ? Math.min(...wins) : 0, winHigh: wins.length ? Math.max(...wins) : 0 };
}

const dollars = (value: number) => `${value < 0 ? "−" : ""}$${Math.round(Math.abs(value)).toLocaleString("en-US")}`;
const signed = (value: number) => `${value >= 0 ? "+" : ""}${dollars(value)}`;

/** "+$567 to +$734", or one amount when they round the same */
export function winText(o: IdeaOutcomes): string {
  return Math.round(o.winLow) === Math.round(o.winHigh) ? signed(o.winHigh) : `${signed(o.winLow)} to ${signed(o.winHigh)}`;
}

/** A leg's entry drawn across the planning box, and in equal division where the leg before it is stopped */
export interface BoxLeg {
  slot: number;
  price: number;
  text: string;
}

/**
 * The pills on the box's lines while it is a Risk-Sync idea: leg 1's contracts across its accounts, and the idea's
 * dollars. Each leg's line ends with its own R at the target against its own stop (12 Dec 2026, asked for: "L1 … · 2R")
 */
export function armLabels(info: SymbolInfo, arm: BoxArm): { entry: string; stop: string; target: string; legs: BoxLeg[] } {
  const { request, sizing } = arm;
  const leg1 = sizing.legs.filter((l) => l.slot === 1);
  const contracts = sizesText(info, leg1);
  const kind = request.leaderType === "market" ? "MKT" : request.leaderType === "limit" ? "LMT" : "STP";
  const slots = [...new Set(sizing.legs.map((l) => l.slot))].sort();
  const o = outcomesOf(sizing, request.style);
  const legs = slots
    .filter((slot) => slot > 1)
    .map((slot) => {
      const here = sizing.legs.filter((l) => l.slot === slot);
      const count = sizesText(info, here);
      const r = legRTag(here[0].entry, here[0].stop, request.target);
      return { slot, price: here[0].entry, text: `L${slot} ${count} · ${formatPrice(here[0].entry, info)}${r}` };
    });
  const many = slots.length > 1;
  // Every account in the one trade (Risk-Sync off, 15 Dec 2026): the order as any order reads, no "RS L1", no leg count
  if (!many && slots[0] === 1) {
    return {
      entry: `${request.side === "long" ? "BUY" : "SELL"} ${kind} ${contracts} · ${formatPrice(request.entry, info)}${leg1[0] ? legRTag(request.entry, leg1[0].stop, request.target) : ""}`,
      stop: `SL · ${dollars(-o.loss)}`,
      target: `TP · ${signed(o.winHigh)}`,
      legs,
    };
  }
  // Short enough for the trade lane: leg 1's price is on the price scale, and the card says how the legs add up
  return {
    entry: `L1 ${request.side === "long" ? "BUY" : "SELL"} ${kind} ${contracts}${leg1[0] ? legRTag(request.entry, leg1[0].stop, request.target) : ""}`,
    stop: o.equal && many ? `SL · ${dollars(-o.loss)} in all` : `SL · ${dollars(-o.loss)} · ${slots.length} leg${slots.length === 1 ? "" : "s"}`,
    target: o.equal && many ? `TP · ${winText(o)}` : `TP · ${signed(o.winHigh)}${many ? " if all fill" : ""}`,
    legs,
  };
}
