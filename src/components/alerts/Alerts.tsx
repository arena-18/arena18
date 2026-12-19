"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { alertText, CONDITIONS, NOTE_LENGTH, type Alert, type AlertEvent } from "@/lib/alerts/alerts";
import { clearAlertHistory, markAlertsSeen, onAlertFired, removeAlerts, saveAlert, useAlerts } from "@/lib/alerts/client";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { playAlertSound } from "@/lib/sound";

// The alerts' screens, on every page: the bell in the app's bar (what is set, what went off), the box that sets or
// changes one (opened from the chart's price menu, a line's bar, or the list), and the banner when one goes off, with
// its sound and, while the page is out of view, a notification.

// ── The box that sets one, opened from anywhere ──

let draft: Alert | null = null;
const draftListeners = new Set<() => void>();

export function openAlertDialog(alert: Alert): void {
  draft = alert;
  for (const l of draftListeners) l();
}

function closeAlertDialog(): void {
  draft = null;
  for (const l of draftListeners) l();
}

function useDraft(): Alert | null {
  return useSyncExternalStore(
    (l) => {
      draftListeners.add(l);
      return () => draftListeners.delete(l);
    },
    () => draft,
    () => null,
  );
}

const priceOf = (symbol: string, price: number) => formatPrice(price, getSymbol(symbol));
const describe = (alert: Pick<Alert, "symbol" | "target" | "condition">) => alertText(alert, (p) => priceOf(alert.symbol, p));
const clock = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** Asks once, from a press, whether the app may show notifications while its page is out of view */
function askForNotifications(): void {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  void Notification.requestPermission().catch(() => {});
}

export function AlertDialog() {
  const shown = useDraft();
  return shown ? <DialogBox key={shown.id} start={shown} /> : null;
}

function DialogBox({ start }: { start: Alert }) {
  const { alerts } = useAlerts();
  const existing = alerts.some((a) => a.id === start.id);
  const [alert, setAlert] = useState(start);
  const [priceText, setPriceText] = useState(start.target.kind === "price" ? String(start.target.price) : "");
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const info = getSymbol(alert.symbol);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeAlertDialog();
    };
    window.addEventListener("keydown", key, { capture: true });
    box.current?.querySelector<HTMLElement>("input,button")?.focus();
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, []);

  const save = async () => {
    let next = alert;
    if (alert.target.kind === "price") {
      const price = Number(priceText.replace(/,/g, ""));
      if (!Number.isFinite(price) || price <= 0) return setError("Type a price.");
      // On the market's tick
      const onTick = Math.round(price / info.tickSize) * info.tickSize;
      next = { ...alert, target: { kind: "price", price: Number(onTick.toFixed(10)) } };
    }
    // Saved again, it is on again
    const problem = await saveAlert({ ...next, active: true });
    if (problem) return setError(problem);
    askForNotifications();
    closeAlertDialog();
  };

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={existing ? "Change alert" : "New alert"}
      className="fixed left-1/2 top-20 z-[60] w-[320px] -translate-x-1/2 rounded-lg border border-line bg-surface p-3 text-[12px] shadow-xl"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) void save();
      }}
    >
      <p className="mb-2 flex items-center gap-1.5 font-semibold">
        <BellIcon />
        {existing ? "Change alert" : "New alert"} · {alert.symbol}
      </p>
      {alert.target.kind === "price" ? (
        <label className="mb-2 flex items-center gap-2">
          <span className="w-20 shrink-0 text-muted">Price</span>
          <input
            value={priceText}
            onChange={(event) => setPriceText(event.target.value)}
            inputMode="decimal"
            aria-label="Alert price"
            className="tabular min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 font-mono outline-none focus:border-accent"
          />
        </label>
      ) : (
        <p className="mb-2 flex gap-2">
          <span className="w-20 shrink-0 text-muted">On</span>
          <span>The {alert.target.name.toLowerCase()} on the chart</span>
        </p>
      )}
      <div className="mb-2 flex items-center gap-2">
        <span className="w-20 shrink-0 text-muted">When price</span>
        <div className="flex flex-1 gap-0.5 rounded-md bg-surface-2 p-0.5" role="radiogroup" aria-label="When">
          {CONDITIONS.map((c) => (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={alert.condition === c.value}
              onClick={() => setAlert((a) => ({ ...a, condition: c.value }))}
              className={`flex-1 rounded px-1 py-0.5 text-[11px] ${alert.condition === c.value ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}
            >
              {c.value === "cross" ? "Crosses" : c.value === "up" ? "Crosses up" : "Crosses down"}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-2 flex items-center gap-2">
        <span className="w-20 shrink-0 text-muted">Goes off</span>
        <div className="flex flex-1 gap-0.5 rounded-md bg-surface-2 p-0.5" role="radiogroup" aria-label="How often">
          {[
            { repeat: false, label: "Once" },
            { repeat: true, label: "Every time" },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              role="radio"
              aria-checked={alert.repeat === o.repeat}
              onClick={() => setAlert((a) => ({ ...a, repeat: o.repeat }))}
              className={`flex-1 rounded px-1 py-0.5 text-[11px] ${alert.repeat === o.repeat ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      <label className="mb-2 flex items-center gap-2">
        <span className="w-20 shrink-0 text-muted">Note</span>
        <input
          value={alert.note}
          maxLength={NOTE_LENGTH}
          onChange={(event) => setAlert((a) => ({ ...a, note: event.target.value }))}
          placeholder="Shown when it goes off"
          aria-label="Note"
          className="min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 outline-none focus:border-accent"
        />
      </label>
      {error && <p className="mb-2 text-loss">{error}</p>}
      <div className="flex items-center gap-1.5">
        {existing && (
          <button
            type="button"
            onClick={() => {
              void removeAlerts([alert.id]);
              closeAlertDialog();
            }}
            className="rounded-md px-2 py-0.5 text-[11px] text-muted hover:bg-loss/10 hover:text-loss"
          >
            Delete
          </button>
        )}
        <span className="flex-1" />
        <button type="button" onClick={closeAlertDialog} className="rounded-md border border-line px-2 py-0.5 text-[11px] hover:bg-surface-2">
          Cancel
        </button>
        <button type="button" onClick={() => void save()} className="rounded-md bg-accent px-2.5 py-0.5 text-[11px] font-medium text-accent-text hover:opacity-90">
          {existing ? "Save" : "Create"}
        </button>
      </div>
    </div>,
    document.body,
  );
}

// ── The bell in the app's bar ──

const PANEL_WIDTH = 340;

export function AlertsMenu() {
  const state = useAlerts();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const active = state.alerts.filter((a) => a.active);
  const unread = state.events.filter((e) => e.seq > state.seen).length;

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const place = () => {
      const r = button.current!.getBoundingClientRect();
      setAt({
        left: Math.max(8, Math.min(r.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - 8)),
        top: r.bottom + 6,
        maxHeight: window.innerHeight - r.bottom - 18,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    markAlertsSeen();
    const away = (event: PointerEvent) => {
      const t = event.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || draft) return;
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, { capture: true });
    };
  }, [open, state.seq]);

  const history = [...state.events].reverse().slice(0, 30);
  const off = state.alerts.filter((a) => !a.active);
  const permission = typeof Notification === "undefined" ? "unsupported" : Notification.permission;

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={unread ? `${unread} alert${unread === 1 ? "" : "s"} went off` : "Alerts"}
        aria-label="Alerts"
        onClick={() => setOpen((o) => !o)}
        className={`relative mr-1 flex h-7 items-center gap-1 rounded-md px-2 text-[12px] ${open ? "bg-surface-2 text-text" : "text-muted hover:text-text"}`}
      >
        <BellIcon />
        {active.length > 0 && <span className="tabular font-mono text-[11px]">{active.length}</span>}
        {unread > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-loss" aria-hidden />}
      </button>
      {open &&
        at &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Alerts"
            className="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-surface text-[12px] shadow-lg"
            style={{ left: at.left, top: at.top, width: PANEL_WIDTH, maxHeight: at.maxHeight }}
          >
            <div className="min-h-0 overflow-y-auto p-3">
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">Alerts on</p>
              {active.length === 0 && <p className="text-muted">None. Right-click the chart at a price, or select a line and press its bell.</p>}
              <AlertRows list={active} />
              {off.length > 0 && (
                <>
                  <p className="mb-1 mt-3 text-[10px] font-semibold uppercase tracking-wide text-muted">Gone off, now off</p>
                  <AlertRows list={off} />
                </>
              )}
              <div className="mb-1 mt-3 flex items-baseline">
                <p className="flex-1 text-[10px] font-semibold uppercase tracking-wide text-muted">History</p>
                {history.length > 0 && (
                  <button type="button" onClick={() => void clearAlertHistory()} className="text-[11px] text-muted hover:text-text">
                    Clear
                  </button>
                )}
              </div>
              {history.length === 0 && <p className="text-muted">Nothing has gone off yet.</p>}
              <ul className="flex flex-col gap-0.5">
                {history.map((e) => (
                  <li key={e.seq} className="flex gap-2 rounded px-1 py-0.5">
                    <span className="tabular w-[4.75rem] shrink-0 font-mono text-[11px] text-muted">{clock(e.at)}</span>
                    <span className="min-w-0">
                      {e.text}
                      {e.note && <span className="block truncate text-[11px] text-muted">{e.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[11px] leading-snug text-muted">
                {state.watching
                  ? "Watched on this computer's server on live prices, with the page open or not."
                  : "On simulated prices the page watches them, so alerts go off only while the app is open."}
                {state.problem && <span className="block text-loss">{state.problem}</span>}
              </p>
              {permission === "default" && (
                <button type="button" onClick={askForNotifications} className="mt-2 rounded-md border border-line px-2 py-0.5 text-[11px] hover:bg-surface-2">
                  Notify me when the page is out of view
                </button>
              )}
              {permission === "denied" && <p className="mt-2 text-[11px] text-muted">Notifications are blocked for this site in the browser&apos;s settings.</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function AlertRows({ list }: { list: Alert[] }) {
  return (
    <ul className="flex flex-col">
      {list.map((a) => (
        <li key={a.id} className="group flex items-center gap-1 rounded-md hover:bg-surface-2">
          <button type="button" onClick={() => openAlertDialog(a)} className="min-w-0 flex-1 px-1.5 py-1 text-left" title="Change it">
            <span className={`block truncate ${a.active ? "" : "text-muted"}`}>{describe(a)}</span>
            <span className="block truncate text-[11px] text-muted">
              {a.repeat ? "Every time" : "Once"}
              {a.fired > 0 && a.firedAt ? ` · went off ${clock(a.firedAt)}` : ""}
              {a.note ? ` · ${a.note}` : ""}
            </span>
          </button>
          {!a.active && (
            <button
              type="button"
              onClick={() => void saveAlert({ ...a, active: true })}
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted hover:text-text"
              title="Watch it again"
            >
              On again
            </button>
          )}
          <button
            type="button"
            aria-label={`Delete ${describe(a)}`}
            title="Delete"
            onClick={() => void removeAlerts([a.id])}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:text-loss focus:opacity-100 group-hover:opacity-100"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

// ── Going off ──

const SHOWN_MAX = 3;

/** Each alert going off while a page of the app is open: a banner until put away, a sound, and a notification when away */
export function AlertBanner() {
  const [shown, setShown] = useState<AlertEvent[]>([]);
  useEffect(
    () =>
      onAlertFired((event) => {
        setShown((s) => [...s.filter((x) => x.seq !== event.seq), event].slice(-SHOWN_MAX));
        playAlertSound();
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
          try {
            new Notification(event.text, { body: event.note || `At ${priceOf(event.symbol, event.price)} · ${clock(event.at)}`, tag: `alert-${event.seq}` });
          } catch {
            // Some browsers only notify from a service worker: the banner and the sound still tell
          }
        }
      }),
    [],
  );
  if (!shown.length) return null;
  return createPortal(
    <div className="pointer-events-none fixed left-1/2 top-12 z-[55] flex w-[340px] -translate-x-1/2 flex-col gap-1.5" role="status" aria-live="assertive">
      {shown.map((e) => (
        <div key={e.seq} className="pointer-events-auto flex items-start gap-2 rounded-lg border border-warn bg-surface px-3 py-2 text-[12px] shadow-lg">
          <span className="mt-0.5 text-warn">
            <BellIcon />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{e.text}</span>
            <span className="tabular block font-mono text-[11px] text-muted">
              {priceOf(e.symbol, e.price)} · {clock(e.at)}
            </span>
            {e.note && <span className="block text-[11px]">{e.note}</span>}
          </span>
          <button
            type="button"
            aria-label="Put it away"
            onClick={() => {
              setShown((s) => s.filter((x) => x.seq !== e.seq));
              markAlertsSeen();
            }}
            className="text-muted hover:text-text"
          >
            ×
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

export function BellIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1.2 1.2H2.8L4 11.5Z" />
      <path d="M6.6 14.2a1.5 1.5 0 0 0 2.8 0" />
    </svg>
  );
}
