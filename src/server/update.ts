import fs from "node:fs";
import path from "node:path";
import pkg from "../../package.json";
import type { UpdateStatus } from "@/lib/update";
import { newerVersion } from "@/lib/version";

// Server only. Whether a newer version is out (17 Dec 2026). The app asks GitHub for the newest package.json twice a day
// at most, only while a page is open, and sends nothing about this computer or its trades. UPDATE_CHECK=off in .env.local
// stops it. Nothing is ever installed by itself: the person runs the update, flat.

const NEWEST = "https://raw.githubusercontent.com/arena-18/arena18/main/package.json";
const KEEP_MS = 12 * 3_600_000;
/** After GitHub could not be reached */
const RETRY_MS = 3_600_000;
const INSTALL = "https://raw.githubusercontent.com/arena-18/arena18/main/install";

const kept = globalThis as typeof globalThis & { __sinktradesUpdate?: { latest: string | null; until: number } };

/** The line to run to update, by how this copy was put here */
export function updateCommand(platform: NodeJS.Platform, git: boolean, dir: string): string {
  if (git) return platform === "darwin" ? `cd "${dir}" && git pull && npm run app:update` : `cd "${dir}" ; git pull ; npm install ; npm run build`;
  return platform === "win32" ? `irm ${INSTALL}.ps1 | iex` : `curl -fsSL ${INSTALL}.sh | sh`;
}

export async function updateStatus(fetcher: typeof fetch = fetch, now = Date.now()): Promise<UpdateStatus> {
  const off = process.env.UPDATE_CHECK === "off";
  if (!off && !(kept.__sinktradesUpdate && now < kept.__sinktradesUpdate.until)) {
    let latest: string | null = null;
    try {
      const reply = await fetcher(NEWEST, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
      const version = reply.ok ? ((await reply.json()) as { version?: unknown }).version : null;
      if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) latest = version;
    } catch {
      // Offline, or GitHub is not answering: asked again later
    }
    kept.__sinktradesUpdate = { latest, until: now + (latest ? KEEP_MS : RETRY_MS) };
  }
  const latest = off ? null : (kept.__sinktradesUpdate?.latest ?? null);
  const git = fs.existsSync(path.join(process.cwd(), ".git"));
  return {
    version: pkg.version,
    latest,
    newer: latest !== null && newerVersion(latest, pkg.version),
    command: updateCommand(process.platform, git, process.cwd()),
    system: `${process.platform} ${process.arch}`,
  };
}
