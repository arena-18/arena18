"use client";

import { useLayoutEffect, type RefObject } from "react";

// The toolbar tightens until it fits, never scrolling sideways (5 Dec 2026, a user: it scrolled, depending on how many
// timeframes were up). Fixed widths could not know what a bar holds (nine timeframes, "Live · ProjectX", a long layout
// name), so the bar measures itself and takes steps one at a time until its contents fit, each step marked on the bar as
// data-t1, data-t2 ... for its parts to read (`group-data-[t1]/bar:hidden`). Done on the element itself, synchronously and
// before the browser paints, so no step is ever seen.
//
//   t1  setups by short names (Index, Dow·RTY)
//   t2  words to icons: Replay, Indicators, Charts, Settings; "Sim", "Copy 2"; a shorter layout name
//   t3  the setup buttons folded away (the Charts menu and F1-F4 still have them)
//   t4  the market chips folded away (keys 1-4 and the market picker still have them)
//   t5  a second row: the bar wraps rather than fold the timeframes, which always stay on it (5 Dec 2026, a user: they
//       must be able to pick the timeframe they want from the bar, live and in backtests)

export const FIT_STEPS = 5;

/** Marks `el` with as few steps as let its contents fit */
export function fitBar(el: HTMLElement, steps = FIT_STEPS): number {
  let level = 0;
  for (; level <= steps; level++) {
    for (let i = 1; i <= steps; i++) el.toggleAttribute(`data-t${i}`, i <= level);
    // A pixel's slack for rounding
    if (el.scrollWidth <= el.clientWidth + 1) break;
  }
  return Math.min(level, steps);
}

/** Keeps the bar fitted as the window changes and as what it holds changes */
export function useFitBar(ref: RefObject<HTMLElement | null>, steps = FIT_STEPS): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => fitBar(el, steps);
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(el);
    // What it holds: chips, labels, menus' names. Only its own data-t marks change on the bar itself, which are not watched
    const changed = new MutationObserver(fit);
    changed.observe(el, { childList: true, subtree: true, characterData: true });
    // A web font arriving widens the words
    void document.fonts?.ready.then(fit);
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [ref, steps]);
}
