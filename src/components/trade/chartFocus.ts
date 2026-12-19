// A trade handed from the journal to the Trade page (4 Dec 2026, "View on chart"): set before navigating, taken once by
// the Trade page as it opens, which puts the chart worked on on the trade's market and replays from its entry.

export interface ChartFocus {
  symbol: string;
  /** Unix seconds: the moment the replay starts from */
  at: number;
}

let pending: ChartFocus | null = null;

export const chartFocus = {
  set: (focus: ChartFocus) => {
    pending = focus;
  },
  /** The trade to show, if any; left for `done`, as React may set the page up twice in development */
  peek: (): ChartFocus | null => pending,
  done: () => {
    pending = null;
  },
};
