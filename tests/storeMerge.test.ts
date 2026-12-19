import { describe, expect, it } from "vitest";
import { catchUpPlan, forDevice, isLocalHost, mergeChanges, mergeLists, planSync, SCREEN_KEYS } from "@/lib/storeMerge";

const trade = (id: string, exitTime: number) => ({ id, exitTime });
const idea = (id: string, date: string) => ({ id, date, entryTime: null });

describe("bringing a browser's saved values together with the computer's", () => {
  it("sends up everything on a browser's first sync when the computer has nothing yet", () => {
    const browser = { "sinktrades.chart.v1": '{"symbol":"MES"}', "sinktrades.risksync.v1": '{"riskPerAccount":200}' };
    expect(planSync({}, browser, true, new Set())).toEqual({ toBrowser: {}, toComputer: browser, replaced: [] });
  });

  it("combines the journals trade by trade on a first sync, and keeps the computer's value for everything else", () => {
    const computer = {
      "sinktrades.journal.v1": JSON.stringify([trade("a", 3), trade("b", 1)]),
      "sinktrades.journal.sink.v1": JSON.stringify([idea("x", "2026-09-02")]),
      "sinktrades.risksync.v1": '{"riskPerAccount":200}',
      "sinktrades.journal.accounts.v1": '{"A":{"label":"Mine"}}',
    };
    const browser = {
      "sinktrades.journal.v1": JSON.stringify([trade("c", 2), trade("a", 3)]),
      "sinktrades.journal.sink.v1": JSON.stringify([idea("y", "2026-09-03")]),
      "sinktrades.risksync.v1": '{"riskPerAccount":150}',
      "sinktrades.journal.accounts.v1": '{"A":{"label":"Other"},"B":{"outcome":"passed"}}',
      "sinktrades.view.v1": '{"panel":"hidden"}',
    };
    const plan = planSync(computer, browser, true, new Set());
    expect(JSON.parse(plan.toBrowser["sinktrades.journal.v1"]).map((t: { id: string }) => t.id)).toEqual(["a", "c", "b"]);
    expect(JSON.parse(plan.toBrowser["sinktrades.journal.sink.v1"]).map((t: { id: string }) => t.id)).toEqual(["y", "x"]);
    expect(plan.toComputer["sinktrades.journal.v1"]).toBe(plan.toBrowser["sinktrades.journal.v1"]);
    expect(JSON.parse(plan.toBrowser["sinktrades.journal.accounts.v1"])).toEqual({ A: { label: "Mine" }, B: { outcome: "passed" } });
    // The browser's own Risk-Sync group gives way (it goes to a backup file first)
    expect(plan.toBrowser["sinktrades.risksync.v1"]).toBe('{"riskPerAccount":200}');
    expect(plan.replaced).toEqual(["sinktrades.risksync.v1"]);
    expect(plan.toComputer["sinktrades.view.v1"]).toBe('{"panel":"hidden"}');
  });

  it("after the first sync, takes the computer's values, except ones this browser saved that never reached it", () => {
    const computer = { "sinktrades.chart.v1": '{"symbol":"MNQ"}', "sinktrades.layout.v1": '{"layout":"3"}' };
    const browser = { "sinktrades.chart.v1": '{"symbol":"MES"}', "sinktrades.layout.v1": '{"layout":"1"}' };
    const plan = planSync(computer, browser, false, new Set(["sinktrades.chart.v1"]));
    expect(plan).toEqual({ toBrowser: { "sinktrades.layout.v1": '{"layout":"3"}' }, toComputer: { "sinktrades.chart.v1": '{"symbol":"MES"}' }, replaced: [] });
  });
});

describe("a change a browser never sent, when it loads again", () => {
  // 24 Oct 2026: a tab reloaded with its older list of looks unsent, and it replaced the computer's, dropping two looks
  it("goes up with the items the computer's lists hold that it does not", () => {
    const computer = { "sinktrades.looks.v1": JSON.stringify({ looks: [{ id: "naked" }, { id: "volume" }, { id: "rotations" }], current: "rotations" }) };
    const browser = { "sinktrades.looks.v1": JSON.stringify({ looks: [{ id: "naked", pinned: false }], current: "naked" }) };
    const plan = planSync(computer, browser, false, new Set(["sinktrades.looks.v1"]));
    const sent = JSON.parse(plan.toComputer["sinktrades.looks.v1"]);
    expect(sent).toEqual({ looks: [{ id: "naked", pinned: false }, { id: "volume" }, { id: "rotations" }], current: "naked" });
    // And the browser shows it so
    expect(plan.toBrowser["sinktrades.looks.v1"]).toBe(plan.toComputer["sinktrades.looks.v1"]);
  });
});

describe("a page left open catching up with other windows' saves", () => {
  // 24 Oct 2026: a tab open since the morning showed no saved layouts until it was reloaded
  const layouts = JSON.stringify({ saved: [{ id: "rotations", name: "Value area rotations" }], current: "rotations" });
  it("takes in a value another window saved since", () => {
    const newer = { values: { "sinktrades.layouts.v1": layouts }, savedAt: { "sinktrades.layouts.v1": 2000 } };
    const take = catchUpPlan(newer, { "sinktrades.layouts.v1": 1000 }, { "sinktrades.layouts.v1": '{"saved":[],"current":null}' }, new Set());
    expect(take).toEqual({ "sinktrades.layouts.v1": layouts });
    // A key this page has never had too
    expect(catchUpPlan(newer, {}, {}, new Set())).toEqual({ "sinktrades.layouts.v1": layouts });
  });

  it("leaves a key this page is still sending, and one it already has", () => {
    const newer = { values: { "sinktrades.layouts.v1": layouts }, savedAt: { "sinktrades.layouts.v1": 2000 } };
    expect(catchUpPlan(newer, { "sinktrades.layouts.v1": 1000 }, {}, new Set(["sinktrades.layouts.v1"]))).toEqual({});
    expect(catchUpPlan(newer, { "sinktrades.layouts.v1": 1000 }, { "sinktrades.layouts.v1": layouts }, new Set())).toEqual({});
  });

  it("never undoes this page's own save that landed while it asked", () => {
    // Asked at 1500; another window saved at 2000; this page's own save landed at 2100 before the answer came
    const newer = { values: { "sinktrades.chart.v1": '{"symbol":"MES"}' }, savedAt: { "sinktrades.chart.v1": 2000 } };
    expect(catchUpPlan(newer, { "sinktrades.chart.v1": 2100 }, { "sinktrades.chart.v1": '{"symbol":"MNQ"}' }, new Set())).toEqual({});
  });
});

describe("two windows changing the same saved settings", () => {
  const base = { symbol: "MES", appearance: { candles: "mono", gridVertical: true }, indicators: [1] };

  it("keeps each window's own changes", () => {
    const mine = { ...base, appearance: { ...base.appearance, candles: "color" } };
    const theirs = { ...base, appearance: { ...base.appearance, gridVertical: false }, symbol: "MNQ" };
    expect(mergeChanges(base, mine, theirs, false)).toEqual({ symbol: "MNQ", appearance: { candles: "color", gridVertical: false }, indicators: [1] });
  });

  it("gives a setting both changed to the later change, and treats lists without ids as one value", () => {
    const mine = { ...base, symbol: "YM", indicators: [1, 2] };
    const theirs = { ...base, symbol: "MNQ", indicators: [3] };
    expect(mergeChanges(base, mine, theirs, true)).toMatchObject({ symbol: "YM", indicators: [1, 2] });
    expect(mergeChanges(base, mine, theirs, false)).toMatchObject({ symbol: "MNQ", indicators: [3] });
  });

  // 24 Oct 2026: a tab loaded in the morning pinned a look and saved its list, dropping two looks another window had
  // added since, as the later list won whole
  const look = (id: string, pinned = true) => ({ id, name: id, pinned });
  const looksBase = { looks: [look("naked"), look("levels", false), look("mine")], current: "mine" };

  it("merges lists of items with ids item by item, keeping what each window added", () => {
    const stale = { looks: [look("naked"), look("levels", true), look("mine")], current: "naked" };
    const other = { looks: [...looksBase.looks, look("volume"), look("rotations")], current: "rotations" };
    // The stale window saved later: its pin and its look picked hold, the other's two looks stay
    expect(mergeChanges(looksBase, stale, other, true)).toEqual({
      looks: [look("naked"), look("levels", true), look("mine"), look("volume"), look("rotations")],
      current: "naked",
    });
  });

  it("drops an item either window removed, unless the other changed it since", () => {
    const removed = { ...looksBase, looks: [look("naked"), look("levels", false), look("added")] };
    const edited = { ...looksBase, looks: [look("naked"), look("levels", true), { ...look("mine"), name: "renamed" }] };
    const untouched = { ...looksBase, looks: [look("naked", false), look("levels", false), look("mine")] };
    // "mine" removed in one window and renamed in the other: kept, renamed
    expect(mergeChanges(looksBase, removed, edited, true)).toMatchObject({ looks: [look("naked"), look("levels", true), look("added"), { id: "mine", name: "renamed" }] });
    // Removed in one, unchanged in the other: gone
    expect(mergeChanges(looksBase, removed, untouched, true)).toMatchObject({ looks: [look("naked", false), look("levels", false), look("added")] });
  });

  it("keeps the drawings both windows drew on one market", () => {
    const line = (id: string) => ({ id, kind: "hline", price: 100 });
    const drawings = { MES: [line("a")] };
    expect(mergeChanges(drawings, { MES: [line("a"), line("b")] }, { MES: [line("a"), line("c")] }, false)).toEqual({ MES: [line("a"), line("c"), line("b")] });
  });
});

describe("two windows saving the journal", () => {
  const KEY = "sinktrades.journal.sink.v1";
  const trade = (id: string, fields: Record<string, unknown> = {}) => ({ id, date: "2026-10-01", entryTime: Number(id.slice(-1)), tags: [], notes: "", rating: null, ...fields });
  const list = (...items: unknown[]) => JSON.stringify(items);
  const ids = (text: string | null) => (JSON.parse(text!) as { id: string }[]).map((t) => t.id).sort();
  const byId = (text: string | null, id: string) => (JSON.parse(text!) as Record<string, unknown>[]).find((t) => t.id === id);

  it("keeps what each window wrote on the same trade, the later change where both changed a field", () => {
    const base = list(trade("t1"));
    // The journal window graded and tagged it; a chart window left open saved its old copy with a new rating
    const mine = list(trade("t1", { grade: "B", tags: ["early"], mistakes: ["Chased entry"], notes: "chased" }));
    const theirs = list(trade("t1", { rating: 3, notes: "fomo" }));
    const merged = byId(mergeLists(KEY, base, mine, theirs, true), "t1");
    expect(merged).toMatchObject({ grade: "B", tags: ["early"], mistakes: ["Chased entry"], rating: 3, notes: "chased" });
    // The other way round, the stale window no longer wipes the grade
    expect(byId(mergeLists(KEY, base, theirs, mine, false), "t1")).toMatchObject({ grade: "B", tags: ["early"], rating: 3, notes: "chased" });
  });

  it("keeps trades either added, and drops one either removed unless the other changed it", () => {
    const base = list(trade("t1"), trade("t2"), trade("t3"));
    // Mine: removed t2, added t4. Theirs: changed t3, removed t1, added t5
    const mine = list(trade("t1"), trade("t3"), trade("t4"));
    const theirs = list(trade("t2"), trade("t3", { grade: "A" }), trade("t5"));
    const merged = mergeLists(KEY, base, mine, theirs, true);
    expect(ids(merged)).toEqual(["t3", "t4", "t5"]);
    expect(byId(merged, "t3")).toMatchObject({ grade: "A" });
    // A removed trade the other window wrote on since stays
    expect(ids(mergeLists(KEY, base, list(trade("t1"), trade("t3")), list(trade("t1"), trade("t2", { notes: "keep" }), trade("t3")), true))).toEqual(["t1", "t2", "t3"]);
  });

  it("leaves other keys, and lists with no starting point, to the older rules", () => {
    expect(mergeLists("sinktrades.chart.v1", "{}", "{}", "{}", true)).toBeNull();
    expect(mergeLists(KEY, undefined, list(trade("t1")), list(trade("t1")), true)).toBeNull();
  });
});

describe("the phone keeps its own screen (6 Nov 2026)", () => {
  const CHART = "sinktrades.chart.v1";
  const JOURNAL = "sinktrades.journal.v1";
  const computer = { [CHART]: '{"symbol":"MES"}', [JOURNAL]: "[]" };

  it("tells this computer from another device", () => {
    expect(isLocalHost("localhost")).toBe(true);
    expect(isLocalHost("127.0.0.1")).toBe(true);
    expect(isLocalHost("mac.tail1234.ts.net")).toBe(false);
    expect(SCREEN_KEYS.has(CHART)).toBe(true);
    expect(SCREEN_KEYS.has(JOURNAL)).toBe(false);
  });

  it("starts from the computer's screen on its first sync and sends its own up never", () => {
    const phone = { [CHART]: '{"symbol":"MNQ"}', "sinktrades.view.v1": '{"nav":"rail"}' };
    const plan = forDevice(planSync(computer, phone, true, new Set()), SCREEN_KEYS, true, phone);
    expect(plan.toBrowser[CHART]).toBe('{"symbol":"MES"}');
    expect(plan.toComputer).toEqual({});
  });

  it("after that keeps its own screen, still taking the shared data", () => {
    const phone = { [CHART]: '{"symbol":"MNQ"}', [JOURNAL]: '[{"id":"t1"}]' };
    const plan = forDevice(planSync(computer, phone, false, new Set([CHART, JOURNAL])), SCREEN_KEYS, false, phone);
    expect(plan.toBrowser[CHART]).toBeUndefined();
    expect(plan.toComputer[CHART]).toBeUndefined();
    expect(plan.toComputer[JOURNAL]).toBeDefined();
  });

  it("takes the computer's screen where the device has none", () => {
    const plan = forDevice(planSync(computer, {}, false, new Set()), SCREEN_KEYS, false, {});
    expect(plan.toBrowser[CHART]).toBe('{"symbol":"MES"}');
  });

  it("changes nothing on the computer itself", () => {
    const plan = planSync(computer, { [CHART]: '{"symbol":"MNQ"}' }, false, new Set([CHART]));
    expect(forDevice(plan, new Set(), false, {})).toBe(plan);
  });
});
