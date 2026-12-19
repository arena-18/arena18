"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { getRuntime } from "@/lib/runtime";
import { useUpdate } from "@/lib/update";
import { useBackup } from "@/lib/backupReminder";
import { AlertBanner, AlertDialog, AlertsMenu } from "./alerts/Alerts";
import { Brand } from "./Brand";
import { useAppBarHeld } from "./appBarPlace";
import { ChartStylePanel } from "./chart/ChartStylePanel";
import { CopyChip } from "./copy/CopyChip";
import { FirstRun } from "./FirstRun";
import { watchHandBack } from "./handBack";

const PAGES = [
  { href: "/", label: "Trade" },
  { href: "/backtest", label: "Backtest" },
  { href: "/journal", label: "Journal" },
  { href: "/accounts", label: "Accounts" },
] as const;

/**
 * The app's one bar: the pages on the left, where prices come from and Settings on the right. On the Trade page of a
 * wide screen they sit in its toolbar instead (4 Dec 2026, for a 14" screen: one row above the charts, not two), so the
 * bar is left out there, and on the Backtest page while a run is open (appBarPlace.ts).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const held = useAppBarHeld();
  // A box ticked or a list picked from gives the keyboard back, so the chart's keys go on working
  useEffect(() => watchHandBack(document), []);
  return (
    <div className="flex h-full flex-col">
      <header className={`h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-surface px-3 max-sm:gap-0.5 max-sm:px-2 ${path === "/" || held ? "flex md:hidden" : "flex"}`}>
        <Brand size={19} className="mr-3 text-accent max-sm:hidden" />
        <PageLinks />
        <div className="flex-1" />
        <AppBarEnd />
      </header>
      <main className="min-h-0 flex-1">{children}</main>
      <AlertDialog />
      <AlertBanner />
      <ChartStylePanel />
      <FirstRun />
    </div>
  );
}

/** The pages; `compact` for a toolbar that holds other things too */
export function PageLinks({ compact = false }: { compact?: boolean }) {
  const path = usePathname();
  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  return (
    <nav className="flex shrink-0 items-center gap-0.5" aria-label="Pages">
      {PAGES.map((page) => (
        <Link
          key={page.href}
          href={page.href}
          aria-current={on(page.href) ? "page" : undefined}
          className={`shrink-0 rounded-md font-medium ${compact ? "px-1.5 py-0.5 text-[12px]" : "px-2.5 py-1 text-[13px] max-sm:px-1.5 max-sm:text-[12px]"} ${on(page.href) ? "bg-surface-2 text-text" : "text-muted hover:text-text"}`}
        >
          {page.label}
        </Link>
      ))}
    </nav>
  );
}

/** The bar's right end: where prices come from, copy trading, the alerts and Settings */
export function AppBarEnd({ compact = false }: { compact?: boolean }) {
  const path = usePathname();
  const here = path.startsWith("/settings");
  const update = useUpdate();
  // A quiet dot when a backup is due too: the data is on this computer alone (backupReminder.ts)
  const backup = useBackup();
  const backupDue = backup?.state === "never" || backup?.state === "due";
  const why = update?.newer ? `version ${update.latest} is out` : backupDue ? "time to back up your journal" : null;
  return (
    <>
      <FeedNotice />
      <CopyChip compact={compact} />
      <AlertsMenu />
      <Link
        href="/settings"
        aria-current={here ? "page" : undefined}
        title={why ? `Settings · ${why}` : "Settings"}
        aria-label={update?.newer ? "Settings, an update is out" : backupDue ? "Settings, a backup is due" : "Settings"}
        className={`flex shrink-0 items-center rounded-md font-medium ${compact ? "px-1.5 py-0.5 text-[12px]" : "px-2.5 py-1 text-[13px] max-sm:px-1.5"} ${here ? "bg-surface-2 text-text" : "text-muted hover:text-text"}`}
      >
        <span className="max-sm:hidden group-data-[t2]/bar:hidden">Settings</span>
        {/* A gear where the bar is narrow */}
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" className="hidden max-sm:block group-data-[t2]/bar:block">
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" strokeLinecap="round" />
        </svg>
        {why && <span aria-hidden data-settings-dot className="ml-1 size-1.5 rounded-full bg-accent" />}
      </Link>
    </>
  );
}

/** Where prices come from, so simulated prices are never taken for the market's. */
function FeedNotice() {
  const feed = useFeedStatus();
  // The feed says where its prices come from once it starts, on whichever page opens first
  useEffect(() => {
    getRuntime();
  }, []);
  const tone =
    feed.state === "live"
      ? "border-line text-muted"
      : feed.state === "simulated"
        ? "border-warn bg-warn-bg text-warn"
        : feed.state === "problem"
          ? "border-loss text-loss"
          : "border-line text-muted";
  const dot = feed.state === "live" ? "bg-gain-bg" : feed.state === "problem" ? "bg-loss-bg" : feed.state === "simulated" ? "bg-warn" : "bg-muted";
  return (
    <span
      title={feed.detail}
      className={`mr-1 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium max-sm:mr-0.5 max-sm:px-1.5 ${tone}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {feed.state === "simulated" ? (
        <>
          <span className="hidden sm:inline group-data-[t2]/bar:hidden!">Simulated prices</span>
          <span className="sm:hidden" title="Simulated prices">Sim</span>
          <span className="hidden sm:group-data-[t2]/bar:inline!">Sim</span>
        </>
      ) : (
        <span className="max-sm:sr-only">{feed.label}</span>
      )}
    </span>
  );
}
