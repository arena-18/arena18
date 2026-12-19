"use client";

import Link from "next/link";
import { TradovateSignIn } from "./TradovateSignIn";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CopySetup } from "@/components/copy/CopySetup";
import { tradeSettings } from "@/components/trade/TradeScreen";
import { riskFor, showSeveralAccounts } from "@/components/trade/tradeSettings";
import { riskGroup } from "@/lib/risksync/client";
import { useAccounts } from "@/lib/broker/activeAccount";
import { membersOf, riskOf } from "@/lib/risksync/groupEdit";
import { manageSettings, tradePlans } from "@/components/trade/tradeManager";
import { accountRows, byNeed, pageStatus, PAPER_DEFAULT, PAPER_KEY, type AccountRow } from "@/lib/accounts/accounts";
import { accountSetups, setAccountSetup, startPaperAgain } from "@/lib/accounts/accountSetups";
import { formatMoney } from "@/lib/journal/stats";
import { usePersistentStore } from "@/lib/persistentStore";
import { PROP_PLANS, propPlan } from "@/lib/practice/prop/firms";
import { planStore } from "@/lib/practice/prop/planStore";
import { PlanSelect } from "@/components/plans/PlanSelect";
import { getRuntime, useBrokerState, useJournalTrades } from "@/lib/runtime";
import { boardPrice, type BoardStatus, type ReadMarket, type Tone } from "@/lib/trading/board";
import { useKept, useOrderBoard } from "@/lib/trading/boardClient";
import type { HealthSetup } from "@/lib/trading/health";

// The Accounts page: one answer first, "is anything open that should not be?", then each account with its balance and
// how many full losses it can take before the firm's floor. Real accounts are read only here for now; paper ones can
// be cancelled and flattened from the page.

const BOARD_EVERY_MS = 3_000;
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const losses = (n: number) => plural(n, "full loss", "full losses");
const whole = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export function AccountsScreen() {
  const paper = useBrokerState();
  const journal = useJournalTrades();
  const { accounts: setups, paperSince } = usePersistentStore(accountSetups);
  const trade = usePersistentStore(tradeSettings);
  const risk = trade.risk;
  const lossOf = useCallback((key: string) => riskFor(trade, key), [trade]);
  const kept = useKept();
  const { reply, error } = useOrderBoard(BOARD_EVERY_MS);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const rows = useMemo(
    () => byNeed(accountRows({ paper, paperSince, board: reply, journal, setups, perLoss: lossOf, kept, now })),
    // `now` moves every second for the clock; the rows need it only for today's trades
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paper, paperSince, reply, journal, setups, lossOf, kept, Math.floor(now / 60_000)],
  );
  // A Tradovate login signed out takes its accounts off the list, so none is ever listed and not seen
  const status = pageStatus(rows, true);
  const open = rows.filter((r) => r.markets.length > 0);
  const [editing, setEditing] = useState<string | null>(null);
  const real = rows.filter((r) => r.account.key !== PAPER_KEY);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Accounts</h1>
          <span className="text-xs text-muted tabular">{reply ? `Checked ${Math.max(0, Math.round((now - reply.at) / 1000))} s ago` : error ? "" : "Checking…"}</span>
        </div>

        <Hero status={status} />

        {open.length > 0 && (
          <section className="flex flex-col gap-3" aria-label="Open now">
            <h2 className="text-sm font-semibold">Open now</h2>
            {open.map((row) => (
              <OpenItems key={row.account.key} row={row} />
            ))}
          </section>
        )}

        <SeveralAccounts />

        <CopySetup />

        <section className="flex flex-col" aria-label="Your accounts">
          <h2 className="mb-1 text-sm font-semibold">Your accounts</h2>
          {rows.map((row) => (
            <AccountLine key={row.account.key} row={row} perLoss={lossOf(row.account.key)} editing={editing === row.account.key} onEdit={() => setEditing((e) => (e === row.account.key ? null : row.account.key))} />
          ))}
        </section>

        <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4" aria-label="Add accounts">
          <h2 className="text-sm font-semibold">Add accounts</h2>
          <TradovateSignIn />
          <p className="text-xs text-muted">
            Topstep accounts come with your ProjectX key, in <Link href="/settings" className="underline">Settings</Link>.
          </p>
        </section>

        <p className="text-xs text-muted">
          {error
            ? `Real accounts could not be read: ${error}`
            : real.length === 0
              ? "No real accounts yet. Add them above."
              : "Real accounts are read every few seconds. Cancel or flatten them at your broker for now; sending from here comes with live orders on the Trade page."}{" "}
          A full loss is each account&apos;s risk a trade on the Trade page ({whole(risk)} unless the account has its own).
        </p>
      </div>
    </div>
  );
}

function Hero({ status: s }: { status: BoardStatus }) {
  const working = [s.positions ? plural(s.positions, "position") : "", s.orders ? plural(s.orders, "order") : ""].filter(Boolean).join(" and ");
  const view = {
    danger: { box: "ring-2 ring-loss", icon: "bg-loss-bg text-on-loss", glyph: "!", head: `${plural(s.danger, "position")} without a stop`, detail: "Flatten it or give it a stop now." },
    check: {
      box: "bg-warn-bg",
      icon: "bg-warn text-bg",
      glyph: String(s.check),
      head: `${plural(s.check, "order")} with nothing behind ${s.check === 1 ? "it" : "them"}`,
      detail: "Each would open a position with no stop if it filled. Cancel what you don't mean.",
    },
    working: { box: "ring-1 ring-line", icon: "bg-text text-surface", glyph: String(s.positions + s.orders), head: `Not clear · ${working} working`, detail: "All covered. When you're done for the day, close them." },
    unseen: { box: "bg-surface-2", icon: "bg-muted text-surface", glyph: "?", head: `Clear on ${plural(s.flat, "account")} · not every account seen`, detail: `${plural(s.failed, "account")} could not be read.` },
    clear: { box: "ring-1 ring-gain", icon: "bg-gain-bg text-on-gain", glyph: "✓", head: "All clear", detail: `${s.flat === 1 ? "Your account is" : `All ${s.flat} accounts are`} flat with no working orders. Safe to walk away.` },
  }[s.state];
  return (
    <section role="status" aria-live="polite" className={`flex items-center gap-4 rounded-2xl bg-surface p-5 ${view.box}`}>
      <span className={`grid size-11 shrink-0 place-items-center rounded-full text-lg font-bold tabular ${view.icon}`} aria-hidden>
        {view.glyph}
      </span>
      <div className="min-w-0">
        <p className={`text-xl font-semibold tracking-tight ${s.state === "danger" ? "text-loss" : ""}`}>{view.head}</p>
        <p className="text-sm text-muted">{view.detail}</p>
      </div>
    </section>
  );
}

const TONE_TEXT: Record<Tone, string> = { danger: "text-loss", check: "text-warn", ok: "text-muted", kept: "text-calm" };

function OpenItems({ row }: { row: AccountRow }) {
  const paper = row.account.key === PAPER_KEY;
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (work: () => Promise<{ ok: boolean; error?: string } | void>) => {
    const result = await work();
    setProblem(result && !result.ok ? (result.error ?? "That did not go through.") : null);
  };
  const broker = getRuntime().broker;
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <p className="mb-2 text-xs font-medium text-muted">{row.account.name}</p>
      {row.markets.map((m: ReadMarket) => (
        <div key={m.symbol} className="flex flex-col gap-1.5 border-t border-line py-2 first:border-t-0 first:pt-0">
          {m.position && (
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {m.position.qty > 0 ? "Long" : "Short"} {Math.abs(m.position.qty)} {m.symbol} <span className="font-mono text-xs text-muted tabular">@ {boardPrice(m.position.avgPrice)}</span>
                </p>
                <p className={`text-xs ${TONE_TEXT[m.position.tone]}`}>{m.position.why}</p>
              </div>
              {paper && (
                <button type="button" onClick={() => void act(() => broker.flatten(m.symbol))} className="shrink-0 rounded-md border border-loss px-2 py-1 text-xs font-medium text-loss">
                  Flatten
                </button>
              )}
            </div>
          )}
          {m.orders.map((o) => (
            <div key={o.order.id} className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  {o.what} <span className="text-xs text-muted">{m.symbol}</span>
                </p>
                <p className={`text-xs ${TONE_TEXT[o.tone]}`}>{o.why}</p>
              </div>
              {paper && o.canCancel && !(m.position && o.order.side === (m.position.qty > 0 ? "sell" : "buy")) && (
                <button type="button" onClick={() => void act(() => broker.cancelOrder(o.order.id))} className="shrink-0 rounded-md border border-line px-2 py-1 text-xs font-medium">
                  Cancel
                </button>
              )}
            </div>
          ))}
        </div>
      ))}
      {problem && <p className="mt-1 text-xs text-loss">{problem}</p>}
    </div>
  );
}

const CHIP_TONE: Record<AccountRow["state"], string> = {
  danger: "border-loss text-loss",
  check: "border-warn text-warn",
  working: "border-line text-text",
  flat: "border-line text-muted",
  unread: "border-line text-muted",
};
const DOT: Record<AccountRow["state"], string> = { danger: "bg-loss-bg", check: "bg-warn", working: "bg-text", flat: "bg-gain-bg", unread: "bg-muted" };

function AccountLine({ row, perLoss, editing, onEdit }: { row: AccountRow; perLoss: number; editing: boolean; onEdit(): void }) {
  const h = row.health;
  const paper = row.account.key === PAPER_KEY;
  const meter = h.floor !== null && h.balance !== null ? Math.min(1, Math.max(0, (h.balance - h.floor) / Math.max(1, (h.goal?.at ?? h.balance) - h.floor))) : null;
  const livesTone = h.tone === "critical" ? "text-loss" : h.tone === "low" ? "text-warn" : "text-muted";
  // "Topstep 50K Combine", "Lucid 50K Flex": the plan up to its details
  const planName = h.plan ? `${h.plan.firm} ${h.plan.name.split(/,| \(| →/)[0].replace(h.plan.firm, "").trim()}` : null;
  return (
    <div className="border-b border-line py-3 last:border-b-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1.3fr)_90px_minmax(0,1fr)_auto]">
        <button type="button" onClick={onEdit} aria-expanded={editing} className="min-w-0 text-left">
          <p className="truncate text-sm font-medium">{row.account.name}</p>
          <p className="truncate text-xs text-muted">
            <span className="font-mono tabular text-text sm:hidden">{h.balance === null ? "–" : whole(h.balance)} · </span>
            {paper && planName ? `As ${planName} · ` : ""}
            {h.line}
            {row.guessed && !paper ? " · guessed" : ""}
          </p>
        </button>
        <span className="hidden text-right font-mono text-sm tabular sm:block">{h.balance === null ? "–" : whole(h.balance)}</span>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          {meter !== null ? (
            <>
              <div className="relative h-1.5 rounded-full bg-surface-2" aria-hidden>
                <i className={`absolute inset-y-0 left-0 rounded-full ${h.tone === "critical" ? "bg-loss-bg" : h.tone === "low" ? "bg-warn" : "bg-text"}`} style={{ width: `${meter * 100}%` }} />
              </div>
              <p className={`mt-1 text-xs ${livesTone}`}>
                {h.lives === 0 ? "At its floor" : `${h.floorFrom === "estimated" && !paper ? "About " : ""}${losses(h.lives ?? 0)} above the floor`}
              </p>
            </>
          ) : (
            <p className="text-xs text-muted">{h.balance === null ? "No balance read" : "Pick its plan to see its room"}</p>
          )}
        </div>
        <span className={`col-start-2 row-start-1 inline-flex items-center gap-1.5 justify-self-end whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium sm:col-start-auto sm:row-start-auto ${CHIP_TONE[row.state]}`}>
          <span className={`size-1.5 rounded-full ${DOT[row.state]}`} />
          {row.chip}
        </span>
      </div>
      {editing && <SetupEditor row={row} perLoss={perLoss} />}
    </div>
  );
}

export function SetupEditor({ row, perLoss }: { row: AccountRow; perLoss: number }) {
  const paper = row.account.key === PAPER_KEY;
  const name = row.account.name;
  usePersistentStore(planStore);
  const setup: HealthSetup = row.setup ?? { plan: PROP_PLANS[0].id, stage: "evaluation", floor: null };
  const plan = propPlan(setup.plan);
  const save = (change: Partial<HealthSetup>) => {
    const next = { ...setup, ...change };
    // A plan funded straight away has no evaluation
    if (!propPlan(next.plan)?.evaluation) next.stage = "funded";
    setAccountSetup(name, next);
  };
  const [floorText, setFloorText] = useState(setup.floor === null ? "" : String(setup.floor));
  // The firm's own pass balance and consistency share (15 Dec 2026): with a consistency rule the pass sits above the
  // plain target by the account's best day, which only the firm's dashboard knows
  const [passText, setPassText] = useState(typeof setup.passAt === "number" ? String(setup.passAt) : "");
  const [shareText, setShareText] = useState(typeof setup.consistency === "number" ? String(Math.round(setup.consistency * 100)) : "");
  const evalShare = setup.stage === "evaluation" ? (plan?.evaluation?.consistency ?? null) : null;
  const plainGoal = plan
    ? setup.stage === "funded" || !plan.evaluation
      ? plan.funded.start + Math.max(plan.payout.minProfit, plan.payout.keep + plan.payout.min)
      : plan.evaluation.target === null
        ? null
        : plan.evaluation.start + plan.evaluation.target
    : null;
  const passNumber = Number(passText.replace(/[$,\s]/g, ""));
  const passTooLow = passText.trim() !== "" && Number.isFinite(passNumber) && plainGoal !== null && passNumber > 0 && passNumber < plainGoal;
  const [again, setAgain] = useState(false);
  const h = row.health;
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg bg-surface-2 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          <span className="text-muted">{paper ? "Play it as" : "Plan"}</span>
          <PlanSelect value={setup.plan} onChange={(id) => save({ plan: id })} withFirm className="rounded-md border border-line bg-surface px-2 py-1" />
        </label>
        <div className="flex overflow-hidden rounded-md border border-line" role="group" aria-label="Stage">
          {(["evaluation", "funded"] as const).map((stage) => (
            <button
              key={stage}
              type="button"
              disabled={stage === "evaluation" && !plan?.evaluation}
              aria-pressed={setup.stage === stage}
              onClick={() => save({ stage })}
              className={`px-2.5 py-1 disabled:opacity-40 ${setup.stage === stage ? "bg-surface font-semibold" : "text-muted"}`}
            >
              {stage === "evaluation" ? "Evaluation" : "Funded"}
            </button>
          ))}
        </div>
      </div>
      {!paper && (
        <label className="flex flex-wrap items-center gap-2">
          <span className="text-muted">Floor the firm shows</span>
          <input
            inputMode="decimal"
            value={floorText}
            placeholder={h.floor !== null ? `about ${whole(h.floor)}` : "$"}
            onChange={(e) => setFloorText(e.target.value)}
            onBlur={() => {
              const n = Number(floorText.replace(/[$,\s]/g, ""));
              save({ floor: floorText.trim() && Number.isFinite(n) && n > 0 ? n : null });
            }}
            className="w-28 rounded-md border border-line bg-surface px-2 py-1 font-mono tabular"
          />
          <span className="text-muted">Leave it empty to estimate it from your trades.</span>
        </label>
      )}
      {!paper && plainGoal !== null && (
        <label className="flex flex-wrap items-center gap-2">
          <span className="text-muted">{setup.stage === "evaluation" ? "Passes at, as the firm shows" : "Payout at, as the firm shows"}</span>
          <input
            inputMode="decimal"
            aria-label={setup.stage === "evaluation" ? "The balance the firm's dashboard says it passes at" : "The balance the firm's dashboard says a payout needs"}
            value={passText}
            placeholder={whole(plainGoal)}
            onChange={(e) => setPassText(e.target.value)}
            onBlur={() => save({ passAt: passText.trim() && Number.isFinite(passNumber) && passNumber > 0 ? passNumber : null })}
            className="w-28 rounded-md border border-line bg-surface px-2 py-1 font-mono tabular"
          />
          <span className={passTooLow ? "text-warn" : "text-muted"}>
            {passTooLow
              ? `Under the plan's ${whole(plainGoal)}, so ${whole(plainGoal)} is used.`
              : evalShare !== null
                ? `Its best day must be within ${Math.round((typeof setup.consistency === "number" ? setup.consistency : evalShare) * 100)}% of its profit, which can put the pass above ${whole(plainGoal)}. Type the figure from the firm's dashboard, and again when it changes.`
                : "Leave it empty to use the plan's own."}
          </span>
        </label>
      )}
      {!paper && evalShare !== null && (
        <label className="flex flex-wrap items-center gap-2">
          <span className="text-muted">Consistency</span>
          <input
            inputMode="numeric"
            aria-label="Consistency percentage, where this account's differs from the plan's"
            value={shareText}
            placeholder={String(Math.round(evalShare * 100))}
            onChange={(e) => setShareText(e.target.value)}
            onBlur={() => {
              const n = Number(shareText.replace(/[%\s]/g, ""));
              save({ consistency: shareText.trim() && Number.isFinite(n) && n > 0 && n < 100 ? n / 100 : null });
            }}
            className="w-14 rounded-md border border-line bg-surface px-2 py-1 font-mono tabular"
          />
          <span className="text-muted">% · change it only if this account's differs (an add-on bought with it).</span>
        </label>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {h.floor !== null && (
          <>
            <dt className="text-muted">Floor</dt>
            <dd className="font-mono tabular">
              {whole(h.floor)}
              {h.floorFrom === "estimated" && !paper ? " (estimated)" : ""}
            </dd>
          </>
        )}
        {h.room !== null && (
          <>
            <dt className="text-muted">Room</dt>
            <dd className="font-mono tabular">
              {whole(h.room)} · {losses(h.lives ?? 0)} of {whole(perLoss)}
            </dd>
          </>
        )}
        {h.dayLimit !== null && (
          <>
            <dt className="text-muted">Today</dt>
            <dd className="font-mono tabular">
              {formatMoney(h.today, true)} of −{whole(h.dayLimit)} a day
            </dd>
          </>
        )}
        {h.goal && h.balance !== null && (
          <>
            <dt className="text-muted">{h.goal.label === "pass" ? "To pass" : "To a payout"}</dt>
            <dd className="font-mono tabular">{h.goal.at > h.balance ? whole(h.goal.at - h.balance) : "reached"}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {row.setup && !row.guessed && !paper && (
          <button type="button" onClick={() => setAccountSetup(name, null)} className="text-muted underline">
            Use the guess from its name
          </button>
        )}
        {paper && row.setup && !row.guessed && (
          <button type="button" onClick={() => setAccountSetup(name, null)} className="text-muted underline">
            Back to {propPlan(PAPER_DEFAULT.plan)?.firm} 50K evaluation
          </button>
        )}
        {paper &&
          (again ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>Start the paper account again at $50,000? Anything open on paper is closed.</span>
              <button
                type="button"
                onClick={() => {
                  getRuntime().broker.reset();
                  tradePlans.set({});
                  manageSettings.set((s) => ({ ...s, day: null }));
                  startPaperAgain(Date.now());
                  setAgain(false);
                }}
                className="rounded-md bg-text px-2 py-1 font-medium text-surface"
              >
                Start again
              </button>
              <button type="button" onClick={() => setAgain(false)} className="text-muted underline">
                Keep it
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setAgain(true)} className="rounded-md border border-line bg-surface px-2 py-1 font-medium">
              Start again at $50,000
            </button>
          ))}
      </div>
      {paper && <p className="text-muted">Your journal keeps every paper trade; the room counts only those since the account last started.</p>}
    </div>
  );
}

/**
 * Copy trading as it stands (15 Dec 2026): every account a trade goes to and the dollars it risks, set up in one place,
 * the Trade page's Copy trading list. With Risk-Sync on, by leg.
 */
function SeveralAccounts() {
  const group = usePersistentStore(riskGroup);
  const accounts = useAccounts().accounts;
  const nameOf = (key: string) => accounts.find((a) => a.key === key)?.name ?? group.names?.[key] ?? key;
  const legs = [0, 1, 2].filter((i) => group.slots[i].primary && !(i === 2 && group.legs === 2));
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4" aria-label="Copy trading">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">Copy trading</h2>
          <p className="text-xs text-muted">Every account on the list takes your trade, each sized to its own dollars.</p>
        </div>
        <Link href="/" onClick={showSeveralAccounts} className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text">
          {legs.length ? "Change on the Trade page" : "Set up on the Trade page"}
        </Link>
      </div>
      {legs.map((i) => (
        <p key={i} className="flex gap-2 border-t border-line pt-2 text-xs">
          {legs.length > 1 && <span className="font-mono font-semibold">L{i + 1}</span>}
          <span className="min-w-0 flex-1 text-muted">
            {membersOf(group.slots[i])
              .map((key, n) => `${nameOf(key)} ${formatMoney(riskOf(group, key))}${n === 0 ? " · leads" : ""}`)
              .join("   ")}
          </span>
        </p>
      ))}
    </section>
  );
}
