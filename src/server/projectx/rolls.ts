import type { RawBar } from "./rest";

// Futures contracts expire, so a long chart is several contracts laid end to
// end. Each day belongs to whichever contract traded the most that day, which
// is how the front month is usually chosen. Prices are not adjusted at the
// joins, matching TradingView's continuous symbols (NQ1!, MES1!).

const MONTH_CODES = "FGHJKMNQUVXZ";
const DAY_MS = 86_400_000;

/** The delivery months each product actively trades */
const CYCLES: Record<string, string> = {
  NQ: "HMUZ",
  MNQ: "HMUZ",
  ES: "HMUZ",
  MES: "HMUZ",
  YM: "HMUZ",
  MYM: "HMUZ",
  RTY: "HMUZ",
  M2K: "HMUZ",
  CL: MONTH_CODES,
  MCL: MONTH_CODES,
  RB: MONTH_CODES,
  HO: MONTH_CODES,
  GC: "GJMQVZ",
  MGC: "GJMQVZ",
  SI: "HKNUZ",
};

export interface Segment {
  contractId: string;
  /** First trade date this contract is used for, days since the unix epoch */
  fromDay: number;
  /** Trade date it stops being used (exclusive); null for the contract trading now */
  toDay: number | null;
}

/**
 * The contract before `contractId` in the product's cycle, e.g. NQ Z26 -> U26,
 * or null when the id is not in the expected form.
 */
export function previousContractId(contractId: string, symbol: string): string | null {
  const match = /^(.*\.)([FGHJKMNQUVXZ])(\d{2})$/.exec(contractId);
  if (!match) return null;
  const cycle = CYCLES[symbol] ?? MONTH_CODES;
  const position = cycle.indexOf(match[2]);
  if (position < 0) return null;
  const wraps = position === 0;
  const month = cycle[wraps ? cycle.length - 1 : position - 1];
  const year = (Number(match[3]) - (wraps ? 1 : 0) + 100) % 100;
  return `${match[1]}${month}${String(year).padStart(2, "0")}`;
}

/** Contracts that could have been the front month during the last `days` days, newest first. */
export function candidateContracts(activeId: string, symbol: string, days: number): string[] {
  const cycle = CYCLES[symbol] ?? MONTH_CODES;
  const count = Math.ceil(days / (365 / cycle.length)) + 2;
  const ids = [activeId];
  while (ids.length < count) {
    const previous = previousContractId(ids[ids.length - 1], symbol);
    if (!previous) break;
    ids.push(previous);
  }
  return ids;
}

/**
 * Trade date of a daily bar. Tolerates a stamp at the evening open (22:00 or
 * 23:00 UTC the day before) as well as one at midnight.
 */
export function tradeDateOf(bar: RawBar): number {
  return Math.floor((Date.parse(bar.t) + 6 * 3_600_000) / DAY_MS);
}

/**
 * Splits the period from `fromDay` onward between contracts by daily volume.
 * `daily` holds each candidate's daily bars, newest contract first. Once the
 * front month has moved to a newer contract it never moves back.
 */
export function planSegments(
  candidates: string[],
  daily: RawBar[][],
  fromDay: number,
): Segment[] {
  const volumes = daily.map((bars) => {
    const byDay = new Map<number, number>();
    for (const bar of bars) byDay.set(tradeDateOf(bar), bar.v);
    return byDay;
  });
  const days = [...new Set(volumes.flatMap((byDay) => [...byDay.keys()]))]
    .filter((day) => day >= fromDay)
    .sort((a, b) => a - b);
  if (days.length === 0) return [{ contractId: candidates[0], fromDay, toDay: null }];

  const segments: Segment[] = [];
  // Index into `candidates`; it only ever decreases, towards the newest contract
  let front = candidates.length - 1;
  for (const day of days) {
    let best = front;
    for (let i = front; i >= 0; i--) {
      if ((volumes[i].get(day) ?? 0) > (volumes[best].get(day) ?? 0)) best = i;
    }
    front = best;
    const current = segments[segments.length - 1];
    if (!current || current.contractId !== candidates[front]) {
      if (current) current.toDay = day;
      segments.push({ contractId: candidates[front], fromDay: current ? day : fromDay, toDay: null });
    }
  }
  // Whatever traded most, the chart ends on the contract ProjectX names active, which the live trades and the orders
  // use. Its volume can lag the old month's for days after the roll (13 Dec 2026: ProjectX named MNQH27 active while
  // MNQZ26 still traded 80 times as much, so the chart sat about 275 points under TopstepX's). It takes over from the
  // first of the days, up to ROLL_REACH_DAYS back, it has traded at least ROLL_SHARE of the old month's volume every
  // day since, so the last few days' highs and lows are its own; else from the last day with bars
  const last = segments[segments.length - 1];
  if (last.contractId !== candidates[0]) {
    const old = candidates.indexOf(last.contractId);
    const lastDay = days[days.length - 1];
    let handover = volumes[0].has(lastDay) ? lastDay : lastDay + 1;
    for (let i = days.length - 1; i >= 0 && lastDay - days[i] <= ROLL_REACH_DAYS; i--) {
      const ours = volumes[0].get(days[i]) ?? 0;
      if (ours === 0 || ours < ROLL_SHARE * (volumes[old].get(days[i]) ?? 0)) break;
      handover = days[i];
    }
    while (segments.length && segments[segments.length - 1].fromDay >= handover) segments.pop();
    const before = segments[segments.length - 1];
    if (before) before.toDay = handover;
    segments.push({ contractId: candidates[0], fromDay: before ? handover : fromDay, toDay: null });
  }
  return segments;
}

/** How much of the old month's volume the contract ProjectX names active must trade on a day to take it over early */
export const ROLL_SHARE = 0.01;
/** How many days back it may take over */
export const ROLL_REACH_DAYS = 10;
