import { contractRatio, type RiskStyle } from "../risksync/sizing";
import { describeSymbol } from "../market/symbols";
import type { TradeContext } from "./context";
import type { Thought } from "../risksync/types";
import { asLegs, sinkPnl, type SinkTrade } from "./sink";

// A finished Risk-Sync trade as the chart draws it where it happened: the
// box from when it was armed to when the last leg came out, its stop and
// target, and each leg's fill joined to its exit. Built from the journal
// entry, so it outlasts the Risk-Sync tab's list. Each leg joins the
// accounts that took it: their average fill and exit, their dollars, and
// the leg's R as the journal's Legs view reads it.

export interface ReplayLeg {
  slot: number;
  filled: boolean;
  /** Average fill; for a leg that never filled, the price it rested at */
  entry: number;
  /** Unix seconds */
  entryTime: number | null;
  exit: number | null;
  exitTime: number | null;
  /** In the trade's market's contracts (a leg in minis ten micros a contract) */
  contracts: number;
  /** As it went in, when any account took the mini (option C): "2 ES + 7 MES" */
  size?: string;
  /** One of its accounts' contracts (its first that filled), and the mini it went in as, for the share cards' order tags */
  seat?: { contracts: number; symbol?: string };
  /** Dollars across its accounts */
  pnl: number;
  /** How many of its accounts filled, for what one of them made */
  accounts?: number;
  /** As the Legs view counts it: the accounts' average P&L over the risk they planned */
  r: number | null;
  /** Its own stop: the trade's, or in equal division the next leg's entry */
  stop?: number | null;
}

export interface TradeReplay {
  id: string;
  symbol: string;
  side: "long" | "short";
  paper: boolean;
  /** Unix seconds: armed, and the last leg flat */
  start: number;
  end: number;
  stop: number | null;
  target: number | null;
  legs: ReplayLeg[];
  /** What the accounts made */
  pnl: number;
  /** The trade's R, as in the journal */
  r: number | null;
  /** What the trader wrote during it */
  thoughts: Thought[];
  /** What it was taken into, recorded as it was armed */
  structure?: TradeContext;
  /** How its legs were sized and stopped; building when absent */
  style?: RiskStyle;
}

const seconds = (ms: number | null | undefined) => (ms ? Math.floor(ms / 1000) : null);

function average(values: { value: number; weight: number }[]): number | null {
  const weight = values.reduce((sum, v) => sum + v.weight, 0);
  if (values.length === 0) return null;
  if (weight <= 0) return values.reduce((sum, v) => sum + v.value, 0) / values.length;
  return values.reduce((sum, v) => sum + v.value * v.weight, 0) / weight;
}

/** A leg's accounts' contracts by kind: "2 ES + 7 MES" */
function sizeOf(legs: { contracts?: number; symbol?: string }[], symbol: string): string {
  const by = new Map<string, number>();
  for (const l of legs) by.set(l.symbol ?? symbol, (by.get(l.symbol ?? symbol) ?? 0) + (l.contracts ?? 0));
  return [...by].map(([kind, n]) => `${n} ${kind}`).join(" + ");
}

/** The trade to draw, or null for one the chart cannot place (imported, or with no prices or times). */
export function tradeReplay(trade: SinkTrade): TradeReplay | null {
  if (trade.origin !== "engine" || trade.side === null || trade.entryTime === null) return null;
  const start = seconds(trade.entryTime)!;
  const perLeg = asLegs(trade);
  const risk = trade.riskPerEntry;

  const legs: ReplayLeg[] = [];
  for (const slot of [1, 2, 3] as const) {
    const members = trade.legs.filter((l) => l.slot === slot);
    if (members.length === 0) continue;
    const filled = members.filter((l) => l.triggered && typeof l.entry === "number");
    const market = describeSymbol(trade.symbol);
    const weight = (l: { contracts?: number; symbol?: string }) => (l.contracts ?? 1) * contractRatio(market, l.symbol);
    const entry =
      average(filled.map((l) => ({ value: l.entry!, weight: weight(l) }))) ?? members.find((l) => l.planned !== undefined)?.planned;
    if (entry === undefined || entry === null) continue;
    const exits = filled.filter((l) => typeof l.exit === "number");
    const entryTimes = filled.map((l) => seconds(l.entryTime)).filter((t): t is number => t !== null);
    const exitTimes = filled.map((l) => seconds(l.exitTime)).filter((t): t is number => t !== null);
    const legR = perLeg.legs.find((l) => l.slot === slot);
    legs.push({
      slot,
      filled: filled.length > 0,
      entry,
      entryTime: entryTimes.length ? Math.min(...entryTimes) : null,
      exit: average(exits.map((l) => ({ value: l.exit!, weight: weight(l) }))),
      exitTime: exitTimes.length ? Math.max(...exitTimes) : null,
      contracts: filled.reduce((sum, l) => sum + (l.contracts ?? 0) * contractRatio(market, l.symbol), 0),
      ...(filled.some((l) => l.symbol) ? { size: sizeOf(filled, trade.symbol) } : {}),
      ...(filled[0]?.contracts ? { seat: { contracts: filled[0].contracts, ...(filled[0].symbol ? { symbol: filled[0].symbol } : {}) } } : {}),
      pnl: Math.round(filled.reduce((sum, l) => sum + l.pnl, 0) * 100) / 100,
      accounts: filled.length,
      r: filled.length && legR && risk > 0 ? legR.pnl / risk : null,
      stop: trade.firstStop ?? trade.stop ?? null,
    });
  }
  // Equal division: each leg's own stop is the next leg's entry, the last leg's the trade's
  if (trade.style === "equal") legs.forEach((leg, i) => (leg.stop = legs[i + 1]?.entry ?? trade.firstStop ?? trade.stop ?? null));
  if (!legs.some((l) => l.filled)) return null;

  const ends = [seconds(trade.exitTime), ...legs.map((l) => l.exitTime)].filter((t): t is number => t !== null);
  return {
    id: trade.id,
    symbol: trade.symbol,
    side: trade.side,
    paper: trade.paper,
    start,
    end: Math.max(start + 60, ...ends),
    // Drawn with its risk as armed: a stop moved to break-even since would leave no risk to draw
    stop: trade.firstStop ?? trade.stop ?? null,
    target: trade.target ?? null,
    legs,
    pnl: sinkPnl(trade),
    r: risk > 0 ? sinkPnl(perLeg) / risk : null,
    thoughts: trade.thoughts ?? [],
    ...(trade.structure ? { structure: trade.structure } : {}),
    ...(trade.style ? { style: trade.style } : {}),
  };
}
