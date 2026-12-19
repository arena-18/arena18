"use client";

import { useCallback, useEffect, useState } from "react";
import { createPersistentStore, usePersistentStore } from "../persistentStore";
import type { BoardReply } from "./board";
import { TRADE_HEADER, type LiveResult } from "./live";

// The orders board in the browser: the server's picture read every few
// seconds, and the orders the trader has marked as meant (placed outside the
// app on purpose), saved like the other settings.

export const boardKept = createPersistentStore<{ kept: string[] }>("sinktrades.orderboard.v1", { kept: [] });

export function setKept(key: string, on: boolean): void {
  boardKept.set((s) => ({ kept: on ? [...new Set([...s.kept, key])] : s.kept.filter((k) => k !== key) }));
}

export function useKept(): ReadonlySet<string> {
  const { kept } = usePersistentStore(boardKept);
  return new Set(kept);
}

export function useOrderBoard(everyMs: number): { reply: BoardReply | null; error: string | null; refresh: () => void } {
  const [reply, setReply] = useState<BoardReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const body = (await fetch("/api/trade/board", { cache: "no-store" }).then((r) => r.json())) as BoardReply & { ok: boolean; error?: string };
        if (!live) return;
        if (body.ok) {
          setReply(body);
          setError(null);
        } else setError(body.error ?? "The board could not be read.");
      } catch {
        if (live) setError("The app could not be reached.");
      }
    };
    void load();
    const timer = setInterval(() => void load(), everyMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [everyMs, tick]);
  return { reply, error, refresh };
}

/** Cancels one order, or flattens one market, in a real account */
export async function boardAction(action: "cancel" | "flatten", body: { account: string; orderId?: string; symbol?: string }): Promise<LiveResult> {
  try {
    const response = await fetch(`/api/trade/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as LiveResult;
  } catch {
    return { ok: false, error: "The app could not be reached." };
  }
}
