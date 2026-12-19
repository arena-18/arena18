import { formatMoney } from "../journal/stats";
import { formatPrice, roundToTick, type SymbolInfo } from "../market/symbols";
import { targetAtR } from "../trading/positionPlan";
import type { AutoBreakEven, Idea, IdeaLeg } from "./types";
import { viewIdea } from "./view";

// Managing a Risk-Sync trade once it is on (24 Oct 2026), the same for live and practice: a practice trade is drawn and handled as an `Idea`
// (practiceIdea.ts), so these read either.
//
// Break-even is a price: the fill of the leg it protects, plus a tick or two if asked. In building and decreasing that
// is leg 1's fill (its lead account's), and every filled leg's stop goes there, so legs 2 and 3 lock in what they made;
// a leg still resting past it is cancelled, as with any stop moved past it. In equal division only one leg is in at a
// time, so it is that leg's own fill, and the legs still to go in are cancelled: the trade's risk is off. A leg in the
// market's mini (option C) trades at the same prices and ticks, so nothing differs but its dollars.
//
// R is always measured from leg 1's fill (its entry until it fills) against the trade's stop as armed (`firstStop`), so
// "1R" and "2R" mean the same once the stop has moved.

export const AUTO_BE_RS = [0.5, 1] as const;
export const BE_TICKS = [0, 1, 2] as const;

/** An auto break-even rule from a request or saved settings, keeping only the choices offered */
export function cleanAutoBe(value: unknown): AutoBreakEven | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as { atR?: unknown; ticks?: unknown };
  const atR = AUTO_BE_RS.find((r) => r === raw.atR);
  const ticks = BE_TICKS.find((t) => t === raw.ticks) ?? 0;
  return atR === undefined ? undefined : { atR, ticks };
}

/** "Auto BE at 0.5R +1t" */
export const autoBeText = (rule: AutoBreakEven | null | undefined): string =>
  rule ? `Auto BE at ${rule.atR}R${rule.ticks ? ` +${rule.ticks}t` : ""}` : "Auto BE off";

const signOf = (idea: Pick<Idea, "side">) => (idea.side === "long" ? 1 : -1);

/** The stop the trade's R is counted against: as armed */
export const riskStopOf = (idea: Pick<Idea, "firstStop" | "stop">): number => idea.firstStop ?? idea.stop;

/** Leg 1's lead account */
export const leadLeg = (idea: Idea): IdeaLeg | undefined => idea.legs.find((l) => l.slot === 1 && l.role === "primary");

/** Leg 1's fill once it has filled, else where it rests */
export function leadPrice(idea: Idea): number | null {
  const lead = leadLeg(idea);
  if (!lead) return null;
  return lead.fillPrice ?? lead.entry;
}

/** The stop a leg has now: its own (equal division) held at the tighter of it and the shared stop */
export function stopNow(idea: Idea, leg: IdeaLeg): number {
  const own = leg.stop ?? idea.stop;
  return idea.side === "long" ? Math.max(own, idea.stop) : Math.min(own, idea.stop);
}

/** The leg break-even protects: leg 1 in building and decreasing, the leg in now in equal division */
export function breakEvenLeg(idea: Idea): IdeaLeg | null {
  const filled = idea.legs.filter((l) => l.role === "primary" && l.status === "filled" && l.fillPrice !== null);
  if (idea.style === "equal") return filled.sort((a, b) => b.slot - a.slot)[0] ?? null;
  return filled.find((l) => l.slot === 1) ?? null;
}

export type BreakEven = { stop: number; slot: number } | { error: string };

/** The break-even stop, `ticks` past the fill in the trade's favour */
export function breakEvenStop(idea: Idea, tick: number, ticks = 0): BreakEven {
  const leg = breakEvenLeg(idea);
  if (!leg || leg.fillPrice === null) return { error: idea.status === "armed" ? "Leg 1 isn't in yet" : "No leg is in" };
  return { stop: roundToTick(roundToTick(leg.fillPrice, tick) + signOf(idea) * ticks * tick, tick), slot: leg.slot };
}

/**
 * Why break-even cannot be set now, or null: the price must be past it (a stop the wrong side of the market would fill
 * at once), and the stop must not be there or tighter already
 */
export function breakEvenBlock(idea: Idea, be: BreakEven, price: number | null): string | null {
  if ("error" in be) return be.error;
  const sign = signOf(idea);
  const leg = idea.legs.find((l) => l.slot === be.slot && l.role === "primary");
  if (leg && sign * (stopNow(idea, leg) - be.stop) >= 0) return "The stop is already there";
  if (price === null) return "No price yet";
  if (sign * (price - be.stop) <= 0) return `Price is ${idea.side === "long" ? "under" : "over"} it`;
  return null;
}

/** The target at `r` R: from leg 1's fill (its entry until it fills) against the stop as armed */
export function targetAtRFor(idea: Idea, r: number, tick: number): number | null {
  const base = leadPrice(idea);
  if (base === null) return null;
  return targetAtR(roundToTick(base, tick), riskStopOf(idea), r, tick);
}

/** Why the target cannot go to `level` now, or null: it must be past the price (else it fills at once) and the entry */
export function targetBlock(idea: Idea, level: number | null, price: number | null): string | null {
  if (level === null) return "Leg 1 has no price yet";
  const sign = signOf(idea);
  if (idea.target !== null && Math.abs(idea.target - level) < 1e-9) return "The target is already there";
  if (price !== null && sign * (level - price) <= 0) return `Price is past it`;
  const lead = leadPrice(idea);
  if (lead !== null && sign * (level - lead) <= 0) return "It has to be past the entry";
  return null;
}

/** The price at which auto break-even moves the stop: `atR` R from leg 1's fill; null before leg 1 has filled */
export function autoBeTrigger(idea: Idea, rule: AutoBreakEven): number | null {
  const lead = leadLeg(idea);
  if (!lead || lead.fillPrice === null || (lead.status !== "filled" && lead.status !== "closed")) return null;
  const risk = Math.abs(lead.fillPrice - riskStopOf(idea));
  if (risk === 0) return null;
  return lead.fillPrice + signOf(idea) * rule.atR * risk;
}

/** Where a level stands in R from leg 1's fill against the stop as armed: −1 at that stop, 0 at the fill */
export function rAt(idea: Idea, price: number): number | null {
  const base = leadPrice(idea);
  if (base === null) return null;
  const risk = Math.abs(base - riskStopOf(idea));
  return risk === 0 ? null : (signOf(idea) * (price - base)) / risk;
}

/** Snap points for a dragged level: break-even (and its tick or two) for the stop, 1R and 2R for the target */
export function dragSnaps(idea: Idea, part: "stop" | "target", tick: number): { price: number; name: string }[] {
  if (part === "stop") {
    const be = breakEvenStop(idea, tick);
    return "error" in be ? [] : [{ price: be.stop, name: "BE" }];
  }
  return [1, 2].flatMap((r) => {
    const price = targetAtRFor(idea, r, tick);
    return price === null ? [] : [{ price, name: `${r}R` }];
  });
}

/**
 * What a level being dragged becomes, for its label: the price, what it is (BE, 1R), the dollars there across every
 * account, R from leg 1, and ticks from leg 1's fill. "SL 7,850.25 · BE · $0 · 0t", "TP 7,860.00 · 1R · +$195 · 39t",
 * "Entry 7,848.00 · 12t to stop"
 */
export function dragReadout(idea: Idea, part: "stop" | "target" | "entry", price: number, info: SymbolInfo, name: string): string {
  const tick = info.tickSize;
  const at = formatPrice(price, info);
  if (part === "entry") {
    // To the trade's stop: in equal division leg 1's own stop (leg 2's entry) moves with it
    const toStop = Math.round(Math.abs(price - idea.stop) / tick);
    const target = idea.targetR ? targetAtR(price, riskStopOf(idea), idea.targetR, tick) : null;
    return `${name} Entry ${at} · ${toStop}t to stop${target !== null ? ` · ${idea.targetR}R ${formatPrice(target, info)}` : ""}`;
  }
  const view = viewIdea(idea, info, { [part]: price });
  const base = leadPrice(idea);
  const ticks = base === null ? null : Math.round(Math.abs(price - roundToTick(base, tick)) / tick);
  const r = rAt(idea, price);
  const snap = dragSnaps(idea, part, tick).find((s) => Math.abs(s.price - price) < tick / 2)?.name;
  const rText = snap ?? (r === null ? null : `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`);
  const money = part === "stop" ? (Math.abs(view.risk) < 0.005 ? "$0" : formatMoney(-view.risk, true)) : view.reward === null ? null : formatMoney(view.reward, true);
  return [`${name} ${part === "stop" ? "SL" : "TP"} ${at}`, rText, money, ticks === null ? null : `${ticks}t`].filter(Boolean).join(" · ");
}
