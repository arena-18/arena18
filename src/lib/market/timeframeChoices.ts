import { createPersistentStore } from "@/lib/persistentStore";
import { parseTimeframe, sortTimeframes, TIMEFRAMES, timeframeSeconds, type Timeframe } from "./types";

// The trader's timeframes (4 Dec 2026): the favourites on the toolbar, starred in the picker, and their own typed
// lengths ("90", "2h") kept beside the standard ones. Shared by the Trade and Backtest pages.

export interface TimeframeChoices {
  /** On the toolbar, shortest first */
  favourites: Timeframe[];
  /** Lengths the trader typed that are not standard, kept in the picker until removed */
  custom: Timeframe[];
  /** The timeframe on each of the keys 5 to P, once the trader has set them; absent, the first favourites */
  keys?: (Timeframe | null)[];
}

/**
 * The number keys that show a timeframe, left to right (11 Dec 2026, the trader: switching timeframes as fast as the
 * group's markets, which are 1-4): a quick press switches, a held one is a look.
 */
export const TIMEFRAME_KEYS = ["5", "6", "7", "8", "9", "0", "-", "=", "O", "P"] as const;
/**
 * Each key's place on the keyboard (`event.code`), as the characters differ by layout; - and =, then O and P under
 * them, added the same day so each of the trader's ten timeframes has a key
 */
export const TIMEFRAME_KEY_CODES = ["Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal", "KeyO", "KeyP"] as const;

/** The toolbar as it was before favourites could be chosen */
export const DEFAULT_FAVOURITES: Timeframe[] = ["1m", "3m", "5m", "15m", "1h", "4h", "1D"];

export const timeframeStore = createPersistentStore<TimeframeChoices>("sinktrades.timeframes.v1", { favourites: DEFAULT_FAVOURITES, custom: [] });

/** Only timeframes the app can draw, each once, shortest first; saved data from elsewhere is read through it */
function clean(list: readonly string[] | undefined): Timeframe[] {
  return sortTimeframes((list ?? []).flatMap((t) => (typeof t === "string" && parseTimeframe(t) === t ? [t as Timeframe] : [])));
}

/** The favourites as kept, or the defaults when none are (an empty toolbar is never left) */
export function favouritesOf(choices: Partial<TimeframeChoices>): Timeframe[] {
  const kept = clean(choices.favourites);
  return kept.length ? kept : DEFAULT_FAVOURITES;
}

/** A favourite starred, or unstarred; the last one is kept, as the toolbar needs one */
export function toggleFavourite(choices: TimeframeChoices, timeframe: Timeframe): TimeframeChoices {
  const now = favouritesOf(choices);
  if (!now.includes(timeframe)) return { ...choices, favourites: sortTimeframes([...now, timeframe]) };
  if (now.length === 1) return choices;
  return { ...choices, favourites: now.filter((t) => t !== timeframe) };
}

/**
 * What the trader typed, as a timeframe: kept among their own when it is not a standard one. Null when it reads as no
 * timeframe ("2d", "abc").
 */
export function addTyped(choices: TimeframeChoices, text: string): { choices: TimeframeChoices; timeframe: Timeframe } | null {
  const timeframe = parseTimeframe(text);
  if (!timeframe) return null;
  if (TIMEFRAMES.includes(timeframe) || clean(choices.custom).includes(timeframe)) return { choices, timeframe };
  return { choices: { ...choices, custom: sortTimeframes([...clean(choices.custom), timeframe]) }, timeframe };
}

/** A timeframe in words, for the comma box: "4 minutes", "1 hour", "1 day", "1 week" */
export function timeframeWords(timeframe: Timeframe): string {
  if (timeframe === "1W") return "1 week";
  if (timeframe === "1D") return "1 day";
  const seconds = timeframeSeconds(timeframe);
  const [count, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [seconds / 60, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** One of the trader's own taken away, and off the toolbar with it */
export function removeCustom(choices: TimeframeChoices, timeframe: Timeframe): TimeframeChoices {
  const favourites = favouritesOf(choices).filter((t) => t !== timeframe);
  return { custom: clean(choices.custom).filter((t) => t !== timeframe), favourites: favourites.length ? favourites : DEFAULT_FAVOURITES };
}

export type TimeframeKind = "minutes" | "hours" | "days";

export const KIND_NAMES: Record<TimeframeKind, string> = { minutes: "Minutes", hours: "Hours", days: "Days" };

export function kindOf(timeframe: Timeframe): TimeframeKind {
  const seconds = timeframeSeconds(timeframe);
  return seconds < 3600 ? "minutes" : seconds < 86400 ? "hours" : "days";
}

/** Every timeframe the picker lists, standard and the trader's own, by kind, shortest first */
export function pickerGroups(choices: TimeframeChoices): { kind: TimeframeKind; timeframes: { timeframe: Timeframe; own: boolean }[] }[] {
  const own = new Set(clean(choices.custom));
  const all = sortTimeframes([...TIMEFRAMES, ...own]);
  return (["minutes", "hours", "days"] as const).map((kind) => ({
    kind,
    timeframes: all.filter((t) => kindOf(t) === kind).map((timeframe) => ({ timeframe, own: own.has(timeframe) && !TIMEFRAMES.includes(timeframe) })),
  }));
}

/** The toolbar's chips: the favourites, and the timeframe shown when it is not one (marked, to star it) */
export function toolbarOf(choices: TimeframeChoices, shown: Timeframe): { timeframe: Timeframe; favourite: boolean }[] {
  const favourites = favouritesOf(choices);
  return sortTimeframes([...favourites, shown]).map((timeframe) => ({ timeframe, favourite: favourites.includes(timeframe) }));
}

/** The timeframe on each of the keys 5 to P: the trader's own, else the first favourites; null for a key with none */
export function keysOf(choices: Partial<TimeframeChoices>): (Timeframe | null)[] {
  const own = Array.isArray(choices.keys) ? choices.keys.map((t) => (typeof t === "string" && parseTimeframe(t) === t ? (t as Timeframe) : null)) : [];
  const list: (Timeframe | null)[] = own.some(Boolean) ? own : favouritesOf(choices);
  return TIMEFRAME_KEYS.map((_, i) => list[i] ?? null);
}

/** One key given a timeframe, or none; the others stay as they read now */
export function setKey(choices: TimeframeChoices, index: number, timeframe: Timeframe | null): TimeframeChoices {
  const keys = keysOf(choices);
  if (index < 0 || index >= keys.length) return choices;
  keys[index] = timeframe;
  return { ...choices, keys };
}

/** The keys follow the favourites again */
export function resetKeys(choices: TimeframeChoices): TimeframeChoices {
  // Emptied rather than taken away, so the change reaches the computer's copy as any other field's does
  return { ...choices, keys: [] };
}

/** The key that shows a timeframe, if one does */
export function keyFor(choices: Partial<TimeframeChoices>, timeframe: Timeframe): string | null {
  const at = keysOf(choices).indexOf(timeframe);
  return at < 0 ? null : TIMEFRAME_KEYS[at];
}
