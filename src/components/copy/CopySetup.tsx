"use client";

import { useState } from "react";
import { copyTone, saveCopier, useCopier } from "@/lib/copy/client";

// Copying trades placed in the broker's own platform, as it stands (15 Dec 2026): who copies whom, whether each is in
// step, what it did, and Stop. It is set up on the Trade page's Copy trading list, in dollars (the list's "Also copy
// trades I place in my broker's platform"); the Leader, Follower and multiplier rows that were here went with that,
// as an account set up here took its leader's contracts with no risk of its own. Nothing shows while it is off.
// The copier runs on the server (src/server/copy/copier.ts).

const time = (at: number) =>
  new Date(at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export function CopySetup() {
  const { status } = useCopier();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status?.on) return null;
  const tone = copyTone(status);
  const followers = status.followers.filter((f) => f.on);
  const nameOf = (key: string) => status.accounts.find((a) => a.key === key)?.name ?? status.followers.find((f) => f.key === key)?.name ?? key;
  const stop = async () => {
    setBusy(true);
    setProblem(await saveCopier({ on: false, leader: status.leader, followers: status.followers.map(({ key, ratio, max, on }) => ({ key, ratio, max, on })) }));
    setBusy(false);
  };

  return (
    <section
      className={`flex flex-col gap-3 rounded-xl border bg-surface p-4 ${tone === "on" ? "border-gain" : tone === "bad" ? "border-loss" : "border-warn"}`}
      aria-label="Copying broker trades"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">Copying trades you place in your broker&apos;s platform</h2>
          <p className="text-xs text-muted">
            From {status.leaderName ?? "the lead"} to {followers.length} account{followers.length === 1 ? "" : "s"}
            {status.checkedAt ? ` · checked ${time(status.checkedAt)}` : ""}
            {status.positions.length ? ` · ${status.positions.map((p) => `${p.qty > 0 ? "long" : "short"} ${Math.abs(p.qty)} ${p.symbol}`).join(", ")}` : " · flat"}
          </p>
        </div>
        <button type="button" disabled={busy} onClick={() => void stop()} className="rounded-md border border-loss px-3 py-1.5 text-xs font-semibold text-loss disabled:opacity-40">
          Stop copying them
        </button>
      </div>

      <div className="flex flex-col">
        {followers.map((f) => (
          <p key={f.key} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 text-xs">
            <span className="min-w-0 truncate">
              {f.name} <span className="text-muted">×{f.ratio} of its contracts · max {f.max}</span>
            </span>
            <span className={`shrink-0 ${!f.found || f.outOfStep.length ? "text-warn" : "text-muted"}`}>
              {!f.found ? "not found: signed out or closed" : f.outOfStep.length ? f.outOfStep.map((o) => `holds ${o.holds} ${o.symbol}, should be ${o.should}`).join(" · ") : "in step"}
            </span>
          </p>
        ))}
      </div>

      {status.problem && <p className="text-xs text-warn">{status.problem}</p>}
      {problem && <p className="text-xs text-loss">{problem}</p>}

      {status.log.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted">What it did</summary>
          <ul className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto font-mono text-[11px]">
            {status.log.map((entry, i) => (
              <li key={i} className={entry.ok ? "text-muted" : "text-loss"}>
                {time(entry.at)} {entry.account ? `${nameOf(entry.account)}: ` : ""}
                {entry.text}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-[11px] text-muted">
        Each account&apos;s size is the lead&apos;s contracts times its dollars over the lead&apos;s, set on the Trade page&apos;s Copy trading list. Trades armed in the app are not
        copied this way: each account is sized to its own dollars there. Stopping cancels the copies&apos; unfilled entries and leaves positions and their stops. Check your
        firm&apos;s rules on copying between your own accounts first: Topstep allows its own copier on Trading Combine and Express Funded accounts, and Live Funded accounts
        may not trade through the API.
      </p>
    </section>
  );
}
