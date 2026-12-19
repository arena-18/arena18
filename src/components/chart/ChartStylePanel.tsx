"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { chartLook, GRID_MODES, lookStyle, newsPrefsOf, setStyle, type NewsLines, type NewsPrefs } from "@/lib/chartLook";
import { candleRadius, CLASSIC_COLORS, DEFAULT_STYLE, PRESETS, sameStyle, SCHEMES, styleOf, type CandleColors, type ChartStyle, type LineDash } from "@/lib/chartStyle";
import { usePersistentStore } from "@/lib/persistentStore";

// Chart style (4 Dec 2026, asked for as an s-tier chart customizer, with the candles' roundness): one panel over the
// page that changes every chart of the Trade and Backtest pages as you go, so the chart behind it is the preview (on
// the left, over older candles, leaving the newest and the price scale in view).
// Ready-made looks and the trader's own saved ones at the top, then candles, price line, background and grid,
// crosshair and text. Opened from the Charts menu and from Settings.

let open = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

export function openChartStyle(): void {
  open = true;
  tell();
}

function closeChartStyle(): void {
  open = false;
  tell();
}

function useOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => false,
  );
}

const SWATCHES = [
  "#089981",
  "#26a69a",
  "#22c55e",
  "#f23645",
  "#ef5350",
  "#f97316",
  "#eab308",
  "#2962ff",
  "#8b5cf6",
  "#f4f4f5",
  "#a1a1aa",
  "#52525b",
  "#18181b",
  "#000000",
];

const DASHES: { key: LineDash; name: string }[] = [
  { key: "solid", name: "Solid" },
  { key: "dashed", name: "Dashed" },
  { key: "dotted", name: "Dotted" },
];

const chip = (on: boolean) => `rounded-md px-2 py-1 text-[12px] ${on ? "bg-accent text-accent-text" : "text-muted hover:bg-surface-2 hover:text-text"}`;

const NEWS_LINES: { key: NewsLines; name: string }[] = [
  { key: "under15", name: "Under 15m" },
  { key: "all", name: "Every timeframe" },
  { key: "off", name: "Off" },
];

export function ChartStylePanel() {
  const shown = useOpen();
  const look = usePersistentStore(chartLook);
  const style = lookStyle(look);
  const panel = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState<string | null>(null);

  useEffect(() => {
    if (!shown) return;
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeChartStyle();
    };
    window.addEventListener("keydown", esc, { capture: true });
    return () => window.removeEventListener("keydown", esc, { capture: true });
  }, [shown]);

  if (!shown) return null;
  const change = (patch: Partial<ChartStyle>) => setStyle((s) => ({ ...s, ...patch }));
  const line = (patch: Partial<ChartStyle["priceLine"]>) => setStyle((s) => ({ ...s, priceLine: { ...s.priceLine, ...patch } }));
  const cross = (patch: Partial<ChartStyle["crosshair"]>) => setStyle((s) => ({ ...s, crosshair: { ...s.crosshair, ...patch } }));
  const saved = look.saved ?? [];
  const news = newsPrefsOf(look);
  const setNews = (change: Partial<NewsPrefs>) => chartLook.set((l) => ({ ...l, news: { ...l.news, ...change } }));

  const save = () => {
    const name = naming?.trim();
    if (!name) return;
    chartLook.set((l) => ({ ...l, saved: [...(l.saved ?? []).filter((x) => x.name !== name), { id: `${Date.now()}`, name, style: lookStyle(l), grid: l.grid }] }));
    setNaming(null);
  };

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label="Chart style"
      className="fixed left-12 top-12 z-50 flex max-h-[calc(100vh-4rem)] w-[340px] flex-col overflow-hidden rounded-xl border border-line bg-surface text-[13px] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="font-semibold">Chart style</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={sameStyle(style, DEFAULT_STYLE)}
            onClick={() => chartLook.set((l) => ({ ...l, style: DEFAULT_STYLE }))}
            className="rounded-md px-2 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-text disabled:opacity-40"
            title="Back to the default look"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={closeChartStyle}
            aria-label="Close"
            title="Close · Esc"
            className="rounded-md px-1.5 text-muted hover:bg-surface-2 hover:text-text"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-3">
        <Section title="Looks">
          <div className="flex flex-wrap gap-1">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                aria-pressed={sameStyle(style, p.style)}
                onClick={() => chartLook.set((l) => ({ ...l, style: p.style }))}
                className={chip(sameStyle(style, p.style))}
              >
                {p.name}
              </button>
            ))}
          </div>
          {saved.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {saved.map((x) => {
                const on = sameStyle(style, x.style) && (!x.grid || x.grid === look.grid);
                return (
                  <span key={x.id} className={`group flex items-center rounded-md ${on ? "bg-accent text-accent-text" : "border border-line"}`}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => chartLook.set((l) => ({ ...l, style: styleOf(x.style), grid: x.grid ?? l.grid }))}
                      className={`px-2 py-1 text-[12px] ${on ? "" : "text-text"}`}
                    >
                      {x.name}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${x.name}`}
                      title="Delete this look"
                      onClick={() => chartLook.set((l) => ({ ...l, saved: (l.saved ?? []).filter((y) => y.id !== x.id) }))}
                      className="pr-1.5 text-[11px] opacity-50 hover:opacity-100"
                    >
                      ✕
                    </button>
                  </span>
                );
              })}
            </div>
          )}
          {naming === null ? (
            <button type="button" onClick={() => setNaming("")} className="self-start text-xs text-muted hover:text-text">
              + Save this look
            </button>
          ) : (
            <form
              className="flex gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <input
                autoFocus
                value={naming}
                onChange={(event) => setNaming(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setNaming(null);
                  }
                }}
                placeholder="Name it"
                maxLength={30}
                className="min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-2 py-1 text-xs"
              />
              <button type="submit" disabled={!naming.trim()} className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-text disabled:opacity-40">
                Save
              </button>
            </form>
          )}
        </Section>

        <Section title="Candles">
          <div className="flex flex-wrap gap-1">
            {SCHEMES.map((x) => (
              <button key={x.key} type="button" aria-pressed={style.scheme === x.key} onClick={() => change({ scheme: x.key })} className={chip(style.scheme === x.key)}>
                {x.name}
              </button>
            ))}
          </div>
          {style.scheme === "custom" && <CustomColors colors={style.custom} onChange={(custom) => change({ custom })} />}
          <div className="flex items-center gap-3">
            <CandlePreview roundness={style.roundness} borders={style.borders} colors={previewColors(style)} />
            <div className="flex flex-1 flex-col gap-1">
              <Slider label="Roundness" value={style.roundness} min={0} max={100} step={5} unit="%" onChange={(roundness) => change({ roundness })} />
              <Toggle label="Outline the bodies" on={style.borders} onChange={(borders) => change({ borders })} />
            </div>
          </div>
        </Section>

        <Section title="Price line">
          <Toggle label="Show the price line" on={style.priceLine.show} onChange={(show) => line({ show })} />
          <Row label="Colour">
            <ColorField value={style.priceLine.color} auto="Candle" autoHint="The last candle's colour" onChange={(color) => line({ color })} />
          </Row>
          <Row label="Line">
            <Dashes value={style.priceLine.dash} onChange={(dash) => line({ dash })} />
          </Row>
          <Row label="Thickness">
            <div className="flex gap-1">
              {[1, 2, 3, 4].map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={style.priceLine.width === w}
                  onClick={() => line({ width: w })}
                  className={chip(style.priceLine.width === w)}
                  title={`${w}px`}
                >
                  <span className="block w-4 rounded-full bg-current" style={{ height: w }} />
                </button>
              ))}
            </div>
          </Row>
          <Toggle label="Price tag on the scale" on={style.priceLine.label} onChange={(label) => line({ label })} />
          <Toggle label="Countdown to the candle's close" on={style.countdown} onChange={(countdown) => change({ countdown })} />
        </Section>

        <Section title="Background and grid">
          <Row label="Background">
            <ColorField
              value={style.background}
              auto="Theme"
              autoHint="The light or dark theme's"
              swatches={["#000000", "#0b0e11", "#131722", "#18181b", "#1e222d", "#ffffff", "#f8f9fd", "#fafaf9"]}
              onChange={(background) => change({ background })}
            />
          </Row>
          <Row label="Grid">
            <div className="flex flex-wrap gap-1">
              {GRID_MODES.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={g.key === look.grid}
                  onClick={() => chartLook.set((l) => ({ ...l, grid: g.key }))}
                  className={chip(g.key === look.grid)}
                >
                  {g.name}
                </button>
              ))}
            </div>
          </Row>
          {look.grid !== "none" && (
            <>
              <Row label="Grid colour">
                <ColorField value={style.gridColor} auto="Theme" autoHint="The theme's grid" onChange={(gridColor) => change({ gridColor })} />
              </Row>
              <Slider label="Grid strength" value={style.gridStrength} min={0} max={100} step={5} unit="%" onChange={(gridStrength) => change({ gridStrength })} />
            </>
          )}
        </Section>

        <Section title="Crosshair">
          <Row label="Colour">
            <ColorField value={style.crosshair.color} auto="Grey" autoHint="The chart's usual grey" onChange={(color) => cross({ color })} />
          </Row>
          <Row label="Line">
            <Dashes value={style.crosshair.dash} onChange={(dash) => cross({ dash })} />
          </Row>
          <Toggle label="Snap to the candle's prices" on={style.crosshair.magnet} onChange={(magnet) => cross({ magnet })} />
        </Section>

        <Section title="Text">
          <Row label="Scale text">
            <div className="flex gap-1">
              {[10, 11, 12, 13, 14].map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={style.textSize === size}
                  onClick={() => change({ textSize: size })}
                  className={chip(style.textSize === size)}
                >
                  {size}
                </button>
              ))}
            </div>
          </Row>
        </Section>

        <Section title="US red news">
          <Row label="Lines down the chart">
            <div className="flex flex-wrap gap-1">
              {NEWS_LINES.map((x) => (
                <button key={x.key} type="button" aria-pressed={news.lines === x.key} onClick={() => setNews({ lines: x.key })} className={chip(news.lines === x.key)}>
                  {x.name}
                </button>
              ))}
            </div>
          </Row>
          <Toggle label="The next one in the legend" on={news.chip} onChange={(on) => setNews({ chip: on })} />
          <Toggle label="A callout 15 and 2 minutes before" on={news.callout} onChange={(callout) => setNews({ callout })} />
          {news.callout && <Toggle label="With a sound (live prices)" on={news.sound} onChange={(sound) => setNews({ sound })} />}
        </Section>
      </div>
      <p className="border-t border-line px-3 py-2 text-[11px] text-muted">Every chart changes as you go. Kept on this computer, shared by Trade and Backtest.</p>
    </div>,
    document.body,
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{title}</p>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-muted">{label}</span>
      {children}
    </div>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange(on: boolean): void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
      <span className="text-muted">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={() => onChange(!on)}
        className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-surface-2 ring-1 ring-line"}`}
      >
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-surface shadow transition-transform ${on ? "translate-x-3.5" : "translate-x-0.5"}`} />
      </button>
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange(v: number): void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="flex justify-between text-muted">
        {label}
        <span className="tabular font-mono text-text">
          {value}
          {unit}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full accent-[var(--accent)]"
      />
    </label>
  );
}

function Dashes({ value, onChange }: { value: LineDash; onChange(d: LineDash): void }) {
  return (
    <div className="flex gap-1">
      {DASHES.map((d) => (
        <button
          key={d.key}
          type="button"
          aria-pressed={value === d.key}
          onClick={() => onChange(d.key)}
          className={chip(value === d.key)}
          title={d.name}
          aria-label={d.name}
        >
          <svg width="22" height="6" aria-hidden>
            <line
              x1="1"
              x2="21"
              y1="3"
              y2="3"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={d.key === "dashed" ? "5 3" : d.key === "dotted" ? "0.1 4" : undefined}
            />
          </svg>
        </button>
      ))}
    </div>
  );
}

/** A colour: the automatic one (null), a swatch, or any picked */
function ColorField({
  value,
  auto,
  autoHint,
  swatches = SWATCHES,
  onChange,
}: {
  value: string | null;
  auto: string;
  autoHint: string;
  swatches?: string[];
  onChange(color: string | null): void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <div ref={box} className="relative flex items-center gap-1">
      <button type="button" aria-pressed={value === null} onClick={() => onChange(null)} title={autoHint} className={chip(value === null)}>
        {auto}
      </button>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Pick a colour"
        aria-expanded={open}
        title="Pick a colour"
        className={`h-6 w-6 rounded-md border ${value === null ? "border-dashed border-line" : "border-line ring-2 ring-accent ring-offset-1 ring-offset-surface"}`}
        style={value ? { background: value } : undefined}
      />
      {open && (
        <div className="absolute right-0 top-8 z-10 flex w-[184px] flex-wrap gap-1.5 rounded-lg border border-line bg-surface p-2 shadow-xl">
          {swatches.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              title={c}
              onClick={() => {
                onChange(c);
                setOpen(false);
              }}
              className={`h-5 w-5 rounded border border-line ${value?.toLowerCase() === c ? "ring-2 ring-accent" : ""}`}
              style={{ background: c }}
            />
          ))}
          <label className="flex w-full items-center gap-2 pt-1 text-[11px] text-muted">
            Any colour
            <input
              type="color"
              value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : "#2962ff"}
              onChange={(event) => onChange(event.target.value)}
              className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent"
            />
          </label>
        </div>
      )}
    </div>
  );
}

/** The six colours of the trader's own candles */
function CustomColors({ colors, onChange }: { colors: CandleColors; onChange(c: CandleColors): void }) {
  const parts: [keyof CandleColors, string][] = [
    ["upBody", "Body"],
    ["upBorder", "Outline"],
    ["upWick", "Wick"],
    ["downBody", "Body"],
    ["downBorder", "Outline"],
    ["downWick", "Wick"],
  ];
  return (
    <div className="grid grid-cols-[2.5rem_repeat(3,minmax(0,1fr))] items-center gap-x-2 gap-y-1 text-[11px] text-muted">
      {[0, 1].map((row) => (
        <div key={row} className="contents">
          <span>{row ? "Down" : "Up"}</span>
          {parts.slice(row * 3, row * 3 + 3).map(([key, name]) => (
            <label key={key} className="flex items-center gap-1.5">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(colors[key]) ? colors[key] : "#000000"}
                onChange={(event) => onChange({ ...colors, [key]: event.target.value })}
                aria-label={`${row ? "Down" : "Up"} candle ${name.toLowerCase()}`}
                className="h-5 w-6 cursor-pointer rounded border border-line bg-transparent"
              />
              {name}
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Two candles at the roundness picked, as a body 14px wide shows it on the chart */
/** The preview's colours: the scheme picked, by the page's theme where the scheme follows it */
function previewColors(style: ChartStyle): CandleColors {
  const v = (name: string) => `var(--candle-${name})`;
  const themed = (set: string) => ({ upBody: v(`${set}up-body`), upBorder: v(`${set}up-border`), upWick: v(`${set}up-border`), downBody: v(`${set}down-body`), downBorder: v(`${set}down-border`), downWick: v(`${set}down-border`) });
  if (style.scheme === "arena") return themed("arena-");
  if (style.scheme === "slide") return themed("slide-");
  if (style.scheme === "classic") return CLASSIC_COLORS;
  if (style.scheme === "hollow") return { ...CLASSIC_COLORS, upBody: "none" };
  if (style.scheme === "custom") return style.custom;
  return themed("");
}

function CandlePreview({ roundness, borders, colors }: { roundness: number; borders: boolean; colors: CandleColors }) {
  const r = (w: number, h: number) => candleRadius(w, h, roundness);
  return (
    <svg width="44" height="48" viewBox="0 0 44 48" aria-hidden className="shrink-0 rounded-md bg-surface-2">
      <line x1="14" x2="14" y1="4" y2="40" stroke={colors.upWick} strokeWidth="1.5" />
      <rect x="7" y="12" width="14" height="20" rx={r(14, 20)} fill={colors.upBody} stroke={borders ? colors.upBorder : "none"} strokeWidth="1.5" />
      <line x1="31" x2="31" y1="8" y2="44" stroke={colors.downWick} strokeWidth="1.5" />
      <rect
        x="24"
        y="16"
        width="14"
        height="22"
        rx={r(14, 22)}
        fill={colors.downBody}
        stroke={borders ? colors.downBorder : "none"}
        strokeWidth="1.5"
      />
    </svg>
  );
}
