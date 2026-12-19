"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { offsetCopy } from "@/lib/drawings/geometry";
import {
  boxLookOf,
  COLORS,
  DASHES,
  drawingName,
  H_ALIGNS,
  justifyOf,
  labelAlignOf,
  newId,
  posOf,
  shownChoice,
  shownFor,
  TEXT_PX,
  TEXT_SIZES,
  V_ALIGNS,
  WIDTHS,
  type Align,
  type BoxExtend,
  type Dash,
  type Drawing,
  type Note,
  type Rectangle,
  type ShownChoice,
  type Style,
  type Tool,
} from "@/lib/drawings/model";
import {
  redo,
  rememberBoxLook,
  rememberGapLook,
  rememberStyle,
  rememberTextLook,
  setDrawingPrefs,
  setDrawings,
  styleFor,
  undo,
  useDrawingPrefs,
  useDrawings,
  useHistory,
  type Magnet,
} from "@/lib/drawings/store";
import type { TradeChart } from "./tradeChart";
import { BellIcon } from "@/components/alerts/Alerts";
import { alertable } from "@/lib/alerts/fromDrawing";
import { CopyIcon, EyeIcon, ListIcon, LockIcon, MagnetIcon, RedoIcon, TOOL_ICONS, TrashIcon, UndoIcon } from "./drawingIcons";

// The drawing tools around a chart: the rail down its left (tools in groups, the magnet, keep drawing, hide all, the
// list, delete), a small bar over the chart for the drawing selected (colour, thickness, dash, words, the timeframes it
// shows on, lock, hide, copy, delete), words written in place, and the keys. The chart (tradeChart.ts) does the drawing
// itself; this keeps the list saved (store.ts) and the choices.

interface ToolInfo {
  tool: Tool;
  name: string;
  /** ⌥ and this key's place picks it */
  key?: string;
}

const GROUPS: { name: string; tools: ToolInfo[] }[] = [
  {
    name: "Lines",
    tools: [
      { tool: "trend", name: "Trend line", key: "T" },
      { tool: "ray", name: "Ray" },
      { tool: "extended", name: "Extended line" },
      { tool: "arrow", name: "Arrow", key: "A" },
    ],
  },
  {
    name: "Levels",
    tools: [
      { tool: "hline", name: "Horizontal line", key: "H" },
      { tool: "hray", name: "Horizontal ray", key: "J" },
      { tool: "dol", name: "Draw on liquidity", key: "D" },
      { tool: "vline", name: "Vertical line", key: "V" },
    ],
  },
  {
    name: "Zones and measures",
    tools: [
      { tool: "rect", name: "Rectangle", key: "R" },
      { tool: "fvg", name: "Fair value gap", key: "G" },
      { tool: "half", name: "Halfway", key: "E" },
      { tool: "fib", name: "Fib retracement", key: "F" },
      { tool: "range", name: "Price range", key: "M" },
    ],
  },
  {
    name: "Words",
    tools: [
      { tool: "text", name: "Text", key: "N" },
      { tool: "callout", name: "Callout" },
    ],
  },
];

const ALL_TOOLS = GROUPS.flatMap((g) => g.tools);
const altName = (key?: string) => (key ? ` · ⌥${key}` : "");

const MAGNETS: { value: Magnet; name: string }[] = [
  { value: "near", name: "Magnet: near · points catch a wick or body edge close by" },
  { value: "strong", name: "Magnet: strong · points always go to the nearest price of the candle" },
  { value: "off", name: "Magnet: off · points go where you press" },
];

const SHOWN: { value: ShownChoice; name: string }[] = [
  { value: "all", name: "Every timeframe" },
  { value: "lower", name: "This and lower" },
  { value: "only", name: "This timeframe only" },
  { value: "higher", name: "This and higher" },
];

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

interface KitProps {
  chart: TradeChart | null;
  drawingsKey: string;
  /** The chart's timeframe, so a drawing's visibility is set and read for it */
  barSeconds: number;
  /** The rail's long and short positions: the page's own box */
  onPosition?: (side: "long" | "short") => void;
  /** The chart area: the chart and what the page lays over it */
  children: ReactNode;
  /**
   * Where the selected drawing's bar and the words being written go: the box of the chart being worked on, when the
   * area holds several charts. Absent, they go over the whole area.
   */
  overlay?: HTMLElement | null;
  /** A line's bar offers an alert on it (the Trade screen), and shows which lines have one */
  onAlert?: (drawing: Drawing) => void;
  alerted?: ReadonlySet<string>;
}

export function DrawingKit({ chart, drawingsKey, barSeconds, onPosition, children, overlay, onAlert, alerted }: KitProps) {
  const drawings = useDrawings(drawingsKey);
  const prefs = useDrawingPrefs();
  const history = useHistory(drawingsKey);
  const [tool, setTool] = useState<Tool>("cursor");
  /**
   * The tool stays picked after each drawing: only when double-clicked on the rail, and only until the cursor comes
   * back. Otherwise a tool goes back to the cursor after one drawing, so a stray press never draws another box. (A
   * saved "keep drawing" setting from before is no longer read: left on by accident, it made every press draw.)
   */
  const [kept, setKept] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const keyRef = useRef(drawingsKey);
  keyRef.current = drawingsKey;
  const drawingsRef = useRef(drawings);
  const area = useRef<HTMLDivElement>(null);
  drawingsRef.current = drawings;

  useEffect(() => {
    if (!chart) return;
    chart.setDrawingHandlers({
      onChange: (next) => setDrawings(keyRef.current, next),
      onSelect: (id) => setSelected(id),
      onToolDone: () => setTool("cursor"),
      onEditText: (id) => setEditing(id),
      styleFor,
    });
    // Another chart worked on: this one shows its drawings but no longer edits them
    return () => {
      chart.setDrawingHandlers(null);
      setSelected(null);
      setEditing(null);
    };
  }, [chart]);

  useEffect(() => {
    chart?.setDrawings(drawings);
  }, [chart, drawings]);

  useEffect(() => {
    chart?.setDrawingTool(tool, { ...prefs, keepTool: kept && tool !== "cursor" });
  }, [chart, tool, prefs, kept]);

  // Back on the cursor (Esc, the cursor, a click on the tool again): the next tool is for one drawing again
  useEffect(() => {
    if (tool === "cursor") setKept(false);
  }, [tool]);

  // Another market or run: nothing selected or being written
  useEffect(() => {
    setSelected(null);
    setEditing(null);
  }, [drawingsKey]);

  const change = (id: string, patch: (d: Drawing) => Drawing) => {
    const next = drawingsRef.current.map((d) => (d.id === id ? patch(d) : d));
    setDrawings(keyRef.current, next);
  };
  /** A change made on the bar: the look it leaves becomes the next box's, gap's or text's */
  const restyle = (id: string, patch: (d: Drawing) => Drawing) => {
    const was = drawingsRef.current.find((d) => d.id === id);
    if (!was) return;
    const now = patch(was);
    change(id, () => now);
    rememberLook(now);
  };
  const remove = (id: string) => {
    setDrawings(
      keyRef.current,
      drawingsRef.current.filter((d) => d.id !== id),
    );
    if (selected === id) setSelected(null);
  };

  /** A tool picked for one drawing, or (double-clicked) kept for several until Esc or the cursor */
  const pick = (next: Tool, keep = false) => {
    if (next === "long" || next === "short") {
      setTool("cursor");
      onPosition?.(next);
      return;
    }
    setEditing(null);
    if (keep && next !== "cursor") {
      setKept(true);
      setTool(next);
      return;
    }
    setKept(false);
    setTool((was) => (was === next && next !== "cursor" ? "cursor" : next));
  };

  // Keys, before the page's own: Esc, Delete, undo and redo, ⌥ letters for the tools
  const live = useRef({ tool, selected, chart, editing });
  live.current = { tool, selected, chart, editing };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing(event.target)) return;
      const { tool: t, selected: s, chart: c } = live.current;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.code === "KeyZ") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) redo(keyRef.current);
        else undo(keyRef.current);
        return;
      }
      if (mod && event.code === "KeyD" && s) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const original = drawingsRef.current.find((d) => d.id === s);
        if (!original) return;
        const copy = offsetCopy(original, (c?.barSeconds() ?? 300) * 5, 0, newId(), Date.now());
        setDrawings(keyRef.current, [...drawingsRef.current, copy]);
        c?.selectDrawing(copy.id);
        return;
      }
      if (event.key === "Escape") {
        if (c?.escapeDrawing() || t !== "cursor") {
          event.preventDefault();
          event.stopImmediatePropagation();
          setTool("cursor");
        }
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && s) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setDrawings(
          keyRef.current,
          drawingsRef.current.filter((d) => d.id !== s),
        );
        return;
      }
      if (event.altKey && !mod) {
        const found = ALL_TOOLS.find((x) => x.key && event.code === `Key${x.key}`);
        if (found) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setEditing(null);
          setKept(false);
          setTool((was) => (was === found.tool ? "cursor" : found.tool));
        }
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);

  const chosen = drawings.find((d) => d.id === selected) ?? null;

  /** The selected drawing's bar, over the chart it belongs to */
  const bar = chosen && !editing && (
    <OverPane pane={overlay ?? null} area={area}>
      <StyleBar
        key={chosen.id}
        drawing={chosen}
        barSeconds={barSeconds}
        onChange={(patch) => restyle(chosen.id, patch)}
        onStyle={(style) => {
          change(chosen.id, (d) => ({ ...d, style }));
          if (chosen.kind === "rect" && chosen.fvg) rememberGapLook({ [chosen.fvg]: style.color });
          else rememberStyle(chosen.kind, style);
        }}
        onEdit={() => setEditing(chosen.id)}
        onCopy={() => {
          const copy = offsetCopy(chosen, barSeconds * 5, 0, newId(), Date.now());
          setDrawings(drawingsKey, [...drawings, copy]);
          chart?.selectDrawing(copy.id);
        }}
        onRemove={() => remove(chosen.id)}
        onAlert={onAlert && alertable(chosen) ? () => onAlert(chosen) : undefined}
        alerted={!!alerted?.has(chosen.id)}
      />
    </OverPane>
  );
  /** The words being written, in place on their chart */
  const writing = (
    <>
      {editing && chart && (
        <TextEditor
          key={editing}
          chart={chart}
          drawing={drawings.find((d) => d.id === editing) ?? null}
          onDone={(text) => {
            const id = editing;
            setEditing(null);
            if (text === null) return;
            if (!text.trim()) return remove(id);
            change(id, (d) => (d.kind === "text" ? { ...d, text } : d));
          }}
        />
      )}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1">
      <Rail
        tool={tool}
        kept={kept}
        onPick={pick}
        prefs={prefs}
        count={drawings.length}
        drawings={drawings}
        canUndo={history.undo}
        canRedo={history.redo}
        onUndo={() => undo(drawingsKey)}
        onRedo={() => redo(drawingsKey)}
        onSelect={(id) => chart?.selectDrawing(id)}
        onToggleHidden={(id) => change(id, (d) => ({ ...d, hidden: !d.hidden }))}
        onRemove={remove}
        onRemoveAll={() => setDrawings(drawingsKey, [])}
        positions={!!onPosition}
      />
      <div ref={area} className="relative min-h-0 min-w-0 flex-1">
        {children}
        {bar}
        {overlay ? createPortal(writing, overlay) : writing}
      </div>
    </div>
  );
}

/**
 * The selected drawing's bar: centred over the chart it belongs to (the whole area when there is one chart), 32px from
 * its top, and kept inside the area, as a narrow chart beside others is often slimmer than the bar.
 */
function OverPane({ pane, area, children }: { pane: HTMLElement | null; area: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const self = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    const place = () => {
      if (!self.current) return;
      const a = box.getBoundingClientRect();
      const p = pane?.getBoundingClientRect() ?? a;
      const width = self.current.offsetWidth;
      const centre = p.left - a.left + p.width / 2;
      setAt({ left: Math.max(4, Math.min(a.width - width - 4, centre - width / 2)), top: p.top - a.top + 32 });
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(box);
    if (pane) watch.observe(pane);
    if (self.current) watch.observe(self.current);
    return () => watch.disconnect();
  }, [pane, area]);
  return (
    <div ref={self} className="absolute z-20" style={at ? { left: at.left, top: at.top } : { left: 0, top: 32, visibility: "hidden" }}>
      {children}
    </div>
  );
}

// ── The rail ──

function railButton(on: boolean): string {
  return `relative flex size-8 items-center justify-center rounded-md transition-colors ${on ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2 hover:text-text"}`;
}

function Rail(props: {
  tool: Tool;
  /** The tool picked stays picked after each drawing */
  kept: boolean;
  onPick(tool: Tool, keep?: boolean): void;
  prefs: { magnet: Magnet; keepTool: boolean; allHidden: boolean };
  count: number;
  drawings: Drawing[];
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  onSelect(id: string): void;
  onToggleHidden(id: string): void;
  onRemove(id: string): void;
  onRemoveAll(): void;
  positions: boolean;
}) {
  const { tool, onPick, prefs } = props;
  // Each group shows the tool last picked from it
  const [shownTool, setShownTool] = useState<Record<string, Tool>>(() => Object.fromEntries(GROUPS.map((g) => [g.name, g.tools[0].tool])));
  const [open, setOpen] = useState<string | null>(null);
  const rail = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      const inFlyout = target instanceof Element && target.closest("[data-rail-flyout]");
      if (rail.current && !rail.current.contains(target) && !inFlyout) setOpen(null);
    };
    const esc = (event: KeyboardEvent) => event.key === "Escape" && setOpen(null);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  // A tool picked by key shows on its group's button
  useEffect(() => {
    const group = GROUPS.find((g) => g.tools.some((x) => x.tool === tool));
    if (group) setShownTool((s) => (s[group.name] === tool ? s : { ...s, [group.name]: tool }));
  }, [tool]);

  const anchors = useRef<Record<string, HTMLDivElement | null>>({});
  const magnetNext: Record<Magnet, Magnet> = { near: "strong", strong: "off", off: "near" };
  const magnet = MAGNETS.find((m) => m.value === prefs.magnet)!;

  return (
    <div
      ref={rail}
      className="relative z-30 flex w-10 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-surface py-1.5 no-scrollbar"
      role="toolbar"
      aria-label="Drawing tools"
      aria-orientation="vertical"
    >
      <button
        type="button"
        className={railButton(tool === "cursor")}
        title="Cursor · Esc"
        aria-label="Cursor"
        aria-pressed={tool === "cursor"}
        onClick={() => onPick("cursor")}
      >
        {TOOL_ICONS.cursor}
      </button>
      <span className="my-1 h-px w-5 bg-line" />
      {GROUPS.map((group) => {
        const current = group.tools.find((x) => x.tool === shownTool[group.name]) ?? group.tools[0];
        const active = group.tools.some((x) => x.tool === tool);
        return (
          <div
            key={group.name}
            className="relative"
            ref={(el) => {
              anchors.current[group.name] = el;
            }}
          >
            <button
              type="button"
              className={railButton(active)}
              title={`${current.name}${altName(current.key)} · double-click to draw several · right-click for ${group.name.toLowerCase()}`}
              aria-label={active && props.kept ? `${current.name}, kept for several drawings` : current.name}
              aria-pressed={active}
              onClick={() => onPick(current.tool)}
              onDoubleClick={() => onPick(current.tool, true)}
              onContextMenu={(event) => {
                event.preventDefault();
                setOpen(open === group.name ? null : group.name);
              }}
            >
              {TOOL_ICONS[current.tool]}
              {active && props.kept && (
                <span
                  className="absolute -left-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-text text-surface"
                  title="Kept: draws again after each one · Esc to stop"
                >
                  <svg viewBox="0 0 8 8" width="7" height="7" aria-hidden>
                    <path d="M1.5 4.2a2.5 2.5 0 1 0 1-2M1.2 1v2h2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              )}
            </button>
            {group.tools.length > 1 && (
              <button
                type="button"
                aria-label={`More ${group.name.toLowerCase()}`}
                aria-expanded={open === group.name}
                onClick={() => setOpen(open === group.name ? null : group.name)}
                className="absolute -right-0.5 bottom-0 flex size-3 items-end justify-end text-muted hover:text-text"
              >
                <svg viewBox="0 0 6 6" width="6" height="6" aria-hidden>
                  <path d="M6 0v6H0z" fill="currentColor" />
                </svg>
              </button>
            )}
            {open === group.name && (
              <Flyout anchor={anchors.current[group.name]}>
                <div className="w-52 rounded-lg border border-line bg-surface p-1 shadow-lg" role="menu" aria-label={group.name}>
                  {group.tools.map((x) => (
                    <button
                      key={x.tool}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShownTool((s) => ({ ...s, [group.name]: x.tool }));
                        setOpen(null);
                        onPick(x.tool);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[12px] ${tool === x.tool ? "bg-surface-2" : "hover:bg-surface-2"}`}
                    >
                      <span className="text-muted">{TOOL_ICONS[x.tool]}</span>
                      <span className="flex-1">{x.name}</span>
                      {x.key && <span className="font-mono text-[10px] text-muted">⌥{x.key}</span>}
                    </button>
                  ))}
                </div>
              </Flyout>
            )}
          </div>
        );
      })}
      {props.positions && (
        <>
          <span className="my-1 h-px w-5 bg-line" />
          <button type="button" className={railButton(false)} title="Long position · ⌥L" aria-label="Long position" onClick={() => onPick("long")}>
            {TOOL_ICONS.long}
          </button>
          <button type="button" className={railButton(false)} title="Short position · ⌥S" aria-label="Short position" onClick={() => onPick("short")}>
            {TOOL_ICONS.short}
          </button>
        </>
      )}
      <span className="my-1 h-px w-5 bg-line" />
      <button
        type="button"
        className={railButton(prefs.magnet !== "off")}
        title={`${magnet.name} · ⌘ flips it while held`}
        aria-label={magnet.name}
        onClick={() => setDrawingPrefs({ magnet: magnetNext[prefs.magnet] })}
      >
        <MagnetIcon strong={prefs.magnet === "strong"} />
        {prefs.magnet === "off" && <span className="absolute h-px w-5 rotate-45 bg-current" aria-hidden />}
      </button>
      <button
        type="button"
        className={railButton(prefs.allHidden)}
        title={prefs.allHidden ? "Show the drawings" : "Hide every drawing"}
        aria-label={prefs.allHidden ? "Show the drawings" : "Hide every drawing"}
        aria-pressed={prefs.allHidden}
        onClick={() => setDrawingPrefs({ allHidden: !prefs.allHidden })}
      >
        <EyeIcon off={prefs.allHidden} />
      </button>
      <div
        className="relative"
        ref={(el) => {
          anchors.current.list = el;
        }}
      >
        <button
          type="button"
          className={railButton(open === "list")}
          title="Drawings on this market"
          aria-label="Drawings on this market"
          aria-expanded={open === "list"}
          onClick={() => setOpen(open === "list" ? null : "list")}
        >
          <ListIcon />
          {props.count > 0 && (
            <span className="absolute -right-0.5 -top-0.5 rounded-full bg-text px-1 font-mono text-[8.5px] leading-[13px] text-surface">{props.count}</span>
          )}
        </button>
        {open === "list" && (
          <Flyout anchor={anchors.current.list}>
            <DrawingList
              drawings={props.drawings}
              onSelect={(id) => {
                props.onSelect(id);
                setOpen(null);
              }}
              onToggleHidden={props.onToggleHidden}
              onRemove={props.onRemove}
              onRemoveAll={() => {
                props.onRemoveAll();
                setOpen(null);
              }}
            />
          </Flyout>
        )}
      </div>
      <span className="mt-auto" />
      <button
        type="button"
        className={railButton(false)}
        disabled={!props.canUndo}
        title="Undo · ⌘Z"
        aria-label="Undo"
        onClick={props.onUndo}
        style={{ opacity: props.canUndo ? 1 : 0.35 }}
      >
        <UndoIcon />
      </button>
      <button
        type="button"
        className={railButton(false)}
        disabled={!props.canRedo}
        title="Redo · ⇧⌘Z"
        aria-label="Redo"
        onClick={props.onRedo}
        style={{ opacity: props.canRedo ? 1 : 0.35 }}
      >
        <RedoIcon />
      </button>
    </div>
  );
}

/**
 * A rail menu drawn over the page beside the button it belongs to: the rail scrolls, so a menu inside it would be cut
 * off. Kept inside the window.
 */
function Flyout({ anchor, children }: { anchor: HTMLElement | null; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const height = box.current?.offsetHeight ?? 0;
      setPos({ left: r.right + 6, top: Math.max(8, Math.min(r.top, window.innerHeight - height - 8)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div ref={box} data-rail-flyout className="fixed z-[60]" style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0 }}>
      {children}
    </div>,
    document.body,
  );
}

function DrawingList(props: { drawings: Drawing[]; onSelect(id: string): void; onToggleHidden(id: string): void; onRemove(id: string): void; onRemoveAll(): void }) {
  const [sure, setSure] = useState(false);
  const sorted = [...props.drawings].sort((a, b) => b.created - a.created);
  return (
    <div className="flex max-h-96 w-64 flex-col rounded-lg border border-line bg-surface shadow-lg" role="dialog" aria-label="Drawings on this market">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="text-[12px] font-semibold">Drawings</span>
        <span className="font-mono text-[11px] text-muted">{props.drawings.length}</span>
      </div>
      {sorted.length === 0 ? (
        <p className="px-3 py-4 text-[12px] text-muted">Nothing drawn on this market yet. Pick a tool on the left and draw on the chart.</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-1">
          {sorted.map((d) => (
            <li key={d.id} className="group flex items-center gap-1 rounded-md hover:bg-surface-2">
              <button
                type="button"
                onClick={() => props.onSelect(d.id)}
                className={`flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[12px] ${d.hidden ? "text-muted" : ""}`}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: d.style.color === "auto" ? "var(--text)" : d.style.color }} />
                <span className="truncate">{d.kind === "text" && d.text ? d.text.split("\n")[0] : (d.label ?? drawingName(d))}</span>
              </button>
              <button
                type="button"
                aria-label={d.hidden ? "Show" : "Hide"}
                title={d.hidden ? "Show" : "Hide"}
                onClick={() => props.onToggleHidden(d.id)}
                className="p-1 text-muted hover:text-text"
              >
                <EyeIcon off={d.hidden} />
              </button>
              <button
                type="button"
                aria-label="Delete"
                title="Delete"
                onClick={() => props.onRemove(d.id)}
                className="p-1 pr-2 text-muted opacity-0 hover:text-loss focus:opacity-100 group-hover:opacity-100"
              >
                <TrashIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {sorted.length > 0 && (
        <div className="border-t border-line p-1.5">
          {sure ? (
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={props.onRemoveAll} className="flex-1 rounded-md bg-loss-bg px-2 py-1 text-[12px] font-semibold text-on-loss">
                Delete all {props.drawings.length}
              </button>
              <button type="button" onClick={() => setSure(false)} className="rounded-md px-2 py-1 text-[12px] text-muted hover:text-text">
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSure(true)}
              className="w-full rounded-md px-2 py-1 text-left text-[12px] text-muted hover:bg-surface-2 hover:text-loss"
            >
              Delete every drawing… <span className="text-[11px]">(⌘Z brings them back)</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── The bar for the drawing selected ──

const barButton = "flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] text-muted hover:bg-surface-2 hover:text-text";

function StyleBar(props: {
  drawing: Drawing;
  barSeconds: number;
  onChange(patch: (d: Drawing) => Drawing): void;
  onStyle(style: Style): void;
  onEdit(): void;
  onCopy(): void;
  onRemove(): void;
  onAlert?: () => void;
  alerted?: boolean;
}) {
  const { drawing: d, barSeconds } = props;
  const [menu, setMenu] = useState<"color" | "label" | "fib" | "fill" | "text" | null>(null);
  const color = d.style.color === "auto" ? "var(--text)" : d.style.color;
  const choice = shownChoice(d, barSeconds);
  const lineKinds =
    d.kind === "trend" || d.kind === "arrow" || d.kind === "hline" || d.kind === "vline" || d.kind === "rect" || d.kind === "half" || d.kind === "fib" || d.kind === "range";
  const labelled = d.kind === "trend" || d.kind === "arrow" || d.kind === "hline" || d.kind === "vline" || d.kind === "rect" || d.kind === "half";
  const asRect = (patch: (r: Rectangle) => Rectangle) => props.onChange((x) => (x.kind === "rect" ? patch(x) : x));
  const asText = (patch: (n: Note) => Note) => props.onChange((x) => (x.kind === "text" ? patch(x) : x));
  const nextWidth = WIDTHS[(WIDTHS.indexOf(d.style.width) + 1) % WIDTHS.length];
  const nextDash: Dash = DASHES[(DASHES.indexOf(d.style.dash) + 1) % DASHES.length];

  return (
    <div className="flex items-center gap-0.5 rounded-lg border border-line bg-surface p-1 shadow-md" role="toolbar" aria-label={`${drawingName(d)} style`}>
      <span className="whitespace-nowrap px-1.5 text-[11px] font-medium text-muted">{drawingName(d)}</span>
      <span className="mx-0.5 h-4 w-px bg-line" />
      <div className="relative">
        <button
          type="button"
          className={barButton}
          title="Colour"
          aria-label="Colour"
          aria-expanded={menu === "color"}
          onClick={() => setMenu(menu === "color" ? null : "color")}
        >
          <span className="size-3.5 rounded-full border border-line" style={{ background: color }} />
        </button>
        {menu === "color" && (
          <div className="absolute left-0 top-full z-30 mt-1 flex w-max items-center gap-1 rounded-lg border border-line bg-surface p-1.5 shadow-lg">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={c === "auto" ? "Text colour" : c}
                onClick={() => {
                  props.onStyle({ ...d.style, color: c });
                  setMenu(null);
                }}
                className={`size-5 rounded-full border ${d.style.color === c ? "border-text ring-1 ring-text" : "border-line"}`}
                style={{ background: c === "auto" ? "var(--text)" : c }}
              />
            ))}
            <label
              className="relative size-5 cursor-pointer overflow-hidden rounded-full border border-line"
              title="Any colour"
              style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}
            >
              <input
                type="color"
                className="absolute inset-0 cursor-pointer opacity-0"
                value={d.style.color.startsWith("#") ? d.style.color : "#2962ff"}
                onChange={(event) => props.onStyle({ ...d.style, color: event.target.value })}
                aria-label="Any colour"
              />
            </label>
          </div>
        )}
      </div>
      {lineKinds && (
        <>
          <button
            type="button"
            className={barButton}
            title={`Thickness ${d.style.width}px`}
            aria-label={`Thickness ${d.style.width} pixels`}
            onClick={() => props.onStyle({ ...d.style, width: nextWidth })}
          >
            <span className="block w-5 rounded-full bg-current" style={{ height: d.style.width }} />
            <span className="font-mono text-[10px]">{d.style.width}</span>
          </button>
          <button
            type="button"
            className={barButton}
            title={`Line: ${d.style.dash}`}
            aria-label={`Line style ${d.style.dash}`}
            onClick={() => props.onStyle({ ...d.style, dash: nextDash })}
          >
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden>
              <path
                d="M0 4h20"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeDasharray={d.style.dash === "dashed" ? "5 3" : d.style.dash === "dotted" ? "1.5 2.5" : undefined}
              />
            </svg>
          </button>
        </>
      )}
      {d.kind === "hline" && d.from && (
        <button
          type="button"
          className={`${barButton} font-mono text-[10px] ${d.draw ? "bg-surface-2 text-text" : ""}`}
          aria-pressed={!!d.draw}
          title={d.draw ? "A draw on liquidity: named DOL, faded once reached · press to make it a plain ray" : "Mark it as a draw on liquidity"}
          onClick={() => props.onChange((x) => (x.kind === "hline" ? { ...x, draw: !x.draw || undefined } : x))}
        >
          DOL
        </button>
      )}
      {d.kind === "rect" && <BoxControls box={d} color={color} open={menu === "fill"} onOpen={(on) => setMenu(on ? "fill" : null)} onChange={asRect} />}
      {d.kind === "half" && (
        <>
          <button
            type="button"
            className={`${barButton} text-[11px] ${d.shade === "b" ? "bg-surface-2 text-text" : ""}`}
            aria-pressed={d.shade === "b"}
            title="Shade the other half"
            onClick={() => props.onChange((x) => (x.kind === "half" ? { ...x, shade: x.shade === "b" ? undefined : "b" } : x))}
          >
            Flip
          </button>
          <button
            type="button"
            className={`${barButton} text-[11px] ${d.extend ? "bg-surface-2 text-text" : ""}`}
            aria-pressed={!!d.extend}
            title="Carry it on to the chart's right edge"
            onClick={() => props.onChange((x) => (x.kind === "half" ? { ...x, extend: !x.extend || undefined } : x))}
          >
            → Edge
          </button>
        </>
      )}
      {d.kind === "text" && (
        <>
          <button
            type="button"
            className={`${barButton} font-bold ${d.bold ? "bg-surface-2 text-text" : ""}`}
            aria-pressed={d.bold}
            title="Bold"
            onClick={() => asText((x) => ({ ...x, bold: !x.bold }))}
          >
            B
          </button>
          <div className="relative">
            <button
              type="button"
              className={`${barButton} ${menu === "text" ? "bg-surface-2 text-text" : ""}`}
              title="Size, place and look of the words"
              aria-expanded={menu === "text"}
              onClick={() => setMenu(menu === "text" ? null : "text")}
            >
              <span className="font-mono text-[10px]">{d.size.toUpperCase()}</span>
              <AlignGlyph h={justifyOf(d)} />
            </button>
            {menu === "text" && <TextPanel note={d} onChange={asText} />}
          </div>
          <button type="button" className={barButton} title="Write · or double-click the words" onClick={props.onEdit}>
            Edit
          </button>
        </>
      )}
      {labelled && (
        <div className="relative">
          <button
            type="button"
            className={`${barButton} ${d.label ? "text-text" : ""}`}
            title="Words on the line"
            aria-label="Words on the line"
            aria-expanded={menu === "label"}
            onClick={() => setMenu(menu === "label" ? null : "label")}
          >
            Aa
          </button>
          {menu === "label" && (
            <div className="absolute left-0 top-full z-30 mt-1 w-60 space-y-2 rounded-lg border border-line bg-surface p-2 shadow-lg">
              <input
                autoFocus
                defaultValue={d.label ?? ""}
                placeholder={d.kind === "rect" ? "FVG, OB, 4H gap…" : "PDH, target, 1H high…"}
                maxLength={60}
                aria-label="Words on the line"
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "Escape") setMenu(null);
                  event.stopPropagation();
                }}
                onChange={(event) => props.onChange((x) => ({ ...x, label: event.target.value || undefined }))}
                className="w-full rounded-md border border-line bg-surface px-2 py-1 text-[12px]"
              />
              <SizeChips value={d.labelSize ?? "s"} onPick={(labelSize) => props.onChange((x) => ({ ...x, labelSize }))} />
              <div className="flex items-start gap-3">
                <AlignGrid
                  value={labelAlignOf(d)}
                  onPick={(labelAlign) => props.onChange((x) => ({ ...x, labelAlign }))}
                  names={d.kind === "rect" ? BOX_PLACES : d.kind === "vline" ? VLINE_PLACES : LINE_PLACES}
                />
                <p className="pt-0.5 text-[11px] leading-snug text-muted">
                  {d.kind === "rect"
                    ? "Where in the box. Top or bottom words go just outside a box too thin for them."
                    : d.kind === "vline"
                      ? "Top, middle or foot of the line, and which side."
                      : "Along the line, and over it, on it or under it."}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
      {d.kind === "fib" && (
        <div className="relative">
          <button type="button" className={barButton} title="Levels" aria-expanded={menu === "fib"} onClick={() => setMenu(menu === "fib" ? null : "fib")}>
            Levels
          </button>
          {menu === "fib" && (
            <div className="absolute left-0 top-full z-30 mt-1 grid w-60 grid-cols-3 gap-1 rounded-lg border border-line bg-surface p-2 shadow-lg">
              {d.levels.map((level, i) => (
                <label key={level.value} className="flex items-center gap-1.5 font-mono text-[11px]">
                  <input
                    type="checkbox"
                    checked={level.on}
                    onChange={() => props.onChange((x) => (x.kind === "fib" ? { ...x, levels: x.levels.map((l, j) => (j === i ? { ...l, on: !l.on } : l)) } : x))}
                  />
                  {level.value}
                </label>
              ))}
              <label className="col-span-3 mt-1 flex items-center gap-1.5 border-t border-line pt-1.5 text-[11px]">
                <input type="checkbox" checked={d.extend} onChange={() => props.onChange((x) => (x.kind === "fib" ? { ...x, extend: !x.extend } : x))} />
                Run the levels to the right edge
              </label>
            </div>
          )}
        </div>
      )}
      <span className="mx-0.5 h-4 w-px bg-line" />
      <select
        value={choice === "custom" ? "custom" : choice}
        onChange={(event) => props.onChange((x) => ({ ...x, shown: shownFor(event.target.value as ShownChoice, barSeconds) }))}
        aria-label="Timeframes it shows on"
        title="Timeframes it shows on, read from this one"
        className="h-7 rounded-md bg-surface px-1 text-[12px] text-muted hover:text-text"
      >
        {choice === "custom" && <option value="custom">Set on another timeframe</option>}
        {SHOWN.map((s) => (
          <option key={s.value} value={s.value}>
            {s.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`${barButton} ${d.locked ? "text-text" : ""}`}
        aria-pressed={!!d.locked}
        title={d.locked ? "Locked: a press selects it but never moves it" : "Lock in place"}
        onClick={() => props.onChange((x) => ({ ...x, locked: !x.locked }))}
      >
        <LockIcon open={!d.locked} />
      </button>
      {props.onAlert && (
        <button
          type="button"
          className={`${barButton} ${props.alerted ? "text-warn" : ""}`}
          aria-pressed={!!props.alerted}
          title={props.alerted ? "Its alert: change or delete it" : "Alert when price crosses this line"}
          aria-label={props.alerted ? "Change its alert" : "Add an alert"}
          onClick={props.onAlert}
        >
          <BellIcon />
        </button>
      )}
      <button type="button" className={barButton} title="Copy · ⌘D" aria-label="Copy" onClick={props.onCopy}>
        <CopyIcon />
      </button>
      <button
        type="button"
        className={barButton}
        title="Hide · show it again from the list"
        aria-label="Hide"
        onClick={() => props.onChange((x) => ({ ...x, hidden: true }))}
      >
        <EyeIcon off />
      </button>
      <button type="button" className={`${barButton} hover:text-loss`} title="Delete · Delete key" aria-label="Delete" onClick={props.onRemove}>
        <TrashIcon />
      </button>
    </div>
  );
}

// ── Words written in place ──

function TextEditor({ chart, drawing, onDone }: { chart: TradeChart; drawing: Drawing | null; onDone(text: string | null): void }) {
  const box = useMemo(() => (drawing ? chart.textBoxOf(drawing.id) : null), [chart, drawing]);
  const [text, setText] = useState(drawing?.kind === "text" ? drawing.text : "");
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  if (!drawing || drawing.kind !== "text" || !box) return null;
  const px = TEXT_PX[drawing.size] ?? TEXT_PX.m;
  return (
    <textarea
      autoFocus
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => finish(text)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          finish(text);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          // A new one left empty goes; one already written keeps its words
          finish(drawing.text ? null : "");
        }
      }}
      placeholder="Write here · Enter to finish"
      rows={Math.max(1, text.split("\n").length)}
      aria-label="Words on the chart"
      className="absolute z-30 resize-none rounded border border-text bg-surface px-1.5 py-1 leading-snug shadow-md outline-none"
      style={{
        left: box.left,
        top: box.top,
        minWidth: Math.max(160, box.width + 24),
        fontSize: px,
        fontWeight: drawing.bold ? 600 : 400,
        fontFamily: drawing.mono ? "var(--font-mono, ui-monospace)" : undefined,
        textAlign: justifyOf(drawing),
        color: drawing.style.color === "auto" ? "var(--text)" : drawing.style.color,
      }}
    />
  );
}

// ── Boxes ──

const EXTENDS: { value: BoxExtend; name: string }[] = [
  { value: "none", name: "Ends at its right side" },
  { value: "right", name: "Runs to the right edge" },
  { value: "fill", name: "Runs right until price fills the gap" },
];

function BoxControls({
  box,
  color,
  open,
  onOpen,
  onChange,
}: {
  box: Rectangle;
  color: string;
  open: boolean;
  onOpen(on: boolean): void;
  onChange(patch: (r: Rectangle) => Rectangle): void;
}) {
  const look = boxLookOf(box);
  const extends_ = EXTENDS.filter((e) => e.value !== "fill" || box.fvg);
  const extend = extends_.find((e) => e.value === look.extend) ?? extends_[0];
  const nextExtend = extends_[(extends_.indexOf(extend) + 1) % extends_.length].value;
  return (
    <>
      <div className="relative">
        <button
          type="button"
          className={`${barButton} ${open ? "bg-surface-2 text-text" : ""}`}
          title={`Shading ${Math.round(look.fill * 100)}%`}
          aria-label="Shading inside"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          <span className="size-3.5 rounded-sm border border-line" style={{ background: color, opacity: 0.15 + look.fill * 1.4 }} />
          <span className="font-mono text-[10px]">{Math.round(look.fill * 100)}</span>
        </button>
        {open && (
          <div className="absolute left-0 top-full z-30 mt-1 w-48 rounded-lg border border-line bg-surface p-2 shadow-lg">
            <label className="flex items-center justify-between text-[11px] text-muted">
              Shading <span className="font-mono text-text">{Math.round(look.fill * 100)}%</span>
            </label>
            <input
              type="range"
              min={0}
              max={60}
              step={1}
              value={Math.round(look.fill * 100)}
              onChange={(event) => onChange((r) => ({ ...r, fill: Number(event.target.value) / 100 }))}
              className="mt-1 w-full"
              aria-label="Shading"
            />
            <div className="mt-1.5 flex gap-1">
              {[0, 10, 18, 30].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => onChange((r) => ({ ...r, fill: v / 100 }))}
                  className="flex-1 rounded-md border border-line py-0.5 font-mono text-[10.5px] text-muted hover:text-text"
                >
                  {v}%
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <button
        type="button"
        className={`${barButton} ${look.border ? "text-text" : ""}`}
        aria-pressed={look.border}
        title={look.border ? "Outline: on" : "Outline: off · a faint one shows while you work on it"}
        aria-label="Outline"
        onClick={() => onChange((r) => ({ ...r, border: !look.border }))}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <rect
            x="2.5"
            y="3.5"
            width="11"
            height="9"
            rx="1"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeDasharray={look.border ? undefined : "1.5 2"}
          />
        </svg>
      </button>
      <button
        type="button"
        className={`${barButton} ${look.extend !== "none" ? "text-text" : ""}`}
        title={`${extend.name} · click to change`}
        aria-label={extend.name}
        onClick={() => onChange((r) => ({ ...r, extend: nextExtend }))}
      >
        <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden>
          <rect x="1.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.2" />
          {look.extend !== "none" && (
            <path
              d={look.extend === "fill" ? "M9 8h5" : "M9 8h7M13.5 5.5L16 8l-2.5 2.5"}
              stroke="currentColor"
              strokeWidth="1.2"
              fill="none"
              strokeDasharray={look.extend === "fill" ? "1.5 1.5" : undefined}
            />
          )}
          {look.extend === "fill" && <path d="M15 4v8" stroke="currentColor" strokeWidth="1.4" />}
        </svg>
      </button>
      <button
        type="button"
        className={`${barButton} ${look.mid ? "text-text" : ""}`}
        aria-pressed={look.mid}
        title={look.mid ? "50% line: on" : "50% line (a gap's consequent encroachment)"}
        aria-label="50% line"
        onClick={() => onChange((r) => ({ ...r, mid: !look.mid }))}
      >
        <span className="font-mono text-[10.5px]">50%</span>
      </button>
    </>
  );
}

// ── Words: size, place, look ──

const SIZE_NAMES = { xs: "XS", s: "S", m: "M", l: "L", xl: "XL" } as const;

function SizeChips({ value, onPick }: { value: Note["size"]; onPick(size: Note["size"]): void }) {
  return (
    <div className="flex gap-0.5 rounded-md bg-surface-2 p-0.5" role="radiogroup" aria-label="Size">
      {TEXT_SIZES.map((size) => (
        <button
          key={size}
          type="button"
          role="radio"
          aria-checked={value === size}
          title={`${TEXT_PX[size]}px`}
          onClick={() => onPick(size)}
          className={`flex-1 rounded py-0.5 font-mono text-[10.5px] ${value === size ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}
        >
          {SIZE_NAMES[size]}
        </button>
      ))}
    </div>
  );
}

type PlaceNames = { h: Record<Align["h"], string>; v: Record<Align["v"], string> };
const LINE_PLACES: PlaceNames = { h: { left: "left end", center: "middle", right: "right end" }, v: { top: "Above", middle: "On the line", bottom: "Below" } };
const VLINE_PLACES: PlaceNames = { h: { left: "top", center: "middle", right: "foot" }, v: { top: "Left side", middle: "On the line", bottom: "Right side" } };
const BOX_PLACES: PlaceNames = { h: { left: "left", center: "centre", right: "right" }, v: { top: "Top", middle: "Middle", bottom: "Bottom" } };
const TEXT_PLACES: PlaceNames = {
  h: { left: "left of the point", center: "centred on the point", right: "right of the point" },
  v: { top: "Above", middle: "Level with it", bottom: "Below" },
};

/** Nine places as a grid: the one picked filled, each named on hover */
function AlignGrid({ value, onPick, names }: { value: Align; onPick(align: Align): void; names: PlaceNames }) {
  return (
    <div className="grid w-max shrink-0 grid-cols-3 gap-0.5 rounded-md border border-line p-0.5" role="radiogroup" aria-label="Place">
      {V_ALIGNS.map((v) =>
        H_ALIGNS.map((h) => {
          const on = value.h === h && value.v === v;
          return (
            <button
              key={`${v}-${h}`}
              type="button"
              role="radio"
              aria-checked={on}
              title={`${names.v[v]} · ${names.h[h]}`}
              aria-label={`${names.v[v]} · ${names.h[h]}`}
              onClick={() => onPick({ h, v })}
              className={`flex size-5 items-center justify-center rounded ${on ? "bg-text" : "hover:bg-surface-2"}`}
            >
              <span className={`block h-[3px] w-2.5 rounded-full ${on ? "bg-surface" : "bg-muted/60"}`} />
            </button>
          );
        }),
      )}
    </div>
  );
}

/** Three short lines lined up left, centre or right */
function AlignGlyph({ h }: { h: Align["h"] }) {
  const x = (w: number) => (h === "left" ? 1 : h === "right" ? 13 - w : (14 - w) / 2);
  return (
    <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden>
      {[12, 7, 10].map((w, i) => (
        <rect key={i} x={x(w)} y={1.5 + i * 3.6} width={w} height="1.6" rx="0.8" fill="currentColor" />
      ))}
    </svg>
  );
}

function TextPanel({ note, onChange }: { note: Note; onChange(patch: (n: Note) => Note): void }) {
  const toggle = (on: boolean, name: string, flip: () => void, hint: string) => (
    <button
      type="button"
      aria-pressed={on}
      title={hint}
      onClick={flip}
      className={`flex-1 rounded-md border px-1.5 py-1 text-[11px] ${on ? "border-text text-text" : "border-line text-muted hover:text-text"}`}
    >
      {name}
    </button>
  );
  return (
    <div className="absolute left-0 top-full z-30 mt-1 w-64 space-y-2.5 rounded-lg border border-line bg-surface p-2.5 shadow-lg">
      <div>
        <p className="mb-1 text-[10.5px] font-medium uppercase tracking-wide text-muted">Size</p>
        <SizeChips value={note.size} onPick={(size) => onChange((n) => ({ ...n, size }))} />
      </div>
      <div className="flex items-start gap-3">
        <div>
          <p className="mb-1 text-[10.5px] font-medium uppercase tracking-wide text-muted">Place</p>
          <AlignGrid value={posOf(note)} onPick={(pos) => onChange((n) => ({ ...n, pos, justify: undefined }))} names={TEXT_PLACES} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="mb-1 text-[10.5px] font-medium uppercase tracking-wide text-muted">Lines</p>
          <div className="flex gap-0.5 rounded-md bg-surface-2 p-0.5" role="radiogroup" aria-label="Line up lines">
            {H_ALIGNS.map((h) => (
              <button
                key={h}
                type="button"
                role="radio"
                aria-checked={justifyOf(note) === h}
                title={`Lines lined up ${h === "center" ? "in the centre" : `on the ${h}`}`}
                onClick={() => onChange((n) => ({ ...n, justify: h }))}
                className={`flex flex-1 justify-center rounded py-1 ${justifyOf(note) === h ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}
              >
                <AlignGlyph h={h} />
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[10.5px] leading-snug text-muted">The grid sets where the words sit round the point you placed.</p>
        </div>
      </div>
      <div className="flex gap-1">
        {toggle(
          note.backdrop !== false,
          "Backdrop",
          () => onChange((n) => ({ ...n, backdrop: n.backdrop === false ? undefined : false })),
          "A panel behind the words, so they read over candles",
        )}
        {toggle(!!note.frame, "Outline", () => onChange((n) => ({ ...n, frame: !n.frame || undefined })), "An outline round the words")}
        {toggle(!!note.mono, "Mono", () => onChange((n) => ({ ...n, mono: !n.mono || undefined })), "The chart's monospaced font, for prices")}
      </div>
    </div>
  );
}

/** The look a drawing was just given becomes the next of its kind's */
function rememberLook(d: Drawing): void {
  if (d.kind === "rect") {
    if (d.fvg) rememberGapLook({ ...boxLookOf(d), named: !!d.label });
    else rememberBoxLook(boxLookOf(d));
  } else if (d.kind === "text") {
    rememberTextLook({ size: d.size, bold: d.bold, pos: d.pos, justify: d.justify, backdrop: d.backdrop, frame: d.frame, mono: d.mono });
  }
}
