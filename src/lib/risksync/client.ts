"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPersistentStore } from "../persistentStore";
import { TRADE_HEADER } from "../trading/live";
import type { AccountSettings, RiskStyle, Slot } from "./sizing";
import type { LiveAccount } from "../trading/live";
import { fromIdea } from "../journal/sink";
import { getRuntime } from "../runtime";
import type { ArmRequest, AutoBreakEven, Idea, MoveBy, PassClose, RiskSyncResult, Thought, ThoughtRequest, TradePlan } from "./types";
import type { L1Setup } from "../practice/prop/l1";

// The Risk-Sync panel's side of things: the account group, saved in this
// browser, and the trades the server's engine is running.

export interface RiskGroup {
  /** Leg 1 (leader), leg 2, leg 3; an empty primary leaves the leg out */
  slots: [Slot, Slot, Slot];
  riskPerAccount: number;
  buffer: number;
  /** The most contracts any account takes unless it has its own limit; null for none */
  maxContracts: number | null;
  /** Per-account risk and limits, by account key */
  accounts: Record<string, AccountSettings>;
  /** How the legs are sized and stopped (10 Oct 2026); building when absent */
  style?: RiskStyle;
  /** Each account's name as last seen, so a Tradovate account still reads as itself while signed out */
  names?: Record<string, string>;
  /**
   * Minis where they fit (19 Oct 2026): an account's leg goes in as the market's mini (ES for MES) when the minis come as
   * close to its risk as its micros or closer, within its risk and buffer, else in micros. On when absent since 8 Dec 2026
   * (`minisOn` in boxArm.ts); false turns it off
   */
  minis?: boolean;
  /** Each account's loss limit a day unless it has its own (src/lib/risksync/lossLimit.ts); DEFAULT_LOSS_LIMIT when absent */
  lossLimit?: number;
  /**
   * How an idea goes in (29 Oct 2026, after a study of payout structures; chosen as the default for live
   * and paper): "l1", every account of the legs on leg 1's trade, the default when absent, or "legs", Risk-Sync's legs
   * 1-3 in the group's style
   */
  structure?: "l1" | "legs";
  /** With every account on leg 1: where the stops go, the box's target and the account kept at the invalidation; `bestL1` when absent */
  l1?: L1Setup;
  /**
   * How many legs Risk-Sync's legs trade (2 Nov 2026): 2, leg 1 and leg 2 with leg 2 halfway to the stop (`HALVES`), leg
   * 3's accounts sitting out; three, at thirds, when absent
   */
  legs?: 2;
  /**
   * Also copy trades placed in the broker's own platform (15 Dec 2026): the mirror (src/server/copy) kept in step with
   * this list, the first account of leg 1 its leader and leg 1's others its followers, each at its risk over the
   * lead's (`mirrorFromList`). Off when absent; a mirror set up before the list drove it is left as it was.
   */
  mirror?: boolean;
}

/**
 * How many legs the group's Risk-Sync legs trade: two when switched to two, or when leg 3 has no account (a prop run on
 * two accounts kept leg 2 at a third until 2 Nov 2026, so in equal division leg 1's stop sat a third of the way)
 */
export const legCountOf = (group: { legs?: 2; slots?: readonly Slot[] }): 2 | 3 =>
  group.legs === 2 || (group.slots && !group.slots[2]?.primary) ? 2 : 3;

/** The slots an idea is sized and armed with: empty ones left out, and leg 3 on two legs */
export const tradedSlots = (group: { slots: readonly Slot[]; legs?: 2 }): (Slot | null)[] =>
  group.slots.map((s, i) => (s.primary && !(i === 2 && group.legs === 2) ? s : null));

/**
 * A named arrangement of the group (10 Oct 2026, asked for to move accounts between legs for a while, say every Lucid
 * account to leg 1 while one is near a payout, and back): the legs, each account's own risk and limit, the defaults and
 * the style. Applying one replaces those in the group; trades already running keep the accounts they were armed with.
 */
export interface GroupSetup {
  id: string;
  name: string;
  group: Pick<RiskGroup, "slots" | "riskPerAccount" | "buffer" | "maxContracts" | "accounts" | "style" | "minis" | "legs">;
}

/** The setups for the live group and for the paper one, kept apart as the groups are */
export const groupSetups = createPersistentStore<{ live: GroupSetup[]; paper: GroupSetup[] }>("sinktrades.risksync.setups.v1", { live: [], paper: [] });

/** Each account's settings with no loss limit: a setup never keeps or changes one (lossLimit.ts) */
const withoutLossLimits = (accounts: Record<string, AccountSettings>): Record<string, AccountSettings> =>
  Object.fromEntries(
    Object.entries(accounts).map(([key, settings]) => {
      const rest = { ...settings };
      delete rest.lossLimit;
      return [key, rest];
    }),
  );

/** A setup applied to the group: its legs, risks and caps, each account keeping its own loss limit */
export function applySetupTo(group: RiskGroup, setup: GroupSetup): RiskGroup {
  const next = setupOf({ ...group, ...setup.group });
  const accounts = { ...next.accounts };
  for (const [key, settings] of Object.entries(group.accounts)) {
    if (settings?.lossLimit) accounts[key] = { ...accounts[key], lossLimit: settings.lossLimit };
  }
  const applied: RiskGroup = { ...group, ...next, accounts, minis: setup.group.minis !== false };
  if (setup.group.legs !== 2) delete applied.legs;
  return applied;
}

/** What a setup keeps of a group */
export function setupOf(group: RiskGroup): GroupSetup["group"] {
  return {
    slots: group.slots.map((s) => ({ primary: s.primary, followers: [...s.followers] })) as RiskGroup["slots"],
    riskPerAccount: group.riskPerAccount,
    buffer: group.buffer,
    maxContracts: group.maxContracts,
    accounts: withoutLossLimits(group.accounts),
    style: group.style ?? "building",
    ...(group.minis === false ? { minis: false } : {}),
    ...(group.legs === 2 ? { legs: 2 as const } : {}),
  };
}

/** Whether the group is laid out as the setup is */
export function matchesSetup(group: RiskGroup, setup: GroupSetup): boolean {
  const norm = (g: GroupSetup["group"]) =>
    JSON.stringify({
      ...g,
      style: g.style ?? "building",
      accounts: Object.fromEntries(Object.entries(g.accounts).filter(([, v]) => v && Object.keys(v).length).sort(([a], [b]) => a.localeCompare(b))),
    });
  return norm(setupOf(group)) === norm(setup.group);
}

const EMPTY_SLOT: Slot = { primary: "", followers: [] };

export const riskGroup = createPersistentStore<RiskGroup>("sinktrades.risksync.v1", {
  slots: [EMPTY_SLOT, EMPTY_SLOT, EMPTY_SLOT],
  riskPerAccount: 200,
  buffer: 50,
  // Many prop accounts are limited to 10 micros; each account can have its own
  maxContracts: 10,
  accounts: {},
  // Equal division by default (8 Dec 2026, a user asked): a group saved with no style takes it too, one where a style
  // was picked keeps it
  style: "equal",
});

/**
 * The group used on paper accounts, kept apart from the real one so trying
 * things never changes the accounts real trades go to.
 */
export const paperGroup = createPersistentStore<RiskGroup>("sinktrades.risksync.paper.v1", {
  slots: [
    { primary: "paper:1", followers: [] },
    { primary: "paper:2", followers: [] },
    { primary: "paper:3", followers: [] },
  ],
  riskPerAccount: 200,
  buffer: 50,
  maxContracts: 10,
  accounts: {},
  style: "equal",
});

/**
 * How wide each running trade is drawn on the chart, in seconds from when it
 * was armed: the width of the box it was planned with, until the trader drags
 * its edge. Only this browser's display; the engine never sees it.
 */
export const riskSyncBoxes = createPersistentStore<Record<string, number>>("sinktrades.risksync.boxes.v1", {});
const BOXES_KEPT = 50;

export function setBoxSpan(id: string, seconds: number): void {
  if (!(seconds > 0)) return;
  riskSyncBoxes.set((all) => {
    const next = { ...all };
    delete next[id];
    next[id] = Math.round(seconds);
    // Newest last; old trades' widths are let go
    const keys = Object.keys(next);
    for (const key of keys.slice(0, Math.max(0, keys.length - BOXES_KEPT))) delete next[key];
    return next;
  });
}

const POLL_MS = 2_000;

interface IdeasView {
  loaded: boolean;
  enabled: boolean;
  ideas: Idea[];
  error: string | null;
}

let view: IdeasView = { loaded: false, enabled: false, ideas: [], error: null };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

const notify = () => {
  for (const listener of listeners) listener();
};

/** The last answer as sent, so an unchanged poll changes nothing on the page */
let lastText = "";

/**
 * How long ago the engine last read each running trade's accounts (23 Oct 2026, after a trade showed legs in that the
 * broker had stopped minutes before): kept apart from the trades, which change only when something happens, so only
 * the line that shows it renders as it ages. Ages count on from the last answer, so a server that stops answering shows
 * as growing too.
 */
let checked: { ages: Record<string, number>; at: number } = { ages: {}, at: 0 };
const checkedListeners = new Set<() => void>();

/** Milliseconds since the trade's accounts were last read, or null before the first answer that says */
export function useCheckedAge(id: string): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seen = useSyncExternalStore(
    (listener) => {
      checkedListeners.add(listener);
      return () => checkedListeners.delete(listener);
    },
    () => checked,
    () => checked,
  );
  const age = seen.ages[id];
  return age === undefined ? null : age + Math.max(0, now - seen.at);
}

export function refreshIdeas(): Promise<void> {
  loading ??= (async () => {
    let same = false;
    try {
      const reply = (await (await fetch("/api/risksync/list")).json()) as {
        ok: boolean;
        enabled?: boolean;
        ideas?: Idea[];
        error?: string;
        checked?: Record<string, number>;
        now?: number;
      };
      if (reply.checked && reply.now !== undefined) {
        const serverNow = reply.now;
        checked = { ages: Object.fromEntries(Object.entries(reply.checked).map(([id, at]) => [id, Math.max(0, serverNow - at)])), at: Date.now() };
        for (const listener of checkedListeners) listener();
      }
      // Every 2 s the same answer re-rendered the whole chart page; now only a change does (8 Oct 2026, after the chart
      // froze in a live trade). The check times change every pass, so they are left out of the comparison
      const text = JSON.stringify({ ok: reply.ok, enabled: reply.enabled, ideas: reply.ideas, error: reply.error });
      if (text === lastText && view.loaded && !view.error) {
        same = true;
        return;
      }
      lastText = text;
      view = reply.ok
        ? { loaded: true, enabled: Boolean(reply.enabled), ideas: reply.ideas ?? [], error: null }
        : { ...view, loaded: true, error: reply.error ?? "Could not read Risk-Sync trades." };
      // Finished trades, with every filled leg's P&L read from its fills, go into the journal
      if (reply.ok) {
        const finished = (reply.ideas ?? []).map(fromIdea).filter((t): t is NonNullable<typeof t> => t !== null);
        if (finished.length) getRuntime().journal.upsertSink(finished);
      }
    } catch {
      lastText = "";
      view = { ...view, loaded: true, error: "Could not reach this app's server." };
    } finally {
      loading = null;
      if (!same) notify();
    }
  })();
  return loading;
}

/** The engine's trades, kept fresh while something on screen shows them. */
export function useRiskSyncIdeas(): IdeasView {
  useEffect(() => {
    void refreshIdeas();
    const timer = setInterval(() => void refreshIdeas(), POLL_MS);
    return () => clearInterval(timer);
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

async function post<T = unknown>(action: string, body: Record<string, unknown>): Promise<RiskSyncResult<T>> {
  let result: RiskSyncResult<T>;
  try {
    const response = await fetch(`/api/risksync/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
      body: JSON.stringify(body),
    });
    result = (await response.json()) as RiskSyncResult<T>;
  } catch {
    // The request may or may not have reached the brokers
    result = { ok: false, error: "No answer from this app's server. Check the accounts before trying again." };
  }
  await refreshIdeas();
  return result;
}

// ── Paper accounts, simulated on this app's server ──

export interface PaperAccountSummary {
  key: string;
  name: string;
  realized: number;
  positions: { symbol: string; qty: number; avgPrice: number; open: number | null }[];
  workingOrders: number;
}

interface PaperView {
  loaded: boolean;
  /** The paper feed's last trade in each symbol */
  prices: Record<string, { price: number; at: number }>;
  accounts: LiveAccount[];
  summary: PaperAccountSummary[];
  error: string | null;
}

/** The paper accounts and how each is doing, kept fresh while shown. `symbol` keeps its paper feed running. */
export function usePaperAccounts(active: boolean, symbol: string): PaperView {
  const [paper, setPaper] = useState<PaperView>({ loaded: false, prices: {}, accounts: [], summary: [], error: null });
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = async () => {
      try {
        const reply = (await (await fetch(`/api/risksync/paper?symbol=${encodeURIComponent(symbol)}`)).json()) as {
          ok: boolean;
          prices?: PaperView["prices"];
          accounts?: LiveAccount[];
          summary?: PaperAccountSummary[];
          error?: string;
        };
        if (stopped) return;
        setPaper(
          reply.ok
            ? { loaded: true, prices: reply.prices ?? {}, accounts: reply.accounts ?? [], summary: reply.summary ?? [], error: null }
            : (previous) => ({ ...previous, loaded: true, error: reply.error ?? "Could not read the paper accounts." }),
        );
      } catch {
        if (!stopped) setPaper((previous) => ({ ...previous, loaded: true, error: "Could not reach this app's server." }));
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, symbol]);
  return paper;
}

/**
 * Auto break-even as the trader last chose it on the arm card (24 Oct 2026): off until chosen, then kept for the next
 * trade, live and practice alike
 */
export const manageSettings = createPersistentStore<{ autoBe: AutoBreakEven | null }>("sinktrades.manage.v1", { autoBe: null });

export const riskSyncActions = {
  arm: (request: ArmRequest) => post<{ idea: Idea }>("arm", { ...request }),
  reprice: (id: string, change: { stop?: number; target?: number }, by: MoveBy = "hand") => post("reprice", { id, ...change, by }),
  moveEntry: (id: string, entry: number) => post("move-entry", { id, entry }),
  autoBe: (id: string, rule: AutoBreakEven | null) => post("auto-be", { id, ...(rule ?? {}) }),
  cancelUnfilled: (id: string) => post("cancel-unfilled", { id }),
  flatten: (id: string) => post("flatten", { id }),
  /** Half, or one contract, off every account in the trade */
  scaleOut: (id: string, part: "half" | "one") => post("scale-out", { id, part }),
  /** One account out of the trade, the rest running on (8 Dec 2026) */
  closeAccount: (id: string, account: string) => post("close-account", { id, account }),
  closeAtPass: (id: string, account: string, rule: PassClose | null) => post("close-at-pass", { id, account, ...(rule ? { on: true, ...rule } : { on: false }) }),
  dismiss: (id: string) => post("dismiss", { id }),
  paperReset: () => post("paper-reset", {}),
  think: (id: string, thought: ThoughtRequest) => post<{ thought: Thought }>("think", { id, ...thought }),
  unthink: (id: string, thoughtId: string) => post("unthink", { id, thoughtId }),
  plan: (id: string, plan: TradePlan) => post<{ plan: TradePlan }>("plan", { id, ...plan }),
};
