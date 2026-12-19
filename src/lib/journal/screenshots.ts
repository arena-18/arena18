"use client";

import { useSyncExternalStore } from "react";
import { TRADE_HEADER } from "../trading/live";

// Chart pictures kept with journal trades, as files on the computer
// (src/server/screenshotFiles.ts), by trade id. Pictures saved in this
// browser before (IndexedDB) are moved there once.

const OLD_DB = "sinktrades-journal";
const OLD_STORE = "screenshots";
/** Pictures sent per request: an import can bring thirty 2 MB pictures */
const PER_REQUEST = 3;

let ids: Set<string> = new Set();
/** Bumped when a trade's picture changes, so the page loads the new one */
const versions = new Map<string, number>();
let loaded = false;
const listeners = new Set<() => void>();
const changed = (next: Set<string>) => {
  ids = next;
  for (const listener of listeners) listener();
};

async function loadIds(): Promise<void> {
  try {
    const reply = (await (await fetch("/api/screenshots", { cache: "no-store" })).json()) as { ok: boolean; ids?: string[] };
    if (reply.ok) changed(new Set(reply.ids ?? []));
  } catch {
    // The list stays empty; pictures show again once the server answers
  }
}

const EMPTY = new Set<string>();

/** Ids of the trades that have a chart picture */
export function useScreenshotIds(): Set<string> {
  return useSyncExternalStore(
    (listener) => {
      if (!loaded) {
        loaded = true;
        void loadIds();
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ids,
    () => EMPTY,
  );
}

/** Where a trade's picture can be loaded from, or null if it has none */
export async function getScreenshot(id: string): Promise<string | null> {
  if (!loaded) {
    loaded = true;
    await loadIds();
  }
  if (!ids.has(id)) return null;
  return screenshotUrl(id);
}

/** Where a picture listed by useScreenshotIds loads from */
export function screenshotUrl(id: string): string {
  return `/api/screenshots/${encodeURIComponent(id)}?v=${versions.get(id) ?? 0}`;
}

/** Saves pictures (data URLs) by trade id. Returns how many were saved. */
export async function putScreenshots(items: { id: string; image: string }[]): Promise<number> {
  let saved = 0;
  for (let i = 0; i < items.length; i += PER_REQUEST) {
    try {
      const reply = (await (
        await fetch("/api/screenshots", {
          method: "POST",
          headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" },
          body: JSON.stringify({ items: items.slice(i, i + PER_REQUEST) }),
        })
      ).json()) as { saved?: string[] };
      for (const id of reply.saved ?? []) versions.set(id, (versions.get(id) ?? 0) + 1);
      saved += reply.saved?.length ?? 0;
      changed(new Set([...ids, ...(reply.saved ?? [])]));
    } catch {
      // Those few are not saved; the rest still go
    }
  }
  return saved;
}

export async function removeScreenshot(id: string): Promise<void> {
  try {
    await fetch(`/api/screenshots/${encodeURIComponent(id)}`, { method: "DELETE", headers: { [TRADE_HEADER]: "1" } });
    const next = new Set(ids);
    next.delete(id);
    changed(next);
  } catch {
    // Still there; nothing lost
  }
}

/**
 * Moves pictures this browser kept (before they were saved on the computer)
 * to the computer, then clears them here. Runs once per browser; safe to
 * run again.
 */
export async function moveBrowserPictures(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  let db: IDBDatabase;
  try {
    const known = await indexedDB.databases?.();
    if (known && !known.some((d) => d.name === OLD_DB)) return;
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(OLD_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(OLD_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return;
  }
  try {
    const all = await new Promise<{ id: string; image: string }[]>((resolve, reject) => {
      const tx = db.transaction(OLD_STORE, "readonly");
      const keys = tx.objectStore(OLD_STORE).getAllKeys();
      const values = tx.objectStore(OLD_STORE).getAll();
      tx.oncomplete = () => resolve(keys.result.map((k, i) => ({ id: String(k), image: String(values.result[i]) })));
      tx.onerror = () => reject(tx.error);
    });
    if (all.length === 0) return;
    if ((await putScreenshots(all)) !== all.length) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(OLD_STORE, "readwrite");
      tx.objectStore(OLD_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Left where they were; tried again next time
  } finally {
    db.close();
  }
}

/** Reads a pasted or dropped image file as a data URL, scaled down if it is very large */
export function readImage(file: File, maxWidth = 2400): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const url = String(reader.result);
      const img = new Image();
      img.onerror = () => reject(new Error("Not an image"));
      img.onload = () => {
        if (img.width <= maxWidth) return resolve(url);
        const canvas = document.createElement("canvas");
        canvas.width = maxWidth;
        canvas.height = Math.round((img.height * maxWidth) / img.width);
        canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
  });
}

// ── A trade's pictures ──
// A trade can have several: the one kept under its own id (from before
// there could be more), the app's (<id>~armed, <id>~closed, <id>~shot-…) and
// the trader's (<id>~added-…).

/** Every picture kept with a trade, in the order the gallery shows them */
export function picturesOf(ids: ReadonlySet<string>, entryId: string): string[] {
  const mine = [...ids].filter((id) => id === entryId || id.startsWith(`${entryId}~`));
  // The setups the trade went with first, the higher timeframe's story, then the moments
  const rank = (id: string) =>
    id.includes("~setup-") ? -1 : id.endsWith("~armed") ? 0 : id.endsWith("~closed") ? 1 : id.includes("~shot-") ? 2 : id === entryId ? 3 : 4;
  return mine.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The trade each picture belongs to, for marking trades that have any */
export function tradesWithPictures(ids: ReadonlySet<string>): Set<string> {
  return new Set([...ids].map((id) => id.split("~")[0]));
}

/** A new picture's id: one taken from the chart, or one the trader added */
export function newPictureId(entryId: string, kind: "shot" | "added", at = Date.now()): string {
  return `${entryId}~${kind}-${at.toString(36)}`;
}

/** What a picture is, from its id */
export function pictureLabel(id: string): string {
  const setup = /~setup-(.+)$/.exec(id);
  if (setup) return `${setup[1]} setup`;
  if (id.endsWith("~armed")) return "When armed";
  if (id.endsWith("~closed")) return "When closed";
  if (id.includes("~shot-")) return "From the chart";
  return "Added";
}

/** When a picture taken from the chart or added was saved (ms), from its id; null for the others */
export function pictureTime(id: string): number | null {
  const match = /~(?:shot|added)-([0-9a-z]+)$/.exec(id);
  const time = match ? parseInt(match[1], 36) : NaN;
  return Number.isFinite(time) ? time : null;
}
