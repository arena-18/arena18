"use client";

import { useState } from "react";
import { copyFirms, DEFAULT_RUN_BUFFER, dayWord, hasLucidFlex, historyOf, isCopyRun, isRiskSync, sessionFrom, sessionIdOf, standings, startSession, type BacktestRun, type RunLeg, type RunPrices } from "@/lib/backtest/run";
import { RISK_STYLE_NAMES, RISK_STYLES, type RiskStyle } from "@/lib/risksync/sizing";
import { legCountOf, riskGroup } from "@/lib/risksync/client";
import { legPlace } from "@/lib/risksync/groupEdit";
import { tradeSettings } from "@/components/trade/tradeSettings";
import { formatMoney } from "@/lib/journal/stats";
import { getSymbol } from "@/lib/market/symbols";
import { FIRMS, PROP_PLANS, propPlan, takesLucidAddOn } from "@/lib/practice/prop/firms";
import { planStore } from "@/lib/practice/prop/planStore";
import { PlanSelect } from "@/components/plans/PlanSelect";
import { RECOMMENDED_CUSHION } from "@/lib/practice/prop/account";
import { BACKTEST_SESSIONS, sessionPreset, type SessionId } from "@/lib/practice/sessions";
import { useKeptCatalog, useSessions } from "@/lib/market/replayHistory";
import { usePersistentStore } from "@/lib/persistentStore";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { runBusiness } from "@/lib/backtest/report";
import { backtestStore } from "./backtestStore";

// Starting a backtest is three choices: the firm and plan, the risk a trade, and the market. Runs already started are
// listed under it to carry on.

const MARKETS = ["MNQ", "MES", "MYM", "M2K", "NQ", "ES", "YM", "RTY", "MCL", "MGC"];

/** A leg's default plan: each leg at a firm of its own where there are enough firms, as Risk-Sync's accounts usually are */
const legDefault = (slot: number) => (PROP_PLANS.find((p) => p.firm === FIRMS[slot % FIRMS.length]) ?? PROP_PLANS[0]).id;

export function BacktestSetup() {
  const { runs } = usePersistentStore(backtestStore);
  const feed = useFeedStatus();
  const [planId, setPlanId] = useState(PROP_PLANS[0].id);
  const [symbol, setSymbol] = useState("MNQ");
  const [riskText, setRiskText] = useState("200");
  /** Dollars past the risk a trade may take to come closest to it, as live sizing allows */
  const [bufferText, setBufferText] = useState(String(DEFAULT_RUN_BUFFER));
  /** The evaluation's risk a trade, which many traders take larger than funded */
  const [evalText, setEvalText] = useState("200");
  const [grow, setGrow] = useState(true);
  const [costText, setCostText] = useState("90");
  const [funded, setFunded] = useState(false);
  const [honest, setHonest] = useState(false);
  const [sessionId, setSessionId] = useState<SessionId>("ny");
  /** Where it starts: a random day, or the first from a date */
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Risk-Sync (5 Dec 2026): on to begin with when it is switched on in Settings, the legs and style as the live group has them
  const settings = usePersistentStore(tradeSettings);
  const group = usePersistentStore(riskGroup);
  const [syncChoice, setSync] = useState<boolean | null>(null);
  const sync = syncChoice ?? settings.riskSync === true;
  // One leg is copy trading with no Risk-Sync (15 Dec 2026): one trade, the first account's, copied to the rest
  const [legCount, setLegCount] = useState<1 | 2 | 3 | null>(null);
  const legs = legCount ?? (group.slots[1].primary ? legCountOf(group) : 1);
  const [styleChoice, setStyle] = useState<RiskStyle | null>(null);
  const style = styleChoice ?? group.style ?? "building";
  const [legPlans, setLegPlans] = useState<string[]>(() => [0, 1, 2].map(legDefault));
  const [legFunded, setLegFunded] = useState([false, false, false]);
  /** Each leg's copy accounts (14 Dec 2026): another account on the leg taking its trades, as a copier follower does */
  const [legCopies, setLegCopies] = useState<{ planId: string; funded: boolean }[][]>([[], [], []]);
  const editCopies = (leg: number, change: (copies: { planId: string; funded: boolean }[]) => { planId: string; funded: boolean }[]) =>
    setLegCopies((all) => all.map((c, j) => (j === leg ? change(c) : c)));
  // Read so the form follows the trader's own plans as they are saved or changed
  usePersistentStore(planStore);
  const plan = propPlan(sync ? legPlans[0] : planId) ?? PROP_PLANS[0];
  const legPlanOf = (i: number) => propPlan(legPlans[i]) ?? PROP_PLANS[0];
  const startOf = (planId: string, funded: boolean): "funded" | "evaluation" => (propPlan(planId)?.evaluation === null || funded ? "funded" : "evaluation");
  const runLegs: RunLeg[] = [0, 1, 2].slice(0, legs).map((i) => {
    const copies = legCopies[i].filter((c) => propPlan(c.planId)).map((c) => ({ planId: c.planId, start: startOf(c.planId, c.funded) }));
    return { planId: legPlanOf(i).id, start: startOf(legPlanOf(i).id, legFunded[i]), ...(copies.length ? { copies } : {}) };
  });
  // Lucid's 50% consistency add-on, as the newest run with a LucidFlex account had it
  const [addOn, setAddOn] = useState(() => runs.find((r) => hasLucidFlex(r))?.lucidAddOn === true);
  const lucid = (sync ? runLegs : [{ planId: plan.id, copies: undefined }]).some((l) => [l.planId, ...(l.copies ?? []).map((c) => c.planId)].some((id) => takesLucidAddOn({ id })));
  // Only funded accounts: no evaluation's risk to type, nothing to grow from
  const fundedOnly = sync ? runLegs.every((l) => l.start === "funded" && (l.copies ?? []).every((c) => c.start === "funded")) : plan.evaluation === null;

  // Real prices wherever the feed is live; while it is simulated, the minutes this computer keeps when it holds the
  // market's days, so a run never mixes simulated days with real ones
  const catalog = useKeptCatalog(symbol);
  const keptDays = catalog?.days[sessionId]?.length ?? 0;
  const prices: RunPrices | null = feed.state === "checking" || !catalog ? null : feed.state === "simulated" ? (keptDays ? "kept" : "simulated") : "real";
  const sessions = useSessions(prices ? symbol : null, sessionId, historyOf({ prices: prices ?? "simulated" }));
  const preset = sessionPreset(sessionId);
  const firstDay = sessions?.[0]?.date ?? null;
  const lastDay = sessions?.[sessions.length - 1]?.date ?? null;

  const start = () => {
    const risk = dollars(riskText);
    const evalRisk = fundedOnly ? risk : dollars(evalText);
    const evalCost = dollars(costText);
    if (!(risk > 0) || !(evalRisk > 0)) return setError("Type the dollars a trade risks.");
    const buffer = bufferText.trim() === "" ? 0 : dollars(bufferText);
    if (!(buffer >= 0)) return setError("Type the buffer in dollars, or 0 for none.");
    if (grow && !fundedOnly && !(evalCost >= 0)) return setError("Type what an evaluation costs.");
    if (!sessions || !prices) return setError("Still reading the history. Try again in a moment.");
    const first = from ? sessionFrom(sessions, { mornings: [] }, from) : startSession(sessions, Math.random());
    if (!first) {
      const reach = firstDay ? ` The history holds ${firstDay} to ${lastDay}.` : "";
      return setError(from ? `No ${preset.name} session of ${symbol} on or after ${from}.${reach}` : `There is no whole ${preset.name} session of ${symbol} in the history yet.`);
    }
    setError(null);
    const run: BacktestRun = {
      id: `bt-${Date.now().toString(36)}`,
      symbol,
      planId: sync ? runLegs[0].planId : plan.id,
      start: sync ? runLegs[0].start : fundedOnly || funded ? "funded" : "evaluation",
      // Legs only where there are several, or the one has copies: else it is a run of one account
      ...(sync && (legs > 1 || runLegs[0].copies?.length) ? { legs: runLegs, ...(legs > 1 && style !== "building" ? { style } : {}) } : {}),
      risk,
      createdAt: Date.now(),
      startDate: first.date,
      mornings: [],
      current: { date: first.date, at: first.start, orders: [] },
      prices,
      ...(evalRisk !== risk ? { evalRisk } : {}),
      growth: grow && !fundedOnly ? { evalCost } : null,
      cushion: RECOMMENDED_CUSHION,
      buffer,
      ...(lucid && addOn ? { lucidAddOn: true } : {}),
      ...(honest ? { honest: true } : {}),
      ...(sessionId !== "ny" ? { session: sessionId } : {}),
    };
    backtestStore.set((s) => ({ ...s, runs: [run, ...s.runs], open: run.id, results: false }));
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-xl flex-col gap-6 px-4 py-8">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight">Backtest a prop account</h1>
          <p className="text-sm text-muted">Trade past New York sessions one after another, and pass, fail or get paid by the firm&apos;s own rules.</p>
          {prices === "simulated" && (
            <p className="mt-2 rounded-md bg-warn-bg px-3 py-2 text-xs text-warn">
              {symbol}&apos;s sessions here are simulated prices, not the real market&apos;s. Buy its minutes with your Databento key in Settings, or connect live prices,
              to backtest real sessions.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
          <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-line text-sm" role="group" aria-label="Accounts">
            <button type="button" aria-pressed={!sync} onClick={() => setSync(false)} className={`py-1.5 ${!sync ? "bg-surface-2 font-semibold" : "text-muted"}`}>
              One account
            </button>
            <button type="button" aria-pressed={sync} onClick={() => setSync(true)} className={`py-1.5 ${sync ? "bg-surface-2 font-semibold" : "text-muted"}`}>
              Copy trading
            </button>
          </div>

          {sync ? (
            <div className="flex flex-col gap-2 text-sm">
              {/* The legs as the Trade page lists them (15 Dec 2026): each leg's accounts, the first leading, the rest copying */}
              {runLegs.map((leg, i) => {
                const legPlan = legPlanOf(i);
                return (
                  <div key={i} className="flex flex-col gap-1.5" role="group" aria-label={legs > 1 ? `Leg ${i + 1}'s accounts` : "Accounts"}>
                    {legs > 1 && (
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs font-semibold">L{i + 1}</span>
                        <span className="flex-1 text-xs text-muted">{legPlace(i + 1, legs === 3 ? 3 : 2)}</span>
                        {i === 2 && (
                          <button type="button" onClick={() => setLegCount(2)} className="text-xs text-muted hover:text-loss" title="Leg 2 goes back to halfway">
                            Remove leg
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <PlanSelect ariaLabel={`Leg ${i + 1}'s plan`} value={legPlan.id} onChange={(id) => setLegPlans((all) => all.map((p, j) => (j === i ? id : p)))} withFirm />
                      <StageButton plan={legPlan.id} start={leg.start} onToggle={() => setLegFunded((all) => all.map((f, j) => (j === i ? !f : f)))} />
                      <span className="w-12 shrink-0 rounded bg-accent/15 py-0.5 text-center text-[10px] font-medium text-accent" title={legs > 1 ? "Leads this leg: the leg follows its fills" : "Leads: the trade is its own, the others copy it"}>
                        leads
                      </span>
                      <span className="w-5 shrink-0" />
                    </div>
                    {legCopies[i].map((copy, n) => (
                      <div key={n} className="flex items-center gap-2">
                        <PlanSelect ariaLabel={`Leg ${i + 1}'s copy ${n + 1}`} value={copy.planId} onChange={(id) => editCopies(i, (all) => all.map((c, k) => (k === n ? { ...c, planId: id } : c)))} withFirm />
                        <StageButton plan={copy.planId} start={startOf(copy.planId, copy.funded)} onToggle={() => editCopies(i, (all) => all.map((c, k) => (k === n ? { ...c, funded: !c.funded } : c)))} />
                        <span className="w-12 shrink-0 rounded bg-surface-2 py-0.5 text-center text-[10px] font-medium text-muted" title={legs > 1 ? `Takes leg ${i + 1}'s trades at its own stage's risk` : "Takes the same trades at its own stage's risk"}>
                          copies
                        </span>
                        <button type="button" onClick={() => editCopies(i, (all) => all.filter((_, k) => k !== n))} aria-label={`Remove leg ${i + 1}'s copy ${n + 1}`} className="w-5 shrink-0 text-muted hover:text-loss">
                          ×
                        </button>
                      </div>
                    ))}
                    <button type="button" onClick={() => editCopies(i, (all) => [...all, { planId: legPlan.id, funded: false }])} className="self-start text-xs font-medium text-accent hover:underline">
                      {legs > 1 ? `+ Add an account to L${i + 1}: it copies this leg` : "+ Add an account: it copies the trade"}
                    </button>
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-2">
                <label className="flex items-center gap-2 text-xs" title="One idea across legs: leg 1 at your entry, leg 2 deeper toward the stop on its own accounts">
                  <input type="checkbox" checked={legs > 1} onChange={(e) => setLegCount(e.target.checked ? 2 : 1)} />
                  Risk-Sync
                </label>
                {legs === 2 && (
                  <button type="button" onClick={() => setLegCount(3)} className="text-xs font-medium text-muted hover:text-text">
                    + A third leg
                  </button>
                )}
                {legs > 1 && (
                  <label className="ml-auto flex items-center gap-2 text-xs text-muted">
                    How the legs are sized
                    <select value={style} onChange={(e) => setStyle(e.target.value as RiskStyle)} aria-label="Risk style" className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-text">
                      {RISK_STYLES.map((s) => (
                        <option key={s} value={s}>
                          {RISK_STYLE_NAMES[s]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <span className="text-xs text-muted">
                {legs > 1
                  ? "Set up as on the Trade page: the accounts on a leg take that leg's trades, the first leading and the rest copying at their own stage's risk. Each is its own prop account, passing, failing and paid by its firm's rules."
                  : "Every account takes the same trades, the first leading and the rest copying at their own stage's risk. Each is its own prop account, passing, failing and paid by its firm's rules. Risk-Sync splits the idea across legs."}
              </span>
            </div>
          ) : (
          <>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Firm and plan</span>
            <PlanSelect id="plan" value={plan.id} onChange={setPlanId} />
            <span className="text-xs text-muted">
              {plan.custom ? "Your own plan: its rules are as you typed them." : `Rules read from ${plan.firm}'s pages on ${plan.checked}. Firms change them; check before you buy.`}
            </span>
          </label>

          {!fundedOnly && (
            <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-line text-sm" role="group" aria-label="Start">
              <button type="button" aria-pressed={!funded} onClick={() => setFunded(false)} className={`py-1.5 ${!funded ? "bg-surface-2 font-semibold" : "text-muted"}`}>
                Start in the evaluation
              </button>
              <button type="button" aria-pressed={funded} onClick={() => setFunded(true)} className={`py-1.5 ${funded ? "bg-surface-2 font-semibold" : "text-muted"}`}>
                Start funded
              </button>
            </div>
          )}
          </>
          )}

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Market</span>
            <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="rounded-md border border-line bg-surface px-2 py-1.5 font-mono">
              {MARKETS.map((s) => (
                <option key={s} value={s}>
                  {s} · {getSymbol(s).name}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1">
            <div className={`grid gap-3 ${fundedOnly ? "grid-cols-2" : "grid-cols-3"}`}>
              {!fundedOnly && <Dollars label="Risk a trade · evaluation" value={evalText} onChange={setEvalText} />}
              <Dollars label={fundedOnly ? "Risk a trade" : "Risk a trade · funded"} value={riskText} onChange={setRiskText} />
              <Dollars label="Buffer" value={bufferText} onChange={setBufferText} />
            </div>
            <span className="text-xs text-muted">
              {!fundedOnly && <>Each account trades at its stage&apos;s risk. </>}Contracts are sized closest to the risk, up to the buffer over it, as live trading does.
            </span>
          </div>

          {lucid && !fundedOnly && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={addOn} onChange={(e) => setAddOn(e.target.checked)} />
              <span>
                <span className="font-medium">Lucid 50% consistency add-on</span>
                <span className="text-xs text-muted"> · a best day up to 50% of the profit to pass, not 40%</span>
              </span>
            </label>
          )}

          {!fundedOnly && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={grow} onChange={(e) => setGrow(e.target.checked)} className="mt-1" />
              <span className="flex flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-x-2 font-medium">
                  Grow: each pass and each payout buys another evaluation
                  {grow && (
                    <span className="flex items-center rounded-md border border-line px-1.5 text-xs font-normal">
                      <span className="text-muted">$</span>
                      <input inputMode="numeric" aria-label="What an evaluation costs" value={costText} onChange={(e) => setCostText(e.target.value)} className="tabular w-10 bg-transparent py-0.5 pl-0.5 font-mono outline-none" />
                      <span className="text-muted">each</span>
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted">
                  Every account copies your trades at its own stage&apos;s risk, as a business of prop accounts. Payouts leave {RECOMMENDED_CUSHION} full losses above the floor; both change in Results.
                </span>
              </span>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Session</span>
              <select value={sessionId} onChange={(e) => setSessionId(e.target.value as SessionId)} className="rounded-md border border-line bg-surface px-2 py-1.5">
                {BACKTEST_SESSIONS.map((id) => {
                  const p = sessionPreset(id);
                  return (
                    <option key={id} value={id}>
                      {p.name} · {p.hours}
                    </option>
                  );
                })}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Start</span>
              <div className="flex items-center gap-1">
                <select
                  value={from ? "date" : "random"}
                  onChange={(e) => setFrom(e.target.value === "date" ? aMonthBefore(lastDay, firstDay) : "")}
                  className="rounded-md border border-line bg-surface px-2 py-1.5"
                >
                  <option value="random">A random day</option>
                  <option value="date">From a date</option>
                </select>
                {from && <input type="date" value={from} min={firstDay ?? undefined} max={lastDay ?? undefined} onChange={(e) => setFrom(e.target.value)} className="min-w-0 flex-1 rounded-md border border-line bg-surface px-1.5 py-1.5 font-mono text-xs" />}
              </div>
            </label>
          </div>
          <p className="-mt-2 text-xs text-muted">
            {sessions === null
              ? "Reading the history…"
              : firstDay
                ? `${symbol} reaches back to ${monthYear(firstDay)}: ${sessions.length.toLocaleString("en-US")} ${preset.name} sessions${prices === "kept" ? ", real prices from the minutes you keep" : ""}. `
                : `No whole ${preset.name} session of ${symbol} yet. `}
            {prices === "real" && firstDay && Date.now() - Date.parse(firstDay) < 120 * 86_400_000 && "Your Databento key in Settings reaches back years. "}
            Each day after it follows in order, or pick a random day or a date when one ends.
          </p>

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={honest} onChange={(e) => setHonest(e.target.checked)} className="mt-1" />
            <span className="flex flex-col">
              <span className="font-medium">Honest mode</span>
              <span className="text-xs text-muted">The date stays hidden until the morning is over, and you can go back a candle at most from what you&apos;ve seen.</span>
            </span>
          </label>

          {error && <p className="text-sm text-loss">{error}</p>}
          <button type="button" onClick={start} disabled={!sessions} className="rounded-lg bg-accent py-2.5 font-semibold text-accent-text disabled:opacity-50">
            {sessions ? "Start backtest" : "Reading the history…"}
          </button>
        </div>

        {runs.length > 0 && (
          <div className="flex flex-col gap-2">
            <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted">Your runs</h2>
            {runs.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A month before the last day the history holds, not before its first: where "From a date" starts */
function aMonthBefore(last: string | null, first: string | null): string {
  const date = new Date((last ? Date.parse(`${last}T12:00:00Z`) : Date.now()) - 30 * 86_400_000).toISOString().slice(0, 10);
  return first && date < first ? first : date;
}

const monthYear = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const dollars = (text: string) => Math.round(Number(text.replace(/[$,\s]/g, "")));

function Dollars(props: { label: string; value: string; onChange(value: string): void }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{props.label}</span>
      <div className="flex items-center rounded-md border border-line px-2">
        <span className="text-muted">$</span>
        <input inputMode="numeric" value={props.value} onChange={(e) => props.onChange(e.target.value)} className="tabular w-full bg-transparent py-1.5 pl-1 font-mono outline-none" />
      </div>
    </label>
  );
}

function RunRow({ run }: { run: BacktestRun }) {
  const [deleting, setDeleting] = useState(false);
  const all = standings(run);
  const report = all[0].report;
  const plan = propPlan(run.planId);
  const state =
    report.stage === "done" ? "Finished" : report.failures > 0 && report.stage === "evaluation" && report.attempt > 1 ? `Evaluation, attempt ${report.attempt}` : report.stage === "funded" ? "Funded" : "Evaluation";
  const business = run.growth ? runBusiness(run).business : null;
  const paid = business ? business.paid : all.reduce((sum, a) => sum + a.report.payouts.reduce((s, p) => s + p.toTrader, 0), 0);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="font-medium">
          {isRiskSync(run) ? `Risk-Sync · ${all.map((a) => a.plan.firm).join(", ")}` : isCopyRun(run) ? `Copy trading · ${copyFirms(run)}` : `${plan?.firm} · ${plan?.name.split(",")[0]}`} · {run.symbol}
        </div>
        <div className="text-xs text-muted">
          {sessionPreset(sessionIdOf(run)).name} · {run.mornings.length} {dayWord(run).toLowerCase()}
          {run.mornings.length === 1 ? "" : "s"} · {state}
          {run.prices === "simulated" && " · simulated prices"}
          {run.honest && " · honest"}
          {report.failures > 0 && ` · failed ${report.failures}×`}
          {business && business.held > 1 && ` · ${business.fundedNow} of ${business.held} funded`}
          {paid > 0 && ` · paid ${formatMoney(paid)}`}
        </div>
      </div>
      {run.mornings.length > 0 && (
        <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, open: run.id, results: true }))} className="text-xs font-medium text-muted hover:text-text">
          Results
        </button>
      )}
      <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, open: run.id, results: false }))} className="rounded-md border border-line px-3 py-1 text-xs font-medium">
        Continue
      </button>
      {deleting ? (
        <span className="flex items-center gap-2 text-xs">
          <button type="button" onClick={() => backtestStore.set((s) => ({ ...s, runs: s.runs.filter((r) => r.id !== run.id) }))} className="font-medium text-loss">
            Delete for good
          </button>
          <button type="button" onClick={() => setDeleting(false)} className="text-muted">
            Keep
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setDeleting(true)} className="text-xs text-muted hover:text-loss">
          Delete
        </button>
      )}
    </div>
  );
}

/** Whether an account starts in its evaluation or funded; a plan with no evaluation starts funded */
function StageButton({ plan, start, onToggle }: { plan: string; start: "evaluation" | "funded"; onToggle: () => void }) {
  const none = propPlan(plan)?.evaluation === null;
  return (
    <button
      type="button"
      disabled={none}
      onClick={onToggle}
      title={none ? "This plan starts funded" : "Start this account in the evaluation or funded"}
      className="w-[84px] shrink-0 rounded-md border border-line py-1.5 text-xs disabled:opacity-60"
    >
      {start === "funded" ? "Funded" : "Evaluation"}
    </button>
  );
}
