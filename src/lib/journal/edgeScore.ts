// The Edge Score: one number from 0 to 100 for how good the trading is, built
// from parts the trader can see and act on. Like Tradezella's Zella score it
// weighs win rate, profit factor, payoff and drawdown; unlike it, every part
// is read in R (so a bigger account, or copying a trade to more accounts, is
// not a better score), it checks the consistency the prop firms enforce (no
// single day carrying the profit), and it counts how well the plan was
// followed when trades are rated. Every part says why it scored what it did
// and what would raise it.

export interface ScoreInput {
  /** Dollars; shown for reference, the score itself is read in R */
  pnl: number;
  /** The result in R: dollars over the risk planned for it */
  r: number;
  /** Trade date, YYYY-MM-DD */
  day: string;
  /** Plan followed, 1 to 5, when rated */
  rating: number | null;
}

export interface ScorePart {
  key: "expectancy" | "profitFactor" | "edge" | "drawdown" | "consistency" | "discipline";
  name: string;
  score: number;
  weight: number;
  /** The number behind it, e.g. "0.42R a trade" */
  value: string;
  why: string;
  /** What would raise it, when it is not already strong */
  fix: string | null;
}

export interface EdgeScore {
  /** Null until there are enough trades to say */
  score: number | null;
  grade: "S" | "A" | "B" | "C" | "D" | null;
  parts: ScorePart[];
  trades: number;
  /** Trades still needed before there is a score */
  needs: number;
}

export const MIN_TRADES = 10;
const RATED_NEEDED = 5;

/** Straight lines between the points given, flat beyond the ends. Points sorted by x. */
export function ramp(x: number, points: [number, number][]): number {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (x <= x1) {
      const [x0, y0] = points[i - 1];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function gradeOf(score: number): EdgeScore["grade"] {
  return score >= 85 ? "S" : score >= 70 ? "A" : score >= 55 ? "B" : score >= 40 ? "C" : "D";
}

export function edgeScore(results: ScoreInput[]): EdgeScore {
  const trades = results.length;
  if (trades < MIN_TRADES) return { score: null, grade: null, parts: [], trades, needs: MIN_TRADES - trades };

  const wins = results.filter((t) => t.r > 0);
  const losses = results.filter((t) => t.r < 0);
  const net = results.reduce((s, t) => s + t.r, 0);
  const avgR = net / trades;
  const grossWin = wins.reduce((s, t) => s + t.r, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.r, 0);
  const parts: ScorePart[] = [];

  // Expectancy: what an average trade is worth
  const expectancy = ramp(avgR, [[-0.5, 0], [0, 40], [0.25, 65], [0.5, 85], [1, 100]]);
  parts.push({
    key: "expectancy",
    name: "Expectancy",
    score: expectancy,
    weight: 25,
    value: `${avgR >= 0 ? "+" : ""}${avgR.toFixed(2)}R a trade`,
    why: avgR > 0 ? "Each trade adds to the account on average." : "An average trade loses money.",
    fix: expectancy < 70 ? "Hold winners to the target and cut trades that break the plan early: both lift the average R." : null,
  });

  // Profit factor: dollars won for each dollar lost
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : null;
  parts.push({
    key: "profitFactor",
    name: "Profit factor",
    score: profitFactor === null ? 100 : ramp(profitFactor, [[0.5, 0], [1, 40], [1.5, 70], [2, 85], [3, 100]]),
    weight: 20,
    value: profitFactor === null ? "No losses" : profitFactor.toFixed(2),
    why: profitFactor === null ? "Nothing lost yet." : `${profitFactor.toFixed(2)}R won for every 1R lost.`,
    fix: profitFactor !== null && profitFactor < 1.5 ? "Fewer or smaller losers do the most here: skip the setups that lose most often." : null,
  });

  // Edge: win rate weighed against how big winners are next to losers
  const winRate = wins.length / Math.max(1, wins.length + losses.length);
  const payoff = wins.length && losses.length ? grossWin / wins.length / (grossLoss / losses.length) : null;
  const edge = payoff === null ? (losses.length ? -1 : 1) : winRate - (1 - winRate) / payoff;
  parts.push({
    key: "edge",
    name: "Edge",
    score: ramp(edge, [[-0.2, 0], [0, 40], [0.2, 80], [0.35, 100]]),
    weight: 15,
    value: payoff === null ? `${pct(winRate)} wins` : `${pct(winRate)} wins · winners ${payoff.toFixed(1)}× losers`,
    why:
      payoff === null
        ? "Not enough winners and losers to weigh."
        : `At this win rate, winners need to be ${((1 - winRate) / Math.max(winRate, 0.01)).toFixed(1)}× losers just to break even.`,
    fix: edge < 0.2 ? (winRate < 0.45 ? "Wait for the A setups: a few more wins moves this fastest." : "Let winners run further: the payoff is doing the work.") : null,
  });

  // Drawdown: how deep the account fell next to what it made
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of results) {
    equity += t.r;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const recovery = maxDrawdown > 0 ? net / maxDrawdown : null;
  const drawdown = net <= 0 ? 10 : recovery === null ? 100 : ramp(recovery, [[0, 20], [1, 50], [3, 85], [5, 100]]);
  parts.push({
    key: "drawdown",
    name: "Drawdown",
    score: drawdown,
    weight: 20,
    value: `Deepest −${maxDrawdown.toFixed(1)}R`,
    why:
      net <= 0
        ? "Not yet back above the deepest fall."
        : recovery === null
          ? "No drawdown at all."
          : `Made ${recovery.toFixed(1)}× the deepest drawdown.`,
    fix: drawdown < 70 ? "Losing streaks are what fail prop accounts: stop for the day after two full losses." : null,
  });

  // Consistency: no one day carrying the profit, as the prop firms' rules ask
  const days = new Map<string, number>();
  for (const t of results) days.set(t.day, (days.get(t.day) ?? 0) + t.r);
  const daily = [...days.values()];
  if (net > 0) {
    const best = Math.max(...daily);
    const share = best / net;
    const consistency = ramp(share, [[0.2, 100], [0.3, 85], [0.4, 65], [0.5, 45], [0.8, 0]]);
    parts.push({
      key: "consistency",
      name: "Consistency",
      score: consistency,
      weight: 15,
      value: `Best day ${pct(share)} of profit`,
      why: "Prop firms' consistency rules cap how much of the profit one day may be (often 30% to 50%).",
      fix: consistency < 70 ? "Keep size the same every day, so a big day does not carry the account." : null,
    });
  } else {
    const green = daily.filter((d) => d > 0).length / daily.length;
    parts.push({
      key: "consistency",
      name: "Consistency",
      score: ramp(green, [[0.2, 0], [0.4, 30], [0.5, 45], [0.6, 60]]),
      weight: 15,
      value: `${pct(green)} green days`,
      why: "With no net profit yet, this counts the days that ended green.",
      fix: "Aim for more small green days before bigger ones.",
    });
  }

  // Discipline: how well the plan was followed, when trades are rated
  const rated = results.filter((t) => t.rating !== null);
  if (rated.length >= RATED_NEEDED) {
    const avg = rated.reduce((s, t) => s + (t.rating ?? 0), 0) / rated.length;
    const discipline = ramp(avg, [[1, 0], [3, 50], [4, 80], [5, 100]]);
    parts.push({
      key: "discipline",
      name: "Discipline",
      score: discipline,
      weight: 10,
      value: `Plan followed ${avg.toFixed(1)} of 5`,
      why: `From your ratings on ${rated.length} trades.`,
      fix: discipline < 80 ? "Look at the trades rated 1 and 2: the same mistake usually repeats." : null,
    });
  }

  const weight = parts.reduce((s, p) => s + p.weight, 0);
  const score = Math.round(parts.reduce((s, p) => s + p.score * p.weight, 0) / weight);
  for (const part of parts) part.score = Math.round(part.score);
  return { score, grade: gradeOf(score), parts, trades, needs: 0 };
}
