"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AHEAD_DAYS, cushionTable, legStats, outlook, runBusiness, runTrades, tradeCuts, tradeStats, type CutRow, type Outlook, type RunTrade } from "@/lib/backtest/report";
import { useNewsMoments } from "@/components/chart/newsStore";
import { copyFirms, dayWord, isCopyRun, isRiskSync, planOf, policyOf, stageRiskOf, standings, type BacktestRun, type TradeTag } from "@/lib/backtest/run";
import { consistencyWait, payoutWait } from "@/lib/practice/prop/account";
import type { ReportedAccount } from "@/lib/practice/prop/report";
import { RISK_STYLE_NAMES } from "@/lib/risksync/sizing";
import { formatMoney } from "@/lib/journal/stats";
import type { Lane } from "@/lib/practice/prop/business";
import { updateRun } from "./backtestStore";

// A run's results (3 Dec 2026, the trader chose "C" of the prototypes, with an evaluation's risk apart from a funded
// account's): Stats (the trading against a coin flip), Business (the run as a business of prop accounts, with six months
// ahead) and Accounts. The cushion and growth are read again as they change; the risk is what the days were traded at.

type Tab = "stats" | "business" | "accounts";

const R = (r: number | null, sign = true) => (r === null ? "–" : `${sign && r > 0 ? "+" : ""}${r.toFixed(2)}R`);
const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const tone = (x: number) => (x > 0 ? "text-gain" : x < 0 ? "text-loss" : "");

export function RunResults({ run, onClose }: { run: BacktestRun; onClose(): void }) {
  const [tab, setTab] = useState<Tab>("stats");
  const plan = planOf(run);
  const risk = stageRiskOf(run);
  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 text-xs">
        <button type="button" onClick={onClose} className="rounded-md border border-line px-2 py-1 font-medium hover:bg-surface-2" title="Esc">
          ← Back to the chart
        </button>
        <span className="font-medium">
          {isRiskSync(run)
            ? `Risk-Sync · ${standings(run)
                .map((a) => a.plan.firm)
                .join(", ")} · ${RISK_STYLE_NAMES[run.style ?? "building"]}`
            : isCopyRun(run)
              ? `Copy trading · ${copyFirms(run)}`
              : `${plan.firm} · ${plan.name.split(",")[0]}`}{" "}
          · {run.symbol}
        </span>
        <span className="text-muted">
          {run.mornings.length} {dayWord(run).toLowerCase()}
          {run.mornings.length === 1 ? "" : "s"} · risk {formatMoney(risk.evaluation)}
          {risk.evaluation !== risk.funded && ` evaluation, ${formatMoney(risk.funded)} funded`}
          {run.growth && (run.growth.onPass !== false ? " · grows from passes and payouts" : " · grows from payouts")}
        </span>
        <span className="flex-1" />
        <div className="flex gap-0.5 rounded-lg bg-surface p-0.5" role="tablist">
          {(["stats", "business", "accounts"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`rounded-md px-2.5 py-1 capitalize ${tab === t ? "bg-surface-2 font-semibold" : "text-muted"}`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 p-3 md:p-4">
          {tab === "stats" && <StatsTab run={run} />}
          {tab === "business" && <BusinessTab run={run} />}
          {tab === "accounts" && <AccountsTab run={run} />}
        </div>
      </div>
    </div>
  );
}

// ---------- Stats ----------

function StatsTab({ run }: { run: BacktestRun }) {
  const trades = useMemo(() => runTrades(run), [run]);
  const stats = useMemo(() => tradeStats(trades), [trades]);
  const news = useNewsMoments();
  const cuts = useMemo(() => tradeCuts(trades, news.length ? news : null), [trades, news]);
  const [cut, setCut] = useState<keyof typeof cuts>("time");
  if (!trades.length) return <Empty>No trades yet. Results fill in as each {dayWord(run).toLowerCase()} ends.</Empty>;
  const beats = stats.range && stats.coin !== null ? stats.range[0] > stats.coin : false;
  return (
    <>
      <Figs>
        <Fig label="Trades" value={String(stats.trades)} sub={`${stats.won} won of ${stats.decided} decided`} />
        <Fig
          label="Won"
          value={pct(stats.winRate)}
          sub={stats.coin !== null ? `coin flip ${pct(stats.coin)}${stats.range ? ` · range ${pct(stats.range[0])}–${pct(stats.range[1])}` : ""}` : undefined}
          className={beats ? "text-gain" : ""}
          title="The 90% range is where the win rate likely sits given this many trades. It beats a coin flip only when the whole range is above it."
        />
        <Fig label="R a trade" value={R(stats.avgR)} className={tone(stats.avgR ?? 0)} />
        <Fig label="In all" value={R(stats.totalR)} sub={formatMoney(stats.pnl, true)} className={tone(stats.totalR)} />
        <Fig label="Profit factor" value={stats.profitFactor === null ? "–" : stats.profitFactor.toFixed(2)} />
        <Fig label="Worst drop" value={R(stats.worstDrop)} sub={`longest losing run ${stats.longestLosing}`} />
      </Figs>
      <p className="text-xs text-muted">
        {stats.decided < 30
          ? `${stats.decided} decided trades is a small sample: the range is wide, and a few trades either way move it a lot.`
          : beats
            ? "The win rate's whole range sits above a coin flip's at the same R."
            : "The win rate's range still includes a coin flip's at the same R."}
      </p>
      {isRiskSync(run) && <EachLeg run={run} />}
      <div className="grid gap-3 md:grid-cols-[1.5fr_1fr]">
        <Card title="R by trade" note={isRiskSync(run) ? "each idea as one trade: leg 1's fill to where it ended, in R of its first stop" : "each trade in R of its first stop"}>
          <LineChart values={[0, ...stats.curve]} format={(v) => R(v)} />
        </Card>
        <Card
          title="By"
          right={
            <div className="flex gap-0.5 text-[11px]">
              {(["time", "weekday", "side", "tag", "news"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setCut(k)}
                  className={`rounded px-1.5 capitalize ${cut === k ? "bg-surface-2 font-semibold" : "text-muted"}`}
                >
                  {k === "time" ? "Time" : k === "news" ? "Red news" : k}
                </button>
              ))}
            </div>
          }
        >
          <Cuts rows={cuts[cut]} />
        </Card>
      </div>
      <Card title="Trades" note="tag each as you'd grade it; the cuts above split by it">
        <div className="flex flex-col">
          {[...trades].reverse().map((t) => (
            <TradeRow key={t.id} run={run} trade={t} />
          ))}
        </div>
      </Card>
    </>
  );
}

/** A Risk-Sync run's legs side by side: how often each went in and won, in R of its account's risk, and its dollars */
function EachLeg({ run }: { run: BacktestRun }) {
  const legs = useMemo(() => legStats(run), [run]);
  const firms = useMemo(() => standings(run).map((a) => a.plan.firm), [run]);
  return (
    <Card title="Each leg" note="every idea plans every leg; legs 2 and 3 go in only as price comes back toward the stop">
      <table className="w-full text-xs">
        <thead className="text-left text-[11px] text-muted">
          <tr>
            <th className="py-1 font-normal">Leg</th>
            <th className="py-1 text-right font-normal">Filled</th>
            <th className="py-1 text-right font-normal">Won</th>
            <th className="py-1 text-right font-normal">R a fill</th>
            <th className="py-1 text-right font-normal">R in all</th>
            <th className="py-1 text-right font-normal">Dollars</th>
            <th className="py-1 text-right font-normal">Worst run</th>
          </tr>
        </thead>
        <tbody className="tabular font-mono">
          {legs.map((leg, i) => (
            <tr key={leg.slot} className="border-t border-line">
              <td className="py-1 font-sans">
                L{leg.slot} <span className="text-muted">· {firms[i]}</span>
              </td>
              <td className="py-1 text-right">
                {leg.fills} <span className="text-muted">of {leg.ideas}</span>
              </td>
              <td className="py-1 text-right">{pct(leg.winRate)}</td>
              <td className={`py-1 text-right ${tone(leg.avgR ?? 0)}`}>{R(leg.avgR)}</td>
              <td className={`py-1 text-right ${tone(leg.totalR)}`}>{R(leg.totalR)}</td>
              <td className={`py-1 text-right ${tone(leg.pnl)}`}>{formatMoney(leg.pnl, true)}</td>
              <td className="py-1 text-right">{leg.longestLosing}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Cuts({ rows }: { rows: CutRow[] }) {
  const most = Math.max(0.5, ...rows.map((r) => Math.abs(r.avgR)));
  return (
    <div className="flex flex-col gap-1 text-xs">
      {rows.map((r) => (
        <div
          key={r.name}
          className={`grid grid-cols-[5.5em_1fr_4.2em_2.6em] items-center gap-2 ${r.trades < 5 ? "opacity-50" : ""}`}
          title={r.trades < 5 ? "Under 5 trades" : undefined}
        >
          <span className="truncate">{r.name}</span>
          <span className="relative h-2.5">
            <span className="absolute inset-y-[-3px] left-1/2 w-px bg-line" />
            <span
              className={`absolute inset-y-0 rounded-sm ${r.avgR >= 0 ? "bg-gain" : "bg-loss"}`}
              style={r.avgR >= 0 ? { left: "50%", width: `${(r.avgR / most) * 50}%` } : { right: "50%", width: `${(-r.avgR / most) * 50}%` }}
            />
          </span>
          <span className={`tabular text-right font-mono ${tone(r.avgR)}`}>{R(r.avgR)}</span>
          <span className="tabular text-right font-mono text-muted">{r.trades}</span>
        </div>
      ))}
      <div className="grid grid-cols-[5.5em_1fr_4.2em_2.6em] gap-2 text-[11px] text-muted">
        <span />
        <span />
        <span className="text-right">R a trade</span>
        <span className="text-right">trades</span>
      </div>
    </div>
  );
}

const TAGS: { id: TradeTag; label: string }[] = [
  { id: "aplus", label: "A+" },
  { id: "clean", label: "Clean" },
  { id: "mistake", label: "Mistake" },
];

/** Tags and notes go on the trade's result as the day ended */
function changeResult(run: BacktestRun, trade: RunTrade, patch: { tag?: TradeTag | null; note?: string }) {
  updateRun(run.id, (r) => ({
    ...r,
    mornings: r.mornings.map((m, i) =>
      i !== trade.morning
        ? m
        : {
            ...m,
            results: m.results?.map((x) => {
              if (x.id !== trade.id) return x;
              const next = { ...x };
              if (patch.tag !== undefined) {
                if (patch.tag) next.tag = patch.tag;
                else delete next.tag;
              }
              if (patch.note !== undefined) {
                if (patch.note.trim()) next.note = patch.note;
                else delete next.note;
              }
              return next;
            }),
          },
    ),
  }));
}

function TradeRow({ run, trade }: { run: BacktestRun; trade: RunTrade }) {
  const [note, setNote] = useState(trade.note ?? "");
  const time = new Date(trade.fillTime * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
  const day = run.honest ? `${dayWord(run)} ${trade.morning + 1}` : trade.date;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-1.5 text-xs first:border-t-0">
      <span className="tabular w-[8.5em] font-mono text-muted">
        {day} {time}
      </span>
      <span className="w-[3.2em]">{trade.side === "long" ? "Long" : "Short"}</span>
      <span className={`tabular w-[4.5em] text-right font-mono ${tone(trade.r)}`}>{R(trade.r)}</span>
      <span className={`tabular w-[5.5em] text-right font-mono ${tone(trade.pnl)}`}>{formatMoney(trade.pnl, true)}</span>
      <span className="flex gap-1">
        {TAGS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={trade.tag === t.id}
            onClick={() => changeResult(run, trade, { tag: trade.tag === t.id ? null : t.id })}
            className={`rounded-full border px-2 ${trade.tag === t.id ? (t.id === "mistake" ? "border-loss text-loss" : "border-text text-text") : "border-line text-muted"}`}
          >
            {t.label}
          </button>
        ))}
      </span>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== (trade.note ?? "") && changeResult(run, trade, { note })}
        placeholder="A note"
        className="min-w-[8em] flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 outline-none hover:border-line focus:border-line"
      />
    </div>
  );
}

// ---------- Business ----------

function BusinessTab({ run }: { run: BacktestRun }) {
  const { business: b } = useMemo(() => runBusiness(run), [run]);
  const cushions = useMemo(() => cushionTable(run), [run]);
  const cushion = run.cushion ?? 0;
  const tightest = b.room[0];
  return (
    <>
      <Figs>
        <Fig label="Paid to you" value={formatMoney(b.paid)} sub={`${b.payouts} payout${b.payouts === 1 ? "" : "s"}`} className={b.paid > 0 ? "text-gain" : ""} />
        <Fig label="Spent on evaluations" value={formatMoney(b.spent)} sub={`${b.evaluations} bought`} />
        <Fig label="Net" value={formatMoney(b.net, true)} sub={b.multiple !== null ? `${b.multiple.toFixed(1)}× what it cost` : undefined} className={tone(b.net)} />
        <Fig label="Funded now" value={`${b.fundedNow} of ${b.held}`} sub={`most at once ${b.fundedPeak}`} />
        <Fig label="Passed · failed" value={`${b.passes} · ${b.evalFails + b.fundedTrips}`} sub={`${b.fundedTrips} funded trip${b.fundedTrips === 1 ? "" : "s"}`} />
        <Fig
          label="Tightest funded"
          value={tightest ? `${tightest.losses} losses` : "–"}
          sub={tightest ? `${tightest.name} · ${formatMoney(tightest.room)} above its floor` : "none funded now"}
          className={tightest && tightest.losses <= 2 ? "text-loss" : ""}
        />
      </Figs>

      <Settings run={run} />

      <Card title="Every account" note="by morning">
        <Lanes lanes={b.lanes} mornings={run.mornings.length} />
      </Card>

      <div className="grid gap-3 md:grid-cols-2">
        <Card title="Payouts" note="keep this many full losses above the floor after each one">
          <table className="w-full text-xs">
            <thead className="text-muted">
              <tr className="text-right [&>th]:pb-1 [&>th]:font-normal">
                <th className="text-left">Cushion</th>
                <th>Paid to you</th>
                <th>Payouts</th>
                <th>Trips</th>
                <th>Funded at end</th>
              </tr>
            </thead>
            <tbody>
              {cushions.map((c) => (
                <tr
                  key={c.losses}
                  onClick={() => updateRun(run.id, (r) => ({ ...r, cushion: c.losses }))}
                  className={`tabular cursor-pointer text-right font-mono hover:bg-surface-2 [&>td]:py-1 ${c.losses === cushion ? "bg-surface-2 font-semibold" : ""}`}
                  aria-selected={c.losses === cushion}
                >
                  <td className="text-left font-sans">{c.losses === 0 ? "The most at once" : `${c.losses} losses`}</td>
                  <td>{formatMoney(c.paid)}</td>
                  <td>{c.payouts}</td>
                  <td>{c.fundedTrips}</td>
                  <td>{c.fundedNow}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-muted">A click takes it for the run. A full loss is {formatMoney(run.risk)}, the funded risk.</p>
        </Card>
        <Card title="Funded and held" note="accounts by morning">
          <LineChart values={b.heldCurve} also={b.fundedCurve} format={(v) => String(Math.round(v))} legend={["Held", "Funded"]} />
        </Card>
      </div>

      <Ahead run={run} />
    </>
  );
}

function Settings({ run }: { run: BacktestRun }) {
  const growth = run.growth ?? null;
  const fundedOnly = standings(run).every((a) => a.plan.evaluation === null);
  const [cost, setCost] = useState(String(growth?.evalCost ?? 90));
  const risk = stageRiskOf(run);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs">
      <span className="text-muted">
        Risk a trade:{" "}
        <span className="text-text">{fundedOnly ? formatMoney(risk.funded) : `${formatMoney(risk.evaluation)} evaluation · ${formatMoney(risk.funded)} funded`}</span>
      </span>
      {!fundedOnly && (
        <>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={!!growth}
              onChange={(e) => updateRun(run.id, (r) => ({ ...r, growth: e.target.checked ? { evalCost: Number(cost) || 0 } : null }))}
            />
            Each payout buys an evaluation
          </label>
          {growth && (
            <>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={growth.onPass !== false}
                  onChange={(e) => updateRun(run.id, (r) => ({ ...r, growth: r.growth ? { evalCost: r.growth.evalCost, ...(e.target.checked ? {} : { onPass: false }) } : null }))}
                />
                and each pass
              </label>
              <label className="flex items-center gap-1">
                <span className="text-muted">at $</span>
                <input
                  inputMode="numeric"
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                  onBlur={() => {
                    const n = Math.round(Number(cost.replace(/[$,\s]/g, "")));
                    if (n >= 0) updateRun(run.id, (r) => (r.growth ? { ...r, growth: { ...r.growth, evalCost: n } } : r));
                  }}
                  className="tabular w-12 rounded border border-line bg-transparent px-1 py-0.5 font-mono"
                />
                <span className="text-muted">each</span>
              </label>
            </>
          )}
        </>
      )}
      <span className="text-[11px] text-muted">Growth and the cushion read the same days again; the risk is what they were traded at.</span>
    </div>
  );
}

const MARK: Record<string, string> = { e: "bg-warn", f: "bg-gain", b: "bg-gain/50", x: "bg-loss" };

function Lanes({ lanes, mornings }: { lanes: Lane[]; mornings: number }) {
  if (!mornings) return <p className="text-xs text-muted">No mornings yet.</p>;
  const w = 100 / mornings;
  return (
    <div className="flex flex-col gap-1.5">
      {lanes.map((lane) => (
        <div key={lane.key} className="grid grid-cols-[6.5em_1fr_5em] items-center gap-2 text-xs">
          <span className="truncate">{lane.name}</span>
          <span className="relative h-4 rounded bg-surface-2">
            {lane.startDay >= mornings && <span className="absolute inset-0 px-1.5 text-[11px] leading-4 text-muted">Bought · trades from the next morning</span>}
            {lane.marks.map((m, i) =>
              m ? (
                <i key={i} className={`absolute top-[3px] h-2.5 ${MARK[m]}`} style={{ left: `${i * w}%`, width: `calc(${w}% + 0.5px)` }} title={`Morning ${i + 1}`} />
              ) : null,
            )}
            {lane.payouts.map((p, i) => (
              <span
                key={i}
                className="absolute top-0 -translate-x-1/2 text-[11px] font-semibold leading-4 text-gain"
                style={{ left: `${(p.day + 0.5) * w}%` }}
                title={`Payout of ${formatMoney(p.toTrader)} on morning ${p.day + 1}`}
              >
                $
              </span>
            ))}
          </span>
          <span className={`tabular text-right font-mono ${lane.paid > 0 ? "text-gain" : "text-muted"}`}>{formatMoney(lane.paid)}</span>
        </div>
      ))}
      <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-muted">
        <Key className="bg-warn">Evaluation</Key>
        <Key className="bg-gain">Funded</Key>
        <Key className="bg-loss">Hit the floor</Key>
        <span>
          <b className="text-gain">$</b> Payout
        </span>
      </div>
    </div>
  );
}

const Key = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className="flex items-center gap-1">
    <i className={`inline-block h-2 w-3 rounded-sm ${className}`} />
    {children}
  </span>
);

const EDGES = [
  { cut: 0, label: "As traded" },
  { cut: 0.5, label: "Half the edge" },
  { cut: 1, label: "No edge" },
];

function Ahead({ run }: { run: BacktestRun }) {
  const [cut, setCut] = useState(0);
  const [read, setRead] = useState<{ key: string; outlook: Outlook | null } | null>(null);
  const key = `${run.mornings.length}:${run.cushion ?? 0}:${run.risk}:${run.evalRisk ?? ""}:${cut}`;
  // A thousand paths take a few tens of milliseconds: worked out after the page paints
  useEffect(() => {
    const id = setTimeout(() => setRead({ key, outlook: outlook(run, cut, 1000) }), 0);
    return () => clearTimeout(id);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const o = read?.key === key ? read.outlook : undefined;
  const plan = planOf(run);
  return (
    <Card
      title="Six months ahead"
      note={`one funded account${isRiskSync(run) ? ` on leg 1 (${plan.firm})` : ""} at ${formatMoney(run.risk)} a trade, this run's days drawn again 1,000 times`}
      right={
        <div className="flex gap-0.5 text-[11px]">
          {EDGES.map((e) => (
            <button key={e.cut} type="button" onClick={() => setCut(e.cut)} className={`rounded px-1.5 ${cut === e.cut ? "bg-surface-2 font-semibold" : "text-muted"}`}>
              {e.label}
            </button>
          ))}
        </div>
      }
    >
      {o === null ? (
        <p className="text-xs text-muted">Trade at least 10 days to draw six months from them.</p>
      ) : !o ? (
        <p className="h-[220px] text-xs text-muted">Working it out…</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-[1.6fr_1fr]">
          <Fan bands={o.bands} />
          <dl className="grid grid-cols-[1fr_auto] content-start gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-muted">Paid to you, the middle path</dt>
            <dd className="tabular text-right font-mono text-base font-semibold">{formatMoney(o.paidMid)}</dd>
            <dt className="text-muted">Half the paths between</dt>
            <dd className="tabular text-right font-mono">
              {formatMoney(o.paidLow)} – {formatMoney(o.paidHigh)}
            </dd>
            <dt className="text-muted">Paid anything at all</dt>
            <dd className="tabular text-right font-mono">{pct(o.anyPaid)}</dd>
            <dt className="text-muted">Hit the floor</dt>
            <dd className={`tabular text-right font-mono ${o.tripped >= 0.3 ? "text-loss" : ""}`}>{pct(o.tripped)}</dd>
            <dt className="text-muted">Drawn from</dt>
            <dd className="tabular text-right font-mono">{o.sample} traded days</dd>
          </dl>
        </div>
      )}
      <p className="mt-2 text-[11px] text-muted">
        Not a forecast: it assumes the next six months look like this run&apos;s days, which a short run rarely shows. Half the edge and no edge show how much rides on
        that. {plan.firm}&apos;s payout rules and the run&apos;s cushion of {run.cushion ? `${run.cushion} losses` : "none"} apply.
      </p>
    </Card>
  );
}

// ---------- Accounts ----------

function AccountsTab({ run }: { run: BacktestRun }) {
  const { accounts, business } = useMemo(() => runBusiness(run), [run]);
  const risk = stageRiskOf(run);
  const lanes = new Map(business.lanes.map((l) => [l.key, l]));
  const cushion = policyOf(run)?.cushion ?? 0;
  return (
    <Card title="Accounts" note={run.growth ? `the first, and those its ${run.growth.onPass !== false ? "passes and payouts" : "payouts"} bought, each trading your trades at its stage's risk` : undefined}>
      <table className="w-full text-xs">
        <thead className="text-muted">
          <tr className="text-right [&>th]:pb-1 [&>th]:font-normal">
            <th className="text-left">Account</th>
            <th className="text-left">Now</th>
            <th>Balance</th>
            <th>Above floor</th>
            <th>Paid</th>
            <th>Spent</th>
            <th>From</th>
            <th className="pl-3 text-left">Next payout</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => {
            const r = a.run;
            const stage = r.stage === "done" ? "Done" : r.stage === "funded" ? "Funded" : r.failures ? `Evaluation, try ${r.attempt}` : "Evaluation";
            const loss = r.stage === "funded" ? risk.funded : risk.evaluation;
            const losses = Math.floor((r.balance - r.floor) / Math.max(1, loss));
            const lane = lanes.get(a.key);
            return (
              <tr key={a.key} className="tabular border-t border-line text-right font-mono [&>td]:py-1.5">
                <td className="text-left font-sans">{a.name}</td>
                <td className={`text-left font-sans ${r.stage === "funded" ? "text-gain" : r.stage === "done" ? "text-muted" : "text-warn"}`}>{stage}</td>
                <td>{formatMoney(r.balance)}</td>
                <td className={losses <= 2 && r.stage !== "done" ? "text-loss" : ""}>
                  {formatMoney(r.balance - r.floor)} <span className="text-muted">· {Math.max(0, losses)}</span>
                </td>
                <td className={lane && lane.paid > 0 ? "text-gain" : "text-muted"}>{formatMoney(lane?.paid ?? 0)}</td>
                <td className="text-muted">{formatMoney(lane?.spent ?? 0)}</td>
                <td className="text-muted">{a.startDay + 1}</td>
                <NextPayout account={a} cushion={cushion} />
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-muted">
        Above floor gives the dollars and the full losses at its stage&apos;s risk. From is the morning it started. Next payout says what each account waits on
        (hover for the rule); the cushion of {run.cushion ? `${run.cushion} losses` : "none"} is set under Business.
      </p>
    </Card>
  );
}

/** What an account's next payout waits on: the firm's rules still short and the run's cushion; an evaluation's consistency wait */
function NextPayout({ account, cushion }: { account: ReportedAccount; cushion: number }) {
  const r = account.run;
  const wait = payoutWait(account.rules, r, cushion);
  if (!wait) {
    const held = consistencyWait(account.rules, r);
    return (
      <td className={`pl-3 text-left font-sans ${held?.atTarget ? "text-warn" : "text-muted"}`} title={held ? `Its best day, ${formatMoney(held.bestDay)}, is within ${account.rules.firm}'s ${Math.round(held.limit * 100)}% rule once the balance reaches ${formatMoney(held.passAt)}.` : undefined}>
        {held ? `Passes at ${formatMoney(held.passAt)}` : "Evaluation"}
      </td>
    );
  }
  if (!wait.waits.length)
    return <td className="pl-3 text-left font-sans text-gain">{wait.amount !== null ? `${formatMoney(wait.amount)} on its next day traded` : "On its next day traded"}</td>;
  return (
    <td className="pl-3 text-left font-sans text-muted" title={wait.waits.map((w) => w.detail).join("\n")}>
      {wait.waits.map((w) => w.text).join(" · ")}
    </td>
  );
}

// ---------- Parts ----------

const Figs = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">{children}</div>;

function Fig(props: { label: string; value: string; sub?: string; className?: string; title?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2" title={props.title}>
      <div className="text-[11px] text-muted">{props.label}</div>
      <div className={`tabular whitespace-nowrap font-mono text-lg font-semibold ${props.className ?? ""}`}>{props.value}</div>
      {props.sub && <div className="text-[11px] text-muted">{props.sub}</div>}
    </div>
  );
}

function Card(props: { title: string; note?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold">
          {props.title} {props.note && <span className="font-normal text-muted">· {props.note}</span>}
        </h3>
        <span className="flex-1" />
        {props.right}
      </div>
      {props.children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-lg border border-line bg-surface p-6 text-center text-sm text-muted">{children}</p>;

/** A line over its points (and a second, fainter, if given), scaled to fit with zero marked */
function LineChart({ values, also, format, legend }: { values: number[]; also?: number[]; format(v: number): string; legend?: [string, string] }) {
  const all = [...values, ...(also ?? []), 0];
  const lo = Math.min(...all);
  const hi = Math.max(...all, lo + 1e-9);
  const x = (i: number, n: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 95 - ((v - lo) / (hi - lo)) * 90;
  const path = (list: number[]) => list.map((v, i) => `${i ? "L" : "M"}${x(i, list.length).toFixed(2)},${y(v).toFixed(2)}`).join("");
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-[180px]">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="stroke-line" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          {also && <path d={path(also)} fill="none" className="stroke-gain" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          <path d={path(values)} fill="none" className={also ? "stroke-muted" : "stroke-text"} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="tabular absolute right-0 top-0 font-mono text-[11px] text-muted">{format(hi)}</span>
        <span className="tabular absolute bottom-0 right-0 font-mono text-[11px] text-muted">{format(lo)}</span>
      </div>
      {legend && (
        <div className="flex gap-3 text-[11px] text-muted">
          <Key className="bg-muted">{legend[0]}</Key>
          <Key className="bg-gain">{legend[1]}</Key>
        </div>
      )}
    </div>
  );
}

/** Paid so far by day ahead: the middle half shaded, the 10th to 90th fainter, the middle path a line */
function Fan({ bands }: { bands: Outlook["bands"] }) {
  const hi = Math.max(1, ...bands.map((b) => b[4]));
  const x = (i: number) => (i / AHEAD_DAYS) * 100;
  const y = (v: number) => 95 - (v / hi) * 90;
  const area = (a: number, b: number) =>
    `${bands.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(2)},${y(v[b]).toFixed(2)}`).join("")}${[...bands]
      .map((v, i) => [i, v] as const)
      .reverse()
      .map(([i, v]) => `L${x(i).toFixed(2)},${y(v[a]).toFixed(2)}`)
      .join("")}Z`;
  const mid = bands.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(2)},${y(v[2]).toFixed(2)}`).join("");
  return (
    <div className="relative h-[220px]">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <path d={area(0, 4)} className="fill-gain/10" />
        <path d={area(1, 3)} className="fill-gain/25" />
        <path d={mid} fill="none" className="stroke-gain" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="tabular absolute left-0 top-0 font-mono text-[11px] text-muted">{formatMoney(hi)}</span>
      <span className="absolute bottom-0 left-0 text-[11px] text-muted">Now</span>
      <span className="absolute bottom-0 right-0 text-[11px] text-muted">6 months</span>
    </div>
  );
}
