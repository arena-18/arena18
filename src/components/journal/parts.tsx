"use client";

import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Fact } from "@/lib/journal/facts";
import { valueOf } from "@/lib/journal/facts";
import { SURE_TEXT, type Sure, type Versus } from "@/lib/journal/findings";
import { outcomeOf, rText } from "@/lib/journal/ideas";
import { formatMoney } from "@/lib/journal/stats";
import { barWallClock, formatClock } from "@/lib/market/time";
import { dayName } from "./JournalViews";
import { useJournal } from "./journalContext";

// The small pieces the journal's views share.

/** A result in the journal's unit, "+1.50R" or "+$300" */
export const figure = (value: number, money: boolean): string => (money ? formatMoney(Math.round(value), true).replace(/\.00$/, "") : rText(value)).replace("-", "−");
export const toneOf = (value: number): string => (value > 0.004 ? "text-gain" : value < -0.004 ? "text-calm" : "text-muted");
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "Fri 21 Nov", with its year when that is not this one */
export const dateOf = (date: string, today: string): string => `${dayName(date)}${date.slice(0, 4) === today.slice(0, 4) ? "" : ` ${date.slice(0, 4)}`}`;
export const clockOf = (unixSeconds: number): string => formatClock(barWallClock(Math.floor(unixSeconds / 60) * 60, "1m"));

/** A trade's own result as the journal shows it: R, or its dollars where it has no stop to read R from */
export function resultOf(fact: Fact, money: boolean): { text: string; value: number } {
  const value = valueOf(fact, money);
  return value === null ? { text: figure(fact.idea.pnl, true), value: fact.idea.pnl } : { text: figure(value, money), value };
}

/** A trade's mark: filled by the plan, ringed red for a broken one, hollow until looked back on, dashed while its result is hidden */
export function Mark({ fact, size = 12 }: { fact: Fact; size?: number }) {
  const { hidden } = useJournal();
  const outcome = outcomeOf(fact.idea);
  const ink = outcome === "win" ? "var(--gain)" : "var(--calm)";
  if (hidden.has(fact.idea.id))
    return (
      <svg width={size} height={size} viewBox="0 0 12 12" role="img" aria-label="Not looked back on yet" className="shrink-0">
        <circle cx="6" cy="6" r="4.4" fill="none" stroke="var(--muted)" strokeWidth="1.6" strokeDasharray="2 2" />
      </svg>
    );
  const said = `${outcome === "win" ? "Won" : outcome === "loss" ? "Lost" : "About even"}, ${fact.kept === undefined ? "not looked back on" : fact.kept ? "kept the plan" : "broke the plan"}`;
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" role="img" aria-label={said} className="shrink-0">
      {fact.kept === undefined ? (
        <circle cx="6" cy="6" r="4.4" fill="none" stroke={ink} strokeWidth="1.6" />
      ) : fact.kept ? (
        <circle cx="6" cy="6" r="5" fill={ink} />
      ) : (
        <>
          <circle cx="6" cy="6" r="4.9" fill="none" stroke="var(--loss)" strokeWidth="1.8" />
          <circle cx="6" cy="6" r="2.4" fill={ink} />
        </>
      )}
    </svg>
  );
}

/** One trade in a list; a press opens it */
export function TradeRow({ fact, list, dated = false }: { fact: Fact; list: readonly string[]; dated?: boolean }) {
  const { money, open, hidden, go, today } = useJournal();
  const hide = hidden.has(fact.idea.id);
  const result = resultOf(fact, money);
  return (
    <button type="button" onClick={() => (hide ? go("today") : open(fact.idea.id, list))} className="flex w-full flex-col gap-0.5 border-b border-line px-1 py-2.5 text-left last:border-b-0 hover:bg-surface-2">
      <span className="flex w-full items-center gap-2.5 text-sm">
        <Mark fact={fact} />
        <span className="min-w-0 flex-1 truncate">
          {dated && <span className="text-muted">{dateOf(fact.idea.date, today)} </span>}
          <span className="tabular">{clockOf(fact.idea.entryTime)}</span>{" "}
          <span className="font-semibold">
            {fact.idea.symbol} {fact.idea.side}
          </span>{" "}
          <span className="text-muted">{fact.setup ?? (fact.idea.source === "paper" ? "" : (fact.idea.partOfIdea?.label ?? fact.idea.where))}</span>
        </span>
        {hide ? <span className="text-xs text-muted">to look back on</span> : <span className={`tabular shrink-0 font-mono ${toneOf(result.value)}`}>{result.text}</span>}
      </span>
      {fact.note && <span className="line-clamp-2 pl-[22px] text-xs text-muted">{fact.note}</span>}
    </button>
  );
}

export function Segments<T extends string | number>({ label, value, options, onPick, mono = false }: { label: string; value: T; options: readonly { value: T; name: string; hint?: string }[]; onPick(value: T): void; mono?: boolean }) {
  return (
    <div className="flex w-fit shrink-0 overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          title={o.hint}
          aria-pressed={value === o.value}
          onClick={() => onPick(o.value)}
          className={`px-3 py-1 ${mono ? "font-mono" : ""} ${value === o.value ? "bg-surface-2 font-semibold" : "text-muted hover:text-text"}`}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}

export function Chip({ on = false, onPress, children }: { on?: boolean; onPress(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={(event) => {
        onPress();
        // A click leaves no focus behind, so Enter still moves on rather than pressing this again
        if (event.detail) event.currentTarget.blur();
      }}
      className={`rounded-full border px-3 py-1 text-xs ${on ? "border-accent bg-accent text-accent-text" : "border-line hover:border-text"}`}
    >
      {children}
    </button>
  );
}

const SURE_HINT: Record<Sure, string> = {
  0: "Fewer than 12 trades on one side: too few to say",
  1: "A difference this size could easily be luck",
  2: "Worth watching, not proven yet",
  3: "Unlikely to be luck alone, and your newest trades agree",
};

/** How sure a finding is, as signal bars with the words beside */
export function Signal({ sure }: { sure: Sure }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted" title={SURE_HINT[sure]}>
      <span className="flex items-end gap-0.5" aria-hidden>
        {[1, 2, 3].map((n) => (
          <i key={n} className={`w-1 rounded-sm ${n <= sure ? "bg-text" : "bg-line"}`} style={{ height: 3 + n * 3 }} />
        ))}
      </span>
      {SURE_TEXT[sure]}
    </span>
  );
}

/** A value as a bar out from the middle: right of it made money, left lost it */
export function MiddleBar({ value, most }: { value: number; most: number }) {
  const width = Math.min(49, (Math.abs(value) / (most || 1)) * 49);
  return (
    <span className="relative block h-2.5 min-w-0" aria-hidden>
      <i className="absolute inset-y-0 left-1/2 w-px bg-line" />
      <i
        className={`absolute inset-y-0 rounded-sm ${value >= 0 ? "bg-gain" : "bg-calm-bg"}`}
        style={{ width: `${width}%`, ...(value >= 0 ? { left: "calc(50% + 1px)" } : { right: "calc(50% + 1px)" }) }}
      />
    </span>
  );
}

/** A value's size beside others of the same sign */
export function SizeBar({ value, most }: { value: number; most: number }) {
  return (
    <span className="block h-2.5 min-w-0" aria-hidden>
      <i className={`block h-full rounded-sm ${value >= 0 ? "bg-gain" : "bg-calm-bg"}`} style={{ width: `${Math.max(4, Math.min(100, (Math.abs(value) / (most || 1)) * 100))}%` }} />
    </span>
  );
}

/** These trades against all the others, a trade */
export function VersusBars({ versus, money }: { versus: Versus; money: boolean }) {
  const most = Math.max(Math.abs(versus.avg), Math.abs(versus.rest ?? 0));
  const row = (name: string, value: number) => (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_6.5rem] items-center gap-3 text-sm">
      <span className="text-muted">{name}</span>
      <MiddleBar value={value} most={most} />
      <span className={`tabular text-right font-mono text-xs ${toneOf(value)}`}>{figure(value, money)} a trade</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      {row("These", versus.avg)}
      {versus.rest !== null && row("All others", versus.rest)}
    </div>
  );
}

export interface Series {
  name: string;
  values: readonly number[];
  ink: "text" | "muted";
}

/** Running totals over the same trades, with what each stood at under the pointer */
export function Curve({ dates, series, money, height = 210 }: { dates: readonly string[]; series: readonly Series[]; money: boolean; height?: number }) {
  const [at, setAt] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const read = useMemo(() => {
    const runs = series.map((s) => {
      let total = 0;
      return [0, ...s.values.map((v) => (total += v))];
    });
    const flat = runs.flat();
    const low = Math.min(...flat);
    const high = Math.max(...flat);
    const raw = (high - low || 1) / 4;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((k) => k * power).find((k) => k >= raw) ?? raw;
    const bottom = Math.floor(low / step) * step;
    const top = Math.ceil(high / step) * step || step;
    const lines: number[] = [];
    for (let v = bottom; v <= top + step / 2; v += step) lines.push(Math.abs(v) < step / 1000 ? 0 : v);
    return { runs, bottom, top, lines };
  }, [series]);
  const n = dates.length;
  if (n < 2) return null;
  const W = 1000;
  const H = height - 26;
  const x = (i: number) => (i / n) * W;
  const y = (v: number) => ((read.top - v) / (read.top - read.bottom || 1)) * (H - 12) + 6;
  const share = (v: number) => `${(y(v) / H) * 100}%`;
  const axis = (v: number) => (money ? `${v < 0 ? "−" : ""}$${Math.abs(v) >= 1000 ? `${Math.round(Math.abs(v) / 100) / 10}k` : Math.round(Math.abs(v))}` : `${v < 0 ? "−" : ""}${Math.round(Math.abs(v) * 10) / 10}R`);
  const years = new Set(dates.map((d) => d.slice(0, 4))).size > 1;
  const months = dates.flatMap((d, i) => (i === 0 || d.slice(0, 7) !== dates[i - 1].slice(0, 7) ? [{ i, name: `${dayName(d).split(" ")[2]}${years ? ` ’${d.slice(2, 4)}` : ""}` }] : [])).filter((m, i, all) => i === 0 || (m.i - all[i - 1].i) / n > 0.06);
  const tip = at === null ? null : Math.max(1, Math.min(n, at));
  return (
    <div className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-2">
      <div className="relative text-right font-mono text-[11px] text-muted" style={{ height: H }} aria-hidden>
        {read.lines.map((v) => (
          <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: share(v) }}>
            {axis(v)}
          </span>
        ))}
      </div>
      <div
        ref={box}
        className="relative"
        style={{ height: H }}
        onPointerMove={(event) => {
          const rect = box.current!.getBoundingClientRect();
          setAt(Math.round(((event.clientX - rect.left) / rect.width) * n));
        }}
        onPointerLeave={() => setAt(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-labelledby={id}>
          <title id={id}>{series.map((s, i) => `${s.name}: ${figure(read.runs[i][n], money)}`).join(", ")}</title>
          {read.lines.map((v) => (
            <line key={v} x1="0" x2={W} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={v === 0 ? 1.5 : 1} vectorEffect="non-scaling-stroke" />
          ))}
          {read.runs.map((run, i) => (
            <path
              key={series[i].name}
              d={run.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("")}
              fill="none"
              stroke={`var(--${series[i].ink})`}
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {tip !== null && <line x1={x(tip)} x2={x(tip)} y1="0" y2={H} stroke="var(--muted)" strokeWidth="1" opacity="0.6" vectorEffect="non-scaling-stroke" />}
        </svg>
        {read.runs.map((run, i) => (
          <i
            key={series[i].name}
            aria-hidden
            className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-bg"
            style={{ left: `${((tip ?? n) / n) * 100}%`, top: share(run[tip ?? n]), background: `var(--${series[i].ink})` }}
          />
        ))}
        {tip !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-md bg-text px-2.5 py-1.5 font-mono text-[11px] text-bg"
            style={{ left: `clamp(4.5rem, ${(tip / n) * 100}%, calc(100% - 4.5rem))` }}
          >
            {dayName(dates[tip - 1])}
            {series.map((s, i) => (
              <div key={s.name}>
                {series.length > 1 ? `${s.name} ` : ""}
                {figure(read.runs[i][tip], money)}
              </div>
            ))}
          </div>
        )}
      </div>
      <span />
      <div className="relative h-6 text-[11px] text-muted" aria-hidden>
        {months.map((m) => (
          <span key={m.i} className="absolute top-1.5" style={{ left: `${(m.i / n) * 100}%` }}>
            {m.name}
          </span>
        ))}
      </div>
    </div>
  );
}

export const FIELD = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none! placeholder:text-muted focus:border-text";
export const BUTTON = "rounded-lg border border-line px-3.5 py-1.5 text-sm hover:border-text";
export const PRIMARY = "rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-text hover:opacity-90";
export const LINK = "text-xs text-muted underline-offset-2 hover:text-text hover:underline";

/** Plays trades back one after another */
export function PlayButton({ onPress, children }: { onPress(): void; children: ReactNode }) {
  return (
    <button type="button" onClick={onPress} className="inline-flex items-center gap-2 self-start whitespace-nowrap rounded-lg border border-line px-3 py-1.5 text-sm hover:border-text">
      <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden fill="currentColor">
        <path d="M2.5 1v10l8.5-5z" />
      </svg>
      {children}
    </button>
  );
}

export function Key({ children }: { children: ReactNode }) {
  return <kbd className="ml-1.5 hidden rounded border border-current px-1 py-px font-mono text-[10px] opacity-60 md:inline">{children}</kbd>;
}

/** Words the trader writes, kept as they go: saved a moment after the last key, and as the field is left */
export function NoteField({ value, onSave, rows = 2, label, placeholder }: { value: string; onSave(text: string): void; rows?: number; label: string; placeholder: string }) {
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = (next: string) => {
    clearTimeout(timer.current);
    if (next.trim() !== value) onSave(next.trim());
  };
  return (
    <textarea
      value={text}
      rows={rows}
      aria-label={label}
      placeholder={placeholder}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => onSave(next.trim()), 600);
      }}
      onBlur={() => save(text)}
      className={`${FIELD} resize-y`}
    />
  );
}
