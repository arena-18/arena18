"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  addIndicator,
  applyTemplate,
  changeIndicator,
  copyIndicators,
  deleteTemplate,
  indicatorsOf,
  indicatorStore,
  onIndicatorEdit,
  removeIndicator,
  resetIndicator,
  saveTemplate,
  setIndicators,
  TEMPLATE_NAME_LENGTH,
  templateStore,
  useIndicatorSettings,
  useTemplates,
} from "@/lib/indicators/chartIndicators";
import { onPlotted, plottedLinesOf, withLineStyle, type LineStyle, type LineWidth, type PlottedLine } from "@/lib/indicators/lineStyle";
import { getIndicator, INDICATORS } from "@/lib/indicators/registry";
import { AUTO_COLOR, type IndicatorInstance, type InputSpec, type ParamValue } from "@/lib/indicators/types";

// The Indicators menu on the Trade screen's bar: what is on the chart worked on (shown or hidden, its settings, taken
// off), a search to add one, and with several charts up, the same set put on the others.

interface Props {
  /** The chart worked on */
  slot: number;
  /** Every chart on screen */
  slots: number[];
  /** "Chart 2 · MES 5m" with several charts up, else null */
  chartName: string | null;
}

const PANEL_WIDTH = 360;

export function IndicatorMenu({ slot, slots, chartName }: Props) {
  const settings = useIndicatorSettings();
  const list = indicatorsOf(settings, slot);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  // Drawn over the page, as the bar scrolls sideways and would cut it off
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const place = () => {
      const r = button.current!.getBoundingClientRect();
      setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - PANEL_WIDTH - 8)), top: r.bottom + 6, maxHeight: window.innerHeight - r.bottom - 18 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [open]);

  useEffect(() => {
    setCopied(false);
  }, [slot, open]);

  // A legend row's gear opens its settings here
  useEffect(
    () =>
      onIndicatorEdit(({ slot: asked, instanceId }) => {
        if (asked !== slot) return;
        setOpen(true);
        setEditing(instanceId);
      }),
    [slot],
  );

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = INDICATORS.filter((d) => !q || d.name.toLowerCase().includes(q) || d.description.toLowerCase().includes(q));
    return [
      { title: "Standard", list: hits.filter((d) => d.kind === "standard") },
      { title: "Community", list: hits.filter((d) => d.kind !== "standard") },
    ].filter((g) => g.list.length > 0);
  }, [query]);

  const change = (fn: (charts: IndicatorInstance[][]) => IndicatorInstance[][]) => indicatorStore.set((s) => ({ ...s, charts: fn(s.charts) }));
  const others = slots.filter((s) => s !== slot);

  // The indicator as it was when its settings opened, for Cancel to put back (changes show on the chart as they are made)
  const before = useRef<IndicatorInstance | null>(null);
  const editingId = editing;
  useEffect(() => {
    before.current = editingId ? (structuredClone(indicatorsOf(indicatorStore.get(), slot).find((i) => i.instanceId === editingId)) ?? null) : null;
  }, [editingId, slot]);
  const cancelEdit = () => {
    const was = before.current;
    if (was)
      change((c) =>
        setIndicators(
          c,
          slot,
          (c[slot] ?? []).map((i) => (i.instanceId === was.instanceId ? was : i)),
        ),
      );
    setEditing(null);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Indicators on this chart"
        onClick={() => setOpen((o) => !o)}
        className={`flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] ${open ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2 hover:text-text"}`}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M1.5 12.5 5 8l3 2.5 5.5-7" />
          <path d="M11 3.5h2.5V6" />
        </svg>
        <span className="group-data-[t2]/bar:hidden">Indicators</span>
        {list.length > 0 && <span className="tabular font-mono text-[10px]">{list.length}</span>}
      </button>
      {open &&
        at &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Indicators"
            className="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-surface text-[12px] shadow-lg"
            style={{ left: at.left, top: at.top, width: PANEL_WIDTH, maxHeight: at.maxHeight }}
          >
            <div className="min-h-0 overflow-y-auto p-3">
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">On this chart{chartName ? ` · ${chartName}` : ""}</p>
              {list.length === 0 && <p className="text-muted">None yet. Add one below.</p>}
              <ul className="flex flex-col gap-0.5">
                {list.map((instance) => (
                  <OnChart
                    key={instance.instanceId}
                    instance={instance}
                    editing={editing === instance.instanceId}
                    onEdit={() => setEditing((e) => (e === instance.instanceId ? null : instance.instanceId))}
                    onVisible={(visible) => change((c) => changeIndicator(c, slot, instance.instanceId, { visible }))}
                    onRemove={() => change((c) => removeIndicator(c, slot, instance.instanceId))}
                    onParam={(key, value) => change((c) => changeIndicator(c, slot, instance.instanceId, { params: { [key]: value } }))}
                    onOpacity={(opacity) => change((c) => changeIndicator(c, slot, instance.instanceId, { opacity }))}
                    onReset={() => change((c) => resetIndicator(c, slot, instance.instanceId))}
                    onLine={(id, patch) => change((c) => changeIndicator(c, slot, instance.instanceId, { lines: withLineStyle(instance.lines, id, patch) }))}
                    onCancel={cancelEdit}
                    onDone={() => setEditing(null)}
                  />
                ))}
              </ul>
              {others.length > 0 && list.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    change((c) => copyIndicators(c, slot, others));
                    setCopied(true);
                  }}
                  className="mt-2 rounded-md border border-line px-2 py-1 text-[11px] hover:bg-surface-2"
                  title="Each other chart gets a copy of these with their settings, in place of its own"
                >
                  {copied ? "Done: the other charts have these" : `Use these on the other ${others.length === 1 ? "chart" : `${others.length} charts`} too`}
                </button>
              )}

              <Templates slot={slot} list={list} open={open} />

              <p className="mb-1.5 mt-4 text-[10px] font-semibold uppercase tracking-wide text-muted">Add</p>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search indicators"
                className="mb-1.5 w-full rounded-md border border-line bg-surface px-2 py-1 text-[12px] outline-none focus:border-accent"
              />
              {found.map((group) => (
                <div key={group.title}>
                  <p className="mt-2 px-2 text-[10px] font-medium text-muted">{group.title}</p>
                  <ul className="flex flex-col">
                    {group.list.map((def) => (
                      <li key={def.id}>
                        <button
                          type="button"
                          onClick={() => change((c) => addIndicator(c, slot, def.id))}
                          className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
                        >
                          <span className="font-medium">{def.name}</span>
                          <span className="line-clamp-2 text-[11px] text-muted">{def.description}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {found.length === 0 && <p className="px-2 py-1 text-muted">Nothing matches.</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function OnChart({
  instance,
  editing,
  onEdit,
  onVisible,
  onRemove,
  onParam,
  onOpacity,
  onReset,
  onLine,
  onCancel,
  onDone,
}: {
  instance: IndicatorInstance;
  editing: boolean;
  onEdit(): void;
  onVisible(visible: boolean): void;
  onRemove(): void;
  onParam(key: string, value: ParamValue): void;
  onOpacity(opacity: number): void;
  onReset(): void;
  onLine(id: string, patch: LineStyle): void;
  onCancel(): void;
  onDone(): void;
}) {
  const def = getIndicator(instance.definitionId);
  if (!def) return null;
  const summary = def.summary?.(instance.params);
  const opacity = instance.opacity ?? 1;
  return (
    <li className={`rounded-md ${editing ? "bg-surface-2" : ""}`}>
      <div className="flex items-center gap-1 px-1 py-0.5">
        <button
          type="button"
          aria-pressed={instance.visible}
          title={instance.visible ? "Hide" : "Show"}
          onClick={() => onVisible(!instance.visible)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted hover:text-text"
        >
          <Eye open={instance.visible} />
        </button>
        <button type="button" onClick={onEdit} className={`min-w-0 flex-1 truncate text-left ${instance.visible ? "" : "text-muted"}`} title="Settings">
          {def.name}
          {summary ? <span className="ml-1 font-mono text-[11px] text-muted">{summary}</span> : null}
          {opacity < 1 ? <span className="ml-1 font-mono text-[11px] text-muted">{Math.round(opacity * 100)}%</span> : null}
        </button>
        <button
          type="button"
          title="Settings"
          aria-pressed={editing}
          onClick={onEdit}
          className="flex h-6 w-6 items-center justify-center rounded text-muted hover:text-text"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M2 4h7M12 4h2M2 8h2M7 8h7M2 12h9M14 12h0" />
            <circle cx="10.5" cy="4" r="1.5" />
            <circle cx="5.5" cy="8" r="1.5" />
            <circle cx="12.5" cy="12" r="1.5" />
          </svg>
        </button>
        <button type="button" title="Take it off this chart" onClick={onRemove} className="flex h-6 w-6 items-center justify-center rounded text-muted hover:text-loss">
          ×
        </button>
      </div>
      {editing && (
        <div className="flex flex-col gap-2 px-2 pb-2 pt-1">
          <label className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-muted">Opacity</span>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={Math.round(opacity * 100)}
              onChange={(event) => onOpacity(Number(event.target.value) / 100)}
              className="flex-1 accent-[var(--accent)]"
            />
            <span className="tabular w-9 text-right font-mono text-[11px]">{Math.round(opacity * 100)}%</span>
          </label>
          {groupsOf(def.inputs.filter((input) => !(input.type === "color" && input.lines))).map(([group, inputs]) => (
            <fieldset key={group || "main"} className="flex flex-col gap-1.5">
              {group && <legend className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">{group}</legend>}
              {inputs.map((input) => (
                <Field key={input.key} input={input} value={instance.params[input.key] ?? def.defaults[input.key]} onChange={(v) => onParam(input.key, v)} />
              ))}
            </fieldset>
          ))}
          <StyleSection instance={instance} onLine={onLine} onParam={onParam} />
          <div className="mt-1 flex items-center gap-1.5">
            <button type="button" onClick={onReset} className="rounded-md px-2 py-0.5 text-[11px] text-muted hover:bg-surface hover:text-text">
              Reset to defaults
            </button>
            <span className="flex-1" />
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-line px-2 py-0.5 text-[11px] hover:bg-surface"
              title="Put its settings back as they were"
            >
              Cancel
            </button>
            <button type="button" onClick={onDone} className="rounded-md bg-accent px-2.5 py-0.5 text-[11px] font-medium text-accent-text hover:opacity-90">
              Done
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Each plotted line's colour, thickness and dashes, or hidden, as the chart last drew it with the trader's changes */
function StyleSection({
  instance,
  onLine,
  onParam,
}: {
  instance: IndicatorInstance;
  onLine(id: string, patch: LineStyle): void;
  onParam(key: string, value: ParamValue): void;
}) {
  const def = getIndicator(instance.definitionId);
  const lines = useSyncExternalStore(
    onPlotted,
    () => plottedLinesOf(instance.instanceId),
    () => undefined,
  );
  if (!lines?.length) return null;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">Style</legend>
      {lines.map((line) => (
        <StyleRow
          key={line.id}
          line={line}
          style={instance.lines?.[line.id] ?? {}}
          onChange={(patch) => onLine(line.id, patch)}
          setting={colourSetting(def?.inputs ?? [], line.id, instance, onParam)}
        />
      ))}
    </fieldset>
  );
}

const WIDTHS: LineWidth[] = [1, 2, 3, 4];

/** The indicator's own colour setting for a line, so the Style row sets it (its labels follow) rather than a second colour */
function colourSetting(inputs: InputSpec[], lineId: string, instance: IndicatorInstance, onParam: (key: string, value: ParamValue) => void) {
  const input = inputs.find((i) => i.type === "color" && i.lines?.includes(lineId));
  if (!input) return undefined;
  const value = instance.params[input.key];
  return { value: typeof value === "string" ? value : undefined, set: (v: string) => onParam(input.key, v) };
}

function StyleRow({
  line,
  style,
  onChange,
  setting,
}: {
  line: PlottedLine;
  style: LineStyle;
  onChange(patch: LineStyle): void;
  setting?: { value: string | undefined; set(value: string): void };
}) {
  const shown = !style.hidden;
  const color = style.color ?? (setting?.value && setting.value !== AUTO_COLOR ? setting.value : line.color);
  const hex = /^#[0-9a-f]{6}/i.test(color) ? color.slice(0, 7) : "#888888";
  const width = style.width ?? line.width;
  const dashed = style.dashed ?? line.dashed;
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="checkbox"
        checked={shown}
        onChange={(event) => onChange({ hidden: !event.target.checked || undefined })}
        className="accent-[var(--accent)]"
        aria-label={`Show ${line.title}`}
      />
      <span className={`min-w-0 flex-1 truncate ${shown ? "" : "text-muted"}`}>{line.title}</span>
      <input
        type="color"
        value={hex}
        disabled={!shown}
        onChange={(event) => {
          if (!setting) return onChange({ color: event.target.value });
          setting.set(event.target.value);
          if (style.color) onChange({ color: undefined });
        }}
        className="h-5 w-7 cursor-pointer rounded border border-line bg-surface disabled:opacity-40"
        aria-label={`${line.title} colour`}
        title={line.histogram && !style.color ? "Set one colour for every column" : "Colour"}
      />
      {!line.histogram && (
        <>
          <span className="flex overflow-hidden rounded border border-line" role="group" aria-label={`${line.title} thickness`}>
            {WIDTHS.map((w) => (
              <button
                key={w}
                type="button"
                disabled={!shown}
                aria-pressed={width === w}
                onClick={() => onChange({ width: w === line.width ? undefined : w })}
                title={`${w}px`}
                className={`flex h-5 w-5 items-center justify-center disabled:opacity-40 ${width === w ? "bg-surface text-text" : "text-muted hover:text-text"}`}
              >
                <span className="block w-3 rounded-full bg-current" style={{ height: w }} />
              </button>
            ))}
          </span>
          <button
            type="button"
            disabled={!shown}
            aria-pressed={dashed}
            onClick={() => onChange({ dashed: !dashed === line.dashed ? undefined : !dashed })}
            title={dashed ? "Dashed" : "Solid"}
            className={`flex h-5 w-6 items-center justify-center rounded border border-line disabled:opacity-40 ${dashed ? "text-text" : "text-muted hover:text-text"}`}
          >
            <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden>
              <path d="M1 2h14" stroke="currentColor" strokeWidth="1.6" strokeDasharray={dashed ? "3 2" : undefined} />
            </svg>
          </button>
        </>
      )}
      {(style.color || style.width || style.dashed !== undefined) && (
        <button
          type="button"
          onClick={() => onChange({ color: undefined, width: undefined, dashed: undefined })}
          title="As the indicator draws it"
          className="text-[10px] text-muted hover:text-text"
        >
          ↺
        </button>
      )}
    </div>
  );
}

/** Saved sets of indicators: put one on this chart in place of its own, save this chart's, delete one */
function Templates({ slot, list, open }: { slot: number; list: IndicatorInstance[]; open: boolean }) {
  const book = useTemplates();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [undo, setUndo] = useState<{ list: IndicatorInstance[]; name: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  useEffect(() => {
    setUndo(null);
    setNaming(false);
    setConfirming(null);
  }, [slot, open]);
  const save = () => {
    templateStore.set((b) => saveTemplate(b, name, list));
    setNaming(false);
    setName("");
  };
  if (!book.templates.length && !list.length) return null;
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">Templates</p>
      {book.templates.length > 0 && (
        <ul className="flex flex-col">
          {book.templates.map((t) => (
            <li key={t.id} className="group flex items-center gap-1 rounded-md hover:bg-surface-2">
              <button
                type="button"
                onClick={() => {
                  setUndo({ list: structuredClone(list), name: t.name });
                  indicatorStore.set((s) => ({ ...s, charts: applyTemplate(s.charts, slot, t) }));
                }}
                className="flex min-w-0 flex-1 items-baseline gap-2 px-2 py-1 text-left"
                title="Put these on this chart in place of its indicators"
              >
                <span className="truncate font-medium">{t.name}</span>
                <span className="truncate text-[11px] text-muted">
                  {t.indicators
                    .map((i) => getIndicator(i.definitionId)?.name)
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
              {confirming === t.id ? (
                <button
                  type="button"
                  onClick={() => templateStore.set((b) => deleteTemplate(b, t.id))}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-loss hover:bg-loss/10"
                >
                  Delete?
                </button>
              ) : (
                <button
                  type="button"
                  title="Delete this template"
                  aria-label={`Delete ${t.name}`}
                  onClick={() => setConfirming(t.id)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:text-loss focus:opacity-100 group-hover:opacity-100"
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {undo && (
        <p className="mt-1 flex items-center gap-2 px-2 text-[11px] text-muted">
          {undo.name} is on this chart.
          <button
            type="button"
            onClick={() => {
              indicatorStore.set((s) => ({ ...s, charts: setIndicators(s.charts, slot, undo.list) }));
              setUndo(null);
            }}
            className="font-medium text-accent hover:underline"
          >
            Undo
          </button>
        </p>
      )}
      {list.length > 0 &&
        (naming ? (
          <form
            className="mt-1 flex gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <input
              autoFocus
              value={name}
              maxLength={TEMPLATE_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                setNaming(false);
              }}
              placeholder="Template name"
              aria-label="Template name"
              className="min-w-0 flex-1 rounded-md border border-accent bg-surface px-2 py-0.5 text-[12px] outline-none"
            />
            <button type="submit" disabled={!name.trim()} className="rounded-md bg-accent px-2.5 py-0.5 text-[11px] font-medium text-accent-text disabled:opacity-40">
              Save
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setNaming(true)}
            className="mt-1 rounded-md px-2 py-1 text-left text-[11px] text-muted hover:bg-surface-2 hover:text-text"
            title="Save this chart's indicators with their settings; a template of the same name is replaced"
          >
            + Save these {list.length === 1 ? "as a template" : `${list.length} as a template`}
          </button>
        ))}
    </div>
  );
}

/** The settings by their group, in the order they come */
function groupsOf(inputs: InputSpec[]): [string, InputSpec[]][] {
  const groups = new Map<string, InputSpec[]>();
  for (const input of inputs) {
    const key = input.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), input]);
  }
  return [...groups];
}

function Field({ input, value, onChange }: { input: InputSpec; value: ParamValue | undefined; onChange(value: ParamValue): void }) {
  const field = "min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[12px] outline-none focus:border-accent";
  const row = (control: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      <label className="flex items-center gap-2">
        <span className="w-32 shrink-0 text-muted">{input.label}</span>
        {control}
      </label>
      {input.hint && <p className="pl-[8.5rem] text-[10px] leading-snug text-muted">{input.hint}</p>}
    </div>
  );
  switch (input.type) {
    case "boolean":
      return (
        <div className="flex flex-col gap-0.5">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} className="accent-[var(--accent)]" />
            <span>{input.label}</span>
          </label>
          {input.hint && <p className="pl-5 text-[10px] leading-snug text-muted">{input.hint}</p>}
        </div>
      );
    case "number":
      return row(
        <input
          type="number"
          min={input.min}
          max={input.max}
          step={input.step ?? "any"}
          value={Number(value ?? 0)}
          onChange={(event) => {
            const n = Number(event.target.value);
            if (event.target.value !== "" && Number.isFinite(n)) onChange(n);
          }}
          className={`${field} tabular font-mono`}
        />,
      );
    case "select":
      return row(
        <select value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} className={field}>
          {input.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>,
      );
    case "time":
      return row(<input type="time" value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} className={`${field} font-mono`} />);
    case "text":
      return row(
        input.multiline ? (
          <textarea value={String(value ?? "")} placeholder={input.placeholder} onChange={(event) => onChange(event.target.value)} rows={3} className={field} />
        ) : (
          <input type="text" value={String(value ?? "")} placeholder={input.placeholder} onChange={(event) => onChange(event.target.value)} className={field} />
        ),
      );
    case "color": {
      const auto = value === AUTO_COLOR;
      const hex = typeof value === "string" && /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : "#888888";
      // A colour with its own transparency keeps it when the colour is changed
      const alpha = typeof value === "string" && /^#[0-9a-f]{8}$/i.test(value) ? value.slice(7) : "";
      return row(
        <span className="flex flex-1 items-center gap-2">
          <input
            type="color"
            value={hex}
            disabled={auto}
            onChange={(event) => onChange(event.target.value + alpha)}
            className="h-6 w-9 cursor-pointer rounded border border-line bg-surface disabled:opacity-40"
          />
          {input.allowAuto && (
            <label className="flex cursor-pointer items-center gap-1 text-[11px] text-muted">
              <input type="checkbox" checked={auto} onChange={(event) => onChange(event.target.checked ? AUTO_COLOR : hex)} className="accent-[var(--accent)]" />
              Auto
            </label>
          )}
        </span>,
      );
    }
  }
}

function Eye({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      {open ? <circle cx="8" cy="8" r="2" /> : <path d="M2.5 13.5l11-11" />}
    </svg>
  );
}
