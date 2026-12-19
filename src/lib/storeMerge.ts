// How a browser's saved values and the ones kept on the computer are brought
// together when the page loads.
//
// After a browser has synced once, the computer's copy is the truth, except
// for values this browser saved that never reached it (the page closed before
// they were sent): those are newer, so they go up, keeping any items of lists
// the computer's copy holds that they do not.
//
// The first time a browser syncs it may hold values of its own (everything
// was kept in the browser before). Anything the computer does not have yet
// goes up. Where both have a value, the journal's lists are combined, trade by
// trade, and everything else keeps the computer's value; the page sends the
// browser's own values to a backup file first, so nothing is lost.

type Values = Record<string, string>;

/** Journal lists kept by id, combined rather than chosen between */
const LISTS: Record<string, (item: Record<string, unknown>) => number | string> = {
  "sinktrades.journal.v1": (t) => -(Number(t.exitTime) || 0),
  "sinktrades.journal.sink.v1": (t) => `${String(t.date ?? "")}|${String(t.entryTime ?? "").padStart(16, "0")}`,
};
/** Lists of ids, combined */
const ID_SETS = new Set(["sinktrades.journal.sink.removed.v1"]);
/** Objects keyed by name, combined with the computer's entries winning */
const MAPS = new Set(["sinktrades.journal.accounts.v1"]);

/**
 * Two versions of a key combined where that makes sense (the journal's
 * lists, trade by trade), `preferred` winning where both have the same
 * trade. Null for keys that are one value, which cannot be combined.
 */
/** Newest first, as the journal keeps them */
function sortList(key: string, items: Record<string, unknown>[]): Record<string, unknown>[] {
  const order = LISTS[key];
  return key === "sinktrades.journal.v1"
    ? items.sort((x, y) => (order(x) as number) - (order(y) as number))
    : items.sort((x, y) => String(order(y)).localeCompare(String(order(x))));
}

export function combine(key: string, preferred: string, other: string): string | null {
  try {
    const a = JSON.parse(preferred) as unknown;
    const b = JSON.parse(other) as unknown;
    if (LISTS[key] && Array.isArray(a) && Array.isArray(b)) {
      const ids = new Set(a.map((t: { id?: string }) => t.id));
      return JSON.stringify(sortList(key, [...a, ...b.filter((t: { id?: string }) => !ids.has(t.id))] as Record<string, unknown>[]));
    }
    if (ID_SETS.has(key) && Array.isArray(a) && Array.isArray(b)) return JSON.stringify([...new Set([...a, ...b])]);
    if (MAPS.has(key) && a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      return JSON.stringify({ ...(b as object), ...(a as object) });
    }
  } catch {
    // Not what was expected
  }
  return null;
}

/**
 * A journal list two windows both saved since they last read it, combined
 * trade by trade against what both started from (`base`): each field only
 * one window changed keeps that change, one both changed takes the later
 * (`mineIsNewer`), a trade either added is kept, and one either removed is
 * dropped unless the other changed it meanwhile. Before, the saving window's
 * copy of a trade replaced the other's whole, so a grade given in one window
 * was lost to a stale copy in another. Null for other keys, or with no base.
 */
export function mergeLists(key: string, base: string | undefined, mine: string, theirs: string, mineIsNewer: boolean): string | null {
  if (!LISTS[key] || base === undefined) return null;
  try {
    const byId = (text: string) => {
      const list = JSON.parse(text) as unknown;
      if (!Array.isArray(list)) throw new Error("Not a list");
      return new Map((list as Record<string, unknown>[]).map((item) => [String(item.id), item]));
    };
    const was = byId(base);
    const a = byId(mine);
    const b = byId(theirs);
    const out: Record<string, unknown>[] = [];
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const before = was.get(id);
      const ours = a.get(id);
      const other = b.get(id);
      if (ours && other) out.push(before ? (mergeChanges(before, ours, other, mineIsNewer) as Record<string, unknown>) : mineIsNewer ? ours : other);
      // Only one still has it: new there, or the other removed it (kept only if changed since)
      else if (ours && (!before || !same(ours, before))) out.push(ours);
      else if (other && (!before || !same(other, before))) out.push(other);
    }
    return JSON.stringify(sortList(key, out));
  } catch {
    return null;
  }
}

/**
 * What one device shows (6 Nov 2026, for a phone): its charts' markets, timeframes and indicators, its
 * layouts and how its screen is set out. Shared, a market picked on the phone would switch the Mac's chart within
 * the 20 s catch-up, mid-trade. A device other than the computer itself starts from the computer's copy the first
 * time it syncs, then keeps these to itself; the journal, runs, drawings and everything else stay shared.
 */
export const SCREEN_KEYS = new Set([
  "sinktrades.chart.v1",
  "sinktrades.panes.v1",
  "sinktrades.layout.v1",
  "sinktrades.layouts.v1",
  "sinktrades.view.v1",
  "sinktrades.drawmode.v1",
  "sinktrades.setups.v1",
  "sinktrades.model.v1",
  "sinktrades.journal.view.v3",
  "sinktrades.risksync.card.v1",
]);

/** The page was opened on the computer the app runs on (not the trader's phone through Tailscale) */
export function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

/**
 * A sync plan for a device that keeps `own` keys to itself: none of them go up, and the computer's copy comes down
 * only on the first sync or where the device has none
 */
export function forDevice(plan: SyncPlan, own: Set<string>, firstSync: boolean, browser: Values): SyncPlan {
  if (!own.size) return plan;
  const toComputer = Object.fromEntries(Object.entries(plan.toComputer).filter(([key]) => !own.has(key)));
  const toBrowser = Object.fromEntries(
    Object.entries(plan.toBrowser).filter(([key]) => !own.has(key) || firstSync || browser[key] === undefined),
  );
  return { toComputer, toBrowser, replaced: plan.replaced.filter((key) => key in toBrowser || !own.has(key)) };
}

export interface SyncPlan {
  /** Values to write into this browser */
  toBrowser: Values;
  /** Values to send to the computer */
  toComputer: Values;
  /** Keys where this browser's value was set aside for the computer's */
  replaced: string[];
}

export function planSync(computer: Values, browser: Values, firstSync: boolean, unsent: Set<string>): SyncPlan {
  const plan: SyncPlan = { toBrowser: {}, toComputer: {}, replaced: [] };
  for (const [key, value] of Object.entries(browser)) {
    if (!(key in computer)) plan.toComputer[key] = value;
  }
  for (const [key, kept] of Object.entries(computer)) {
    const own = browser[key];
    if (own === undefined || own === kept) {
      if (own === undefined) plan.toBrowser[key] = kept;
      continue;
    }
    if (!firstSync && unsent.has(key)) {
      // This browser's change never reached the computer, which may have been changed meanwhile by another window: the
      // change goes up with whatever items the computer's lists hold that it does not (24 Oct 2026: a tab reloaded with
      // its older list of looks unsent, and it replaced the computer's, dropping two looks)
      const merged = keepBoth(own, kept);
      plan.toComputer[key] = merged;
      if (merged !== own) plan.toBrowser[key] = merged;
      continue;
    }
    if (firstSync) {
      const merged = combine(key, kept, own) ?? kept;
      plan.toBrowser[key] = merged;
      if (merged !== kept) plan.toComputer[key] = merged;
      if (merged === kept) plan.replaced.push(key);
      continue;
    }
    plan.toBrowser[key] = kept;
  }
  return plan;
}

/**
 * What an open page takes in of the values other windows saved since it last asked (24 Oct 2026: a tab open since the
 * morning showed no saved layouts, as it only read the computer's copy when it loaded): each one saved after the
 * version the page knows (`known`, so its own save landing meanwhile is never undone) that differs from its own copy,
 * except keys it is still sending, whose save comes back as a conflict and is merged there
 */
export function catchUpPlan(
  newer: { values: Values; savedAt: Record<string, number> },
  known: Record<string, number>,
  own: Record<string, string | undefined>,
  sending: Set<string>,
): Values {
  const take: Values = {};
  for (const [key, value] of Object.entries(newer.values)) {
    if (sending.has(key) || own[key] === value) continue;
    if ((newer.savedAt[key] ?? 0) <= (known[key] ?? 0)) continue;
    take[key] = value;
  }
  return take;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A browser's own value (`mine`, saved but never sent) taken over the computer's (`theirs`) without a common starting
 * point: every setting as this browser has it, settings only the computer's copy has kept, and items with ids only the
 * computer's lists hold added after its own. An item this browser removed can so come back; none is lost
 */
function keepBoth(mine: string, theirs: string): string {
  const both = (a: unknown, b: unknown): unknown => {
    if (isObject(a) && isObject(b)) {
      const out: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) out[key] = key in a ? (key in b ? both(a[key], b[key]) : a[key]) : b[key];
      return out;
    }
    const ours = itemsById(a);
    const other = itemsById(b);
    if (ours && other) return [...(a as unknown[]).map((item) => both(item, other.get(String((item as { id: unknown }).id)) ?? item)), ...(b as unknown[]).filter((item) => !ours.has(String((item as { id: unknown }).id)))];
    return a;
  };
  try {
    const own = JSON.parse(mine) as unknown;
    const merged = both(own, JSON.parse(theirs) as unknown);
    return same(merged, own) ? mine : JSON.stringify(merged);
  } catch {
    return mine;
  }
}

/**
 * Two windows changed the same saved value since both last read it. Each
 * setting only one of them changed keeps that change; one both changed goes
 * to whichever change was made last (`mineIsNewer`). Settings are compared
 * field by field (into nested objects like the chart settings); lists of
 * items with ids item by item (`mergeById`); other lists are whole values.
 */
export function mergeChanges(base: unknown, mine: unknown, theirs: unknown, mineIsNewer: boolean): unknown {
  if (isObject(base) && isObject(mine) && isObject(theirs)) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])) {
      const value = same(mine[key], base[key])
        ? theirs[key]
        : same(theirs[key], base[key])
          ? mine[key]
          : mergeChanges(base[key], mine[key], theirs[key], mineIsNewer);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  return mergeById(base, mine, theirs, mineIsNewer) ?? (mineIsNewer ? mine : theirs);
}

/** A list's items by id, when every item is an object with an id of its own; null for any other list */
function itemsById(list: unknown): Map<string, Record<string, unknown>> | null {
  if (!Array.isArray(list)) return null;
  const out = new Map<string, Record<string, unknown>>();
  for (const item of list) {
    if (!isObject(item) || (typeof item.id !== "string" && typeof item.id !== "number")) return null;
    const id = String(item.id);
    if (out.has(id)) return null;
    out.set(id, item);
  }
  return out;
}

/**
 * A list of items with ids both windows changed (the looks, saved layouts, a market's drawings, practice runs), merged
 * item by item as the journal's trades are (mergeLists): an item either window added is kept, one either removed is
 * dropped unless the other changed it since, and one both changed is merged field by field. In the newer window's order,
 * the other's additions after. Before (24 Oct 2026), the later window's list replaced the other's whole: a tab loaded in
 * the morning saved its looks and dropped two looks another window had added since. Null for other lists
 */
function mergeById(base: unknown, mine: unknown, theirs: unknown, mineIsNewer: boolean): unknown[] | null {
  const was = itemsById(base);
  const a = itemsById(mine);
  const b = itemsById(theirs);
  if (!was || !a || !b) return null;
  const [first, second] = mineIsNewer ? [a, b] : [b, a];
  const out: unknown[] = [];
  for (const id of new Set([...first.keys(), ...second.keys()])) {
    const before = was.get(id);
    const ours = a.get(id);
    const other = b.get(id);
    if (ours && other) out.push(before ? mergeChanges(before, ours, other, mineIsNewer) : mineIsNewer ? ours : other);
    // Only one still has it: new there, or the other removed it (kept only if changed since)
    else if (ours && (!before || !same(ours, before))) out.push(ours);
    else if (other && (!before || !same(other, before))) out.push(other);
  }
  return out;
}
