// Mistakes a trade can be tagged with in the journal, and what they cost:
// for each, the trades tagged with it and their average result, against the
// trades with no mistake tagged ("clean"). Its cost is what those trades
// made below the clean average, added up: how much better they would have
// done had they gone like the clean ones.

export const MISTAKES = [
  "Moved stop",
  "Early exit",
  "Chased entry",
  "Late entry",
  "Oversized",
  "Revenge trade",
  "Held a loser",
  "Broke a rule",
] as const;
export type Mistake = (typeof MISTAKES)[number];

export interface MistakeStat {
  mistake: Mistake;
  trades: number;
  wins: number;
  /** Their results added up, and on average (R or dollars, as given) */
  total: number;
  avg: number;
  /** Below the clean average, over all of them; null with no clean trades to compare */
  cost: number | null;
}

export interface MistakeReport {
  /** Costliest first */
  mistakes: MistakeStat[];
  clean: { trades: number; avg: number };
  /** Trades with any mistake tagged */
  tagged: number;
}

const mean = (values: number[]) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0);

export function mistakeReport(entries: { mistakes: readonly Mistake[]; value: number }[]): MistakeReport {
  const clean = entries.filter((e) => e.mistakes.length === 0).map((e) => e.value);
  const cleanAvg = mean(clean);
  const mistakes: MistakeStat[] = [];
  for (const mistake of MISTAKES) {
    const values = entries.filter((e) => e.mistakes.includes(mistake)).map((e) => e.value);
    if (values.length === 0) continue;
    const avg = mean(values);
    mistakes.push({
      mistake,
      trades: values.length,
      wins: values.filter((v) => v > 0).length,
      total: values.reduce((sum, v) => sum + v, 0),
      avg,
      cost: clean.length ? (cleanAvg - avg) * values.length : null,
    });
  }
  mistakes.sort((a, b) => (b.cost ?? -b.total) - (a.cost ?? -a.total));
  return { mistakes, clean: { trades: clean.length, avg: cleanAvg }, tagged: entries.filter((e) => e.mistakes.length > 0).length };
}
