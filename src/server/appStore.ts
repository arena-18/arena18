import fs from "node:fs";
import path from "node:path";
import { dataDir, dataFile } from "./dataDir";

// Server only. What the app's pages save (chart layout, Risk-Sync groups,
// the journal, view settings), kept on this computer in
// .data/app-store.json instead of only in one browser. Every value is the
// same JSON text the page keeps under the same key, so a page reads it back
// unchanged. Keys all start with "sinktrades.".

export const STORE_PREFIX = "sinktrades.";
const FILE = () => dataFile("app-store.json");

export interface StoreFile {
  version: 1;
  values: Record<string, string>;
  /** When each key was last saved, unix ms */
  savedAt: Record<string, number>;
}

const empty = (): StoreFile => ({ version: 1, values: {}, savedAt: {} });

export function readStore(): StoreFile {
  try {
    const data = JSON.parse(fs.readFileSync(FILE(), "utf8")) as StoreFile;
    if (data && typeof data.values === "object") return { ...empty(), ...data };
  } catch {
    // No file yet
  }
  return empty();
}

function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
}

/** Only the app's own keys, with text values (null removes a key) */
export function validValues(input: unknown): Record<string, string | null> | null {
  if (!input || typeof input !== "object") return null;
  const out: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!key.startsWith(STORE_PREFIX) || key.length > 200) return null;
    if (value !== null && typeof value !== "string") return null;
    out[key] = value;
  }
  return out;
}

export interface WriteResult {
  /** When each saved key was saved */
  savedAt: Record<string, number>;
  /**
   * Keys another window saved since this one last read them: not written,
   * so the page can combine the two and send again
   */
  conflicts: Record<string, { value: string | null; savedAt: number }>;
}

/**
 * Saves the values given, leaving the rest as they are. `base` says when the
 * page last read each key; a key saved since then by another window is left
 * alone and reported, so one window never silently undoes another's changes.
 */
export function writeValues(values: Record<string, string | null>, base: Record<string, number> = {}, now = Date.now()): WriteResult {
  const store = readStore();
  const result: WriteResult = { savedAt: {}, conflicts: {} };
  // Never the same moment twice, so "saved since" is always clear
  const at = Math.max(now, ...Object.values(store.savedAt).map((t) => t + 1));
  for (const [key, value] of Object.entries(values)) {
    const current = store.savedAt[key] ?? 0;
    if (key in base && current > base[key]) {
      result.conflicts[key] = { value: store.values[key] ?? null, savedAt: current };
      continue;
    }
    if (value === null) {
      delete store.values[key];
      delete store.savedAt[key];
    } else {
      store.values[key] = value;
      store.savedAt[key] = at;
      result.savedAt[key] = at;
    }
  }
  writeAtomic(FILE(), JSON.stringify(store));
  return result;
}

/**
 * The values saved at or after `after` (unix ms), so a page left open can take in what other windows saved since it
 * last asked without loading everything again (24 Oct 2026)
 */
export function savedSince(after: number): Pick<StoreFile, "values" | "savedAt"> {
  const store = readStore();
  const out: Pick<StoreFile, "values" | "savedAt"> = { values: {}, savedAt: {} };
  for (const [key, at] of Object.entries(store.savedAt)) {
    if (at < after || !(key in store.values)) continue;
    out.values[key] = store.values[key];
    out.savedAt[key] = at;
  }
  return out;
}

/** Replaces everything, for restoring a backup. The old store is kept beside it first. */
export function replaceValues(values: Record<string, string>, now = Date.now()): void {
  const old = readStore();
  if (Object.keys(old.values).length) saveBackup("before-restore", old.values, now);
  const savedAt = Object.fromEntries(Object.keys(values).map((k) => [k, now]));
  writeAtomic(FILE(), JSON.stringify({ version: 1, values, savedAt } satisfies StoreFile));
}

/** A copy of some saved values, e.g. what a browser had before it first synced. Returns the file's name. */
export function saveBackup(label: string, values: Record<string, string>, now = Date.now()): string {
  const safe = label.replace(/[^a-z0-9-]+/gi, "-").slice(0, 60);
  const name = `${new Date(now).toISOString().replace(/[:.]/g, "-")}-${safe}.json`;
  writeAtomic(path.join(dataDir(), "backups", name), JSON.stringify({ version: 1, label, savedAt: now, values }, null, 1));
  return name;
}
