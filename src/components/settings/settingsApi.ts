import { TRADE_HEADER } from "@/lib/trading/live";

// The settings route from the page: what is set (never a key's value) and changes to it. Shared by Settings and the
// first run.

export interface Status {
  ok: boolean;
  projectx: boolean;
  feed: "sim" | "projectx";
  databento: boolean;
  liveTrading: boolean;
  envFile: string;
  dataDir: string;
  restartFor: string | null;
}

export async function save(body: Record<string, unknown>): Promise<Status & { error?: string }> {
  try {
    const response = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json", [TRADE_HEADER]: "1" }, body: JSON.stringify(body) });
    return (await response.json()) as Status & { error?: string };
  } catch {
    return { ok: false, error: "The app could not be reached." } as Status & { error?: string };
  }
}
