"use client";

import { useEffect, useRef } from "react";
import type { PriceAsk } from "@/components/chart/tradeChart";

// The choices for a price picked on the chart (a right-click, a long press, or the + by the price scale): an order
// resting there each way, and, in a trade, its stop or target moved there. Picking an order drops a box to confirm.

export interface PriceChoice {
  kind: "long" | "short" | "stop" | "target" | "alert" | "replay";
  label: string;
  /** Said beside it: what it does or what it is worth */
  hint: string;
}

const WIDTH = 270;

export function PriceMenu({ ask, choices, priceText, onPick, onClose }: { ask: PriceAsk; choices: PriceChoice[]; priceText: string; onPick(choice: PriceChoice): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    // After this press, so the press that opened it does not close it
    const timer = setTimeout(() => window.addEventListener("pointerdown", away), 0);
    window.addEventListener("keydown", key);
    box.current?.querySelector("button")?.focus();
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  const left = Math.max(8, Math.min(ask.x, window.innerWidth - WIDTH - 8));
  const top = Math.max(8, Math.min(ask.y, window.innerHeight - (choices.length * 34 + 40)));
  const tone = (kind: PriceChoice["kind"]) => (kind === "alert" || kind === "replay" ? "text-text" : kind === "long" || kind === "target" ? "text-gain" : "text-loss");
  return (
    <div ref={box} role="menu" aria-label={`At ${priceText}`} style={{ left, top, width: WIDTH }} className="fixed z-50 rounded-lg border border-line bg-surface p-1 text-xs shadow-lg">
      <p className="px-2 py-1 font-mono text-[11px] text-muted tabular">At {priceText}</p>
      {choices.map((choice) => (
        <button
          key={choice.kind}
          type="button"
          role="menuitem"
          onClick={() => onPick(choice)}
          className="flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left hover:bg-surface-2 focus-visible:bg-surface-2"
        >
          <span className={`whitespace-nowrap font-medium ${tone(choice.kind)}`}>{choice.label}</span>
          <span className="truncate font-mono text-[11px] text-muted tabular">{choice.hint}</span>
        </button>
      ))}
    </div>
  );
}
