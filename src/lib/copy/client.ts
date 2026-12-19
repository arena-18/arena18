"use client";

import { useEffect, useSyncExternalStore } from "react";
import { TRADE_HEADER } from "../trading/live";
import { scaled, type Follower } from "./mirror";

// Copy trading on the page (5 Dec 2026): one read of the server's copier shared by the top bar's chip, the Trade page
// and the Accounts page's setup, kept fresh while any of them is on screen. The copier itself runs on the server
// (src/server/copy/copier.ts).

export interface CopyFollowerStatus extends Follower {
  name: string;
  found: boolean;
  outOfStep: { symbol: string; holds: number; should: number }[];
}

export interface CopyStatus {
  on: boolean;
  leader: string | null;
  liveTrading: boolean;
  problem: string | null;
  checkedAt: number | null;
  leaderName: string | null;
  positions: { symbol: string; qty: number }[];
  followers: CopyFollowerStatus[];
  log: { at: number; account: string; text: string; ok: boolean }[];
  accounts: { key: string; name: string; platform: string }[];
}

export interface CopyView {
  loaded: boolean;
  status: CopyStatus | null;
  error: string | null;
}

const POLL_MS = 4_000;
let view: CopyView = { loaded: false, status: null, error: null };
const listeners = new Set<() => void>();
let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let loading: Promise<void> | null = null;
let lastText = "";

function publish(next: CopyView): void {
  view = next;
  for (const listener of listeners) listener();
}

export function refreshCopier(): Promise<void> {
  loading ??= (async () => {
    try {
      const reply = (await (await fetch("/api/copy", { cache: "no-store" })).json()) as CopyStatus & { ok: boolean; error?: string };
      // Only a change re-renders what shows it; the check time moves every pass, so it is left out of the comparison
      const text = JSON.stringify({ ...reply, checkedAt: null });
      if (text === lastText && view.loaded) {
        view = { ...view, status: reply.ok ? reply : view.status };
        return;
      }
      lastText = text;
      publish(reply.ok ? { loaded: true, status: reply, error: null } : { ...view, loaded: true, error: reply.error ?? "Could not read copy trading." });
    } catch {
      lastText = "";
      publish({ ...view, loaded: true, error: "Could not reach this app's server." });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** The copier as the server last said, kept fresh while shown */
export function useCopier(): CopyView {
  useEffect(() => {
    users += 1;
    void refreshCopier();
    timer ??= setInterval(() => {
      if (document.visibilityState === "visible") void refreshCopier();
    }, POLL_MS);
    return () => {
      users -= 1;
      if (users === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => view,
    () => view,
  );
}

/** Saves the copier's settings; the error in words, or null */
export async function saveCopier(body: { on: boolean; leader: string | null; followers: Follower[] }): Promise<string | null> {
  try {
    const reply = (await (
      await fetch("/api/copy", { method: "POST", headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" }, body: JSON.stringify(body) })
    ).json()) as CopyStatus & { ok: boolean; error?: string };
    if (!reply.ok) return reply.error ?? "That did not save.";
    lastText = "";
    publish({ loaded: true, status: reply, error: null });
    return null;
  } catch {
    return "The app could not be reached.";
  }
}

export type CopyTone = "off" | "on" | "warn" | "bad";

/** How the copier stands, for the top bar's chip: off, copying, a follower out of step or a problem, or an order refused lately */
export function copyTone(status: CopyStatus | null, now = Date.now()): CopyTone {
  if (!status?.on) return "off";
  const refused = status.log.some((e) => !e.ok && now - e.at < 15 * 60_000);
  if (refused) return "bad";
  if (status.problem || status.followers.some((f) => f.on && (!f.found || f.outOfStep.length > 0))) return "warn";
  return "on";
}

/** The account's part in copying now: leading, following (and whom), or neither */
export function copyRoleOf(status: CopyStatus | null, key: string): { role: "leader"; followers: CopyFollowerStatus[] } | { role: "follower"; leader: string } | null {
  if (!status?.on || !status.leader) return null;
  if (status.leader === key) return { role: "leader", followers: status.followers.filter((f) => f.on) };
  if (status.followers.some((f) => f.on && f.key === key)) return { role: "follower", leader: status.leaderName ?? status.leader };
  return null;
}

/** "×1 → 3, ×0.5 → 1": what each follower takes of an order of `qty` */
export function followerSizes(followers: Pick<Follower, "ratio" | "max">[], qty: number): number[] {
  return followers.map((f) => scaled(qty, f.ratio, f.max));
}
