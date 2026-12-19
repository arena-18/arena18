import { marketOpen } from "../market/periods";

// Price alerts (3 Dec 2026, the chart plan's extras): an alert on a price, or on a horizontal or trend line drawn on the
// chart, going off when the price crosses it (either way, up or down), once or every time. The rules here are shared by
// the server, which watches live prices whether or not a page is open, and the page, which watches the simulator's.

export type AlertCondition = "cross" | "up" | "down";

export const CONDITIONS: { value: AlertCondition; label: string }[] = [
  { value: "cross", label: "Crossing" },
  { value: "up", label: "Crossing up" },
  { value: "down", label: "Crossing down" },
];

export interface AlertPoint {
  /** Unix seconds */
  time: number;
  price: number;
}

/** What an alert watches: a price, or a line on the chart (its points as last drawn, so the server needs no drawings) */
export type AlertTarget =
  | { kind: "price"; price: number }
  | {
      kind: "line";
      /** The drawing it belongs to, and the drawings it is kept with, so moving or deleting the line moves or deletes it */
      drawingId: string;
      drawingsKey: string;
      /** "Trend line", "Horizontal line" */
      name: string;
      a: AlertPoint;
      b: AlertPoint;
      /** A segment watches only between its points; a ray from its first point on; a line always */
      extend: "none" | "right" | "both";
    };

export interface Alert {
  id: string;
  symbol: string;
  target: AlertTarget;
  condition: AlertCondition;
  /** Goes off every time the price crosses; otherwise once, then off */
  repeat: boolean;
  note: string;
  /** Unix ms */
  created: number;
  active: boolean;
  /** How many times it has gone off */
  fired: number;
  /** Unix ms of the last time */
  firedAt?: number;
}

export interface AlertEvent {
  /** In order, from 1 */
  seq: number;
  alertId: string;
  symbol: string;
  /** Unix ms */
  at: number;
  price: number;
  level: number;
  text: string;
  note: string;
}

export const NOTE_LENGTH = 120;
/** Fires kept for the history */
export const EVENTS_KEPT = 200;

/** Seconds the market trades between two moments (the 17:00-18:00 halt and the weekend left out); negative if `to` is before */
export function tradingSeconds(from: number, to: number): number {
  if (to < from) return -tradingSeconds(to, from);
  let total = 0;
  let t = from;
  // The halt and the weekend start and end on whole New York hours, which are whole UTC hours
  while (t < to) {
    const next = Math.min(to, Math.floor(t / 3600) * 3600 + 3600);
    if (marketOpen(t)) total += next - t;
    t = next;
  }
  return total;
}

/**
 * The level an alert watches at a moment, or null when it watches nothing then (a segment outside its points). A trend
 * line runs on in trading time, as the chart draws it bar by bar, so it does not climb through the weekend.
 */
export function levelAt(target: AlertTarget, time: number): number | null {
  if (target.kind === "price") return target.price;
  const { a, b, extend } = target;
  if (a.price === b.price) return extend === "none" && (time < Math.min(a.time, b.time) || time > Math.max(a.time, b.time)) ? null : a.price;
  if (a.time === b.time) return null;
  const [first, last] = a.time <= b.time ? [a, b] : [b, a];
  if (extend !== "both" && time < first.time) return null;
  if (extend === "none" && time > last.time) return null;
  const span = tradingSeconds(first.time, last.time);
  if (span <= 0) return null;
  return first.price + ((last.price - first.price) * tradingSeconds(first.time, time)) / span;
}

/** Whether a move from one price to the next crossed the level the way asked */
export function crossed(condition: AlertCondition, before: number, now: number, level: number): boolean {
  const up = before < level && now >= level;
  const down = before > level && now <= level;
  return condition === "up" ? up : condition === "down" ? down : up || down;
}

/** What the alert says when it goes off: "MNQ crossing up 31,920.50", "MES crossing its trend line" */
export function alertText(alert: Pick<Alert, "symbol" | "target" | "condition">, format: (price: number) => string): string {
  const how = CONDITIONS.find((c) => c.value === alert.condition)?.label.toLowerCase() ?? "crossing";
  const what = alert.target.kind === "price" ? format(alert.target.price) : `the ${alert.target.name.toLowerCase()}`;
  return `${alert.symbol} ${how} ${what}`;
}

/** One market's alerts read against a new price: those that went off, and the alerts as they stand after */
export interface Watcher {
  /** The last price seen, by alert, so a cross is read from it */
  last: Map<string, number>;
  /** A trend line's level for the minute, by alert, as working it out walks the hours between its points */
  levels: Map<string, { minute: number; key: string; level: number | null }>;
}

export function newWatcher(): Watcher {
  return { last: new Map(), levels: new Map() };
}

export function watch(watcher: Watcher, alerts: readonly Alert[], symbol: string, price: number, timeMs: number): { alert: Alert; level: number }[] {
  const fired: { alert: Alert; level: number }[] = [];
  const minute = Math.floor(timeMs / 60_000);
  for (const alert of alerts) {
    if (!alert.active || alert.symbol !== symbol) continue;
    const key = JSON.stringify(alert.target);
    let cached = watcher.levels.get(alert.id);
    if (!cached || cached.minute !== minute || cached.key !== key) {
      cached = { minute, key, level: levelAt(alert.target, timeMs / 1000) };
      watcher.levels.set(alert.id, cached);
    }
    const before = watcher.last.get(alert.id);
    watcher.last.set(alert.id, price);
    if (cached.level === null || before === undefined) continue;
    if (crossed(alert.condition, before, price, cached.level)) fired.push({ alert, level: cached.level });
  }
  return fired;
}

/** The alert after going off: once, it goes off; every time, it stays on */
export function afterFiring(alert: Alert, atMs: number): Alert {
  return { ...alert, fired: alert.fired + 1, firedAt: atMs, active: alert.repeat };
}

/** An alert as a page sent it, checked; null if it is not one */
export function cleanAlert(value: unknown): Alert | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  const point = (p: unknown): AlertPoint | null => {
    const o = p as Record<string, unknown> | null;
    return o && num(o.time) && num(o.price) ? { time: o.time as number, price: o.price as number } : null;
  };
  const t = v.target as Record<string, unknown> | undefined;
  let target: AlertTarget | null = null;
  if (t?.kind === "price" && num(t.price)) target = { kind: "price", price: t.price as number };
  if (t?.kind === "line") {
    const a = point(t.a);
    const b = point(t.b);
    const extend = t.extend === "none" || t.extend === "right" || t.extend === "both" ? t.extend : null;
    if (a && b && extend && typeof t.drawingId === "string" && typeof t.drawingsKey === "string")
      target = { kind: "line", drawingId: t.drawingId, drawingsKey: t.drawingsKey, name: String(t.name ?? "Line").slice(0, 40), a, b, extend };
  }
  const condition = v.condition === "up" || v.condition === "down" ? v.condition : "cross";
  if (!target || typeof v.id !== "string" || !v.id || typeof v.symbol !== "string" || !/^[A-Z0-9]{1,8}$/.test(v.symbol)) return null;
  return {
    id: v.id.slice(0, 60),
    symbol: v.symbol,
    target,
    condition,
    repeat: v.repeat === true,
    note: String(v.note ?? "").slice(0, NOTE_LENGTH),
    created: num(v.created) ? (v.created as number) : Date.now(),
    active: v.active !== false,
    fired: num(v.fired) ? Math.max(0, Math.floor(v.fired as number)) : 0,
    ...(num(v.firedAt) ? { firedAt: v.firedAt as number } : {}),
  };
}
