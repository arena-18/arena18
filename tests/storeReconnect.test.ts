import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 24 Oct 2026: a page reloaded a second after the app restarted could not reach the server, ran on the browser's own
// copy (no saved layouts) and stayed so until reloaded again. It now keeps trying, and meets the computer's copy then.

const LAYOUTS = "sinktrades.layouts.v1";
const kept = JSON.stringify({ saved: [{ id: "rotations", name: "Value area rotations" }], current: "rotations" });

/** A page with the browser's storage, full past `room` characters as Safari's is past 5 MB */
function fakePage(room = Infinity) {
  const items = new Map<string, string>();
  const used = () => [...items].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const storage = {
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (used() - (items.get(k)?.length ?? 0) + String(v).length > room) throw new DOMException("full", "QuotaExceededError");
      items.set(k, String(v));
    },
    removeItem: (k: string) => void items.delete(k),
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {} });
  vi.stubGlobal("location", { host: "localhost:3000" });
  return items;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a page that could not reach the server as it loaded", () => {
  it("keeps trying, then takes in the computer's copy", async () => {
    const items = fakePage();
    items.set("sinktrades:synced", "1");
    items.set(LAYOUTS, JSON.stringify({ saved: [], current: null }));
    let up = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (!up) throw new Error("connection refused");
        if (url === "/api/store") return { json: async () => ({ ok: true, values: { [LAYOUTS]: kept }, savedAt: { [LAYOUTS]: 1000 }, now: 2000 }) };
        return { json: async () => ({ ok: true, values: {}, savedAt: {}, now: 3000 }) };
      }),
    );
    const store = await import("@/lib/serverStore");
    const seenKeys: string[][] = [];
    store.onStoredChange((keys) => seenKeys.push(keys));
    await store.hydrate();
    expect(JSON.parse(items.get(LAYOUTS)!).saved).toEqual([]);
    up = true;
    await vi.advanceTimersByTimeAsync(3_100);
    expect(items.get(LAYOUTS)).toBe(kept);
    expect(seenKeys.flat()).toContain(LAYOUTS);
  });
});

describe("a browser whose storage is full", () => {
  // 24 Oct 2026: Safari keeps 5 MB a site and the saved data came to 5.7 MB as it counts; every write failed quietly and
  // the page read the browser's older copy, with no saved layouts
  it("still reads what the computer keeps, and what it saves itself", async () => {
    const items = fakePage(1_000);
    items.set("sinktrades:synced", "1");
    items.set("sinktrades.practice.v1", "x".repeat(900));
    const practice = "y".repeat(950);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/store")
          return { json: async () => ({ ok: true, values: { "sinktrades.practice.v1": practice, [LAYOUTS]: kept }, savedAt: { [LAYOUTS]: 1000 }, now: 2000 }) };
        return { json: async () => ({ ok: true, savedAt: {}, conflicts: {} }) };
      }),
    );
    const store = await import("@/lib/serverStore");
    await store.hydrate();
    expect(items.has(LAYOUTS)).toBe(false);
    expect(store.syncedStorage.getItem(LAYOUTS)).toBe(kept);
    expect(store.syncedStorage.getItem("sinktrades.practice.v1")).toBe(practice);
    const next = JSON.stringify({ saved: [], current: null });
    store.syncedStorage.setItem(LAYOUTS, next);
    expect(store.syncedStorage.getItem(LAYOUTS)).toBe(next);
  });
});
