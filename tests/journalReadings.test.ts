import { describe, expect, it } from "vitest";
import { factsOf, setupsOf } from "@/lib/journal/facts";
import { findingsOf, versus } from "@/lib/journal/findings";
import type { Idea, IdeaNote } from "@/lib/journal/ideas";
import { lookBack, nextTradeDate, weekDaysOf, wroteThis } from "@/lib/journal/lookBack";
import { breaks, brokenNow, ruleDays, ruleName, ruleNow, type Rule } from "@/lib/journal/rules";
import { readSearch } from "@/lib/journal/search";
import { candlesFit, NO_CHANGE, planKey, playAims, whatIf } from "@/lib/journal/whatIf";
import type { Bar } from "@/lib/market/types";
import { et } from "./helpers";

const trade = (id: string, day: number, hour: number, minute: number, r: number | null, change: Partial<Idea> = {}): Idea => ({
  id,
  pictures: id,
  source: "paper",
  where: "Paper",
  symbol: "MNQ",
  side: "long",
  contracts: 1,
  entryTime: et(day, hour, minute),
  exitTime: et(day, hour, minute) + 600,
  entry: 100,
  exit: 100 + (r ?? 0) * 10,
  pnl: (r ?? 0.2) * 200,
  r,
  date: `2026-09-${String(hour >= 18 ? day + 1 : day).padStart(2, "0")}`,
  stop: 90,
  ...change,
});

describe("what the journal knows about each trade", () => {
  const facts = factsOf([trade("b", 14, 10, 5, -1), trade("a", 14, 9, 40, -1), trade("c", 14, 11, 30, 2), trade("d", 14, 20, 0, 1)], { a: { kept: true, setup: "Pullback" } });
  it("counts the day's trades in order, and what was lost before each", () => {
    expect(facts.map((f) => [f.idea.id, f.nth, f.sinceLoss, f.lossesBefore])).toEqual([
      ["a", 1, null, 0],
      ["b", 2, 15, 1],
      ["c", 3, 75, 2],
      // The evening belongs to the next trade date
      ["d", 1, null, 0],
    ]);
    expect(facts[0]).toMatchObject({ kept: true, setup: "Pullback", minute: 580, weekday: 1 });
  });
  it("puts a trade's parts together, and never counts a loss still open", () => {
    const [whole, next] = factsOf([trade("a1", 14, 9, 40, -1, { partOf: "a", exitTime: et(14, 11, 0) }), trade("a", 14, 9, 40, 0.5), trade("b", 14, 10, 0, 1)], {});
    expect(whole.idea.r).toBe(-0.5);
    expect(next).toMatchObject({ nth: 2, sinceLoss: null, lossesBefore: 0 });
  });
  it("names the setups most used first", () => {
    expect(setupsOf({ a: { setup: "B" }, b: { setup: "A" }, c: { setup: "A" } })).toEqual(["A", "B"]);
  });
});

describe("findings", () => {
  /** 60 trades over 30 weekdays: 09:40 wins, 11:30 loses, most of the time */
  const many = factsOf(
    Array.from({ length: 30 }, (_, i) => i).flatMap((i) => {
      const at = Date.UTC(2026, 6, 6 + i + Math.floor(i / 5) * 2, 13, 40) / 1000;
      const date = new Date(at * 1000).toISOString().slice(0, 10);
      return [
        trade(`w${i}`, 1, 9, 40, i % 4 ? 1 : -1, { entryTime: at, exitTime: at + 60, date }),
        trade(`l${i}`, 1, 11, 30, i % 4 ? -1 : 1, { entryTime: at + 6600, exitTime: at + 6660, date }),
      ];
    }),
    {},
  );
  it("sets a group against the rest, and only calls a wide difference clear", () => {
    const { working, costing } = findingsOf(many, false);
    expect(costing.find((f) => f.question.key === "late660")).toMatchObject({ trades: 30, sure: 3, total: -14 });
    expect(working.find((f) => f.question.key === "first30")).toMatchObject({ trades: 30, sure: 3, total: 14 });
    expect(costing.every((f) => f.avg < 0)).toBe(true);
    // Nothing is asked of a market traded alone
    expect([...working, ...costing].some((f) => f.question.key.startsWith("m-"))).toBe(false);
  });
  it("says too few under twelve trades, and leaves out trades with no R", () => {
    expect(versus(many.slice(0, 10), (f) => f.nth === 1, false).sure).toBe(0);
    expect(versus(factsOf([trade("x", 14, 10, 0, null)], {}), () => true, false).trades).toBe(0);
    expect(versus(factsOf([trade("x", 14, 10, 0, null)], {}), () => true, true).total).toBe(40);
  });
});

describe("rules", () => {
  const facts = factsOf([trade("a", 14, 9, 40, -1), trade("b", 14, 10, 0, -1), trade("c", 14, 11, 30, 1), trade("d", 15, 9, 45, 1)], {});
  it("reads the trades taken against a rule", () => {
    const hit = (rule: Parameters<typeof breaks>[0]) => facts.filter((f) => breaks(rule, f)).map((f) => f.idea.id);
    expect(hit({ kind: "last", value: 660 })).toEqual(["c"]);
    expect(hit({ kind: "max", value: 2 })).toEqual(["c"]);
    expect(hit({ kind: "cool", value: 20 })).toEqual(["b"]);
    expect(hit({ kind: "losses", value: 1 })).toEqual(["b", "c"]);
    expect(hit({ kind: "weekday", value: 2 })).toEqual(["d"]);
    expect(ruleDays({ kind: "max", value: 2 }, facts)).toEqual([
      { date: "2026-09-14", kept: false },
      { date: "2026-09-15", kept: true },
    ]);
  });
  it("says why a new trade now would break one, and nothing when it would not", () => {
    const closed = [trade("a", 14, 9, 40, -1), trade("b", 14, 10, 0, -1)];
    const now = { at: et(14, 10, 16), symbol: "MES", closed, open: 0 };
    expect(ruleNow({ kind: "cool", value: 20 }, now)).toBe("Your last loss was 6 minutes ago.");
    expect(ruleNow({ kind: "cool", value: 5 }, now)).toBeNull();
    expect(ruleNow({ kind: "losses", value: 2 }, now)).toBe("You have two losses today.");
    expect(ruleNow({ kind: "max", value: 3 }, now)).toBeNull();
    expect(ruleNow({ kind: "max", value: 3 }, { ...now, open: 1 })).toBe("This would be your fourth today.");
    expect(ruleNow({ kind: "last", value: 600 }, now)).toBe("It is 10:16.");
    // The evening session is a new day, early in it
    expect(ruleNow({ kind: "last", value: 600 }, { ...now, at: et(14, 19, 0) })).toBeNull();
    expect(ruleNow({ kind: "losses", value: 1 }, { ...now, at: et(14, 19, 0) })).toBeNull();
    expect(ruleNow({ kind: "market", value: "MES" }, now)).toBe("This is MES.");
  });
  it("puts a rule that holds the order first, and names each", () => {
    const rules: Rule[] = [
      { kind: "market", value: "MES", id: "1", stop: false, since: "2026-09-01" },
      { kind: "weekday", value: 1, id: "2", stop: true, since: "2026-09-01" },
    ];
    expect(brokenNow(rules, { at: et(14, 10, 0), symbol: "MES", closed: [], open: 0 }).map((b) => b.rule.id)).toEqual(["2", "1"]);
    expect([ruleName({ kind: "max", value: 1 }), ruleName({ kind: "losses", value: 2 }), ruleName({ kind: "last", value: 660 })]).toEqual([
      "One trade a day at most",
      "Done for the day after two losses",
      "Nothing after 11:00",
    ]);
  });
});

describe("the search box", () => {
  const notes: Record<string, IdeaNote> = { b: { kept: false, slipped: ["Moved stop"], note: "Chased it badly" }, c: { setup: "Range break" } };
  const facts = factsOf([trade("a", 14, 9, 40, -1), trade("b", 14, 11, 10, 1, { side: "short" }), trade("c", 15, 14, 0, 1, { symbol: "MES" })], notes);
  const find = (q: string) => {
    const s = readSearch(q, { setups: ["Range break"], today: "2026-09-16" });
    return { ids: facts.filter(s.test).map((f) => f.idea.id), chips: s.chips.map((c) => c.text), rule: s.rule };
  };
  it("reads plain words as filters, either within a kind and both across kinds", () => {
    expect(find("MNQ shorts after 11 that broke the plan")).toMatchObject({ ids: ["b"], chips: ["after 11:00", "MNQ", "shorts", "broke the plan"] });
    expect(find("mnq or mes").ids).toEqual(["a", "b", "c"]);
    expect(find("after 2pm").ids).toEqual(["c"]);
    expect(find("before 9:45").ids).toEqual(["a"]);
    expect(find("monday losers").ids).toEqual(["a"]);
    expect(find("range breaks").ids).toEqual(["c"]);
    expect(find("moved stop").ids).toEqual(["b"]);
    expect(find("last 2 days").ids).toEqual(["c"]);
    expect(find("august").ids).toEqual([]);
  });
  it("looks for words it does not know in the notes, and shows what it read", () => {
    expect(find("chased")).toMatchObject({ ids: ["b"], chips: ["note says “chased”"] });
    expect(find("").ids).toHaveLength(3);
  });
  it("offers a rule only for one thing a rule can hold", () => {
    expect(find("after 11:00").rule).toEqual({ kind: "last", value: 660 });
    expect(find("after a loss").rule).toEqual({ kind: "cool", value: 20 });
    expect(find("mes after 11").rule).toBeNull();
    expect(find("range break").rule).toBeNull();
  });
});

describe("what if", () => {
  const bar = (minute: number, low: number, high: number, close = (low + high) / 2): Bar => ({ time: et(14, 10, 0) + minute * 60, open: close, high, low, close, volume: 1 });
  const idea = trade("a", 14, 10, 0, 1);
  const day = (list: Bar[]) => [...list, { ...bar(0, 100, 100), time: et(14, 16, 59) }, { ...bar(0, 100, 100), time: et(14, 18, 0) }];
  it("plays a trade to each target, the stop first where a minute reached both", () => {
    expect(playAims(idea, day([bar(0, 60, 140, 101), bar(1, 99, 111), bar(2, 100, 116), bar(3, 89, 121)]))).toEqual({ plan: planKey(idea), r: { 1: 1, 1.5: 1.5, 2: -1, 3: -1 }, run: 1.6 });
    // Never decided: out at the day's last price
    expect(playAims(idea, day([bar(0, 99, 101), bar(1, 98, 104)]))!.r[2]).toBe(0);
  });
  it("says nothing with no stop, another price, or a day still going", () => {
    expect(playAims({ ...idea, stop: undefined }, day([bar(0, 99, 101)]))).toBeNull();
    expect(candlesFit({ ...idea, entry: 400, stop: 390 }, [bar(0, 99, 101)])).toBe(false);
    expect(playAims(idea, [bar(0, 99, 101), bar(1, 99, 103)])).toBeNull();
  });
  it("compares the same trades both ways, and counts what it could not ask", () => {
    const facts = factsOf([idea, trade("b", 14, 10, 15, -1), trade("c", 14, 11, 30, -1), trade("d", 14, 12, 0, null)], {});
    const aims = { a: { plan: planKey(idea), r: { 1: 1, 1.5: 1.5, 2: 2, 3: -1 }, run: 2.4 } };
    expect(whatIf(facts, { ...NO_CHANGE, last: 660 }, aims)).toMatchObject({ was: [1, -1, -1], now: [1, -1, 0], noStop: 1, noCandles: 0, skipped: 1, changed: { trades: 2, total: 0, fall: 1 } });
    expect(whatIf(facts, { ...NO_CHANGE, target: 2 }, aims)).toMatchObject({ was: [1], now: [2], noCandles: 2, newest: null });
  });
});

describe("the look back", () => {
  const facts = factsOf([trade("a", 10, 10, 0, 1), trade("b", 14, 10, 0, 1), trade("c", 14, 11, 0, -1)], { b: { kept: true } });
  it("asks about the newest day first, and keeps the rest for catching up", () => {
    const look = lookBack(facts, "2026-09-14", null);
    expect([look.date, look.waiting.map((f) => f.idea.id), look.older.map((f) => f.idea.id)]).toEqual(["2026-09-14", ["c"], ["a"]]);
    expect(lookBack(facts, "2026-09-14", "2026-09-11").older).toEqual([]);
    // A day put off shows its results, and waits among the older ones once the next has traded
    expect(lookBack(facts, "2026-09-14", null, "2026-09-14").waiting).toEqual([]);
    expect(lookBack(facts, "2026-10-20", null)).toMatchObject({ waiting: [], older: [] });
  });
  it("skips the weekend for tomorrow, and reads the week", () => {
    expect(nextTradeDate("2026-09-18")).toBe("2026-09-21");
    expect(weekDaysOf(facts, "2026-09-16").map((d) => d.trades.length)).toEqual([2, 0, 0, 0, 0]);
    expect(wroteThis(facts, "2026-09-14")).toBeNull();
  });
});
