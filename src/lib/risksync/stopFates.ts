import { formatPrice, roundToTick, type SymbolInfo } from "../market/symbols";
import { etOffsetSeconds } from "../market/time";
import type { Idea, IdeaLeg } from "./types";

// What moving a trade's stop does to the legs not in yet, said before, while and after (21 Dec 2026, asked for after a
// live MES long: its stop dragged past leg 2's entry took leg 2's resting order down, and nothing on screen said so
// but the line going away; "is there a way to make everything crystal clear with the management?"). The rule is the
// engine's own (server/risksync/engine.ts `repriceNow`), read here so the page can say it: a leg still resting is
// cancelled when the new stop is at or past its entry, as the legs in would be stopped before it could fill, and is
// otherwise placed again at the same entry, sized to the same dollars at the new stop; a leg still waiting on leg 1
// is cancelled the same way once leg 1 is in. Nothing here sends anything.

export interface LegFate {
  slot: number;
  entry: number;
  fate: "cancelled" | "stays";
}

const signOf = (idea: Pick<Idea, "side">) => (idea.side === "long" ? 1 : -1);
const notInYet = (idea: Pick<Idea, "status">, leg: Pick<IdeaLeg, "status">) => leg.status === "resting" || (leg.status === "waiting" && idea.status === "active");

/** Each leg not in yet, by its slot, and what a stop at `stop` does to it. A trade with every leg in has none */
export function stopFates(idea: Pick<Idea, "side" | "status" | "legs">, stop: number): LegFate[] {
  const sign = signOf(idea);
  const bySlot = new Map<number, LegFate>();
  for (const leg of idea.legs) {
    if (!notInYet(idea, leg) || bySlot.has(leg.slot)) continue;
    bySlot.set(leg.slot, { slot: leg.slot, entry: leg.entry, fate: sign * (leg.entry - stop) <= 1e-9 ? "cancelled" : "stays" });
  }
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

/**
 * The tightest stop that keeps every leg not in yet: a tick short of the nearest one's entry. A dragged stop catches
 * here, so a leg is only cancelled on purpose. Null with no such leg
 */
export function keepLegsStop(idea: Pick<Idea, "side" | "status" | "legs">, tick: number): { price: number; slot: number } | null {
  const sign = signOf(idea);
  let nearest: IdeaLeg | null = null;
  for (const leg of idea.legs) {
    if (!notInYet(idea, leg)) continue;
    if (!nearest || sign * (leg.entry - nearest.entry) > 0) nearest = leg;
  }
  return nearest ? { price: roundToTick(nearest.entry - sign * tick, tick), slot: nearest.slot } : null;
}

const named = (fates: readonly LegFate[]) => fates.map((f) => `L${f.slot}`).join(" and ");

/** For a tag while the stop is dragged: "cancels L2", "L2 stays", "cancels L2 · L3 stays"; null with no leg to speak of */
export function fatesShort(fates: readonly LegFate[]): string | null {
  const gone = fates.filter((f) => f.fate === "cancelled");
  const kept = fates.filter((f) => f.fate === "stays");
  const bits = [gone.length ? `cancels ${named(gone)}` : "", kept.length ? `${named(kept)} ${kept.length > 1 ? "stay" : "stays"}` : ""].filter(Boolean);
  return bits.length ? bits.join(" · ") : null;
}

/** For the question before a real stop is moved, a row a leg: ["L2", "Its buy at 7,395.00 is cancelled: the stop would be past it"] */
export function fateRows(idea: Pick<Idea, "side">, fates: readonly LegFate[], info: SymbolInfo): [string, string][] {
  const order = idea.side === "long" ? "buy" : "sell";
  return fates.map((f) => [
    `L${f.slot}`,
    f.fate === "cancelled" ? `Its ${order} at ${formatPrice(f.entry, info)} is cancelled: the stop would be past it` : `Stays resting at ${formatPrice(f.entry, info)}, sized again for the new stop`,
  ]);
}

/** After the move, in a line: "Stop moved to 7,400.75. L2's entry was cancelled: the stop is past it." */
export function movedNote(fates: readonly LegFate[], stop: number, info: SymbolInfo): string | null {
  const gone = fates.filter((f) => f.fate === "cancelled");
  if (!gone.length) return null;
  return `Stop moved to ${formatPrice(stop, info)}. ${named(gone)}'s ${gone.length > 1 ? "entries were" : "entry was"} cancelled: the stop is past ${gone.length > 1 ? "them" : "it"}.`;
}

/** "10:39", New York time */
export function clockET(unixMs: number): string {
  const seconds = Math.floor(unixMs / 1000);
  const d = new Date((seconds + etOffsetSeconds(seconds)) * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * The stop move that cancelled a leg, if one did: the first move of the trade's stop to or past the leg's entry. The
 * engine keeps every move with its time (`Idea.moves`) but not why a leg was cancelled, so this reads it back; a leg
 * cancelled another way (by hand, refused, too small for a contract) has none.
 */
export function cancelledByStop(idea: Pick<Idea, "side" | "moves">, leg: Pick<IdeaLeg, "status" | "entry">): { at: number; stop: number } | null {
  if (leg.status !== "cancelled") return null;
  const sign = signOf(idea);
  for (const move of idea.moves ?? []) {
    if (move.stop !== undefined && sign * (leg.entry - move.stop) <= 1e-9) return { at: move.at, stop: move.stop };
  }
  return null;
}

/**
 * Where a trade with legs stands, a part a leg and then its stop: "L1 in · L2 resting 7,395.00 · stop 7,395.00, then
 * 7,386.00", and after a stop moved past leg 2, "L1 in · L2 cancelled 10:39 · stop 7,400.75". `detail` says the same in
 * sentences. Null for a trade with no leg past the first, which has nothing to keep track of.
 */
export function ideaStanding(idea: Pick<Idea, "side" | "status" | "legs" | "stop" | "moves">, info: SymbolInfo): { text: string; detail: string; cancelled: boolean } | null {
  const slots = [...new Set(idea.legs.map((l) => l.slot))].sort((a, b) => a - b);
  if (!slots.some((s) => s > 1)) return null;
  const at = (price: number) => formatPrice(price, info);
  const parts: string[] = [];
  const detail: string[] = [];
  let cancelled = false;
  for (const slot of slots) {
    const legs = idea.legs.filter((l) => l.slot === slot);
    const name = `L${slot}`;
    const first = legs[0];
    if (legs.some((l) => l.status === "filled")) {
      parts.push(`${name} in`);
      detail.push(`${name} is in.`);
    } else if (legs.some((l) => l.status === "resting")) {
      parts.push(`${name} resting ${at(first.entry)}`);
      detail.push(`${name}'s entry rests at ${at(first.entry)}. A stop moved to or past it cancels it.`);
    } else if (legs.some((l) => l.status === "waiting")) {
      parts.push(`${name} waits for L1`);
      detail.push(`${name} goes in once L1 fills.`);
    } else if (legs.some((l) => l.status === "closed")) {
      parts.push(`${name} out`);
      detail.push(`${name} is out.`);
    } else if (legs.some((l) => l.status === "cancelled")) {
      const why = legs.map((l) => cancelledByStop(idea, l)).find((w) => w !== null) ?? null;
      cancelled = true;
      parts.push(why ? `${name} cancelled ${clockET(why.at)}` : `${name} cancelled`);
      detail.push(why ? `${name}'s entry at ${at(first.entry)} was cancelled at ${clockET(why.at)}, when the stop moved to ${at(why.stop)}, past it.` : `${name}'s entry was cancelled.`);
    } else {
      parts.push(`${name} refused`);
      detail.push(`${name}'s entry was refused by its account.`);
    }
  }
  // The stop the legs in rest on now: their own in equal division (the next leg's entry), then the trade's last stop
  const own = idea.legs.find((l) => l.status === "filled" && l.stop !== undefined && l.stop !== idea.stop)?.stop;
  parts.push(own === undefined ? `stop ${at(idea.stop)}` : `stop ${at(own)}, then ${at(idea.stop)}`);
  detail.push(own === undefined ? `The stop is ${at(idea.stop)}.` : `The legs in are stopped at ${at(own)}, where the next leg goes in; the trade's last stop is ${at(idea.stop)}.`);
  return { text: parts.join(" · "), detail: detail.join(" "), cancelled };
}
