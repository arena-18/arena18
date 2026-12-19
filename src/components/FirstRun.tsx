"use client";

// The first run: a welcome, the market and risk a trade, live prices, real accounts and backtest history (all three
// optional), then where to start. The accounts step (15 Dec 2026) came once Tradovate sign-in and copy trading were in
// the app: the walkthrough had offered the ProjectX key alone, which is Topstep's. Over every page on a fresh install (firstRunDue), and again from Settings. Keys go through the same route
// as Settings, to .env.local, and the page never learns their values.

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { TradovateSignIn } from "@/components/accounts/TradovateSignIn";
import { save } from "@/components/settings/settingsApi";
import { Brand } from "./Brand";
import { TRADE_SETTINGS_KEY, tradeSettings } from "@/components/trade/tradeSettings";
import { FIRST_MARKETS, FIRST_RISKS, FIRST_RUN_KEY, firstRunDue, firstRunStore, riskOf } from "@/lib/firstRun";
import { getSymbol } from "@/lib/market/symbols";
import { usePersistentStore } from "@/lib/persistentStore";
import { syncedStorage } from "@/lib/serverStore";

const STEPS = ["Welcome", "How you trade", "Live prices", "Your accounts", "History", "Start"] as const;
const LAST = STEPS.length - 1;

let opener: (() => void) | null = null;

/** Opens the first run again (Settings) */
export function openFirstRun(): void {
  opener?.();
}

export function FirstRun() {
  const [open, setOpen] = useState(() => firstRunDue(syncedStorage.getItem(FIRST_RUN_KEY), syncedStorage.getItem(TRADE_SETTINGS_KEY)));
  const [step, setStep] = useState(0);
  useEffect(() => {
    opener = () => {
      setStep(0);
      setOpen(true);
    };
    return () => {
      opener = null;
    };
  }, []);
  if (!open) return null;
  return <Walkthrough step={step} onStep={setStep} onClose={() => setOpen(false)} />;
}

function Walkthrough({ step, onStep, onClose }: { step: number; onStep(step: number): void; onClose(): void }) {
  const router = useRouter();
  const settings = usePersistentStore(tradeSettings);
  /** Live prices were switched on: the page reloads at the end to use them */
  const [reload, setReload] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.querySelector<HTMLElement>("[data-first]")?.focus();
  }, [step]);

  const finish = (to: string | null) => {
    firstRunStore.set({ doneAt: Date.now() });
    onClose();
    if (reload) window.location.assign(to ?? window.location.pathname);
    else if (to) router.push(to);
  };
  const next = () => onStep(Math.min(step + 1, STEPS.length - 1));
  const back = () => onStep(Math.max(step - 1, 0));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      finish(null);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-title"
        className="flex max-h-full w-full max-w-lg flex-col overflow-y-auto rounded-2xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <ol className="flex items-center gap-1.5" aria-label="Steps">
            {STEPS.map((name, i) => (
              <li
                key={name}
                aria-current={i === step ? "step" : undefined}
                title={name}
                className={`h-1.5 rounded-full transition-all ${i === step ? "w-6 bg-accent" : i < step ? "w-1.5 bg-text/60" : "w-1.5 bg-line"}`}
              />
            ))}
          </ol>
          <button type="button" onClick={() => finish(null)} className="text-xs text-muted hover:text-text">
            Skip setup
          </button>
        </div>

        <div className="flex flex-col gap-4 px-6 py-5">
          {step === 0 && <Welcome />}
          {step === 1 && <HowYouTrade symbol={settings.symbol} risk={settings.risk} />}
          {step === 2 && <LivePrices onLive={() => setReload(true)} />}
          {step === 3 && <Accounts />}
          {step === 4 && <History />}
          {step === LAST && <Start reload={reload} onGo={finish} />}
        </div>

        {step < LAST && (
          <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
            {step > 0 ? (
              <button type="button" onClick={back} className="rounded-md px-3 py-1.5 text-xs font-semibold text-muted hover:text-text">
                Back
              </button>
            ) : (
              <span />
            )}
            <button type="button" data-first onClick={next} className="rounded-md bg-accent px-4 py-1.5 text-xs font-semibold text-accent-text">
              {step === 0 ? "Get started" : step >= 2 ? "Continue" : "Next"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Title({ kicker, children }: { kicker: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{kicker}</span>
      <h2 id="first-run-title" className="text-lg font-semibold tracking-tight">
        {children}
      </h2>
    </div>
  );
}

function Welcome() {
  return (
    <>
      <div className="inline-flex flex-col gap-3 self-start text-accent">
        <Brand size={46} />
        <div className="brand-bulbs" aria-hidden />
      </div>
      <Title kicker="Welcome">Arena 18 is set up on this computer</Title>
      <p className="text-sm text-muted">
        A futures chart to trade from, a prop firm simulator to backtest on, a journal, and a check on every account before you walk away.
      </p>
      <ul className="flex flex-col gap-2 text-sm">
        <Point>It runs here, on your computer. Your keys and trades stay on it.</Point>
        <Point>Everything works now on simulated prices and a paper account, clearly labelled as simulated.</Point>
        <Point>Real accounts whenever you want them: TopstepX with your own ProjectX key, Lucid and Tradeify through Tradovate&apos;s own sign-in.</Point>
      </ul>
      <p className="text-xs text-muted">Two minutes. Everything here can be changed later in Settings.</p>
    </>
  );
}

function Point({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        aria-hidden
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="mt-[3px] shrink-0 text-accent"
      >
        <path d="M3 8.5l3 3 7-7" />
      </svg>
      <span>{children}</span>
    </li>
  );
}

function HowYouTrade({ symbol, risk }: { symbol: string; risk: number }) {
  const [typed, setTyped] = useState(FIRST_RISKS.includes(risk as (typeof FIRST_RISKS)[number]) ? "" : String(risk));
  const setRisk = (value: number) => tradeSettings.set((s) => ({ ...s, risk: value }));
  const setMarket = (value: string) =>
    tradeSettings.set((s) => ({ ...s, symbol: value, panes: s.panes?.length ? s.panes.map((p, i) => (i === (s.active ?? 0) ? { ...p, symbol: value } : p)) : s.panes }));
  return (
    <>
      <Title kicker="How you trade">Your market and your risk</Title>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted">The market you trade most</span>
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6" role="group" aria-label="Market">
          {FIRST_MARKETS.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === symbol}
              title={getSymbol(m).name}
              onClick={() => setMarket(m)}
              className={`rounded-md border px-2 py-1.5 font-mono text-xs font-semibold ${m === symbol ? "border-accent bg-accent/10 text-text" : "border-line text-muted hover:bg-surface-2 hover:text-text"}`}
            >
              {m}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted">{getSymbol(symbol).name}. Any market is one press away on the chart.</span>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted">Dollars you risk on a trade</span>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Risk a trade">
          {FIRST_RISKS.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={!typed && r === risk}
              onClick={() => {
                setTyped("");
                setRisk(r);
              }}
              className={`rounded-md border px-2.5 py-1.5 font-mono text-xs font-semibold ${!typed && r === risk ? "border-accent bg-accent/10 text-text" : "border-line text-muted hover:bg-surface-2 hover:text-text"}`}
            >
              ${r}
            </button>
          ))}
          <label className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs">
            <span className="text-muted">$</span>
            <input
              value={typed}
              inputMode="numeric"
              placeholder="Other"
              aria-label="Another amount"
              onChange={(e) => {
                setTyped(e.target.value);
                const value = riskOf(e.target.value);
                if (value !== null) setRisk(value);
              }}
              className="w-16 bg-transparent font-mono outline-none"
            />
          </label>
        </div>
        <span className="text-[11px] text-muted">The position box sizes your contracts so a stop costs this much.</span>
      </div>
    </>
  );
}

const fieldClass = "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs";
const keyButton = "self-start rounded-md border border-line px-3 py-1.5 text-xs font-semibold hover:bg-surface-2 disabled:opacity-40";

function useSettingsStatus() {
  const [status, setStatus] = useState<{ projectx: boolean; databento: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((reply: { ok: boolean; projectx: boolean; databento: boolean }) => live && reply.ok && setStatus({ projectx: reply.projectx, databento: reply.databento }))
      .catch(() => live && setStatus({ projectx: false, databento: false }));
    return () => {
      live = false;
    };
  }, []);
  return [status, setStatus] as const;
}

function LivePrices({ onLive }: { onLive(): void }) {
  const [status, setStatus] = useSettingsStatus();
  const [userName, setUserName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <Title kicker="Optional">Live prices</Title>
      <p className="text-sm text-muted">
        Charts run on simulated prices until you add your own ProjectX API key, which TopstepX sells as a monthly add-on. With it come live charts and your TopstepX
        accounts. Backtests and the journal work without it.
      </p>
      {status?.projectx || saved ? (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs">
          {saved ? "Saved. The app reloads on live prices when you finish." : "Your ProjectX key is already saved. Live prices are switched in Settings."}
        </p>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setProblem(null);
            const reply = await save({ projectx: { userName, apiKey } });
            setBusy(false);
            if (!reply.ok) return setProblem(reply.error ?? "That did not save.");
            setStatus({ projectx: true, databento: reply.databento });
            setSaved(true);
            setUserName("");
            setApiKey("");
            onLive();
          }}
        >
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted">ProjectX username</span>
            <input value={userName} onChange={(e) => setUserName(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted">API key</span>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
          </label>
          <button type="submit" disabled={busy || !userName.trim() || !apiKey.trim()} className={keyButton}>
            {busy ? "Saving…" : "Save the key"}
          </button>
          <p className="text-[11px] text-muted">
            Kept in .env.local on this computer and never sent anywhere but ProjectX. No key? Continue: you can add it any time in Settings.
          </p>
          {problem && <p className="text-xs text-loss">{problem}</p>}
        </form>
      )}
    </>
  );
}

function Accounts() {
  const [status] = useSettingsStatus();
  return (
    <>
      <Title kicker="Optional">Your accounts</Title>
      <p className="text-sm text-muted">
        A paper account is ready now. Real accounts join it when you want them, and nothing is sent to one until you turn live trading on in Settings.
      </p>
      <div className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3">
        <span className="text-xs font-semibold">Topstep</span>
        <p className="text-xs text-muted">
          {status?.projectx ? "Your TopstepX accounts come with the ProjectX key you saved." : "TopstepX accounts come with the ProjectX key from the step before."}
        </p>
      </div>
      <div className="flex flex-col gap-1.5 rounded-xl border border-line px-4 py-3">
        <span className="text-xs font-semibold">Lucid and Tradeify</span>
        <TradovateSignIn />
        <p className="text-[11px] text-muted">
          A real account is only traded on live prices, which come with the ProjectX key. On simulated prices the app sends it nothing new.
        </p>
      </div>
      <div className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3">
        <span className="text-xs font-semibold">More than one account?</span>
        <p className="text-xs text-muted">
          Copy trading puts every account on your trade, each sized to its own dollar risk. Risk-Sync, a switch on the same list, splits one idea across legs. Both
          are on the Trade page&apos;s panel, under Copy trading, and off until you want them.
        </p>
      </div>
    </>
  );
}

function History() {
  const [status, setStatus] = useSettingsStatus();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <Title kicker="Optional">Real sessions to backtest</Title>
      <p className="text-sm text-muted">
        The prop simulator replays past New York sessions minute by minute. Without history it plays simulated sessions. With your own Databento account it replays the
        real market: you pick the markets and years in Settings, see the price first, and nothing is bought until you press Buy.
      </p>
      {status?.databento ? (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs">Your Databento key is saved. Pick markets and years in Settings, under History for backtests.</p>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setProblem(null);
            const reply = await save({ databento: key });
            setBusy(false);
            if (!reply.ok) return setProblem(reply.error ?? "That did not save.");
            setStatus({ projectx: reply.projectx, databento: true });
            setKey("");
          }}
        >
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted">Databento API key</span>
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
          </label>
          <button type="submit" disabled={busy || !key.trim()} className={keyButton}>
            {busy ? "Saving…" : "Save the key"}
          </button>
          <p className="text-[11px] text-muted">
            New Databento accounts came with $125 of credit when checked in Oct 2026; five years of one market cost about $6 to $7 then. They ask for a card to open one.{" "}
            <a href="https://databento.com" target="_blank" rel="noreferrer" className="underline">
              databento.com
            </a>
          </p>
          {problem && <p className="text-xs text-loss">{problem}</p>}
        </form>
      )}
    </>
  );
}

function Start({ reload, onGo }: { reload: boolean; onGo(to: string): void }) {
  const places = [
    {
      to: "/",
      name: "Trade",
      what: "Press Long or Short (⌥L, ⌥S) to drop a position box sized to your risk, drag its lines, then Place. Paper until you connect an account.",
    },
    {
      to: "/backtest",
      name: "Backtest a prop account",
      what: "Pick a firm's plan and trade past sessions one after another until the account passes, fails or pays out.",
    },
    { to: "/journal", name: "Journal", what: "Every trade once, in R, with one question: did you keep the plan?" },
  ];
  return (
    <>
      <Title kicker="You're set">Where to start</Title>
      <div className="flex flex-col gap-2">
        {places.map((p, i) => (
          <button
            key={p.to}
            type="button"
            data-first={i === 0 ? true : undefined}
            onClick={() => onGo(p.to)}
            className="group flex flex-col gap-0.5 rounded-xl border border-line px-4 py-3 text-left hover:border-accent hover:bg-accent/5"
          >
            <span className="flex items-center justify-between text-sm font-semibold">
              {p.name}
              <span aria-hidden className="text-muted group-hover:text-accent">
                →
              </span>
            </span>
            <span className="text-xs text-muted">{p.what}</span>
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted">{reload ? "The app reloads on live prices as you go. " : ""}This setup is in Settings if you want it again.</p>
    </>
  );
}
