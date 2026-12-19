// The Prop runs tab's list of runs (7 Nov 2026: the tab was cluttered with 31 runs as chips over a
// leaderboard of the same runs): one list, the runs worked on lately first, the best by score, and those put away.

export interface RunRow {
  id: string;
  name: string;
  symbol: string;
  createdAt: number;
  /** When its last morning was played (ms), or null if none has been */
  lastPlayed: number | null;
  mornings: number;
  score: number;
  archived: boolean;
}

export type RunListView = "recent" | "best" | "archived";

/** Runs left this long are offered to be put away */
export const STALE_DAYS = 14;
/** Rows shown before "Show all" */
export const SHOWN_ROWS = 6;

const DAY_MS = 86_400_000;
/** When a run was last worked on: its last morning, else when it was made */
export const touchedAt = (row: RunRow) => row.lastPlayed ?? row.createdAt;

/** A view's runs, in its order, narrowed to those whose name or market holds `query` */
export function listRuns(rows: readonly RunRow[], view: RunListView, query = ""): RunRow[] {
  const q = query.trim().toLowerCase();
  const found = q ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.symbol.toLowerCase().includes(q)) : rows;
  if (view === "archived") return found.filter((r) => r.archived).sort((a, b) => touchedAt(b) - touchedAt(a));
  const open = found.filter((r) => !r.archived);
  if (view === "best") return open.filter((r) => r.mornings > 0).sort((a, b) => b.score - a.score || touchedAt(b) - touchedAt(a));
  return open.sort((a, b) => touchedAt(b) - touchedAt(a));
}

/** Runs not worked on in `STALE_DAYS`, never the one open, to put away together */
export function staleRuns(rows: readonly RunRow[], now: number, open: string | null): RunRow[] {
  return rows.filter((r) => !r.archived && r.id !== open && now - touchedAt(r) > STALE_DAYS * DAY_MS);
}

/** "today", "yesterday", "5 days ago", else the date */
export function playedWhen(at: number | null, now: number): string {
  if (at === null) return "Not started";
  const days = Math.floor(startOfDay(now) / DAY_MS) - Math.floor(startOfDay(at) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
}

/** The start of `at`'s day in New York, as ms of a date at UTC midnight, so days count on the trader's clock */
function startOfDay(at: number): number {
  const [m, d, y] = new Date(at).toLocaleDateString("en-US", { timeZone: "America/New_York" }).split("/").map(Number);
  return Date.UTC(y, m - 1, d);
}
