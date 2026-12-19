"use client";

import { useMemo } from "react";
import { rText, type Idea, type IdeaNote } from "@/lib/journal/ideas";
import { inRange, journalStats, type Row, type StatLine, type StatsRange } from "@/lib/journal/journalStats";
import { formatMoney } from "@/lib/journal/stats";

// The journal's Stats (4 Dec 2026): how the trader's trades went, in R (or dollars, by the journal's R | $ switch
// since 15 Dec 2026), over a range. Process first: trades taken by the
// plan against those that broke it, as that is the number that says whether discipline pays. Then the result, the
// running R, and the same cut by time of day, weekday, market and side.

const RANGES: { key: StatsRange; name: string }[] = [
  { key: "30d", name: "30 days" },
  { key: "month", name: "This month" },
  { key: "all", name: "All" },
];

/** Under this many trades a row's numbers mean little, so it is drawn faint */
const FEW = 5;

const pct = (value: number | null) => (value === null ? "–" : `${Math.round(value * 100)}%`);
/** A figure in the journal's unit: R, or dollars with the cents dropped when there are none */
const fig = (value: number | null, money: boolean) => (value === null ? "–" : money ? formatMoney(value, true).replace(/\.00$/, "") : rText(value));
const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-gain" : "text-calm");

export function StatsView({
  ideas,
  notes,
  range,
  onRange,
  today,
  money = false,
}: {
  ideas: Idea[];
  notes: Record<string, IdeaNote>;
  range: StatsRange;
  onRange(range: StatsRange): void;
  today: string;
  /** Every figure in dollars rather than R (the journal's R | $ switch) */
  money?: boolean;
}) {
  const picked = useMemo(() => inRange(ideas, range, today), [ideas, range, today]);
  const s = useMemo(() => journalStats(picked, notes, money), [picked, notes, money]);
  // The other unit's total, under the result
  const inR = useMemo(() => journalStats(picked, notes).all, [picked, notes]);
  const noR = inR.trades - inR.withR;
  const r = (value: number | null) => fig(value, money);
  const unit = money ? "$" : "R";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label="Range">
          {RANGES.map((x) => (
            <button
              key={x.key}
              type="button"
              aria-pressed={range === x.key}
              onClick={() => onRange(x.key)}
              className={`px-3 py-1 ${range === x.key ? "bg-surface-2 font-semibold" : "text-muted"}`}
            >
              {x.name}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted">
          {s.all.trades} trade{s.all.trades === 1 ? "" : "s"}
          {noR > 0 && !money && ` · ${noR} with no stop, counted in dollars only`}
          {money && " · in dollars"}
        </span>
      </div>

      {s.all.trades === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-sm text-muted">No trades in this range.</div>
      ) : (
        <>
          <PlanCard plan={s.plan} money={money} />

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Figure
              name="Result"
              value={r(s.all.withR ? s.all.totalR : null)}
              sub={money ? (inR.withR ? `${rText(inR.totalR)}${noR ? ` on ${inR.withR} with a stop` : ""}` : undefined) : formatMoney(s.all.pnl, true)}
              tone={tone(s.all.totalR)}
            />
            <Figure name={`${unit} a trade`} value={r(s.all.avgR)} sub="expectancy" tone={tone(s.all.avgR)} />
            <Figure name="Win rate" value={pct(s.all.winRate)} sub={`${s.all.wins} won · ${s.all.losses} lost`} />
            <Figure name="Profit factor" value={s.profitFactor === null ? "–" : s.profitFactor.toFixed(2)} sub={`${unit} won ÷ ${unit} lost`} />
            <Figure name="Average win" value={r(s.avgWinR)} tone="text-gain" />
            <Figure name="Average loss" value={r(s.avgLossR)} tone="text-calm" />
            <Figure name="Best · worst" value={`${r(s.bestR)} · ${r(s.worstR)}`} />
            <Figure name="Losses in a row" value={String(s.worstStreak)} sub="the most" />
          </div>

          {s.curve.length > 1 && <Curve points={s.curve} money={money} />}

          <div className="grid gap-4 md:grid-cols-2">
            <Table title="Time of day (New York)" money={money} rows={s.byTime} />
            <Table title="Weekday" money={money} rows={s.byWeekday} />
            <Table title="Market" money={money} rows={s.bySymbol} />
            <Table title="Side" money={money} rows={s.bySide} />
          </div>
          <p className="text-[11px] text-muted">
            A trade split in parts counts once. Rows with fewer than {FEW} trades are faint: too few to tell much. Win rate counts trades within 0.05R of level as
            neither.
          </p>
        </>
      )}
    </div>
  );
}

function Figure({ name, value, sub, tone: t = "" }: { name: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-line bg-surface px-3 py-2.5">
      <span className="text-[11px] text-muted">{name}</span>
      <span className={`tabular font-mono text-base font-semibold ${t}`}>{value}</span>
      {sub && <span className="text-[11px] text-muted">{sub}</span>}
    </div>
  );
}

/** Kept the plan against broke it: what each made a trade */
function PlanCard({ plan, money }: { plan: { kept: StatLine; broken: StatLine; unanswered: StatLine }; money: boolean }) {
  const answered = plan.kept.trades + plan.broken.trades;
  const gap = plan.kept.avgR !== null && plan.broken.avgR !== null ? plan.kept.avgR - plan.broken.avgR : null;
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4" aria-label="Your plan">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">Did keeping your plan pay?</span>
        <span className="text-xs text-muted">
          {answered ? `${plan.kept.trades} of ${answered} answered by your plan` : "Answer “Kept the plan?” on your trades to see this"}
          {plan.unanswered.trades > 0 && answered > 0 && ` · ${plan.unanswered.trades} not answered`}
        </span>
      </div>
      {answered > 0 && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <PlanSide name="Kept the plan" line={plan.kept} money={money} />
            <PlanSide name="Broke the plan" line={plan.broken} broken money={money} />
          </div>
          {gap !== null && plan.kept.withR >= FEW && plan.broken.withR >= FEW && (
            <p className="text-xs text-muted">
              {gap > 0
                ? `By your plan you make ${fig(gap, money)} a trade more than when you break it.`
                : gap < 0
                  ? `Your trades that broke the plan made ${fig(-gap, money)} a trade more. Worth a look: is the plan right, or were those lucky?`
                  : "Kept or broken, the same a trade so far."}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function PlanSide({ name, line, broken = false, money }: { name: string; line: StatLine; broken?: boolean; money: boolean }) {
  const r = (value: number | null) => fig(value, money);
  return (
    <div className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2 ${broken && line.trades ? "border-loss/40" : "border-line"}`}>
      <span className="text-xs text-muted">
        {name} · {line.trades}
      </span>
      <span className={`tabular font-mono text-base font-semibold ${tone(line.avgR)}`}>{r(line.avgR)} a trade</span>
      <span className="text-[11px] text-muted">
        {pct(line.winRate)} won · {r(line.withR ? line.totalR : null)} in all
      </span>
    </div>
  );
}

/** The running R, trade by trade */
function Curve({ points, money }: { points: { time: number; r: number }[]; money: boolean }) {
  const text = (value: number) => fig(value, money);
  const name = money ? "Running $" : "Running R";
  const W = 600;
  const H = 140;
  const values = [0, ...points.map((p) => p.r)];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (values.length - 1)) * W;
  const y = (v: number) => H - 8 - ((v - lo) / span) * (H - 16);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values[values.length - 1];
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4" aria-label={name}>
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-semibold">{name}</span>
        <span className={`tabular font-mono text-sm ${tone(last)}`}>{text(last)}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full" preserveAspectRatio="none" role="img" aria-label={`${name}, ending ${text(last)}`}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--line)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={line} fill="none" stroke={last >= 0 ? "var(--gain)" : "var(--calm)"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <div className="flex justify-between text-[11px] text-muted">
        <span>First trade</span>
        <span>
          {points.length} trades{money ? "" : " with an R"} · low {text(lo)} · high {text(hi)}
        </span>
      </div>
    </section>
  );
}

function Table({ title, rows, money }: { title: string; rows: Row[]; money: boolean }) {
  const r = (value: number | null) => fig(value, money);
  const most = Math.max(0.01, ...rows.map((row) => Math.abs(row.line.avgR ?? 0)));
  return (
    <section className="flex flex-col gap-1 rounded-xl border border-line bg-surface p-4 text-xs" aria-label={title}>
      <div className="mb-1 grid grid-cols-[minmax(0,1fr)_2.5rem_3rem_4.5rem_6rem] gap-2 text-[11px] text-muted">
        <span className="text-sm font-semibold text-text">{title}</span>
        <span className="self-end text-right">Trades</span>
        <span className="self-end text-right">Won</span>
        <span className="self-end text-right">{money ? "$" : "R"} a trade</span>
        <span className="self-end" />
      </div>
      {rows.map((row) => {
        const avg = row.line.avgR;
        const width = avg === null ? 0 : (Math.abs(avg) / most) * 50;
        return (
          <div key={row.key} className={`grid grid-cols-[minmax(0,1fr)_2.5rem_3rem_4.5rem_6rem] items-center gap-2 ${row.line.trades < FEW ? "opacity-50" : ""}`}>
            <span className="truncate font-mono">{row.label}</span>
            <span className="tabular text-right font-mono">{row.line.trades}</span>
            <span className="tabular text-right font-mono">{pct(row.line.winRate)}</span>
            <span className={`tabular text-right font-mono ${tone(avg)}`}>{r(avg)}</span>
            <span className="relative h-2 rounded-full bg-surface-2" aria-hidden>
              <span className="absolute inset-y-0 left-1/2 w-px bg-line" />
              {avg !== null && avg !== 0 && (
                <span
                  className={`absolute inset-y-0 rounded-full ${avg > 0 ? "bg-gain" : "bg-calm"}`}
                  style={avg > 0 ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }}
                />
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}
