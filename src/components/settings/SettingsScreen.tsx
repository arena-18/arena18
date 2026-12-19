"use client";

import { TradovateSignIn } from "@/components/accounts/TradovateSignIn";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { anyAffiliate, FIRM_LINKS, firmHref } from "@/lib/affiliate/firmLinks";
import { useAccounts } from "@/lib/broker/activeAccount";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { chartLook, GRID_MODES } from "@/lib/chartLook";
import { openChartStyle } from "@/components/chart/ChartStylePanel";
import { usePersistentStore } from "@/lib/persistentStore";
import { setThemeChoice, THEME_CHOICES, themeChoice, type ThemeChoice } from "@/lib/theme";
import { openFirstRun } from "@/components/FirstRun";
import { reportUrl, useUpdate } from "@/lib/update";
import { showSeveralAccounts } from "@/components/trade/tradeSettings";
import { HistoryImport } from "./HistoryImport";
import { save, type Status } from "./settingsApi";
import { BACKUP_EVERY_DAYS, daysAgo, noteBackup, useBackup } from "@/lib/backupReminder";
import { TRADE_HEADER } from "@/lib/trading/live";

// Settings: where prices come from, your accounts, history for backtests, live trading, the prop firms, and your
// saved data. Keys are pasted here and kept in .env.local on this computer; the page only ever learns whether each is
// set, never what it is.

export function SettingsScreen() {
  const [status, setStatus] = useState<Status | null>(null);
  /** Prices switch in the browser on a reload */
  const [reload, setReload] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const load = useCallback(async () => {
    try {
      const reply = (await fetch("/api/settings", { cache: "no-store" }).then((r) => r.json())) as Status;
      if (reply.ok) setStatus(reply);
    } catch {
      // Shown as still loading
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);
  const changed = (reply: Status & { error?: string }, switchesFeed = false): string | null => {
    if (!reply.ok) return reply.error ?? "That did not save.";
    setStatus(reply);
    if (switchesFeed) setReload(true);
    return null;
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-6">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        {reload && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-warn-bg px-4 py-3 text-sm text-warn">
            <span className="flex-1">Reload the app to switch where prices come from.</span>
            <button type="button" onClick={() => window.location.reload()} className="rounded-md bg-warn px-3 py-1 text-xs font-semibold text-bg">
              Reload
            </button>
          </div>
        )}
        {status?.restartFor && (
          <p className="rounded-xl bg-warn-bg px-4 py-3 text-sm text-warn">
            Restart the app {status.restartFor}: stop it in its terminal and start it again. Until then it keeps the connection it has.
          </p>
        )}
        {!status ? (
          <p className="text-sm text-muted">Reading your settings…</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <Prices status={status} onChange={(reply, feed) => changed(reply, feed)} />
            <ChartLook />
            <Accounts projectx={status.projectx} />
            <Card title="History for backtests" wide>
              <Databento
                set={status.databento}
                onChange={(reply) => {
                  const problem = changed(reply);
                  if (!problem) setHistoryKey((n) => n + 1);
                  return problem;
                }}
              />
              <HistoryImport refreshKey={historyKey} />
            </Card>
            <LiveTrading on={status.liveTrading} />
            <Firms />
            <SavedData dataDir={status.dataDir} envFile={status.envFile} />
            <Card title="Setup">
              <p className="text-xs text-muted">The walkthrough from the first launch: your market and risk, live prices, your accounts and history for backtests.</p>
              <button type="button" onClick={openFirstRun} className={`${buttonClass} self-start`}>
                Run the setup again
              </button>
            </Card>
            <Card title="Copy trading">
              <p className="text-xs text-muted">
                One list of accounts, each with its own dollar risk: every account on it takes your trade. Risk-Sync (the idea split
                across legs) and copying trades you place in your broker&apos;s own platform are two switches on that list, both off
                until you want them. It is on the Trade page&apos;s panel, under Copy trading.
              </p>
              <Link href="/" onClick={showSeveralAccounts} className={`${buttonClass} self-start`}>
                Open the setup
              </Link>
            </Card>
            <About />
            <Credits />
          </div>
        )}
      </div>
    </div>
  );
}

/** How the charts look: the theme (this browser's own) and the grid behind the candles (also in the Charts menu) */
function ChartLook() {
  const look = usePersistentStore(chartLook);
  const [theme, setTheme] = useState<ThemeChoice>("system");
  useEffect(() => setTheme(themeChoice()), []);
  const chip = (on: boolean) => `rounded-md px-2 py-1 text-[12px] ${on ? "bg-accent text-accent-text" : "border border-line text-muted hover:bg-surface-2 hover:text-text"}`;
  return (
    <Card title="Chart look">
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted">Theme</p>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Theme">
          {THEME_CHOICES.map(([key, name]) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === theme}
              onClick={() => {
                setThemeChoice(key);
                setTheme(key);
              }}
              className={chip(key === theme)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted">Grid lines behind the candles</p>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Grid lines">
          {GRID_MODES.map((g) => (
            <button key={g.key} type="button" aria-pressed={g.key === look.grid} onClick={() => chartLook.set((l) => ({ ...l, grid: g.key }))} className={chip(g.key === look.grid)}>
              {g.name}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted">Candles, roundness, the price line, colours, crosshair, text and US red news</p>
        <button type="button" onClick={openChartStyle} className="self-start rounded-md border border-line px-2.5 py-1 text-[12px] hover:bg-surface-2">
          Chart style…
        </button>
      </div>
      <p className="text-[11px] text-muted">The grid and chart style are also in the Charts menu on the chart&apos;s toolbar. The theme is kept by this browser only.</p>
    </Card>
  );
}

/**
 * Who made what this app is built on. The chart is TradingView's Lightweight Charts, whose logo the chart hides (it sat
 * over the indicators' bottom-left tables), so its notice is met here with a link to TradingView, as it asks; the
 * indicators ported from other people's open-source scripts are named with their licences (CREDITS.md has the files)
 */
/** The version, how to update when a newer one is out, and where to say something is wrong */
function About() {
  const update = useUpdate();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(update!.command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      // The line is on the page to select
    }
  };
  return (
    <Card title="Version and help" wide aside={update && <Pill tone={update.newer ? "warn" : "on"}>{update.newer ? `${update.latest} is out` : `Version ${update.version}`}</Pill>}>
      {update?.newer ? (
        <>
          <p className="text-xs text-muted">
            You have {update.version}. To update, paste this in {update.system.startsWith("win32") ? "PowerShell" : "Terminal"} while you have no trade on: the app
            restarts, which signs you out of Tradovate. Your trades, keys and settings stay.
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md bg-surface-2 px-3 py-2 text-xs">{update.command}</code>
            <button type="button" onClick={copy} className={buttonClass}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </>
      ) : (
        <p className="text-xs text-muted">{update?.latest ? "You have the newest version." : "A newer version shows here when one is out."}</p>
      )}
      <a href={reportUrl(update)} target="_blank" rel="noreferrer" className={`${buttonClass} self-start`}>
        Report a problem
      </a>
    </Card>
  );
}

function Credits() {
  const link = "underline decoration-line underline-offset-2 hover:text-text";
  return (
    <Card title="Credits" wide>
      <p className="text-xs text-muted">
        Charts by{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className={link}>
          TradingView
        </a>
        : the chart is drawn with their Lightweight Charts™ library (Apache-2.0).
      </p>
      <p className="text-xs text-muted">
        Its code includes indicators ported from free, open-source scripts: PSwingPlus, TZoneIN+, LRLR, LIT Framework, ICT
        Setup Builder, VShapeS+ and AutoOTE+ by arleay (MPL-2.0), Boom° and 7h° by athenav135 (Boom° MPL-2.0, with GXV HTF Profiler-PRO&apos;s SMT
        engine by Gregorius_XV and cdikici71, and T-Spots after ICT2023Trader&apos;s Fractal Model), and IFVG Ultimate+ by{" "}
        <a href="https://github.com/cantolab/IFVG-Ultimate-Dodgy" target="_blank" rel="noreferrer" className={link}>
          CantoLab
        </a>{" "}
        (MIT). Each port says where it differs from the original.
      </p>
      <p className="text-xs text-muted">
        Not affiliated with TradingView, ProjectX, Tradovate, Databento, Forex Factory or any prop firm.
      </p>
    </Card>
  );
}

function Card({ title, aside, wide, children }: { title: string; aside?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 ${wide ? "md:col-span-2" : ""}`} aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Pill({ tone, children }: { tone: "on" | "off" | "warn" | "bad"; children: ReactNode }) {
  const look = { on: "border-line text-text", off: "border-line text-muted", warn: "border-warn bg-warn-bg text-warn", bad: "border-loss text-loss" }[tone];
  const dot = { on: "bg-gain-bg", off: "bg-muted", warn: "bg-warn", bad: "bg-loss-bg" }[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${look}`}>
      <span className={`size-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

const fieldClass = "w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs";
const buttonClass = "rounded-md border border-line px-3 py-1.5 text-xs font-semibold hover:bg-surface-2 disabled:opacity-40";
const primaryClass = "rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text disabled:opacity-40";

function Prices({ status, onChange }: { status: Status; onChange(reply: Status & { error?: string }, switchesFeed: boolean): string | null }) {
  const feed = useFeedStatus();
  const [userName, setUserName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const run = async (body: Record<string, unknown>, switchesFeed: boolean) => {
    setBusy(true);
    setProblem(null);
    setCheck(null);
    const reply = await save(body);
    setBusy(false);
    const failed = onChange(reply, switchesFeed);
    setProblem(failed);
    if (!failed) {
      setUserName("");
      setApiKey("");
    }
  };
  const test = async () => {
    setBusy(true);
    setCheck("Checking…");
    try {
      const reply = (await fetch("/api/feed/status?check=1", { cache: "no-store" }).then((r) => r.json())) as { ready: boolean; signedIn?: boolean; problem?: string; provider: string };
      setFailed(reply.provider !== "sim" && !reply.signedIn);
      setCheck(reply.provider === "sim" ? "Prices are simulated now; switch to live prices to test the key." : reply.signedIn ? "Signed in to ProjectX. Prices are coming through." : `Not connected: ${reply.problem ?? "ProjectX did not answer."}`);
    } catch {
      setCheck("The app could not be reached.");
    }
    setBusy(false);
  };
  const live = status.feed === "projectx";
  return (
    <Card
      title="Prices"
      aside={
        live ? (
          <Pill tone={feed.state === "problem" || failed ? "bad" : "on"}>{feed.state === "problem" || failed ? "ProjectX · not connected" : "ProjectX"}</Pill>
        ) : (
          <Pill tone="warn">Simulated</Pill>
        )
      }
    >
      {status.projectx ? (
        <>
          <p className="text-xs text-muted">Your ProjectX key is saved on this computer. It is needed for live charts and TopstepX accounts.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void run({ feed: live ? "sim" : "projectx" }, true)} className={buttonClass}>
              {live ? "Use simulated prices" : "Use live prices"}
            </button>
            {live && (
              <button type="button" disabled={busy} onClick={() => void test()} className={buttonClass}>
                Test the connection
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void run({ projectx: null }, live)} className={`${buttonClass} text-loss`}>
              Remove the key
            </button>
          </div>
          {check && <p className="text-xs text-muted">{check}</p>}
        </>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run({ projectx: { userName, apiKey } }, true);
          }}
        >
          <p className="text-xs text-muted">
            Prices are generated for practice until you add your own ProjectX API key (sold as a monthly add-on through TopstepX). Backtests and the journal work without it.
          </p>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted">ProjectX username</span>
            <input value={userName} onChange={(e) => setUserName(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted">API key</span>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
          </label>
          <button type="submit" disabled={busy || !userName.trim() || !apiKey.trim()} className={`${primaryClass} self-start`}>
            Save and use live prices
          </button>
          <p className="text-[11px] text-muted">Kept in .env.local on this computer. It is never sent anywhere but ProjectX.</p>
        </form>
      )}
      {problem && <p className="text-xs text-loss">{problem}</p>}
    </Card>
  );
}

function Accounts({ projectx }: { projectx: boolean }) {
  const view = useAccounts();
  const topstepx = view.accounts.filter((a) => a.venue === "topstepx").length;
  const tradovate = view.accounts.filter((a) => a.venue === "tradovate").length;
  const count = [topstepx ? `${topstepx} TopstepX` : "", tradovate ? `${tradovate} Tradovate` : ""].filter(Boolean).join(" · ");
  return (
    <Card title="Accounts" aside={<Pill tone={count ? "on" : "off"}>{count || "Paper only"}</Pill>}>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold">Topstep</span>
        <p className="text-xs text-muted">
          {projectx
            ? topstepx
              ? `${topstepx} TopstepX ${topstepx === 1 ? "account" : "accounts"}, read with your ProjectX key.`
              : view.error
                ? view.error
                : "No TopstepX accounts came back for your ProjectX key yet."
            : "TopstepX accounts show once your ProjectX key is saved, under Prices above."}
        </p>
      </div>
      <div className="flex flex-col gap-1 border-t border-line pt-3">
        <span className="text-xs font-semibold">Lucid and Tradeify</span>
        <TradovateSignIn />
      </div>
      <Link href="/accounts" className={`${buttonClass} self-start`}>
        Open Accounts
      </Link>
    </Card>
  );
}

function Databento({ set, onChange }: { set: boolean; onChange(reply: Status & { error?: string }): string | null }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    const failed = onChange(await save(body));
    setBusy(false);
    setProblem(failed);
    if (!failed) setKey("");
  };
  if (set) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Pill tone="on">Databento key saved</Pill>
        <span className="flex-1 text-muted">Pick markets and years below. Checking the price is free; nothing is bought until you press Buy.</span>
        <button type="button" disabled={busy} onClick={() => void run({ databento: null })} className={`${buttonClass} text-loss`}>
          Remove the key
        </button>
        {problem && <p className="w-full text-loss">{problem}</p>}
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-2 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        void run({ databento: key });
      }}
    >
      <p className="text-muted">
        Backtests replay real past mornings from 1-minute history in your own Databento account. New accounts came with $125 of credit when checked in Oct 2026, and five
        years of one market cost about $6 to $7 then. Databento asks for a card to open an account.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="text-muted">Databento API key</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} className={fieldClass} />
        </label>
        <button type="submit" disabled={busy || !key.trim()} className={primaryClass}>
          Save the key
        </button>
      </div>
      <a href="https://databento.com" target="_blank" rel="noreferrer" className="self-start text-muted underline">
        databento.com
      </a>
      {problem && <p className="text-loss">{problem}</p>}
    </form>
  );
}

function LiveTrading({ on }: { on: boolean }) {
  return (
    <Card title="Live trading" aside={<Pill tone={on ? "on" : "off"}>{on ? "On" : "Off"}</Pill>}>
      <p className="text-xs text-muted">
        Paper trading and backtests need nothing switched on. Real orders are refused until you turn it on in the app&apos;s settings file, which only you
        can do:
      </p>
      {on ? (
        <p className="text-xs text-muted">
          It&apos;s on. The Trade page can trade your TopstepX accounts; every entry asks first unless you turn on one-click for that page, and a stop moved
          further away always asks. To turn it off, put a <code className="font-mono text-text">#</code> back at the start of the{" "}
          <code className="font-mono text-text">LIVE_TRADING=on</code> line and restart.
        </p>
      ) : (
        <ol className="flex list-decimal flex-col gap-1 pl-4 text-xs text-muted">
          <li>Open the settings file (below). It opens in your text editor.</li>
          <li>
            Find the line <code className="font-mono text-text"># LIVE_TRADING=on</code> and delete the <code className="font-mono text-text">#</code> at its
            start, so it reads <code className="font-mono text-text">LIVE_TRADING=on</code>. Save.
          </li>
          <li>Restart the app: stop it in its terminal (Ctrl+C) and run it again.</li>
        </ol>
      )}
      <OpenEnvFile />
    </Card>
  );
}

/** Opens .env.local in a text editor, or shows it in its folder, on this computer (the server does it: src/server/settings/openFile.ts) */
function OpenEnvFile() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);
  const windows = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);
  const open = async (how: "file" | "folder") => {
    setBusy(true);
    const reply = (await save({ open: how })) as Status & { error?: string };
    setBusy(false);
    setProblem(reply.ok ? null : (reply.error ?? "Could not open it."));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void open("file")} className={primaryClass}>
          Open the settings file
        </button>
        <button type="button" disabled={busy} onClick={() => void open("folder")} className={buttonClass}>
          {mac ? "Show in Finder" : windows ? "Show in Explorer" : "Show its folder"}
        </button>
      </div>
      {problem && <p className="text-xs text-loss">{problem}</p>}
    </div>
  );
}

function Firms() {
  const paying = anyAffiliate(FIRM_LINKS);
  return (
    <Card title={paying ? "Support the app" : "Prop firms"}>
      <p className="text-xs text-muted">
        {paying
          ? "Free, with no account. If it helped, buy your next evaluation through one of these: the firm pays the developer a commission and it costs you nothing."
          : "The firms the backtests play by. These are plain links to their sites."}
      </p>
      <div className="flex flex-wrap gap-2">
        {FIRM_LINKS.map((link) => (
          <a key={link.firm} href={firmHref(link)} target="_blank" rel="noreferrer" className={buttonClass}>
            {link.firm}
            {link.affiliate?.code ? ` · code ${link.affiliate.code}` : ""}
          </a>
        ))}
      </div>
    </Card>
  );
}

function SavedData({ dataDir, envFile }: { dataDir: string; envFile: string }) {
  return (
    <Card title="Your data">
      <p className="text-xs text-muted">Everything stays on this computer: your journal, settings and backtests in the folder below, your keys in .env.local.</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">Saved in</dt>
        <dd className="truncate font-mono" title={dataDir}>
          {dataDir}
        </dd>
        <dt className="text-muted">Keys in</dt>
        <dd className="truncate font-mono" title={envFile}>
          {envFile}
        </dd>
      </dl>
      <OpenEnvFile />
      <Backups />
    </Card>
  );
}

const whenSaved = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * A backup file of everything saved, and putting one back. Since the data is on this computer alone, the card says
 * when a backup was last taken and when one is due (backupReminder.ts).
 */
function Backups() {
  const backup = useBackup();
  const file = useRef<HTMLInputElement>(null);
  const [restoring, setRestoring] = useState<{ values: Record<string, string>; name: string; savedAt: number | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = (chosen: File | undefined) => {
    if (!chosen) return;
    setProblem(null);
    setRestoring(null);
    void chosen
      .text()
      .then((text) => {
        const parsed = JSON.parse(text) as { app?: string; values?: Record<string, string>; savedAt?: number };
        if (parsed.app !== "sinktrades" || !parsed.values || typeof parsed.values !== "object") throw new Error();
        setRestoring({ values: parsed.values, name: chosen.name, savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : null });
      })
      .catch(() => setProblem("That file isn't an Arena 18 backup."));
  };

  const restore = async () => {
    if (!restoring) return;
    setBusy(true);
    try {
      const response = await fetch("/api/store/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
        // The backup is as old as its file, so the reminder counts from when it was saved
        body: JSON.stringify({ restore: { ...restoring.values, "sinktrades.backup.v1": JSON.stringify({ lastAt: restoring.savedAt ?? Date.now() }) } }),
      });
      const reply = (await response.json()) as { ok: boolean; error?: string };
      if (!reply.ok) throw new Error(reply.error);
      // This browser's copy goes, so the next load takes the computer's, now the backup's
      for (const key of Object.keys(localStorage)) if (key.startsWith("sinktrades.")) localStorage.removeItem(key);
      localStorage.removeItem("sinktrades:unsent");
      location.reload();
    } catch (error) {
      setBusy(false);
      setProblem(error instanceof Error && error.message ? error.message : "Could not restore that backup.");
    }
  };

  const due = backup?.state === "never" || backup?.state === "due";
  const line = !backup
    ? ""
    : backup.state === "nothing"
      ? "Nothing to back up yet."
      : backup.lastAt === null
        ? "No backup yet. If this computer is lost or replaced, your journal and backtests go with it."
        : `Last backup ${daysAgo(backup.lastAt, backup.now)}.${backup.state === "due" ? ` Time for a new one: the app reminds you every ${BACKUP_EVERY_DAYS} days.` : ""}`;

  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-xs font-semibold">Backup</h3>
      <p className={`text-xs ${due ? "text-warn" : "text-muted"}`} data-backup={backup?.state}>
        {line} Keep the file somewhere else, like iCloud Drive, Dropbox or a USB stick.
      </p>
      <div className="flex flex-wrap gap-2">
        <a href="/api/store/backup" download onClick={() => noteBackup()} className={due ? primaryClass : buttonClass}>
          Download a backup
        </a>
        <button type="button" onClick={() => file.current?.click()} className={buttonClass}>
          Restore from a backup…
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          aria-label="Backup file to restore"
          className="sr-only"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            choose(chosen);
          }}
        />
      </div>
      {restoring && (
        <div role="alertdialog" aria-label="Restore a backup" className="flex flex-col gap-2 rounded-lg bg-warn-bg px-3 py-2 text-xs text-warn">
          <span>
            Replace your journal, backtests and settings with {restoring.name}
            {restoring.savedAt ? `, saved ${whenSaved.format(restoring.savedAt)}` : ""}? What is saved now is kept in a backup file in the data folder first. Your keys in .env.local are not changed.
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void restore()} className="rounded-md bg-loss-bg px-3 py-1 font-semibold text-on-loss disabled:opacity-60">
              {busy ? "Restoring…" : "Replace with this backup"}
            </button>
            <button type="button" disabled={busy} onClick={() => setRestoring(null)} className="rounded-md border border-line px-3 py-1 font-semibold text-text">
              Cancel
            </button>
          </div>
        </div>
      )}
      {problem && <p className="text-xs text-loss">{problem}</p>}
    </div>
  );
}
