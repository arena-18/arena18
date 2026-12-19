"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// The trade panel that slides in (4 Dec 2026, for three charts on a 14" screen: docked it took 280px, a fifth of the
// width, all the time). Off to the side it leaves a tab at the charts' right edge. It comes in:
// - pointed at: the pointer resting on the tab (HOVER_OPEN_MS), and goes HOVER_CLOSE_MS after the pointer leaves it,
//   unless one of its fields has the keyboard;
// - kept: a click on the tab, or T, until T, Esc or its ×.
// A box no longer brings it in (16 Dec 2026): it slid over the chart the trader was placing it on, and the order strip
// under the chart (OrderStrip.tsx) sends it without the panel.
// Never by the screen's edge alone: on the trader's two MacBooks that edge sends the pointer to the other Mac.

/** Docked beside the charts, or sliding in over them */
export type PanelMode = "docked" | "slide";

/** Why the panel is out: pointed at, or kept out */
export type PanelOpen = "hover" | "kept";

export const HOVER_OPEN_MS = 150;
export const HOVER_CLOSE_MS = 500;

/** Screens narrower than this start with the panel sliding in; wider ones docked (a 14" MacBook Pro is 1512) */
export const SLIDE_BELOW_PX = 1700;

/** The panel's mode as kept, or by the screen's width when none is */
export function useSlideDefault(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${SLIDE_BELOW_PX - 1}px)`);
    const read = () => setNarrow(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return narrow;
}

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/**
 * The sliding panel's state. `on` is false when it is docked (or on a phone), and then nothing here does anything.
 * `hasBox`: a box is on the chart, which Esc takes away first.
 */
export function useSlidePanel(on: boolean, hasBox: boolean) {
  const [open, setOpen] = useState<PanelOpen | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  const inside = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef({ on, open });
  live.current = { on, open };

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const show = useCallback((why: PanelOpen) => {
    clear();
    setOpen((was) => (was === "kept" && why !== "kept" ? was : why));
  }, []);
  const hide = useCallback(() => {
    clear();
    setOpen(null);
  }, []);

  // Docked again: nothing is out
  useEffect(() => {
    if (!on) hide();
  }, [on, hide]);

  const hadBox = useRef(hasBox);
  useEffect(() => {
    hadBox.current = hasBox;
  }, [hasBox]);

  /** After the pointer leaves: gone in a moment, unless a field in it has the keyboard */
  const leaveLater = useCallback(() => {
    clear();
    timer.current = setTimeout(() => {
      timer.current = null;
      const { open: now } = live.current;
      if (inside.current || now === "kept") return;
      if (panel.current?.contains(document.activeElement)) return;
      setOpen(null);
    }, HOVER_CLOSE_MS);
  }, []);

  // Where the pointer is while it is out. Enter and leave alone miss a panel that slid in under a pointer that had not
  // moved (the tab it came from is gone by then), which then never went away.
  useEffect(() => {
    if (!on || !open || open === "kept") return;
    const onMove = (event: PointerEvent) => {
      if (panel.current?.contains(event.target as Node | null)) {
        if (!inside.current) {
          inside.current = true;
          clear();
        }
        return;
      }
      // Out of it: once, not again on every move, or moving about would keep it out
      if (inside.current || (open === "hover" && !timer.current)) {
        inside.current = false;
        leaveLater();
      }
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [on, open, leaveLater]);

  // T keeps it out or puts it away; Esc puts it away once nothing else wants Esc (a box takes it first)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!live.current.on || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.code === "KeyT" && !event.shiftKey) {
        event.preventDefault();
        return live.current.open ? hide() : show("kept");
      }
      if (event.key === "Escape" && live.current.open && !hadBox.current) hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show, hide]);

  useEffect(() => clear, []);

  /** For the panel itself */
  const panelProps = {
    ref: (el: HTMLElement | null) => {
      panel.current = el;
    },
    onPointerEnter: () => {
      inside.current = true;
      clear();
    },
    onPointerLeave: () => {
      inside.current = false;
      if (live.current.open && live.current.open !== "kept") leaveLater();
    },
    onBlur: (event: React.FocusEvent) => {
      // A field let go with the pointer away: it goes as it would have
      if (!inside.current && !panel.current?.contains(event.relatedTarget as Node | null) && live.current.open === "hover") leaveLater();
    },
  };

  /** For the tab at the charts' edge */
  const tabProps = {
    onPointerEnter: () => {
      clear();
      timer.current = setTimeout(() => {
        timer.current = null;
        show("hover");
      }, HOVER_OPEN_MS);
    },
    onPointerLeave: () => {
      if (!live.current.open) clear();
    },
    onClick: () => show("kept"),
  };

  return { open: on ? open : null, show, hide, panelProps, tabProps };
}

/** The tab at the charts' right edge while the panel is away */
export function PanelTab(props: { tabProps: ReturnType<typeof useSlidePanel>["tabProps"]; label: string; hint: string }) {
  return (
    <button
      type="button"
      {...props.tabProps}
      title={props.hint}
      aria-label={props.hint}
      className="absolute right-0 top-2 z-20 flex h-16 w-4 items-center justify-center rounded-l-md border border-r-0 border-line bg-surface text-[10px] font-medium text-muted shadow-sm hover:w-5 hover:text-text"
    >
      <span style={{ writingMode: "vertical-rl" }} className="rotate-180 tracking-wide">
        {props.label}
      </span>
    </button>
  );
}
