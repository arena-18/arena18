"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney } from "@/lib/journal/stats";
import type { SymbolInfo } from "@/lib/market/symbols";
import { minisOn } from "@/lib/risksync/boxArm";
import { legCountOf, type RiskGroup } from "@/lib/risksync/client";
import { addable, legPlace, makeLead, membersOf, moveAccount, moveAll, whyMissing } from "@/lib/risksync/groupEdit";
import { MINI_OF, RISK_STYLE_NAMES, RISK_STYLES, type RiskStyle } from "@/lib/risksync/sizing";
import { TradovateSignIn } from "@/components/accounts/TradovateSignIn";

// The accounts a trade goes to (15 Dec 2026, the trader: copy trading was set up on the Accounts page and Risk-Sync on
// the Trade page, an account copied one way took its leader's contracts and one copied the other way its own dollars;
// it has to be simple and clear on what each account is risking). One list: every account on it
// takes the trade, sized to the dollars in its own row; the first leads. Two switches, both off to begin with:
// Risk-Sync, which shows the list as legs (accounts on leg 2 go in deeper), and copying trades placed in the broker's
// own platform (the mirror, kept in step with the list by the card). It edits the group the engine arms (RiskGroup).

const fieldClass = "w-full rounded-md border border-line bg-surface px-2 py-1 font-mono text-xs";

interface Listed {
  key: string;
  name: string;
  platform?: string;
}

interface Props {
  group: RiskGroup;
  /** The accounts that can trade now */
  pool: readonly Listed[];
  venue: "live" | "paper";
  /** The Tradovate logins signed in, to say why a group account is missing */
  logins: readonly string[];
  /** Each account's limit before its own: its firm's for this market */
  firmMax: Record<string, { maxContracts?: number | null } | undefined>;
  info: SymbolInfo;
  nameOf(key: string): string;
  update(change: (group: RiskGroup) => RiskGroup): void;
  /** Copying trades placed in the broker's own platform, from this list; null where there is none (paper) */
  mirror?: {
    on: boolean;
    busy: boolean;
    /** Why it cannot be switched on now */
    disabled: string | null;
    lead: string;
    followers: { name: string; ratio: number }[];
    onToggle(on: boolean): void;
  } | null;
}

export function LegAccounts({ group, pool, venue, logins, firmMax, info, nameOf, update, mirror = null }: Props) {
  const [third, setThird] = useState(false);
  // Risk-Sync: on while leg 2 or 3 holds an account, or once switched on here to add one
  const [legsOpen, setLegsOpen] = useState(false);
  const sync = legsOpen || !!group.slots[1].primary || !!group.slots[2].primary;
  const [more, setMore] = useState(false);
  const count = legCountOf(group);
  const keys = pool.map((a) => a.key);
  const listed = (key: string) => keys.includes(key);
  /** Leg 3 switched off with accounts still on it (a group from before): they sit out until it is used again */
  const parked = group.legs === 2 && !!group.slots[2].primary;
  const legs = sync ? [1, 2, ...(group.slots[2].primary || third ? [3] : [])] : [1];

  /** An account on a leg at its end, or off every leg; its name kept for when it is signed out */
  const put = (key: string, leg: number | null) =>
    update((g) => ({ ...g, slots: moveAccount(g.slots, key, leg), names: { ...g.names, [key]: nameOf(key) } }));
  const setOwn = (key: string, patch: { risk?: number | null; maxContracts?: number | null }) =>
    update((g) => {
      const next = { ...g.accounts[key] };
      for (const [field, value] of Object.entries(patch) as ["risk" | "maxContracts", number | null | undefined][]) {
        if (value === undefined) continue;
        if (value === null) delete next[field];
        else next[field] = value;
      }
      const accounts = { ...g.accounts, [key]: next };
      if (Object.keys(next).length === 0) delete accounts[key];
      return { ...g, accounts };
    });
  /** Risk-Sync off: every account back on the one list, taking the same trade */
  const plain = () => {
    setLegsOpen(false);
    setThird(false);
    update((g) => ({ ...g, slots: moveAll(moveAll(g.slots, membersOf(g.slots[1]), 1), membersOf(g.slots[2]), 1), legs: undefined }));
  };
  const dropThird = () => {
    setThird(false);
    update((g) => ({ ...g, slots: membersOf(g.slots[2]).reduce((slots, key) => moveAccount(slots, key, null), g.slots), legs: undefined }));
  };

  return (
    <div className="flex flex-col gap-3">
      {legs.map((leg) => {
        const members = membersOf(group.slots[leg - 1]);
        const off = leg === 3 && parked;
        const options = addable(group.slots, keys, leg);
        return (
          <div key={leg} className={`flex flex-col ${off ? "opacity-60" : ""}`} role="group" aria-label={`Leg ${leg}'s accounts`}>
            {sync && <div className="flex items-baseline gap-2 pb-1">
              <span className="font-mono font-semibold">L{leg}</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted">
                {off ? "switched off: its accounts sit out" : legPlace(leg, leg === 3 ? 3 : count)}
              </span>
              {leg === 3 &&
                (off ? (
                  <button type="button" onClick={() => update((g) => ({ ...g, legs: undefined }))} className="text-[11px] font-medium text-accent hover:underline">
                    Use it
                  </button>
                ) : (
                  <button type="button" onClick={dropThird} className="text-[11px] text-muted hover:text-loss" title="Takes leg 3's accounts off; leg 2 goes back to halfway">
                    Remove leg
                  </button>
                ))}
            </div>}
            {members.map((key, i) => {
              const here = listed(key);
              return (
                <div key={key} className={`flex items-center gap-1.5 border-line py-1.5 ${sync || i > 0 ? "border-t" : ""}`}>
                  <span className={`min-w-0 flex-1 truncate ${here ? "" : "text-muted"}`} title={`${nameOf(key)}${pool.find((a) => a.key === key)?.platform ? ` · ${pool.find((a) => a.key === key)!.platform}` : ""}`}>
                    {nameOf(key)}
                    {!here && <span className="text-warn"> · {venue === "live" && whyMissing(key, logins) === "signed-out" ? "signed out" : "not listed now"}</span>}
                  </span>
                  {i === 0 ? (
                    <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent" title={sync ? "Leads this leg: the leg follows its fills" : "Leads: the trade follows its fills"}>
                      leads
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => update((g) => ({ ...g, slots: makeLead(g.slots, key) }))}
                      className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-muted hover:text-text"
                      title={`Takes ${sync ? `leg ${leg}'s` : "the"} trade at its own risk · click to make it the lead`}
                      aria-label={`${nameOf(key)} copies. Make it the lead`}
                    >
                      copies
                    </button>
                  )}
                  <span className="w-[4.25rem] shrink-0">
                    <OptionalField
                      label="$"
                      title="What this account risks a trade. Type its own; cleared, it takes the usual risk below"
                      value={group.accounts[key]?.risk}
                      placeholder={String(group.riskPerAccount)}
                      fallback={group.riskPerAccount}
                      onChange={(risk) => setOwn(key, { risk })}
                    />
                  </span>
                  <button type="button" onClick={() => put(key, null)} className="shrink-0 px-0.5 text-muted hover:text-loss" aria-label={`Take ${nameOf(key)} off${sync ? ` leg ${leg}` : ""}`} title={sync ? "Take it off this leg" : "Take it off the list"}>
                    ×
                  </button>
                </div>
              );
            })}
            {!off && options.length > 0 && (
              <select
                value=""
                onChange={(e) => e.target.value && put(e.target.value, leg)}
                aria-label={`Add an account to leg ${leg}`}
                className="mt-0.5 w-full cursor-pointer border-t border-line bg-transparent py-1.5 text-[11px] font-medium text-accent"
              >
                <option value="">
                  {sync ? `+ Add an account to L${leg}${members.length ? ": it copies this leg" : ""}` : members.length ? "+ Add an account: it copies the trade at its own risk" : "+ Add your first account"}
                </option>
                {options.map((a) => (
                  <option key={a.key} value={a.key}>
                    {nameOf(a.key)}
                    {a.from !== null ? ` (moves from L${a.from})` : ""}
                  </option>
                ))}
              </select>
            )}
            {!off && leg === 1 && !members.length && options.length === 0 && (
              <p className="py-1.5 text-[11px] text-muted">
                No account to add yet.{" "}
                <Link href="/accounts" className="font-semibold text-text underline">
                  Connect one on the Accounts page
                </Link>
                .
              </p>
            )}
            {!members.length && leg === 2 && <p className="border-t border-line pt-1.5 text-[11px] text-muted">Empty: until an account is here, every account takes leg 1&apos;s trade.</p>}
            {!members.length && leg === 3 && <p className="border-t border-line pt-1.5 text-[11px] text-muted">With an account here, leg 2 moves to a third of the way.</p>}
          </div>
        );
      })}

      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        <label className="flex items-start gap-2" title="One idea across legs: leg 1 at your entry, leg 2 deeper toward the stop on its own accounts">
          <input type="checkbox" checked={sync} onChange={(e) => (e.target.checked ? setLegsOpen(true) : plain())} className="mt-0.5" />
          <span>
            Risk-Sync
            <span className="block text-[11px] text-muted">{sync ? "Accounts on leg 2 go in only if price comes back for them." : "Split the idea across legs of accounts. Off: every account takes the same trade."}</span>
          </span>
        </label>
        {/* Copying trades placed outside the app sits under More options (15 Dec 2026, the trader: beside Risk-Sync it
            read as part of the setup and confused it). While it is on, one line here says so */}
        {mirror?.on && (
          <p className="flex items-baseline justify-between gap-2 text-[11px] text-muted">
            <span>Also copying trades placed outside the app</span>
            <button type="button" disabled={mirror.busy} onClick={() => mirror.onToggle(false)} className="font-semibold text-text underline disabled:opacity-40">
              Stop
            </button>
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        {sync && !legs.includes(3) && (
          <button type="button" onClick={() => setThird(true)} className="font-medium text-muted hover:text-text">
            + A third leg
          </button>
        )}
        <button type="button" onClick={() => setMore(!more)} aria-expanded={more} className="ml-auto font-medium text-muted hover:text-text">
          {more ? "Fewer options ▾" : "More options ▸"}
        </button>
      </div>

      {more && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-3 gap-2">
            <NumberField label="Risk an account" value={group.riskPerAccount} onChange={(riskPerAccount) => riskPerAccount > 0 && update((g) => ({ ...g, riskPerAccount }))} />
            <NumberField label="Buffer" value={group.buffer} onChange={(buffer) => buffer >= 0 && update((g) => ({ ...g, buffer }))} />
            <NumberField label="Max, firm unknown" value={group.maxContracts ?? 0} onChange={(max) => update((g) => ({ ...g, maxContracts: max >= 1 ? Math.floor(max) : null }))} />
          </div>
          <p className="text-[11px] text-muted">Risk an account is what each takes unless its row says otherwise.</p>
          {legs.some((leg) => membersOf(group.slots[leg - 1]).length > 0) && (
            <div className="flex flex-col gap-1">
              <span className="text-muted">Most contracts, by account</span>
              {legs
                .flatMap((leg) => membersOf(group.slots[leg - 1]))
                .map((key) => (
                  <div key={key} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{nameOf(key)}</span>
                    <span className="w-20 shrink-0">
                      <OptionalField
                        label="max"
                        title="The most contracts this account takes; empty takes its firm's limit, else the group's"
                        value={group.accounts[key]?.maxContracts}
                        placeholder={String(firmMax[key]?.maxContracts ?? group.maxContracts ?? "none")}
                        whole
                        onChange={(maxContracts) => setOwn(key, { maxContracts })}
                      />
                    </span>
                  </div>
                ))}
            </div>
          )}
          {!!group.slots[1].primary && (
            <label className="flex flex-col gap-1">
              <span className="text-muted">How the legs are sized</span>
              <select value={group.style ?? "building"} onChange={(e) => update((g) => ({ ...g, style: e.target.value as RiskStyle }))} className={fieldClass}>
                {RISK_STYLES.map((s) => (
                  <option key={s} value={s}>
                    {RISK_STYLE_NAMES[s]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {MINI_OF[info.symbol] && (
            <label className="flex items-start gap-2" title="Same prices and ticks, ten micros to one mini">
              <input type="checkbox" checked={minisOn(group)} onChange={(e) => update((g) => ({ ...g, minis: e.target.checked }))} className="mt-0.5" />
              <span>
                Use {MINI_OF[info.symbol]} when it fits the risk and saves fees
                <span className="block text-muted">
                  An account takes {MINI_OF[info.symbol]} when it lands within the buffer of its risk ({formatMoney(group.riskPerAccount - group.buffer)} to{" "}
                  {formatMoney(group.riskPerAccount + group.buffer)}), as one costs about 3 {info.symbol} in fees. Else the {info.symbol} closest to its risk.
                </span>
              </span>
            </label>
          )}
          {mirror && (
            <div className="flex flex-col gap-1 border-t border-line pt-2">
              <span className="text-muted">Trades placed outside this app</span>
              <label className={`flex items-start gap-2 ${mirror.disabled && !mirror.on ? "opacity-60" : ""}`}>
                <input type="checkbox" checked={mirror.on} disabled={mirror.busy || (!!mirror.disabled && !mirror.on)} onChange={(e) => mirror.onToggle(e.target.checked)} className="mt-0.5" />
                <span>
                  Copy them to the other accounts too
                  <span className="block text-[11px] text-muted">
                    {mirror.on
                      ? `${mirror.followers.map((f) => `${f.name} ×${f.ratio}`).join(", ")} of ${mirror.lead}'s contracts, from the dollars above. Approximate: the app cannot see your stop there.${sync ? " Leg 2's accounts take only trades armed here." : ""}`
                      : (mirror.disabled ?? `Only for trades you place in TopstepX or Tradovate itself${mirror.lead ? `, on ${mirror.lead}` : ""}. Trades you arm here already go to every account, so most people leave this off.`)}
                  </span>
                </span>
              </label>
            </div>
          )}
          {venue === "live" && (
            <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-line p-2">
              <span className="font-semibold">{pool.length ? "Connect another account" : "Connect your accounts"}</span>
              <TradovateSignIn compact />
              {!pool.some((a) => a.key.startsWith("topstepx:")) && (
                <p className="text-muted">
                  Topstep accounts come with your ProjectX key, in <Link href="/settings" className="underline">Settings</Link>.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A number of an account's own, empty for the group's */
function OptionalField(props: {
  label: string;
  title: string;
  value: number | undefined;
  placeholder: string;
  whole?: boolean;
  /** Shown as the field's own figure while it has none: a row always says its dollars (15 Dec 2026), never an empty box */
  fallback?: number;
  onChange(value: number | null): void;
}) {
  const shown = props.value === undefined ? (props.fallback === undefined ? "" : String(props.fallback)) : String(props.value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  return (
    <label className="flex items-center gap-1 text-[11px] text-muted" title={props.title}>
      {props.label}
      <input
        inputMode="decimal"
        value={text}
        placeholder={props.placeholder}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const raw = e.currentTarget.value.replace(/[$,\s]/g, "");
          if (raw === "") {
            setText(shown);
            return props.onChange(null);
          }
          const n = Number(raw);
          if (!Number.isFinite(n) || n <= 0) return setText(shown);
          const next = props.whole ? Math.max(1, Math.floor(n)) : Math.round(n);
          // Left as the usual figure: not made its own
          if (props.value === undefined && next === props.fallback) return setText(shown);
          props.onChange(next);
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className={`${fieldClass} ${props.value === undefined ? "" : "border-accent text-text"}`}
      />
    </label>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange(value: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="flex flex-col gap-1">
      <span className="text-muted">{label}</span>
      <input
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => {
          const n = Number(e.currentTarget.value.replace(/[$,\s]/g, ""));
          if (Number.isFinite(n)) onChange(n);
          else setText(String(value));
        }}
        className={fieldClass}
      />
    </label>
  );
}
