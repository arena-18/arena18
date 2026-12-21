"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { rName, TARGET_R_CHOICES } from "@/lib/trading/positionPlan";

// The order strip at the foot of the chart (16 Dec 2026: a trade could not be armed with the right panel
// collapsed): everything a trade needs from plan to exit, with the panel away. It is always there and always the same
// height, so the chart never resizes and its buttons never move under the pointer. Three states:
// - nothing on: what a trade would risk and where, and Long and Short;
// - a box on the chart: its contracts, how it enters, its target, what it risks, and the one button that sends it;
// - a trade on: where it stands, its stop to break-even, its target, contracts off, contracts on, and Flatten.
// The trade always comes first; a box planned while one is on is an add, and takes the strip until it is sent or removed.
// The same strip runs one account, an idea across several, the replay and the backtest.

export interface StripButton {
  label: string;
  /** What it does and its key, on hover */
  title: string;
  /** Why it cannot be pressed now, in place of the title */
  block?: string | null;
  on?: boolean;
  act(): void;
}

export interface StripIdle {
  kind: "idle";
  /** The account and what a trade risks: "Paper · $200 · 1.5R"; a press opens the panel */
  lead: string;
  onLead?(): void;
  /** Why no trade can be planned now */
  block?: string | null;
  /** One of the trader's own rules a new trade would go against now, else the one thing written for today */
  say?: { text: string; warn: boolean } | null;
  /** With one-click on: what Long and Short send at once */
  quick?: { long: string | null; short: string | null } | null;
  /** Entries resting in this market, and taking them down */
  resting?: { text: string; onCancel(): void } | null;
  onNew(side: "long" | "short"): void;
}

export interface StripPlan {
  kind: "plan";
  side: "long" | "short";
  /** "Long MNQ", "Add to long MNQ" */
  title: string;
  /** Contracts and changing them; left out where each account has its own */
  qty?: { n: number; onLess: (() => void) | null; onMore: (() => void) | null; own: boolean; onOwn(): void };
  market: boolean;
  onMarket(market: boolean): void;
  targetR: number | null;
  onTargetR(r: number): void;
  /** What it loses and makes: "−$200", "+$300" */
  risk: string;
  reward: string;
  /** The risk is over what was set */
  over?: boolean;
  block: string | null;
  /** One of the trader's own rules this would go against; held until it is let through */
  rule?: { text: string; held: boolean; onAnyway(): void } | null;
  /** The button: "Buy 2 MNQ limit 32,177.25" */
  action: string;
  busy?: boolean;
  onPlace(): void;
  onRemove(): void;
  more?: ReactNode;
}

export interface StripTrade {
  kind: "trade";
  side: "long" | "short";
  /** "LONG 2 MNQ" */
  title: string;
  r: number | null;
  dollars: string | null;
  /** On hover: every account's dollars */
  hover?: string;
  /**
   * A trade with legs: where each stands and the stop, always there ("L1 in · L2 cancelled 10:39 · stop 7,400.75"),
   * the same in sentences on hover, and marked while a leg has been cancelled
   */
  standing?: { text: string; detail: string; warn: boolean } | null;
  stops: StripButton[];
  targets: StripButton[];
  outs: StripButton[];
  add?: StripButton | null;
  /** The menu's button: "More", or what runs by itself ("BE at 1R") */
  moreLabel: string;
  more: ReactNode;
  flatten: StripButton;
}

export type StripState = StripIdle | StripPlan | StripTrade;

const button = "flex h-7 shrink-0 items-center justify-center rounded-md border px-2 font-mono text-[11px] disabled:cursor-not-allowed disabled:opacity-35";

function Small({ b, wide }: { b: StripButton; wide?: boolean }) {
  return (
    <button
      type="button"
      disabled={!!b.block}
      title={b.block ?? b.title}
      aria-pressed={b.on}
      onClick={b.act}
      className={`${button} ${wide ? "" : "min-w-8"} ${b.on ? "border-accent bg-accent text-accent-text" : "border-line hover:border-text disabled:hover:border-line"}`}
    >
      {b.label}
    </button>
  );
}

function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={name}>
      <span className="mr-0.5 text-[11px] text-muted @max-[640px]:hidden">{name}</span>
      {children}
    </div>
  );
}

/** A row of choices in the More menu */
export function StripChoices({ name, hint, choices }: { name: string; hint?: string; choices: StripButton[] }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-muted">
        {name}
        {hint ? ` · ${hint}` : ""}
      </span>
      <div className="flex flex-wrap gap-1">
        {choices.map((c) => (
          <Small key={c.label} b={c} wide />
        ))}
      </div>
    </div>
  );
}

function More({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const self = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!self.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div ref={self} className="relative shrink-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${button} gap-1 border-line hover:border-text`}>
        {label}
        <span aria-hidden className="text-muted">
          ▴
        </span>
      </button>
      {open && <div className="absolute bottom-full right-0 z-40 mb-2 flex w-64 flex-col gap-3 rounded-lg border border-line bg-surface p-3 text-xs shadow-xl">{children}</div>}
    </div>
  );
}

/** The scrolling part: a row of its own on a phone */
const middle = "flex min-w-0 flex-1 items-center gap-3 overflow-x-auto no-scrollbar @max-[520px]:flex-[1_0_100%]";

const main = "flex h-7 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 text-xs font-semibold";

function Parts({ state }: { state: StripState }) {
  if (state.kind === "idle") {
    return (
      <>
        <div className={middle}>
          <button type="button" onClick={state.onLead} disabled={!state.onLead} title="Account, risk and settings · T" className="min-w-0 truncate rounded-md px-1 py-1 text-muted enabled:hover:text-text">
            {state.lead}
          </button>
          {state.resting && (
            <span className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
              {state.resting.text}
              <button type="button" onClick={state.resting.onCancel} title="Takes the resting entry down · Shift+C" className={`${button} border-line hover:border-text`}>
                Cancel
              </button>
            </span>
          )}
          {state.block && <span className="truncate text-warn">{state.block}</span>}
          {!state.block && state.say && (
            <span className={`min-w-0 truncate ${state.say.warn ? "text-warn" : "text-muted"}`} title={state.say.text}>
              {state.say.text}
            </span>
          )}
        </div>
        {(["long", "short"] as const).map((side) => {
          const quick = state.quick?.[side] ?? null;
          return (
            <button
              key={side}
              type="button"
              disabled={!!state.block || (!!state.quick && !quick)}
              onClick={() => state.onNew(side)}
              title={state.block ?? (quick ? `One-click: ${quick}, sent at once` : `A box at the price to set and send · ⌥${side === "long" ? "L" : "S"}`)}
              className={`${main} min-w-20 disabled:opacity-35 ${side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
            >
              {quick ?? (side === "long" ? "Long" : "Short")}
            </button>
          );
        })}
      </>
    );
  }

  if (state.kind === "plan") {
    const { qty } = state;
    return (
      <>
        <div className={middle}>
          <span className="shrink-0 text-[13px] font-semibold">{state.title}</span>
          {qty && qty.n > 0 && (
            <div className="flex shrink-0 items-center rounded-md border border-line" role="group" aria-label="Contracts">
              <button type="button" aria-label="One contract fewer" disabled={!qty.onLess} onClick={() => qty.onLess?.()} className="h-[26px] w-6 text-muted hover:text-text disabled:opacity-35">
                −
              </button>
              <button
                type="button"
                onClick={qty.onOwn}
                disabled={!qty.own}
                title={qty.own ? "Your own size · press for the size your risk gives" : "The size your risk gives at this stop"}
                className={`tabular min-w-6 text-center font-mono text-xs font-semibold ${qty.own ? "underline decoration-dotted underline-offset-2" : ""}`}
              >
                {qty.n}
              </button>
              <button type="button" aria-label="One contract more" disabled={!qty.onMore} onClick={() => qty.onMore?.()} className="h-[26px] w-6 text-muted hover:text-text disabled:opacity-35">
                +
              </button>
            </div>
          )}
          <div className="flex shrink-0 gap-1" role="group" aria-label="Entry">
            <Small wide b={{ label: "Market", title: "In at the price now", on: state.market, act: () => state.onMarket(true) }} />
            <Small wide b={{ label: "At entry", title: "Rests at the box's entry: drag it on the chart", on: !state.market, act: () => state.onMarket(false) }} />
          </div>
          <Group name="Target">
            {TARGET_R_CHOICES.map((r) => (
              <Small key={r} b={{ label: rName(r), title: `Target at ${rName(r)}`, on: state.targetR === r, act: () => state.onTargetR(r) }} />
            ))}
          </Group>
          <span className="tabular shrink-0 font-mono text-[11px]">
            <span className={state.over ? "text-warn" : "text-loss"}>{state.risk}</span>
            <span className="text-muted"> · </span>
            <span className="text-gain">{state.reward}</span>
          </span>
          {state.block && (
            <span className="min-w-0 truncate text-warn" title={state.block}>
              {state.block}
            </span>
          )}
          {!state.block && state.rule && (
            <span className="min-w-0 truncate text-warn" title={state.rule.text}>
              {state.rule.text}
            </span>
          )}
        </div>
        {!state.block && state.rule?.held && (
          <button type="button" onClick={state.rule.onAnyway} title="Lets this one trade through" className={`${button} border-warn text-warn hover:bg-warn-bg`}>
            Place it anyway
          </button>
        )}
        {state.more && <More label="More">{state.more}</More>}
        <button type="button" onClick={state.onRemove} title="Takes the box away · Esc" aria-label="Remove the box" className="h-7 w-6 shrink-0 text-base leading-none text-muted hover:text-text">
          ×
        </button>
        <button
          type="button"
          disabled={!!state.block || state.rule?.held || state.busy}
          onClick={state.onPlace}
          title={state.block ?? "Enter"}
          className={`${main} min-w-40 disabled:opacity-35 ${state.side === "long" ? "bg-gain-bg text-on-gain" : "bg-loss-bg text-on-loss"}`}
        >
          {state.action}
          <span aria-hidden className="opacity-70 @max-[640px]:hidden">
            ⏎
          </span>
        </button>
      </>
    );
  }

  const { r } = state;
  return (
    <>
      <div className={middle}>
        {/* Wide enough for any result, so the buttons after it stay put as it changes */}
        <span className="tabular flex min-w-[15.5rem] shrink-0 items-baseline gap-2 font-mono @max-[640px]:min-w-0" title={state.hover}>
          <span className="text-xs font-semibold">{state.title}</span>
          {r !== null && (
            <span className={`text-[13px] font-semibold ${r >= 0 ? "text-gain" : "text-loss"}`}>
              {r >= 0 ? "+" : "−"}
              {Math.abs(r).toFixed(2)}R
            </span>
          )}
          {state.dollars && <span className="text-[11px] text-muted">{state.dollars}</span>}
        </span>
        <Group name="Stop">
          {state.stops.map((b) => (
            <Small key={b.label} b={b} />
          ))}
        </Group>
        <Group name="Target">
          {state.targets.map((b) => (
            <Small key={b.label} b={b} />
          ))}
        </Group>
        <Group name="Take off">
          {state.outs.map((b) => (
            <Small key={b.label} b={b} />
          ))}
        </Group>
        {state.add && <Small wide b={state.add} />}
        {state.standing && (
          <span role="status" title={state.standing.detail} className={`shrink-0 whitespace-nowrap font-mono text-[11px] ${state.standing.warn ? "text-warn" : "text-muted"}`}>
            {state.standing.text}
          </span>
        )}
      </div>
      <More label={state.moreLabel}>{state.more}</More>
      <button type="button" disabled={!!state.flatten.block} onClick={state.flatten.act} title={state.flatten.block ?? state.flatten.title} className={`${main} min-w-20 border border-loss text-loss hover:bg-loss-bg hover:text-on-loss disabled:opacity-35`}>
        {state.flatten.label}
      </button>
    </>
  );
}

/** `note` is the last thing refused, over the strip rather than in it, so nothing in it moves */
export function OrderStrip({ state, note, onNote, calm }: { state: StripState; note?: string | null; onNote?(): void; /** The note says what was done, not what went wrong */ calm?: boolean }) {
  return (
    <div
      className="@container relative z-20 shrink-0 border-t border-line bg-surface"
      role="toolbar"
      aria-label="Order"
      // A press leaves the keyboard with the chart: Enter after picking a target sends the box, not the same chip again
      onMouseDown={(event) => event.preventDefault()}
    >
      {note && (
        <div role={calm ? "status" : "alert"} className={`absolute bottom-full left-14 mb-2 flex max-w-[min(40rem,calc(100%-5rem))] items-start gap-2 rounded-md border bg-surface px-2.5 py-1.5 text-xs shadow-lg ${calm ? "border-warn text-warn" : "border-loss text-loss"}`}>
          {note}
          {onNote && (
            <button type="button" onClick={onNote} aria-label="Dismiss" className="shrink-0 leading-none text-muted hover:text-text">
              ×
            </button>
          )}
        </div>
      )}
      {/* A phone: the buttons on one row, what they act on scrolling over it */}
      <div className="flex h-10 items-center gap-2 px-2 text-xs @max-[520px]:h-auto @max-[520px]:flex-wrap @max-[520px]:justify-end @max-[520px]:py-1.5">
        <Parts state={state} />
      </div>
    </div>
  );
}
