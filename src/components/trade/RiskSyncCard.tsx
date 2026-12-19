"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatMoney } from "@/lib/journal/stats";
import { formatPrice, type SymbolInfo } from "@/lib/market/symbols";
import { usePersistentStore } from "@/lib/persistentStore";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { armFromBox, armLabels, outcomesOf, winText, type BoxPlan } from "@/lib/risksync/boxArm";
import { legCountOf, paperGroup, riskGroup, riskSyncActions, usePaperAccounts, useRiskSyncIdeas } from "@/lib/risksync/client";
import { withFirmLimits } from "@/lib/risksync/firmLimits";
import { adoptMirror, groupMembers, legOf, mirrorFromList, mirrorInStep, onlyListed, riskOf, whyMissing } from "@/lib/risksync/groupEdit";
import { ideaResult, isLive, oneTrade } from "@/lib/risksync/ideaGroups";
import { DEFAULT_PASS_BUFFER, heldText, passReads, type PassRead, closeBlock } from "@/lib/risksync/passLine";
import { accountSetups } from "@/lib/accounts/accountSetups";
import { PAPER_DEFAULT } from "@/lib/accounts/accounts";
import { guessSetup } from "@/lib/trading/health";
import { propPlan } from "@/lib/practice/prop/firms";
import { getSymbol } from "@/lib/market/symbols";
import { tradeSettings } from "./tradeSettings";
import { closeAccountAsk, closeAtPassAsk } from "./tradeLines";
import { RISK_STYLE_NAMES, sizeText } from "@/lib/risksync/sizing";
import type { Idea } from "@/lib/risksync/types";
import type { LiveAccount } from "@/lib/trading/live";
import type { LiveAsk } from "./ConfirmLive";
import type { BoxLabels } from "@/components/chart/positionBox";
import { LegAccounts } from "./LegAccounts";
import { saveCopier, useCopier } from "@/lib/copy/client";
import { useAccounts } from "@/lib/broker/activeAccount";
import { NewsWarning } from "@/components/chart/NewsParts";
import { RuleNotice, type RuleRead } from "./ruleWatch";
import { newsMomentsNow } from "@/components/chart/newsStore";
import { newsNear } from "@/lib/news/news";
import { periodOf } from "@/lib/market/periods";

// Risk-Sync on the Trade page (5 Dec 2026, the public edition: switched on in Settings, beside traditional copy trading).
// One idea across up to three legs of accounts: leg 1 at the box's entry, legs 2 and 3 deeper toward the stop, every
// account risking its dollars, all sharing the stop and target. The server's engine places and runs it with or without a
// page open (src/server/risksync). A cut-down card of the private app's: the group, the box sized across it, Arm, and the
// trades running.

/** What the order strip under the chart needs to arm this card's idea with the panel away: the same plan, the same Arm */
export interface ArmBridge {
  venue: "live" | "paper";
  /** Accounts on the idea, or on the list with no box out */
  accounts: number;
  /** Every leg stopped, and the most it makes */
  loss: number | null;
  win: number | null;
  /** Why it cannot be armed now */
  block: string | null;
  busy: boolean;
  /** The last thing refused */
  error: string | null;
  arm(): void;
}

interface Props {
  info: SymbolInfo;
  onBridge?(bridge: ArmBridge | null): void;
  box: BoxPlan | null;
  /** The chart's last price, which a market entry and a resting entry's kind are read from */
  last: number | null;
  /** The trader's real accounts */
  accounts: LiveAccount[];
  /** LIVE_TRADING=on */
  enabled: boolean;
  ask(ask: LiveAsk): Promise<boolean>;
  /** The box's pills while it is a Risk-Sync idea */
  onLabels(labels: BoxLabels | null): void;
  /** Where each account in a running trade passes, for the chart's lines */
  onPass?(reads: PassRead[]): void;
  /** The running trades of the venue shown, for the chart to draw */
  onRunning?(ideas: Idea[]): void;
  onArmed(): void;
  /** The journal rule a new trade would go against now; `holds` reads it again as it is armed */
  rule?: RuleRead | null;
  ruleHolds?(): string | null;
  /** A Long or Short box at the price, as the order card's buttons drop one */
  onNew(side: "long" | "short"): void;
  /** Leg 1 at market (following the price) or resting at the box's entry */
  onMarket(market: boolean): void;
  onRemove(): void;
}

const chip = (on: boolean) =>
  `rounded-md border px-2 py-1 text-[11px] font-semibold ${on ? "border-accent bg-accent text-accent-text" : "border-line hover:bg-surface-2"}`;

export function RiskSyncCard({ info, box, last, accounts, enabled, ask, onLabels, onPass, onRunning, onArmed, onNew, onMarket, onRemove, onBridge, rule = null, ruleHolds }: Props) {
  // Live first wherever there is a real account (11 Dec 2026: it opens on Live over Paper, since a
  // reload during a live trade opened on Paper, which showed none of it); paper until one is connected
  const [picked, setVenue] = useState<"live" | "paper" | null>(null);
  const venue: "live" | "paper" = picked ?? (accounts.length > 0 ? "live" : "paper");
  // The accounts section: open by itself until leg 1 has an account, then as the trader leaves it
  const [opened, setOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const store = venue === "live" ? riskGroup : paperGroup;
  const group = usePersistentStore(store);
  const paper = usePaperAccounts(venue === "paper", info.symbol);
  const ideas = useRiskSyncIdeas();
  const simulated = useFeedStatus().state === "simulated";
  const pool = useMemo(() => (venue === "live" ? accounts.filter((a) => a.venue !== "paper" && a.canTrade) : paper.accounts), [venue, accounts, paper.accounts]);
  const nameOf = (key: string) => pool.find((a) => a.key === key)?.name ?? group.names?.[key] ?? key;
  const legs = legCountOf(group);
  const open = opened ?? !group.slots[0].primary;
  const logins = useAccounts().tradovate.map((l) => l.id);

  // Each account's most contracts is its firm's for its plan (8 Dec 2026, a user asked): the plan set on the Accounts page,
  // a paper account played as its plan, else guessed from the name; a funded plan's tier read from the day's opening
  // balance. A Max typed on the account wins; the group's max is only for an account whose firm is not known
  const planSetups = usePersistentStore(accountSetups).accounts;
  const firmSetups = useMemo(
    () => Object.fromEntries(pool.flatMap((a) => { const setup = planSetups[a.name] ?? (a.venue === "paper" ? PAPER_DEFAULT : null); return setup ? [[a.name, setup]] : []; })),
    [pool, planSetups],
  );
  const dayStarts = useMemo(
    () => Object.fromEntries(pool.flatMap((a) => (a.balance !== null && typeof a.today === "number" ? [[a.key, a.balance - a.today]] : []))),
    [pool],
  );
  const limits = useMemo(
    () => withFirmLimits({ accounts: group.accounts, maxContracts: group.maxContracts }, pool, info.symbol, firmSetups, dayStarts),
    [group.accounts, group.maxContracts, pool, info.symbol, firmSetups, dayStarts],
  );
  const entryPrice = box ? (box.market && last !== null ? last : box.entry) : null;
  // Accounts the group holds that cannot trade now sit out of the trade, said under it (the accounts list keeps them)
  const listedGroup = useMemo(() => ({ ...group, slots: onlyListed(group.slots, (key) => pool.some((a) => a.key === key)) }), [group, pool]);
  const arm = useMemo(
    () => (box && entryPrice !== null ? armFromBox(info, listedGroup, { ...box, entry: entryPrice }, last, limits, nameOf) : null),
    // nameOf reads the pool and the group, both listed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [info, listedGroup, box, entryPrice, last, limits, pool],
  );
  useEffect(() => {
    onLabels(arm ? armLabels(info, arm) : null);
  }, [arm, info, onLabels]);
  useEffect(() => () => onLabels(null), [onLabels]);

  /** Each account's limit before its own: its firm's for this market, else the group's max */
  const firmMax = useMemo(
    () => withFirmLimits({ accounts: {}, maxContracts: group.maxContracts }, pool, info.symbol, firmSetups, dayStarts).accounts ?? {},
    [group.maxContracts, pool, info.symbol, firmSetups, dayStarts],
  );
  /** Accounts the group holds that are not among those read now: a Tradovate login signed out, or one its broker no longer lists */
  const missing = groupMembers(group.slots).filter((key) => !pool.some((a) => a.key === key));

  const running = useMemo(() => ideas.ideas.filter((i) => isLive(i) && (venue === "paper" ? i.paper : !i.paper)), [ideas.ideas, venue]);

  // Where each account in a running trade passes its evaluation (8 Dec 2026): its balance as read, its plan from the
  // Accounts page's setups (a paper account played as the paper default), the buffer the trader sets
  const setups = planSetups;
  const buffer = usePersistentStore(tradeSettings).passBuffer ?? DEFAULT_PASS_BUFFER;
  const passes = useMemo(
    () =>
      running.flatMap((idea) =>
        passReads(
          idea,
          getSymbol(idea.symbol),
          (key) => {
            const a = pool.find((x) => x.key === key) ?? accounts.find((x) => x.key === key);
            if (!a) return null;
            const setup = setups[a.name] ?? (a.venue === "paper" ? PAPER_DEFAULT : guessSetup(a));
            // A Risk-Sync paper account's balance is what it has made: played from its plan's starting balance
            const plan = a.venue === "paper" && setup ? propPlan(setup.plan) : null;
            const start = plan ? (setup!.stage === "funded" || !plan.evaluation ? plan.funded : plan.evaluation).start : 0;
            // Its closed result today, for a plan's consistency rule (passLine.ts)
            return { balance: a.balance === null ? null : a.balance + start, setup, today: typeof a.today === "number" ? a.today : null };
          },
          buffer,
        ),
      ),
    [running, pool, accounts, setups, buffer],
  );
  useEffect(() => {
    onPass?.(passes);
  }, [passes, onPass]);
  useEffect(() => () => onPass?.([]), [onPass]);
  useEffect(() => {
    onRunning?.(running);
  }, [running, onRunning]);
  useEffect(() => () => onRunning?.([]), [onRunning]);

  const closeAccount = async (idea: Idea, read: PassRead) => {
    if (!idea.paper) {
      const go = await ask(closeAccountAsk(read));
      if (!go) return;
    }
    const result = await riskSyncActions.closeAccount(idea.id, read.account);
    if (!result.ok) setError(result.error);
  };
  // Close at pass (part 3, the same day): the engine closes the account at its mark by itself, from the plan and balance
  // read here, so it holds with no browser open
  const closeAtPass = async (idea: Idea, read: PassRead, on: boolean, ends = false) => {
    if (on && !idea.paper) {
      const go = await ask(closeAtPassAsk(read, getSymbol(idea.symbol), ends));
      if (!go) return;
    }
    // The firm's typed pass balance, the consistency share and today's result go with it, so the engine reads the same mark
    const rule = {
      plan: read.setup.plan,
      stage: read.setup.stage,
      balance: read.balance,
      buffer,
      ...(typeof read.setup.passAt === "number" ? { passAt: read.setup.passAt } : {}),
      ...(typeof read.setup.consistency === "number" ? { consistency: read.setup.consistency } : {}),
      ...(typeof read.consistency?.today === "number" ? { today: read.consistency.today } : {}),
    };
    const result = await riskSyncActions.closeAtPass(idea.id, read.account, on ? rule : null);
    if (!result.ok) setError(result.error);
  };
  // The folded card's line: who is on the list and what each risks
  const listed = groupMembers(group.slots);
  const risks = listed.map((key) => riskOf(group, key));
  const riskRange = risks.length && Math.min(...risks) !== Math.max(...risks) ? `${formatMoney(Math.min(...risks))} to ${formatMoney(Math.max(...risks))} each` : `${formatMoney(risks[0] ?? group.riskPerAccount)} each`;

  // Trades placed in the broker's own platform, copied by the mirror (src/server/copy) kept in step with the live list:
  // leg 1's first account leads, its others follow at their dollars over the lead's. A trade armed here is sized by the
  // engine for each account, and the mirror leaves those accounts alone meanwhile (engineHolds.ts).
  const copier = useCopier();
  const liveGroup = usePersistentStore(riskGroup);
  const mirrorWant = useMemo(() => mirrorFromList(liveGroup, copier.status), [liveGroup, copier.status]);
  const mirrorNow = copier.status;
  const asSaved = (status: NonNullable<typeof mirrorNow>) => status.followers.map(({ key, ratio, max, on }) => ({ key, ratio, max, on }));
  const mirrorTried = useRef("");
  const mirrorSetAt = useRef(0);
  useEffect(() => {
    if (!mirrorNow || liveGroup.mirror !== true) return;
    // Stopped from the top bar or the Accounts page: the switch follows (not on a read begun before the switch was
    // pressed, which still says off)
    if (!mirrorNow.on) {
      if (Date.now() - mirrorSetAt.current > 6000) riskGroup.set((g) => ({ ...g, mirror: undefined }));
      return;
    }
    if (mirrorInStep(mirrorWant, mirrorNow)) return;
    const want = JSON.stringify(mirrorWant);
    if (mirrorTried.current === want) return;
    mirrorTried.current = want;
    // Nobody left to copy to: off, rather than a mirror with no follower
    if (!mirrorWant.leader || mirrorWant.followers.length === 0) {
      riskGroup.set((g) => ({ ...g, mirror: undefined }));
      void saveCopier({ on: false, leader: mirrorNow.leader, followers: asSaved(mirrorNow) });
      return;
    }
    void saveCopier({ on: true, ...mirrorWant }).then((problem) => problem && setError(problem));
  }, [mirrorNow, liveGroup.mirror, mirrorWant]); // eslint-disable-line react-hooks/exhaustive-deps
  const setMirror = async (on: boolean) => {
    if (!mirrorNow) return;
    setBusy(true);
    mirrorTried.current = "";
    if (!on) riskGroup.set((g) => ({ ...g, mirror: undefined }));
    const problem = await saveCopier(on ? { on: true, ...mirrorWant } : { on: false, leader: mirrorNow.leader, followers: asSaved(mirrorNow) });
    if (on && !problem) {
      mirrorSetAt.current = Date.now();
      riskGroup.set((g) => ({ ...g, mirror: true }));
    }
    setBusy(false);
    setError(problem);
  };
  // A mirror set up on the Accounts page before the list drove it: left running as it was, until taken onto the list
  const oldMirror = venue === "live" && mirrorNow?.on && liveGroup.mirror !== true ? mirrorNow : null;
  const adopted = oldMirror ? adoptMirror(liveGroup.slots, oldMirror) : null;
  const mirrorSwitch =
    venue !== "live" || oldMirror
      ? null
      : {
          on: liveGroup.mirror === true && mirrorNow?.on === true,
          busy,
          disabled: !mirrorNow
            ? "Reading your accounts…"
            : !mirrorNow.liveTrading
              ? "Needs live trading on (Settings)."
              : mirrorWant.followers.length === 0
                ? "Add a second account to the list first."
                : null,
          followers: mirrorWant.followers.map((f) => ({ name: nameOf(f.key), ratio: f.ratio })),
          lead: mirrorWant.leader ? nameOf(mirrorWant.leader) : "",
          onToggle: (on: boolean) => void setMirror(on),
        };
  const errors = arm?.sizing.flags.filter((f) => f.level === "error") ?? [];
  const warnings = arm?.sizing.flags.filter((f) => f.level === "warn") ?? [];
  const blocked = !arm || !arm.sizing.ok || errors.length > 0 || (venue === "live" && !enabled);

  const armNow = async () => {
    if (!arm || blocked || busy) return;
    const held = ruleHolds?.() ?? null;
    if (held) return setError(held);
    const { sizing } = arm;
    // What it was taken into: the red news nearest its arming (journal/context.ts)
    const at = Math.floor(Date.now() / 1000);
    const moments = newsMomentsNow();
    const request = moments.length ? { ...arm.request, structure: { ...arm.request.structure, news: newsNear(moments, at, periodOf(at, "D")?.start ?? at) } } : arm.request;
    const outcomes = outcomesOf(sizing, request.style);
    // Every account in the one trade (Risk-Sync off): no talk of legs
    const plain = oneTrade(sizing.legs);
    if (venue === "live") {
      const go = await ask({
        title: `Arm ${request.side} ${info.symbol} on ${((n) => `${n} account${n === 1 ? "" : "s"}`)(new Set(sizing.legs.map((l) => l.account)).size)}`,
        lines: [
          [plain ? "Entry" : "Leg 1", `${request.leaderType === "market" ? "at market" : `${request.leaderType} ${formatPrice(request.entry, info)}`}`],
          ...[1, 2, 3]
            .filter((slot) => sizing.legs.some((l) => l.slot === slot))
            .map((slot): [string, string] => [
              plain ? "Accounts" : `L${slot}`,
              sizing.legs
                .filter((l) => l.slot === slot)
                .map((l) => `${nameOf(l.account)} ${sizeText(l)}`)
                .join(", "),
            ]),
          ...(outcomes.equal
            ? // Equal division: each leg stopped where the next goes in, the last at the trade's stop
              [
                [
                  "Stops",
                  [1, 2, 3]
                    .map((slot) => sizing.legs.find((l) => l.slot === slot))
                    .filter((l) => l !== undefined)
                    .map((l) => `L${l.slot} ${formatPrice(l.stop, info)}`)
                    .join(" · "),
                ] as [string, string],
              ]
            : [["Stop", formatPrice(request.stop, info)] as [string, string]]),
          ["Target", request.target === null ? "none" : formatPrice(request.target, info)],
          ...(outcomes.equal
            ? [
                ["A win pays", `${winText(outcomes)}, whichever leg is in`] as [string, string],
                ["Total risk", `${formatMoney(outcomes.loss)} if every leg is stopped`] as [string, string],
              ]
            : [["Total risk", plain ? formatMoney(outcomes.loss) : `${formatMoney(outcomes.loss)} if every leg fills`] as [string, string]]),
        ],
        action: `Arm ${request.side === "long" ? "long" : "short"}`,
        tone: request.side === "long" ? "gain" : "loss",
      });
      if (!go) return;
    }
    setBusy(true);
    setError(null);
    const result = await riskSyncActions.arm(request);
    setBusy(false);
    if (!result.ok) setError(result.error);
    else onArmed();
  };

  const armRef = useRef(armNow);
  armRef.current = armNow;
  const armed = arm && arm.sizing.legs.length > 0 ? outcomesOf(arm.sizing, arm.request.style) : null;
  const armBlock = !group.slots[0].primary
    ? "Add an account to the list first"
    : venue === "live" && !enabled
      ? "Live trading is off (Settings)"
      : box && !arm
        ? "No price yet"
        : (errors[0]?.message ?? (arm && !arm.sizing.ok ? "No account can take this trade" : null));
  const bridge = {
    venue,
    accounts: arm ? new Set(arm.sizing.legs.map((l) => l.account)).size : groupMembers(listedGroup.slots).length,
    loss: armed?.loss ?? null,
    win: armed?.winHigh ?? null,
    block: armBlock,
    busy,
    error,
  };
  const bridgeKey = JSON.stringify(bridge);
  useEffect(() => {
    onBridge?.({ ...(JSON.parse(bridgeKey) as typeof bridge), arm: () => void armRef.current() });
  }, [bridgeKey, onBridge]);
  useEffect(() => () => onBridge?.(null), [onBridge]);

  const flatten = async (idea: Idea) => {
    if (!idea.paper) {
      const go = await ask({
        title: `Flatten ${idea.side} ${idea.symbol}`,
        lines: [["Accounts", `${new Set(idea.legs.map((l) => l.account)).size}`]],
        action: oneTrade(idea.legs) ? "Flatten every account" : "Flatten every leg",
        tone: "warn",
      });
      if (!go) return;
    }
    const result = await riskSyncActions.flatten(idea.id);
    if (!result.ok) setError(result.error);
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 text-xs" aria-label="Risk-Sync">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold" title="Every account on the list takes the trade, sized to its own dollars. With Risk-Sync on, the idea is split across legs">
          {group.slots[1].primary ? "Risk-Sync" : "Copy trading"}
        </h2>
        <div className="flex gap-1">
          {(["paper", "live"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setVenue(v);
                setError(null);
              }}
              className={chip(venue === v)}
            >
              {v === "paper" ? "Paper" : "Live"}
            </button>
          ))}
        </div>
      </div>

      {running.map((idea) => (
        <RunningIdea
          key={idea.id}
          idea={idea}
          info={info}
          price={idea.symbol === info.symbol ? last : null}
          nameOf={nameOf}
          passes={passes.filter((p) => p.ideaId === idea.id)}
          buffer={buffer}
          onBuffer={(n) => tradeSettings.set((s) => ({ ...s, passBuffer: n }))}
          onFlatten={() => void flatten(idea)}
          onCancel={() => void riskSyncActions.cancelUnfilled(idea.id)}
          onCloseAccount={(read) => void closeAccount(idea, read)}
          onAutoPass={(read, on, ends) => void closeAtPass(idea, read, on, ends)}
        />
      ))}

      <button type="button" onClick={() => setOpen(!open)} className="flex items-center justify-between rounded-md bg-surface-2 px-2 py-1.5 text-left">
        {group.slots[0].primary ? (
          <span className="min-w-0 truncate">
            {group.slots[1].primary ? (
              <>
                {[0, 1, 2]
                  .filter((i) => group.slots[i].primary && !(i === 2 && group.legs === 2))
                  .map((i) => `L${i + 1} · ${1 + group.slots[i].followers.length}`)
                  .join("   ")}
                <span className="text-muted">
                  {" "}
                  · {riskRange} · {RISK_STYLE_NAMES[group.style ?? "building"]}
                </span>
              </>
            ) : listed.length <= 3 ? (
              // Each account and its dollars, so the folded card still says what every account risks
              listed.map((key) => `${nameOf(key)} ${formatMoney(riskOf(group, key))}`).join(" · ")
            ) : (
              <>
                {listed.length} accounts <span className="text-muted">· {riskRange}</span>
              </>
            )}
          </span>
        ) : (
          <span className="font-semibold text-warn">Accounts: add the first</span>
        )}
        <span className="text-muted">{open ? "▾" : "▸"}</span>
      </button>
      {open && <LegAccounts group={group} pool={pool} venue={venue} logins={logins} firmMax={firmMax} info={info} nameOf={nameOf} update={(fn) => store.set(fn)} mirror={mirrorSwitch} />}
      {oldMirror && (
        <p className="rounded-md bg-surface-2 px-2 py-1.5 text-muted">
          {oldMirror.followers
            .filter((f) => f.on)
            .map((f) => `${f.name} ×${f.ratio}`)
            .join(", ")}{" "}
          {oldMirror.followers.filter((f) => f.on).length === 1 ? "copies" : "copy"} {oldMirror.leaderName ?? "the leader"}&apos;s contracts, set up before this list: no risk of{" "}
          {oldMirror.followers.filter((f) => f.on).length === 1 ? "its" : "their"} own.{" "}
          {adopted && (
            <button
              type="button"
              disabled={busy}
              onClick={() => riskGroup.set((g) => ({ ...g, slots: adopted, mirror: true, names: { ...g.names, ...Object.fromEntries(oldMirror.followers.map((f) => [f.key, f.name])) } }))}
              className="font-semibold text-text underline"
              title="Puts them on this list, each with its own dollar risk, and keeps copying your broker trades from it"
            >
              Move to this list
            </button>
          )}
        </p>
      )}

      {!box ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => onNew("long")} className="rounded-md bg-gain-bg px-3 py-2 text-xs font-semibold text-on-gain">
            Long
          </button>
          <button type="button" onClick={() => onNew("short")} className="rounded-md bg-loss-bg px-3 py-2 text-xs font-semibold text-on-loss">
            Short
          </button>
          <p className="col-span-2 text-muted">A box at the price to plan the idea on; drag its lines, then Arm.</p>
        </div>
      ) : arm ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1">
            <span className="mr-1 text-muted">{oneTrade(arm.sizing.legs) ? "Entry" : "Leg 1"}</span>
            <button type="button" onClick={() => onMarket(true)} className={chip(box.market)}>
              Market
            </button>
            <button type="button" onClick={() => onMarket(false)} className={chip(!box.market)}>
              At the box&apos;s entry
            </button>
            <button type="button" onClick={onRemove} className="ml-auto text-muted hover:text-loss" aria-label="Remove the box">
              ×
            </button>
          </div>
          {[1, 2, 3]
            .filter((slot) => arm.sizing.legs.some((l) => l.slot === slot))
            .map((slot) => {
              const legsHere = arm.sizing.legs.filter((l) => l.slot === slot);
              return (
                <div key={slot} className="flex items-baseline justify-between gap-2">
                  <span>
                    {oneTrade(arm.sizing.legs) ? (arm.request.leaderType === "market" ? "At market" : `At ${formatPrice(legsHere[0].entry, info)}`) : `L${slot} ${slot === 1 && arm.request.leaderType === "market" ? "market" : formatPrice(legsHere[0].entry, info)}`}
                    {arm.request.style === "equal" && !oneTrade(arm.sizing.legs) && <span className="text-muted"> · SL {formatPrice(legsHere[0].stop, info)}</span>}
                  </span>
                  <span className="truncate text-right text-muted">
                    {legsHere.map((l) => `${nameOf(l.account)} ${sizeText(l)}${l.capped ? " max" : ""}`).join(" · ")}
                  </span>
                </div>
              );
            })}
          {arm.sizing.legs.length > 0 &&
            (() => {
              const o = outcomesOf(arm.sizing, arm.request.style);
              // Equal division (8 Dec 2026): one leg in at a time, so a win is one leg's, less the legs stopped before it
              // Copy trading, one leg: every account in the same trade, so one loss and one win
              if (new Set(arm.sizing.legs.map((l) => l.slot)).size === 1) {
                return (
                  <div className="flex justify-between border-t border-line pt-1.5">
                    <span className="text-muted">Stop · target</span>
                    <span className="whitespace-nowrap">
                      <span className="text-loss">−{formatMoney(o.loss)}</span> · <span className="text-gain">+{formatMoney(o.winHigh)}</span>
                    </span>
                  </div>
                );
              }
              return o.equal ? (
                <div className="flex flex-col gap-0.5 border-t border-line pt-1.5">
                  <div className="flex justify-between">
                    <span className="text-muted">A win, whichever leg is in</span>
                    <span className="text-gain">{winText(o)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Every leg stopped</span>
                    <span className="text-loss">−{formatMoney(o.loss)}</span>
                  </div>
                </div>
              ) : (
                <div className="flex justify-between border-t border-line pt-1.5">
                  <span className="text-muted">Every leg filled</span>
                  <span>
                    −{formatMoney(o.loss)} · +{formatMoney(o.winHigh)}
                  </span>
                </div>
              );
            })()}
          {missing
            .filter((key) => (legOf(group.slots, key) ?? 4) <= legs)
            .map((key) => (
              <p key={`m${key}`} className="text-warn">
                {nameOf(key)} sits out of this trade: {venue === "live" && whyMissing(key, logins) === "signed-out" ? "signed out of Tradovate" : "its broker no longer lists it"}.
              </p>
            ))}
          {errors.map((f, i) => (
            <p key={`e${i}`} className="text-loss">
              {f.message}
            </p>
          ))}
          {warnings.map((f, i) => (
            <p key={`w${i}`} className="text-warn">
              {f.message}
            </p>
          ))}
          {venue === "paper" && simulated && (
            <p className="text-warn">
              Paper ideas fill on live ProjectX prices, so they need your ProjectX key (Settings). The chart&apos;s simulated prices are not sent to the server.
            </p>
          )}
          <NewsWarning />
          <RuleNotice rule={rule} />
          {venue === "live" && simulated && (
            <p className="text-warn">
              This chart is on simulated prices, not the market&apos;s, so nothing is armed on real accounts. Add your ProjectX key in <Link href="/settings" className="underline">Settings → Prices</Link>.
            </p>
          )}
          {venue === "live" && !enabled && <p className="text-warn">Live trading is off, so nothing can be armed on real accounts. Turn it on in <Link href="/settings" className="underline">Settings → Live trading</Link>.</p>}
          {/* Kept at the panel's foot: on a short window it was below the fold with no way to reach it (11 Dec 2026) */}
          <div className="sticky bottom-0 z-10 -mb-1 bg-surface py-2">
            <button
              type="button"
              disabled={blocked || busy || rule?.held}
              onClick={() => void armNow()}
              className={`w-full rounded-md px-3 py-2 text-xs font-semibold disabled:opacity-40 ${box.side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
            >
              Arm {box.side} · {venue === "paper" ? "paper" : "live"}
            </button>
          </div>
        </div>
      ) : null}
      {error && <p className="text-loss">{error}</p>}
      {ideas.error && <p className="text-warn">{ideas.error}</p>}
    </section>
  );
}

const STATUS_WORDS: Record<Idea["status"], string> = { armed: "waiting for leg 1", active: "in", closing: "closing", closed: "closed", cancelled: "cancelled" };
/** The same for a trade every account takes as one: there is no leg 1 to speak of */
const statusWords = (idea: Idea): string => (idea.status === "armed" && oneTrade(idea.legs) ? "waiting to fill" : STATUS_WORDS[idea.status]);

const wholeDollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** A pass row's short warning from the plan's consistency rule (passLine.ts): none where there is nothing to say */
function passFlag(p: PassRead): string {
  const c = p.consistency;
  if (!c) return "";
  if (c.unchecked) return " · consistency not checked";
  // A full win only matters to an account that rides to the target
  if (c.targetMovesTo !== null && (!p.auto || p.beyondTarget)) return " · a full win moves its pass";
  return "";
}

/** A pass row's hover: where it closes and what the consistency rule says of it */
function passHover(p: PassRead, market: SymbolInfo, buffer: number): string | undefined {
  if (p.held) return heldText(p);
  const c = p.consistency;
  const pct = c ? `${Math.round(c.share * 100)}%` : "";
  const lines = [
    ...(p.price !== null ? [`Its open legs reach ${p.goal.label} at ${formatPrice(p.price, market)}, ${formatMoney(p.needed)} to go with the $${buffer} buffer and commissions.`] : []),
    ...(p.goal.typed ? [`The mark is the balance you typed from the firm's dashboard, ${wholeDollars(p.goal.at)}.`] : []),
    ...(c?.unchecked ? [`This plan passes only with its best day within ${pct} of its profit, and the app cannot see the best day. Type the pass balance the firm's dashboard shows on the Accounts page, or this mark may close it short.`] : []),
    ...(c && c.targetMovesTo !== null ? [`A full win at the target would make today more than ${pct} of its profit and move its pass to about ${wholeDollars(c.targetMovesTo)}.`] : []),
  ];
  return lines.length ? lines.join(" ") : undefined;
}

export function RunningIdea({
  idea,
  info,
  price,
  nameOf,
  passes,
  buffer,
  onBuffer,
  onFlatten,
  onCancel,
  onCloseAccount,
  onAutoPass,
}: {
  idea: Idea;
  info: SymbolInfo;
  /** The chart's last price, where it is this idea's market */
  price: number | null;
  nameOf(key: string): string;
  /** Where each of its accounts passes, for those with a plan and a balance */
  passes: PassRead[];
  buffer: number;
  onBuffer(dollars: number): void;
  onFlatten(): void;
  onCancel(): void;
  onCloseAccount(read: PassRead): void;
  /** The engine closes that account at its mark by itself, or no longer does */
  /** `ends`: no other account is in a position, so its close at the mark ends the trade */
  onAutoPass(read: PassRead, on: boolean, ends: boolean): void;
}) {
  const market = getSymbol(idea.symbol);
  const holding = (account: string) => idea.legs.some((l) => l.account === account && (l.status === "filled" || l.status === "resting"));
  const others = (account: string) => idea.legs.some((l) => l.account !== account && (l.status === "filled" || l.status === "resting"));
  const unfilled = idea.legs.some((l) => l.status === "resting" || l.status === "waiting");
  // Where it stands as one trade (5 Dec 2026, a user: the idea as a whole, its legs on demand): its R, every leg's
  // account's dollars on hover
  const result = ideaResult(idea, info, price);
  return (
    <div className="flex flex-col gap-1 rounded-md border border-line p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">
          {idea.side === "long" ? "Long" : "Short"} {idea.symbol} · {statusWords(idea)}
          {idea.paper ? " · paper" : ""}
          {result.r !== null && (
            <span
              className={`tabular font-mono ${result.r >= 0 ? "text-gain" : "text-loss"}`}
              title={result.dollars === null ? undefined : `${formatMoney(result.dollars, true)} across every account`}
            >
              {" "}
              · {result.r >= 0 ? "+" : "−"}
              {Math.abs(result.r).toFixed(2)}R
            </span>
          )}
        </span>
        <span className="text-muted">
          SL {formatPrice(idea.stop, info)}
          {idea.target !== null ? ` · TP ${formatPrice(idea.target, info)}` : ""}
        </span>
      </div>
      {idea.legs.map((leg) => (
        <div key={leg.id} className="flex justify-between gap-2 text-muted">
          <span className="truncate">
            {oneTrade(idea.legs) ? "" : `L${leg.slot} `}
            {nameOf(leg.account) === leg.account ? leg.accountName : nameOf(leg.account)} {sizeText(leg)}
          </span>
          <span>
            {leg.status}
            {leg.fillPrice !== null ? ` @ ${formatPrice(leg.fillPrice, info)}` : ""}
          </span>
        </div>
      ))}
      {passes.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-line pt-1">
          {passes.map((p) => (
            <div key={p.account} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate" title={passHover(p, market, buffer)}>
                {p.held ? (
                  <span className="text-warn">
                    {p.name} · cannot pass today · {Math.round((p.consistency?.share ?? 0) * 100)}% rule
                  </span>
                ) : p.reached ? (
                  <>
                    <span className="text-gain">
                      {p.name} · at its {p.goal.label} mark
                    </span>
                    {passFlag(p) && <span className="text-warn">{passFlag(p)}</span>}
                  </>
                ) : p.price === null ? (
                  <span className="text-muted">
                    {p.name} · {formatMoney(p.needed)} to {p.goal.label}
                  </span>
                ) : (
                  <>
                    <span className={p.beyondTarget ? "text-muted" : ""}>
                      {p.goal.label === "pass" ? "Pass" : "Payout"} {formatPrice(p.price, market)}
                    </span>
                    <span className="text-muted">
                      {" "}
                      · {p.name} · {formatMoney(p.needed)} to go{p.beyondTarget ? " · past the target" : ""}
                    </span>
                    {passFlag(p) && <span className="text-warn">{passFlag(p)}</span>}
                  </>
                )}
              </span>
              {holding(p.account) &&
                idea.status !== "closing" &&
                (() => {
                  // Taking it out alone, or what stands in the way (passLine.ts closeBlock)
                  const block = closeBlock(idea, p.account);
                  // Held by the consistency rule: nothing to close at, so only taking it out by hand is offered
                  if (p.held) {
                    return block ? null : (
                      <button type="button" onClick={() => onCloseAccount(p)} className="shrink-0 rounded-md border border-line px-2 py-0.5 font-semibold hover:bg-surface-2">
                        Close
                      </button>
                    );
                  }
                  if (block?.kind === "others") {
                    return (
                      <span
                        className={`shrink-0 ${p.auto ? "text-warn" : "text-muted"}`}
                        title="It is the only account still in leg 1, and another account is in a position on a later leg. Leg 1 going flat ends the whole trade, so closing it would close them too. Flatten closes the trade."
                      >
                        {p.auto ? "will not close at its mark: " : ""}alone on leg 1
                      </span>
                    );
                  }
                  return (
                    <span className="flex shrink-0 items-center gap-2">
                      <label
                        className="flex items-center gap-1 text-muted"
                        title={
                          block?.kind === "ends"
                            ? "The engine closes it at its mark by itself, with no browser open. No other account is in a position, so that ends the trade: entries still resting are cancelled"
                            : "The engine closes this account by itself when the price reaches its mark, with no browser open"
                        }
                      >
                        <input type="checkbox" checked={p.auto} onChange={(e) => onAutoPass(p, e.target.checked, block?.kind === "ends")} />
                        {block?.kind === "ends" ? "at mark · ends the trade" : "at mark"}
                      </label>
                      {!block && (
                        <button type="button" onClick={() => onCloseAccount(p)} className="rounded-md border border-line px-2 py-0.5 font-semibold hover:bg-surface-2">
                          Close
                        </button>
                      )}
                    </span>
                  );
                })()}
            </div>
          ))}
          <label className="flex items-center gap-1 text-muted">
            Buffer past the mark $
            <input
              type="number"
              min={0}
              step={5}
              value={buffer}
              onChange={(e) => onBuffer(Math.max(0, Number(e.target.value) || 0))}
              className="w-14 rounded-md border border-line bg-surface px-1 py-0.5 font-mono text-xs"
            />
          </label>
        </div>
      )}
      {idea.warnings.map((w, i) => (
        <p key={i} className="text-warn">
          {w}
        </p>
      ))}
      <div className="flex gap-2">
        {unfilled && (
          <button type="button" onClick={onCancel} className="rounded-md border border-line px-2 py-1 font-semibold hover:bg-surface-2">
            Cancel unfilled
          </button>
        )}
        {idea.status !== "closing" && (
          <button type="button" onClick={onFlatten} className="rounded-md border border-loss px-2 py-1 font-semibold text-loss">
            Flatten
          </button>
        )}
      </div>
    </div>
  );
}
