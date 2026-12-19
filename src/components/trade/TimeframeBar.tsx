"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePersistentStore } from "@/lib/persistentStore";
import {
  addTyped,
  DEFAULT_FAVOURITES,
  favouritesOf,
  keyFor,
  keysOf,
  KIND_NAMES,
  pickerGroups,
  removeCustom,
  resetKeys,
  setKey,
  TIMEFRAME_KEY_CODES,
  TIMEFRAME_KEYS,
  timeframeStore,
  timeframeWords,
  toggleFavourite,
  toolbarOf,
} from "@/lib/market/timeframeChoices";
import { peekDown, peekUp, type Peek } from "./marketPeek";
import { stepTimeframe } from "@/lib/market/timeframeSteps";
import { isSecondBar, parseTimeframe, SECOND_TIMEFRAMES, type Timeframe } from "@/lib/market/types";

// The timeframes on the bar (4 Dec 2026): the trader's favourites as chips, the one shown beside them when it is not
// one, and a picker with every timeframe (a star to put it on the bar) and a box to type any length. Keys: Q and W the
// favourite shorter and longer, Tab the timeframe before, comma the quick box.
//
// 5 to 0, - and =, then O and P (11 Dec 2026, the trader: timeframes switched as fast as the group's markets, which
// are 1-4; - and =, then O and P, added the same day for more of them): each key a timeframe, the first ten favourites
// unless set in the picker; a quick press switches, a held one is a look and
// letting go puts the chart back (marketPeek.ts). A look is not "the timeframe before": Tab still flips to where the
// chart was before it.
//
// The quick box (5 Dec 2026, a user: type 4h for four hours, 4 for four minutes, 1w for a week, on the comma since 1-4
// switch markets): a small box over the middle of the screen that reads what is typed back ("4h · 4 hours"), Enter
// switching and Esc or a click away closing it. Live and in backtests alike.

/** The timeframe each chart showed before this one, so Tab flips back (kept while the page is open) */
const before = new Map<string, Timeframe>();

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

interface Props {
  timeframe: Timeframe;
  onPick(timeframe: Timeframe): void;
  /** Which chart is shown (page and slot), so Tab flips back on that chart's own timeframes */
  chartKey: string;
  /** The backtester's 15s and 30s, built from each minute's path (never asked of the feed, so never on the Trade page) */
  seconds?: boolean;
}

export function TimeframeBar({ timeframe, onPick, chartKey, seconds }: Props) {
  const choices = usePersistentStore(timeframeStore);
  const [open, setOpen] = useState(false);
  const [quick, setQuick] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  // The timeframe before, for Tab: only a change on the same chart counts
  const last = useRef({ chartKey, timeframe });
  /** A key held: the timeframe to go back to; and whether the changes going by are a look's, which Tab passes over */
  const peek = useRef<Peek<string> | null>(null);
  const looking = useRef<"look" | "return" | null>(null);
  useEffect(() => {
    const was = last.current;
    if (looking.current === "return") looking.current = null;
    else if (was.chartKey === chartKey && was.timeframe !== timeframe && !looking.current) before.set(chartKey, was.timeframe);
    last.current = { chartKey, timeframe };
  }, [chartKey, timeframe]);

  const live = useRef({ timeframe, onPick, chartKey, choices });
  live.current = { timeframe, onPick, chartKey, choices };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const { timeframe: now, onPick: pick, chartKey: key, choices: c } = live.current;
      if (event.code === "Comma" && !event.shiftKey) {
        event.preventDefault();
        setOpen(false);
        return setQuick(true);
      }
      // 5 to 0, - and =, then O and P, by the key's place: a timeframe each, held to look
      const slot = event.shiftKey ? -1 : TIMEFRAME_KEY_CODES.indexOf(event.code as (typeof TIMEFRAME_KEY_CODES)[number]);
      if (slot >= 0) {
        const to = keysOf(c)[slot];
        if (!to || event.repeat) return;
        if (to === now && !peek.current) return;
        event.preventDefault();
        if (!peek.current) looking.current = "look";
        peek.current = peekDown(peek.current, event.code, now, event.timeStamp, key);
        if (to !== now) pick(to);
        return;
      }
      if ((event.code === "KeyQ" || event.code === "KeyW") && !event.shiftKey) {
        const next = stepTimeframe(favouritesOf(c), now, event.code === "KeyW" ? 1 : -1);
        if (!next) return;
        event.preventDefault();
        return pick(next);
      }
      // Tab flips back, but only from the page or a chart, so moving through buttons with the keyboard still works
      if (event.key === "Tab" && !event.shiftKey) {
        const target = event.target as HTMLElement | null;
        const onChart = !target || target === document.body || !!target.closest?.("[data-chart-slot]");
        const back = before.get(key);
        if (!onChart || !back || back === now) return;
        event.preventDefault();
        pick(back);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const began = peek.current;
      const ended = peekUp(began, event.code, event.timeStamp);
      peek.current = ended.peek;
      if (!began || ended.peek) return;
      const { timeframe: now, onPick: pick, chartKey: key } = live.current;
      const from = began.from as Timeframe;
      // Another chart worked on meanwhile: nothing to put back
      if (began.kept !== key || from === now) {
        looking.current = null;
        return;
      }
      if (!ended.back) {
        // A tap: a switch like any other, so Tab flips back to where it came from
        looking.current = null;
        before.set(key, from);
        return;
      }
      looking.current = "return";
      pick(from);
    };
    const onBlur = () => {
      peek.current = null;
      looking.current = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const chips = toolbarOf(choices, timeframe).filter(({ timeframe: tf }) => !isSecondBar(tf));
  return (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Timeframe">
      {seconds &&
        SECOND_TIMEFRAMES.map((tf) => (
          <button
            key={tf}
            type="button"
            aria-pressed={tf === timeframe}
            onClick={() => onPick(tf)}
            title={`${tf} candles, built from each minute's guessed path (no seconds data is kept)`}
            className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] ${tf === timeframe ? "bg-accent text-accent-text" : "text-muted hover:text-text"}`}
          >
            {tf}
          </button>
        ))}
      {chips.map(({ timeframe: tf, favourite }) => (
        <button
          key={tf}
          type="button"
          aria-pressed={tf === timeframe}
          onClick={() => onPick(tf)}
          title={favourite ? (keyFor(choices, tf) ? `${tf} · key ${keyFor(choices, tf)} · hold it to look` : undefined) : `${tf} is not on your bar: star it in the timeframes (▾) to keep it`}
          className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] ${
            tf === timeframe ? "bg-accent text-accent-text" : "text-muted hover:text-text"
          } ${favourite ? "" : "outline-1 -outline-offset-1 outline-dashed outline-accent/60"}`}
        >
          {tf}
        </button>
      ))}
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Every timeframe · type any length · , to open"
        onClick={() => setOpen((o) => !o)}
        className={`flex h-5 w-5 items-center justify-center rounded-md ${open ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
      >
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {open && <Picker anchor={button} timeframe={timeframe} onPick={onPick} onClose={() => setOpen(false)} />}
      {quick && (
        <QuickBox
          timeframe={timeframe}
          onPick={onPick}
          onClose={() => setQuick(false)}
          onMenu={() => {
            setQuick(false);
            setOpen(true);
          }}
        />
      )}
    </div>
  );
}

/** The comma's box: type a timeframe, Enter to show it */
function QuickBox({ timeframe, onPick, onClose, onMenu }: { timeframe: Timeframe; onPick(tf: Timeframe): void; onClose(): void; onMenu(): void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [onClose]);
  const typed = text.trim() ? parseTimeframe(text) : null;
  const submit = () => {
    const added = addTyped(timeframeStore.get(), text);
    if (!added) return;
    // A length not on the list is kept with the trader's own, as the menu's box does
    timeframeStore.set(added.choices);
    onPick(added.timeframe);
    onClose();
  };
  return createPortal(
    <form
      ref={box}
      role="dialog"
      aria-label="Type a timeframe"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="fixed left-1/2 top-[28%] z-50 w-[260px] -translate-x-1/2 rounded-xl border border-line bg-surface p-3 shadow-2xl"
    >
      <input
        ref={input}
        value={text}
        onChange={(event) => setText(event.target.value.replace(",", ""))}
        placeholder={timeframe}
        aria-label="Timeframe"
        autoComplete="off"
        spellCheck={false}
        className="h-10 w-full rounded-lg border border-line bg-surface-2 px-3 text-center font-mono text-xl font-semibold outline-none focus:border-accent"
      />
      <p className={`mt-2 text-center text-xs ${text.trim() && !typed ? "text-loss" : "text-muted"}`}>
        {typed ? (
          <>
            <span className="font-semibold text-text">{timeframeWords(typed)}</span> · Enter
          </>
        ) : text.trim() ? (
          "Minutes or hours up to a day, 1d or 1w"
        ) : (
          "4 = 4 minutes · 4h · 1d · 1w"
        )}
      </p>
      <button type="button" onClick={onMenu} className="mt-1 w-full text-center text-[11px] text-muted hover:text-text">
        Every timeframe ▾
      </button>
    </form>,
    document.body,
  );
}

function Picker({
  anchor,
  timeframe,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  timeframe: Timeframe;
  onPick(tf: Timeframe): void;
  onClose(): void;
}) {
  const choices = usePersistentStore(timeframeStore);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const favourites = favouritesOf(choices);

  // Drawn over the page, as the bar scrolls sideways and would cut it off
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (r) setAt({ left: Math.max(8, Math.min(r.left - 140, window.innerWidth - 328)), top: r.bottom + 6 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  useEffect(() => {
    if (at) input.current?.focus();
  }, [at]);

  useEffect(() => {
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [anchor, onClose]);

  const typed = text.trim() ? parseTimeframe(text) : null;
  const go = (tf: Timeframe) => {
    onPick(tf);
    onClose();
  };
  const submit = () => {
    const added = addTyped(timeframeStore.get(), text);
    if (!added) return;
    timeframeStore.set(added.choices);
    go(added.timeframe);
  };

  if (!at) return null;
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label="Timeframes"
      className="fixed z-50 w-[320px] rounded-lg border border-line bg-surface p-3 text-[12px] shadow-lg"
      style={{ left: at.left, top: at.top }}
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Any length: 90, 2h, 1d"
          aria-label="Type a timeframe"
          className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-2 font-mono text-[12px] outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={!typed}
          className="h-7 shrink-0 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-text disabled:bg-surface-2 disabled:text-muted"
        >
          {typed ? `Show ${typed}` : "Show"}
        </button>
      </form>
      {text.trim() && !typed && <p className="mt-1 text-[11px] text-loss">Minutes or hours up to a day, 1d or 1w</p>}

      <div className="mt-3">
        <div className="mb-1 flex items-baseline justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Keys 5 to 0, - = O P · hold to look</p>
          {choices.keys?.some(Boolean) && (
            <button type="button" onClick={() => timeframeStore.set((c) => resetKeys(c))} className="text-[10px] text-muted hover:text-text" title="The first ten on your bar again">
              As the bar
            </button>
          )}
        </div>
        <div className="grid grid-cols-5 gap-x-1 gap-y-1.5">
          {keysOf(choices).map((tf, i) => (
            <label key={TIMEFRAME_KEYS[i]} className="flex flex-col items-center gap-0.5">
              <span className="font-mono text-[10px] text-muted">{TIMEFRAME_KEYS[i]}</span>
              <select
                value={tf ?? ""}
                aria-label={`Timeframe on key ${TIMEFRAME_KEYS[i]}`}
                onChange={(event) => timeframeStore.set((c) => setKey(c, i, (event.target.value || null) as Timeframe | null))}
                className="h-6 w-full appearance-none rounded border border-line bg-surface-2 text-center font-mono text-[10.5px] outline-none focus:border-accent"
              >
                <option value="">–</option>
                {pickerGroups(choices).flatMap((group) => group.timeframes.map(({ timeframe: each }) => <option key={each}>{each}</option>))}
              </select>
            </label>
          ))}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {pickerGroups(choices).map((group) => (
          <div key={group.kind}>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{KIND_NAMES[group.kind]}</p>
            <ul className="flex flex-col gap-px">
              {group.timeframes.map(({ timeframe: tf, own }) => {
                const starred = favourites.includes(tf);
                return (
                  <li key={tf} className="group/row flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => go(tf)}
                      aria-pressed={tf === timeframe}
                      className={`flex-1 rounded px-1.5 py-0.5 text-left font-mono text-[12px] ${tf === timeframe ? "bg-accent text-accent-text" : "hover:bg-surface-2"}`}
                    >
                      {tf}
                    </button>
                    {own && (
                      <button
                        type="button"
                        title={`Remove ${tf}`}
                        aria-label={`Remove ${tf}`}
                        onClick={() => timeframeStore.set((c) => removeCustom(c, tf))}
                        className="h-5 w-4 text-muted opacity-0 hover:text-loss group-hover/row:opacity-100 focus-visible:opacity-100"
                      >
                        ×
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={starred}
                      title={starred ? (favourites.length === 1 ? "The bar keeps one timeframe" : "Take it off the bar") : "Put it on the bar"}
                      aria-label={starred ? `Take ${tf} off the bar` : `Put ${tf} on the bar`}
                      onClick={() => timeframeStore.set((c) => toggleFavourite(c, tf))}
                      className={`h-5 w-5 text-[13px] leading-none ${starred ? "text-amber-500" : "text-muted/50 hover:text-text"}`}
                    >
                      {starred ? "★" : "☆"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-start justify-between gap-2 border-t border-line pt-2 text-[11px] text-muted">
        <p>
          <kbd className="font-mono">Q</kbd> / <kbd className="font-mono">W</kbd> shorter / longer on your bar · <kbd className="font-mono">Tab</kbd> the one before ·{" "}
          <kbd className="font-mono">,</kbd> type one
        </p>
        <button
          type="button"
          className="shrink-0 hover:text-text"
          onClick={() => timeframeStore.set((c) => ({ ...c, favourites: DEFAULT_FAVOURITES }))}
          title="Put the bar back to 1m 3m 5m 15m 1h 4h 1D"
        >
          Reset bar
        </button>
      </div>
    </div>,
    document.body,
  );
}
