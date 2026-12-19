"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { copyTone, saveCopier, useCopier, type CopyTone } from "@/lib/copy/client";

// The mirror in the top bar (5 Dec 2026, as copy trading; shown only while it runs since 15 Dec 2026), so it is never
// forgotten. "Copying · 3", amber when a follower is out of step or the copier has a problem, red when an order was
// refused in the last 15 minutes. A click opens the leader, each follower and Stop; the setup is on the Accounts page.

const PANEL_WIDTH = 320;

const LOOK: Record<CopyTone, { chip: string; dot: string }> = {
  off: { chip: "border-line text-muted", dot: "bg-muted" },
  on: { chip: "border-gain text-text", dot: "bg-gain-bg" },
  warn: { chip: "border-warn bg-warn-bg text-warn", dot: "bg-warn" },
  bad: { chip: "border-loss text-loss", dot: "bg-loss-bg" },
};

const time = (at: number) => new Date(at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });

export function CopyChip({ compact = false }: { compact?: boolean }) {
  const { status } = useCopier();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(r.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - 8)), top: r.bottom + 6 });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  // Only while it runs (15 Dec 2026: "Copy off" sat in the bar for everyone with two accounts, while copying is set up
  // on the Trade page's legs; this is the mirror, for trades placed in the broker's own platform)
  if (!status?.on) return null;
  const tone = copyTone(status);
  const followers = status.followers.filter((f) => f.on);
  const refused = status.log.filter((e) => !e.ok && Date.now() - e.at < 15 * 60_000);
  const nameOf = (key: string) => status.accounts.find((a) => a.key === key)?.name ?? status.followers.find((f) => f.key === key)?.name ?? key;

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Copying trades placed on ${status.leaderName ?? "the lead"} in your broker's platform to ${followers.length}`}
        onClick={() => setOpen((o) => !o)}
        className={`mr-1 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-medium ${compact ? "text-[10px]" : "text-[11px]"} ${LOOK[tone].chip}`}
      >
        <span className={`size-1.5 rounded-full ${LOOK[tone].dot} ${tone === "on" ? "animate-pulse" : ""}`} />
        <span className="max-sm:hidden group-data-[t2]/bar:hidden">{`Broker trades · ${followers.length}`}</span>
        <span className="hidden max-sm:inline group-data-[t2]/bar:inline">{`Broker ${followers.length}`}</span>
      </button>
      {open &&
        at &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Copying broker trades"
            className="fixed z-50 flex flex-col gap-2 rounded-lg border border-line bg-surface p-3 text-[12px] shadow-lg"
            style={{ left: at.left, top: at.top, width: PANEL_WIDTH }}
          >
            {status.on ? (
              <>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Trades placed on</p>
                <div className="flex justify-between gap-2">
                  <span className="truncate">{status.leaderName ?? status.leader}</span>
                  <span className="shrink-0 text-muted">
                    {status.positions.length ? status.positions.map((p) => `${p.qty > 0 ? "Long" : "Short"} ${Math.abs(p.qty)} ${p.symbol}`).join(" · ") : "Flat"}
                  </span>
                </div>
                <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted">Copied to</p>
                {followers.map((f) => (
                  <div key={f.key} className="flex justify-between gap-2">
                    <span className="truncate">
                      {f.name} <span className="text-muted">×{f.ratio}</span>
                    </span>
                    <span className={`shrink-0 ${!f.found || f.outOfStep.length ? "text-warn" : "text-muted"}`}>
                      {!f.found
                        ? "not found"
                        : f.outOfStep.length
                          ? f.outOfStep.map((o) => `holds ${o.holds} ${o.symbol}, should be ${o.should}`).join(" · ")
                          : "in step"}
                    </span>
                  </div>
                ))}
                {status.problem && <p className="text-warn">{status.problem}</p>}
                {refused.map((e, i) => (
                  <p key={i} className="text-loss">
                    {time(e.at)} {e.account ? `${nameOf(e.account)}: ` : ""}
                    {e.text}
                  </p>
                ))}
                {problem && <p className="text-loss">{problem}</p>}
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setProblem(
                        await saveCopier({ on: false, leader: status.leader, followers: status.followers.map(({ key, ratio, max, on }) => ({ key, ratio, max, on })) }),
                      );
                      setBusy(false);
                    }}
                    className="rounded-md border border-loss px-2.5 py-1 text-[11px] font-semibold text-loss disabled:opacity-40"
                  >
                    Stop copying them
                  </button>
                  <Link href="/accounts" onClick={() => setOpen(false)} className="ml-auto text-[11px] text-muted underline hover:text-text">
                    What it did
                  </Link>
                </div>
              </>
            ) : (
              <>
                <p>Copy trading is off. Every trade on a leader account can be copied to your other accounts, at a multiplier each.</p>
                <Link href="/accounts" onClick={() => setOpen(false)} className="self-start rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-accent-text">
                  Set it up on Accounts
                </Link>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
