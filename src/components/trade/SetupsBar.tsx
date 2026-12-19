"use client";

// The setups in the toolbar (5 Dec 2026, a user: a quick way to the YM / RTY pair, and quick switching between all the
// pairs to check them out). One press per setup, named by its markets in the size on screen, the one shown lit; F1-F4
// press them, ] and [ step to the next and the one before. The Charts menu keeps them too, with the size and layout.

import { useEffect, useRef } from "react";
import { SETUPS, stepSetup, type ContractSize, type Setup, type SetupKey } from "@/lib/market/setups";

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

const FKEYS = ["F1", "F2", "F3", "F4"];

/** Each setup's name where the bar is too narrow for its markets */
const SHORT: Record<SetupKey, string> = { index: "Index", dow: "Dow·RTY", energy: "Energy", metals: "Metals" };

interface Props {
  shown: SetupKey | null;
  size: ContractSize;
  onSetup(setup: Setup): void;
  /** Off while another layer has the keys (a confirmation open) */
  keys?: boolean;
}

export function SetupsBar({ shown, size, onSetup, keys = true }: Props) {
  const now = useRef({ shown, onSetup, keys });
  now.current = { shown, onSetup, keys };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { shown, onSetup, keys } = now.current;
      if (!keys || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const f = FKEYS.indexOf(event.key);
      if (f >= 0 && SETUPS[f]) {
        event.preventDefault();
        return onSetup(SETUPS[f]);
      }
      // By the key's place, else its character (some keyboards and tools send no place)
      const step = event.code === "BracketRight" || event.key === "]" ? 1 : event.code === "BracketLeft" || event.key === "[" ? -1 : 0;
      if (step) {
        event.preventDefault();
        onSetup(stepSetup(shown, step));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Setups">
      {SETUPS.map((s, i) => {
        const on = s.key === shown;
        return (
          <button
            key={s.key}
            type="button"
            aria-pressed={on}
            title={`${s.name} side by side · ${FKEYS[i]} · ] and [ step through them`}
            onClick={() => onSetup(s)}
            className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] ${on ? "bg-surface-2 text-text ring-1 ring-line" : "text-muted hover:bg-surface-2 hover:text-text"}`}
          >
            <span className="group-data-[t1]/bar:hidden">{s[size].join("·")}</span>
            <span className="hidden group-data-[t1]/bar:inline">{SHORT[s.key]}</span>
          </button>
        );
      })}
    </div>
  );
}
