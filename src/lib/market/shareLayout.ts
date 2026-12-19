import { GRID_MODES, gridLines, lookStyle, type ChartLook, type GridMode } from "../chartLook";
import { PRESETS, sameStyle, styleOf, type ChartStyle } from "../chartStyle";
import { HTF_DEFAULT, panelCandlesOf } from "../htf/panels";
import type { LineStyle, LineStyles, LineWidth } from "../indicators/lineStyle";
import { createInstance, getIndicator } from "../indicators/registry";
import type { IndicatorDefinition, IndicatorInstance, InputSpec, ParamValue, Params } from "../indicators/types";
import { NAME_LENGTH, snapshotOf, type LayoutBook, type LayoutSnapshot } from "./layouts";
import { SYMBOLS } from "./symbols";
import { parseTimeframe, sortTimeframes, type Timeframe } from "./types";
import { countOf, LAYOUTS, LINKS, type Pane } from "./workspace";

// A layout as a code to send someone (16 Dec 2026: to hand an exact chart and indicator setup to someone else):
// its charts, how they sit, the higher-timeframe candles, every indicator with all its settings and line styles, and the
// candles and colours. Nothing else: no accounts, risk, drawings or journal. The code is text between brackets, so it
// can be pasted with the message around it. Everything read back is checked, as it comes from outside the app: what this
// version does not know is left out and counted, never put on a chart.

const VERSION = 1;
const OPEN = "[arena18-layout:";
/** How codes began before the app was named Arena 18: still read */
const OLD_OPEN = "[sinktrades-layout:";
/** The most a code, and what it unpacks to, may hold: far past any real layout, short of one made to choke the page */
const MOST_CODE = 200_000;
const MOST_TEXT = 1_000_000;
const MOST_INDICATORS = 40;

/** The candles and colours every chart shares */
export interface SharedLook {
  grid: GridMode;
  style: ChartStyle;
}

export interface SharedLayout {
  name: string;
  snap: LayoutSnapshot;
  look: SharedLook | null;
  /** Which of its indicators' tables are folded away, by key */
  folded: string[];
  /** Indicators the sender has that this version does not */
  missing: number;
}

export type ReadResult = { ok: true; shared: SharedLayout } | { ok: false; why: string };

export const lookToShare = (look: ChartLook): SharedLook => ({ grid: look.grid, style: lookStyle(look) });

/** Whether two looks draw the same */
export function sameLook(a: SharedLook, b: SharedLook): boolean {
  const [x, y] = [gridLines(a.grid), gridLines(b.grid)];
  return x.vert === y.vert && x.horz === y.horz && sameStyle(a.style, b.style);
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, most: number): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  // A refused chunk is reported by the reader below
  void writer.write(bytes as BufferSource).catch(() => {});
  void writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) {
      void reader.cancel().catch(() => {});
      throw new Error("too large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Whether a folding table's key is one of these indicators' ("boom" and "boom-dash" are Boom°'s) */
const foldsOf = (snap: LayoutSnapshot) => {
  const ids = new Set(snap.panes.flatMap((_, i) => (snap.indicators[i] ?? []).map((x) => x.definitionId)));
  return (key: string) => [...ids].some((id) => key === id || key.startsWith(`${id}-`));
};

/** The folded tables once a shared layout is loaded: its indicators' as they were sent, every other as it was */
export function foldedWith(now: readonly string[], shared: Pick<SharedLayout, "snap" | "folded">): string[] {
  const its = foldsOf(shared.snap);
  return [...now.filter((key) => !its(key)), ...shared.folded];
}

/** A layout as the code to send */
export async function writeLayoutCode(name: string, snap: LayoutSnapshot, look: SharedLook | null, folded: readonly string[] = []): Promise<string> {
  const count = snap.panes.length;
  const indicators = Array.from({ length: count }, (_, i) =>
    (snap.indicators[i] ?? []).map(({ instanceId: _id, ...rest }) => {
      void _id;
      return rest;
    }),
  );
  const text = JSON.stringify({ v: VERSION, name, ...snapshotOf(snap), indicators, look, folded: folded.filter(foldsOf(snap)) });
  const packed = await through(new TextEncoder().encode(text), new CompressionStream("deflate-raw"), MOST_TEXT);
  let raw = "";
  for (const b of packed) raw += String.fromCharCode(b);
  return `${OPEN}${btoa(raw)}]`;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const isText = (v: unknown, most: number): v is string => typeof v === "string" && v.length <= most;

/** A setting's value as sent, if this version's setting can hold it */
function valueFor(input: InputSpec | undefined, fallback: ParamValue, sent: unknown): ParamValue {
  if (typeof sent !== typeof fallback) return fallback;
  if (typeof sent === "number") {
    if (!Number.isFinite(sent)) return fallback;
    const range = input?.type === "number" ? input : undefined;
    return Math.min(range?.max ?? Infinity, Math.max(range?.min ?? -Infinity, sent));
  }
  if (typeof sent === "string") {
    if (sent.length > 5000) return fallback;
    if (input?.type === "select" && !input.options.some((o) => o.value === sent)) return fallback;
  }
  return sent as ParamValue;
}

function paramsFor(def: IndicatorDefinition, sent: unknown): Params {
  const from = record(sent);
  return Object.fromEntries(
    Object.entries(def.defaults).map(([key, value]) => [
      key,
      valueFor(
        def.inputs.find((i) => i.key === key),
        value,
        from[key],
      ),
    ]),
  );
}

function linesFor(sent: unknown): LineStyles | undefined {
  const out: LineStyles = {};
  for (const [id, value] of Object.entries(record(sent)).slice(0, 100)) {
    const s = record(value);
    const line: LineStyle = {};
    if (isText(s.color, 64)) line.color = s.color;
    if ([1, 2, 3, 4].includes(s.width as number)) line.width = s.width as LineWidth;
    if (typeof s.dashed === "boolean") line.dashed = s.dashed;
    if (s.hidden === true) line.hidden = true;
    if (Object.keys(line).length) out[id] = line;
  }
  return Object.keys(out).length ? out : undefined;
}

/** An indicator as sent, under an id of its own; null for one this version does not have */
function indicatorFor(sent: unknown): IndicatorInstance | null {
  const s = record(sent);
  const def = typeof s.definitionId === "string" ? getIndicator(s.definitionId) : undefined;
  if (!def) return null;
  const lines = linesFor(s.lines);
  return {
    ...createInstance(def),
    params: paramsFor(def, s.params),
    visible: s.visible !== false,
    ...(typeof s.opacity === "number" && Number.isFinite(s.opacity) ? { opacity: Math.min(1, Math.max(0.1, s.opacity)) } : {}),
    ...(lines ? { lines } : {}),
  };
}

const timeframeFor = (v: unknown): Timeframe | null => (isText(v, 10) ? parseTimeframe(v) : null);

function layoutFrom(value: unknown): ReadResult {
  const s = record(value);
  if (typeof s.v !== "number") return { ok: false, why: "That isn't an Arena 18 layout code." };
  if (s.v > VERSION) return { ok: false, why: "This code is from a newer Arena 18. Update yours, then load it again." };
  const layout = LAYOUTS.find((l) => l.key === s.layout)?.key;
  const panes: Pane[] = (Array.isArray(s.panes) ? s.panes.slice(0, 3) : []).flatMap((p) => {
    const { symbol, timeframe } = record(p);
    const tf = timeframeFor(timeframe);
    return tf && SYMBOLS.some((x) => x.symbol === symbol) ? [{ symbol: symbol as string, timeframe: tf }] : [];
  });
  if (!layout || panes.length !== countOf(layout)) return { ok: false, why: "This code has a chart your version can't show. Update Arena 18, then load it again." };

  let missing = 0;
  const charts = Array.isArray(s.indicators) ? s.indicators : [];
  const indicators = panes.map((_, i) =>
    (Array.isArray(charts[i]) ? (charts[i] as unknown[]).slice(0, MOST_INDICATORS) : []).flatMap((x) => {
      const made = indicatorFor(x);
      if (!made) missing += 1;
      return made ? [made] : [];
    }),
  );

  const htf = record(s.htf);
  const tfs = Array.isArray(htf.tfs) ? sortTimeframes(htf.tfs.slice(0, 10).flatMap((t) => timeframeFor(t) ?? [])) : HTF_DEFAULT;
  const look = record(s.look);
  const snap: LayoutSnapshot = {
    panes,
    layout,
    active: Number.isInteger(s.active) ? Math.min(panes.length - 1, Math.max(0, s.active as number)) : 0,
    link: LINKS.find((l) => l.key === s.link)?.key ?? "none",
    sync: s.sync !== false,
    htf: { on: htf.on !== false, tfs, ...(htf.candles !== undefined ? { candles: panelCandlesOf(htf.candles as number) } : {}) },
    indicators,
  };
  const folded = Array.isArray(s.folded) ? s.folded.slice(0, 50).filter((k): k is string => isText(k, 100)) : [];
  return {
    ok: true,
    shared: {
      name: isText(s.name, 1000) && s.name.trim() ? s.name.trim().slice(0, NAME_LENGTH) : "Shared layout",
      snap,
      folded: [...new Set(folded)].filter(foldsOf(snap)),
      look: s.look ? { grid: GRID_MODES.find((g) => g.key === look.grid)?.key ?? "both", style: styleOf(look.style) } : null,
      missing,
    },
  };
}

/** A pasted code read back, whatever text is around it */
export async function readLayoutCode(text: string): Promise<ReadResult> {
  const open = text.includes(OPEN) ? OPEN : OLD_OPEN;
  const at = text.indexOf(open);
  if (at < 0) return { ok: false, why: "That isn't an Arena 18 layout code." };
  const end = text.indexOf("]", at);
  const cut: ReadResult = { ok: false, why: "Part of the code is missing. Copy the whole message and paste it again." };
  if (end < 0) return cut;
  const body = text.slice(at + open.length, end).replace(/\s+/g, "");
  if (body.length > MOST_CODE) return { ok: false, why: "That code is too long to be a layout." };
  try {
    const packed = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    const raw = await through(packed, new DecompressionStream("deflate-raw"), MOST_TEXT);
    return layoutFrom(JSON.parse(new TextDecoder().decode(raw)));
  } catch {
    return cut;
  }
}

/** A name not taken by another layout: "Layout 1", then "Layout 1 (shared)", as most books have a Layout 1 of their own */
export function freeName(book: LayoutBook, name: string): string {
  const taken = new Set(book.layouts.map((l) => l.name.toLowerCase()));
  for (let n = 0; ; n++) {
    const end = n === 0 ? "" : n === 1 ? " (shared)" : ` (shared ${n})`;
    const next = `${name.replace(/ \(shared( \d+)?\)$/, n ? "" : "$&").slice(0, NAME_LENGTH - end.length)}${end}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

/** The look put on, the one before saved among the trader's looks unless it is there already or is a ready-made one */
export function takeLook(now: ChartLook, shared: SharedLook, from: string): ChartLook {
  const mine = lookToShare(now);
  if (sameLook(mine, shared)) return now;
  const readyMade = mine.grid === "both" && PRESETS.some((p) => sameStyle(p.style, mine.style));
  const kept = readyMade || (now.saved ?? []).some((s) => sameStyle(s.style, mine.style) && (s.grid ?? mine.grid) === mine.grid);
  const saved = kept ? now.saved : [...(now.saved ?? []), { id: `${Date.now()}`, name: `Before ${from}`.slice(0, 40), style: mine.style, grid: mine.grid }];
  return { ...now, ...shared, ...(saved ? { saved } : {}) };
}
