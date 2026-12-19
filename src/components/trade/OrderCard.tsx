"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PositionBox } from "@/components/chart/positionBox";
import type { BrokerState, Order } from "@/lib/broker/types";
import { formatMoney } from "@/lib/journal/stats";
import { formatPrice, type SymbolInfo } from "@/lib/market/symbols";
import { rName, TARGET_R_CHOICES, type PlanStats } from "@/lib/trading/positionPlan";
import type { LiveAccount } from "@/lib/trading/live";
import type { AddSize } from "@/lib/trading/scaling";
import type { BetterContract } from "@/lib/trading/oneSize";
import { followerSizes } from "@/lib/copy/client";
import { NewsWarning } from "@/components/chart/NewsParts";
import { RuleNotice, type RuleRead } from "./ruleWatch";
import { useFeedStatus } from "@/lib/market/feedStatus";
import { MINI_OF } from "@/lib/risksync/sizing";

// The Trade page's order card: the account and its day, the risk and target, Long and Short (a box to confirm, or with
// one-click an order at once), the box as an order with one button that places it, and the orders resting here.
//
// Only what the chart does not already say (2 Dec 2026, trade management stage 4): the box's prices, dollars and R are
// on its lines, and an open trade's figures, Flatten and its stop moves are on the bar under the chart.

export interface BoxOrder {
  box: PositionBox;
  qty: number;
  stats: PlanStats;
  /** "limit" or "stop" for a resting entry, by where it sits against the price; "market" when taken at market */
  type: "market" | "limit" | "stop";
  /** The most contracts it may take: the account's limit, or for an add what the risk leaves */
  most?: number;
  /** An add to the open trade: what it holds, and the whole trade's risk at the stop */
  add?: AddSize & { held: number };
  /** Held to the account's firm limit, this many contracts */
  capped?: number;
  /** The market's micro or mini that fits the risk better (oneSize.ts), to switch the chart to */
  better?: BetterContract | null;
}

/** What Long or Short would send now with one-click on, or why it can't */
export type QuickOrder = BoxOrder | { why: string } | null;

interface Props {
  info: SymbolInfo;
  state: BrokerState;
  order: BoxOrder | null;
  risk: number;
  /** A real account with a risk of its own: the default, and putting it back on the default */
  ownRisk?: { default: number; onDefault(): void } | null;
  /** The R a new box's target starts at */
  targetR: number;
  busy: boolean;
  error: string | null;
  /** The day's closed result against its loss limit */
  day: { today: number; limit: number; block: string | null };
  /** The journal rule a new trade would go against now, and letting this one through */
  rule?: RuleRead | null;
  /** With one-click on and no box out: what Long and Short would send now */
  quick: { long: QuickOrder; short: QuickOrder } | null;
  sound: boolean;
  onSound(on: boolean): void;
  onLossLimit(limit: number): void;
  onNew(side: "long" | "short"): void;
  onMarket(market: boolean): void;
  onRisk(risk: number): void;
  /** Dollars over the risk a trade may take to come closest to it */
  buffer: number;
  onBuffer(buffer: number): void;
  /** Puts the chart on this market, the box kept */
  onSwitch(symbol: string): void;
  onTargetR(r: number): void;
  onPlace(): void;
  onRemove(): void;
  onCancel(orderId: string): void;
  /** The account's part in copy trading now: leading (its trades go to these followers) or following another */
  copy?: { role: "leader"; followers: { name: string; ratio: number; max: number }[] } | { role: "follower"; leader: string } | null;
  /** The account traded: paper, or one of the trader's real accounts */
  account: {
    key: string;
    real: LiveAccount | null;
    accounts: LiveAccount[];
    /** LIVE_TRADING=on in .env.local */
    enabled: boolean;
    oneClick: boolean;
    onPick(key: string): void;
    onOneClick(on: boolean): void;
  };
}

/** The account picker's last choice: off to the Accounts page, where real accounts are added */
const ADD = "add-account";

const TYPE_NAME = { market: "market", limit: "limit", stop: "stop" } as const;

/** "Buy 3 MNQ limit 21,230.00", "Sell 2 MES at market" */
export function orderWords(info: SymbolInfo, order: BoxOrder): string {
  const verb = order.add ? "Add" : order.box.side === "long" ? "Buy" : "Sell";
  const what = `${verb}${order.qty > 0 ? ` ${order.qty}` : ""} ${info.symbol}`;
  return order.type === "market" ? `${what} at market` : `${what} ${TYPE_NAME[order.type]} ${formatPrice(order.box.entry, info)}`;
}

export function OrderCard(props: Props) {
  const { info, state, order, account } = props;
  const router = useRouter();
  const real = account.real;
  // A real account on generated prices: the server refuses a new trade, and the card says so before the press
  const simulated = useFeedStatus().state === "simulated";
  const balance = real ? real.balance : state.startingBalance + state.realizedPnl;
  const position = state.positions[info.symbol];
  const resting = state.orders.filter((o) => o.symbol === info.symbol && o.status === "working" && o.role === "entry");

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3 text-[13px]">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <select
            aria-label="Account"
            value={account.key}
            onChange={(event) => (event.target.value === ADD ? router.push("/accounts") : account.onPick(event.target.value))}
            className={`min-w-0 flex-1 truncate rounded-md border bg-surface px-1.5 py-1 font-medium ${real ? "border-loss text-loss" : "border-line"}`}
          >
            <option value="paper">Paper account</option>
            {account.accounts.map((a) => (
              <option key={a.key} value={a.key} disabled={!a.canTrade}>
                {a.name} · {a.platform}
                {a.canTrade ? "" : " · can't trade now"}
              </option>
            ))}
            <option value={ADD}>+ Add Topstep, Lucid or Tradeify…</option>
          </select>
          <span className="tabular font-mono text-muted">{balance === null ? "—" : formatMoney(balance)}</span>
        </div>
        {real && !account.enabled && (
          <p className="rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">
            Live trading is off, so nothing can be sent. Turn it on in <Link href="/settings" className="underline">Settings → Live trading</Link>: it opens the file to change.
          </p>
        )}
        {real && simulated && (
          <p className="rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">
            This chart is on simulated prices, not the market&apos;s, so no new trade is sent to a real account. Add your ProjectX key in{" "}
            <Link href="/settings" className="underline">Settings → Prices</Link> for live prices.
          </p>
        )}
        {props.copy && <CopyNote copy={props.copy} qty={order?.qty ?? null} />}
        {real && state.problem && <p className="text-xs text-loss">{state.problem}</p>}
        <DayLine {...props.day} onLimit={props.onLossLimit} />
        {props.day.block && <p className="rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">{props.day.block}</p>}
      </div>

      <div className="flex flex-col gap-1">
        <RiskRow risk={props.risk} targetR={order ? order.box.targetR : props.targetR} onRisk={props.onRisk} onTargetR={props.onTargetR} />
        <BufferRow risk={props.risk} buffer={props.buffer} onBuffer={props.onBuffer} />
        {real && (
          <p className="text-[11px] text-muted">
            {props.ownRisk ? (
              <>
                This account&apos;s own risk.{" "}
                <button type="button" onClick={props.ownRisk.onDefault} className="underline hover:text-text">
                  Use the default ({formatMoney(props.ownRisk.default)})
                </button>
              </>
            ) : (
              "The default risk: a figure typed here is kept for this account."
            )}
          </p>
        )}
      </div>
      <Toggles real={real !== null} oneClick={account.oneClick} sound={props.sound} onOneClick={account.onOneClick} onSound={props.onSound} />

      {order ? <BoxCard {...props} order={order} /> : <SideButtons {...props} held={position ? (position.qty > 0 ? "long" : "short") : null} />}
      {!order && props.error && <p className="text-xs text-loss">{props.error}</p>}

      {resting.length > 0 && (
        <div className="flex flex-col gap-1">
          <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted">Resting in {info.symbol}</h2>
          {resting.map((o) => (
            <RestingOrder key={o.id} info={info} order={o} onCancel={() => props.onCancel(o.id)} />
          ))}
        </div>
      )}

      <p className="mt-auto text-[11px] text-muted">
        {real ? `Real account on ${real.platform}: its stop and target rest at the broker; break-even and the trail run on this app's server.` : "Paper: nothing is sent to a broker."}
      </p>
    </div>
  );
}

/** Copy trading where the trade is placed: what the followers take, or that this account is a follower */
function CopyNote({ copy, qty }: { copy: NonNullable<Props["copy"]>; qty: number | null }) {
  if (copy.role === "follower") {
    return (
      <p className="rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">
        Following {copy.leader}: this account takes its trades. A trade placed here is not copied, and the copier may change it at the leader&apos;s next trade.
      </p>
    );
  }
  const sizes = qty ? followerSizes(copy.followers, qty) : null;
  return (
    <p className="flex items-center gap-1.5 rounded-md border border-gain px-2 py-1.5 text-xs" title={copy.followers.map((f) => `${f.name} ×${f.ratio}, max ${f.max}`).join("\n")}>
      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-gain-bg" />
      <span className="min-w-0">
        Copied to {copy.followers.length} account{copy.followers.length === 1 ? "" : "s"}
        <span className="text-muted">
          {" · "}
          {copy.followers.map((f, i) => (sizes ? `${sizes[i]}` : `×${f.ratio}`)).join(", ")}
          {sizes ? " contracts" : ""}
        </span>
      </span>
    </p>
  );
}

/** How far past the risk a trade may go to come closest to it, as each Risk-Sync account may */
function BufferRow({ risk, buffer, onBuffer }: { risk: number; buffer: number; onBuffer(buffer: number): void }) {
  const [text, setText] = useState(String(buffer));
  const [seen, setSeen] = useState(buffer);
  if (seen !== buffer) {
    setSeen(buffer);
    setText(String(buffer));
  }
  const commit = (raw: string) => {
    const next = Number(raw.replace(/[$,\s]/g, ""));
    if (Number.isFinite(next) && next >= 0) onBuffer(Math.round(next));
    else setText(String(buffer));
  };
  return (
    <label className="flex items-center gap-1 text-[11px] text-muted" title="Contracts are the count closest to your risk, never past risk + buffer">
      Closest to your risk, at most ${Math.round(risk + buffer).toLocaleString("en-US")} · buffer $
      <input
        aria-label="Buffer"
        inputMode="decimal"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={(event) => commit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        }}
        className="tabular w-10 rounded border border-line bg-transparent px-1 font-mono text-text outline-none"
      />
    </label>
  );
}

/** The risk a trade takes at its stop and the R its target is at, for boxes and one-click orders alike */
function RiskRow({ risk, targetR, onRisk, onTargetR }: { risk: number; targetR: number | null; onRisk(risk: number): void; onTargetR(r: number): void }) {
  const [text, setText] = useState(String(risk));
  const [seen, setSeen] = useState(risk);
  if (seen !== risk) {
    setSeen(risk);
    setText(String(risk));
  }
  const commit = (value: string) => {
    const next = Number(value.replace(/[$,\s]/g, ""));
    if (Number.isFinite(next) && next > 0) onRisk(Math.round(next));
    else setText(String(risk));
  };
  return (
    <div className="flex items-center gap-2">
      <label className="flex w-[104px] shrink-0 items-center rounded-md border border-line px-1.5" title="Dollars a trade risks at its stop">
        <span className="whitespace-nowrap text-muted">Risk $</span>
        <input
          aria-label="Risk"
          inputMode="numeric"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
          }}
          className="tabular w-full min-w-0 bg-transparent py-1 pl-0.5 font-mono outline-none"
        />
      </label>
      <div className="flex flex-1 items-center justify-end gap-1" role="group" aria-label="Target">
        {TARGET_R_CHOICES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={targetR === r}
            title={`Target at ${rName(r)}`}
            onClick={() => onTargetR(r)}
            className={`rounded-md px-1.5 py-0.5 font-mono text-xs ${targetR === r ? "bg-accent text-accent-text" : "border border-line text-muted hover:text-text"}`}
          >
            {rName(r)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Toggles({ real, oneClick, sound, onOneClick, onSound }: { real: boolean; oneClick: boolean; sound: boolean; onOneClick(on: boolean): void; onSound(on: boolean): void }) {
  const what = "Long and Short send a market order at once, its stop at the chart's usual distance, and an order picked on the chart is placed with no box to confirm.";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      <label className="flex items-center gap-1.5" title={real ? `${what} On a real account, until this page is closed or reloaded. A stop moved further away always asks.` : what}>
        <input type="checkbox" checked={oneClick} onChange={(event) => onOneClick(event.target.checked)} />
        One-click
        {oneClick && real && <span className="rounded bg-warn-bg px-1 text-warn">real</span>}
      </label>
      <label className="flex items-center gap-1.5" title="A short sound as a position opens, grows or closes: two rising notes out at a gain, two falling ones at a loss">
        <input type="checkbox" checked={sound} onChange={(event) => onSound(event.target.checked)} />
        Sound on fills
      </label>
    </div>
  );
}

function SideButtons(props: Props & { held: "long" | "short" | null }) {
  const { info, held, quick } = props;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-2">
        {(["long", "short"] as const).map((side) => {
          const against = held !== null && held !== side;
          const sent = quick?.[side] ?? null;
          const ready = sent && !("why" in sent) ? sent : null;
          const refused = sent && "why" in sent ? sent.why : (ready?.stats.problem ?? (ready && ready.qty < 1 ? "Too little risk for one contract at that stop" : null));
          const name = held === side ? "Add" : side === "long" ? (quick ? "Buy" : "Long") : quick ? "Sell" : "Short";
          const key = `⌥${side === "long" ? "L" : "S"}`;
          return (
            <button
              key={side}
              type="button"
              disabled={against || (quick !== null && (refused !== null || !ready || props.busy))}
              title={
                against
                  ? `You're ${held}: Reverse or Flatten to go ${side}`
                  : (refused ?? (ready ? `${orderWords(info, ready)} · ${key}` : held ? `Add to the trade, within your risk at its stop · ${key}` : key))
              }
              onClick={() => props.onNew(side)}
              className={`rounded-lg py-2.5 font-semibold disabled:opacity-30 ${side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
            >
              {name} {ready && ready.qty >= 1 ? `${ready.qty} ` : ""}
              {info.symbol}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted">{quick ? quickLine(info, quick, held) : "Drops a box at the price to set and confirm. Right-click the chart for any other price."}</p>
    </div>
  );
}

/** "One-click at market · stop 12.50 pts away · −$187", what one press sends, or why the trade's way can't add */
function quickLine(info: SymbolInfo, quick: NonNullable<Props["quick"]>, held: "long" | "short" | null): string {
  if (held) {
    const add = quick[held];
    const why = add === null ? null : "why" in add ? add.why : (add.stats.problem ?? (add.qty < 1 ? "No room left in your risk to add at the trade's stop." : null));
    if (why) return why;
  }
  const one = [quick.long, quick.short].find((q): q is BoxOrder => q !== null && !("why" in q) && q.qty >= 1 && !q.stats.problem);
  if (!one) return "One-click: at market, the stop at the chart's usual distance.";
  const away = Math.abs(one.box.entry - one.box.stop);
  return `One-click at market · stop ${formatPrice(away, info)} pts away ·\u00a0−\u2060${formatMoney(one.stats.risk)}`;
}

function BoxCard(props: Props & { order: BoxOrder }) {
  const { info, order, risk } = props;
  const { box, stats, qty } = order;
  const long = box.side === "long";
  // A rule holds a new trade only, never an add to the one on
  const rule = order.add ? null : props.rule;
  const canPlace = !stats.problem && qty >= 1 && !props.busy && !rule?.held;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-base font-semibold">
          {order.add ? "Add" : long ? "Long" : "Short"} {qty > 0 ? `${qty} ` : ""}
          {info.symbol}
        </span>
        <button type="button" onClick={props.onRemove} className="text-xs text-muted hover:text-text" title="Esc or Delete">
          Remove
        </button>
      </div>

      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label="Entry">
        <button type="button" aria-pressed={!box.market} onClick={() => props.onMarket(false)} className={`py-1.5 ${!box.market ? "bg-surface-2 font-semibold" : "text-muted"}`}>
          At the box
        </button>
        <button type="button" aria-pressed={box.market} onClick={() => props.onMarket(true)} className={`py-1.5 ${box.market ? "bg-surface-2 font-semibold" : "text-muted"}`}>
          Market
        </button>
      </div>

      {order.add && !order.add.block && (
        <p className="text-xs text-muted">
          With the {order.add.held} you hold, the whole trade risks{" "}
          <span className="tabular font-mono text-text">{formatMoney(order.add.totalRisk)}</span> of your {formatMoney(risk)} at the stop.
        </p>
      )}

      {order.capped !== undefined && (
        <p className="text-xs text-warn">
          Held to this account&apos;s firm limit of {order.capped} {info.symbol}, so it risks {formatMoney(stats.risk)}.
        </p>
      )}
      {order.better && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-2 py-1.5 text-xs">
          <span>
            {order.better.qty} {order.better.symbol} fits better: −{formatMoney(order.better.risk)}
            {MINI_OF[info.symbol] ? ", a third of the fees" : ""}
          </span>
          <button type="button" onClick={() => props.onSwitch(order.better!.symbol)} className="shrink-0 rounded-md bg-accent px-2 py-1 font-semibold text-accent-text">
            Trade {order.better.symbol}
          </button>
        </div>
      )}

      {(stats.problem || props.error) && <p className="text-xs text-loss">{props.error ?? stats.problem}</p>}
      <NewsWarning />
      <RuleNotice rule={rule} />

      {/* Kept at the panel's foot on a short window (11 Dec 2026) */}
      <div className="sticky bottom-0 z-10 bg-surface py-2">
        <button
          type="button"
          disabled={!canPlace}
          onClick={props.onPlace}
          title={`Enter · risk ${formatMoney(stats.risk)}, reward ${formatMoney(stats.reward)}`}
          className={`w-full rounded-lg py-2.5 font-semibold disabled:opacity-40 ${long ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
        >
          {props.busy ? "Placing…" : orderWords(info, order)}
        </button>
      </div>
      <p className="text-[11px] text-muted">Drag the box&apos;s lines on the chart to set the entry, stop and target.</p>
    </div>
  );
}

function RestingOrder({ info, order, onCancel }: { info: SymbolInfo; order: Order; onCancel(): void }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="flex-1">
        {order.side === "buy" ? "Buy" : "Sell"} {order.type} {order.qty} @{" "}
        <span className="tabular font-mono">{order.price !== undefined ? formatPrice(order.price, info) : "market"}</span>
      </span>
      <button type="button" onClick={onCancel} className="text-muted hover:text-text">
        Cancel
      </button>
    </div>
  );
}

/** Today's closed result against the loss limit, the limit typed in place; never raised on a day it was reached */
function DayLine({ today, limit, block, onLimit }: { today: number; limit: number; block: string | null; onLimit(limit: number): void }) {
  const [text, setText] = useState(String(limit));
  const [refused, setRefused] = useState(false);
  const commit = (value: string) => {
    const next = Math.round(Number(value.replace(/[$,\s]/g, "")));
    if (!Number.isFinite(next) || next < 0) return setText(String(limit));
    if (block && next > limit) {
      setRefused(true);
      return setText(String(limit));
    }
    setRefused(false);
    onLimit(next);
  };
  const share = limit > 0 && today < 0 ? -today / limit : 0;
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted">
          Today{" "}
          <span className={`tabular font-mono ${today < 0 ? (share >= 0.6 ? "text-warn" : "text-loss") : today > 0 ? "text-gain" : "text-text"}`}>{formatMoney(today, true)}</span>
        </span>
        <label className="flex items-center gap-1 text-muted">
          Loss limit $
          <input
            aria-label="Loss limit a day"
            inputMode="numeric"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onBlur={(event) => commit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            }}
            className="tabular w-14 rounded border border-line bg-transparent px-1 font-mono text-text outline-none"
          />
        </label>
      </div>
      {refused && <span className="text-warn">The limit can&apos;t be raised on a day it was reached.</span>}
    </div>
  );
}
