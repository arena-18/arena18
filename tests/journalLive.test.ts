import { describe, expect, it } from "vitest";
import { accountIdeas, ideaFromSink, ideasFromJournal, ideasFromLive, liveAccountsOf } from "@/lib/journal/ideas";
import type { SinkTrade } from "@/lib/journal/sink";
import type { JournalTrade } from "@/lib/journal/store";

// 11 Dec 2026's MES short as the engine journaled it: leg 1 stopped at leg 2's entry, then leg 2 at the trade's stop
const sink = (over: Partial<SinkTrade> = {}): SinkTrade =>
  ({
    id: "engine-rs-1",
    origin: "engine",
    paper: false,
    date: "2026-12-11",
    entryTime: Date.parse("2026-12-11T15:00:05Z"),
    exitTime: Date.parse("2026-12-11T15:30:33Z"),
    symbol: "MES",
    side: "short",
    riskPerEntry: 200,
    stop: 7077,
    target: 6992,
    style: "equal",
    legs: [
      { slot: 1, account: "50KTC-SKU-V2-DLL-10000-00000271", accountSource: "engine", venue: "topstepx", triggered: true, result: "L", pnl: -435, contracts: 4, entry: 7033.75, exit: 7055.5 },
      { slot: 2, account: "50KTC-SKU-V2-DLL-10000-00000696", accountSource: "engine", venue: "topstepx", triggered: true, result: "L", pnl: -435, contracts: 4, entry: 7055.5, exit: 7077 },
    ],
    setup: "",
    notes: "",
    rating: null,
    ...over,
  }) as SinkTrade;

const trip = (over: Partial<JournalTrade>): JournalTrade => ({
  id: "t",
  source: "topstepx",
  account: "50KTC-SKU-V2-DLL-10000-00000271",
  symbol: "MES",
  side: "short",
  qty: 4,
  entryTime: Date.parse("2026-12-11T15:00:06Z"),
  exitTime: Date.parse("2026-12-11T15:03:18Z"),
  entryPrice: 7033.75,
  exitPrice: 7055.5,
  pnl: -435,
  fees: 0,
  setup: "",
  tags: [],
  notes: "",
  rating: null,
  fills: [],
  ...over,
});

describe("live trades in the journal (11 Dec 2026)", () => {
  it("reads a Risk-Sync trade as one idea in R, its dollars every leg's", () => {
    const idea = ideaFromSink(sink())!;
    expect(idea).toMatchObject({ source: "live", symbol: "MES", side: "short", entry: 7033.75, exit: 7077, pnl: -870, date: "2026-12-11", stop: 7077, target: 6992 });
    expect(idea.r).toBeCloseTo(-1, 6);
    expect(idea.where).toBe("Risk-Sync · 2 accounts");
    expect(ideaFromSink(sink({ paper: true }))!.source).toBe("paper");
    expect(ideaFromSink(sink({ wide: true }))).toBeNull();
  });

  it("keeps each leg as a trade of its own, for a share card or video of one leg (15 Dec 2026)", () => {
    const at1 = Date.parse("2026-12-11T15:00:06Z");
    const at2 = Date.parse("2026-12-11T15:03:18Z");
    const out1 = Date.parse("2026-12-11T15:03:17Z");
    const timed = sink({ legs: sink().legs.map((l) => ({ ...l, entryTime: l.slot === 1 ? at1 : at2, exitTime: l.slot === 1 ? out1 : undefined })) });
    const legs = ideaFromSink(timed)!.legs!;
    // Equal division: leg 1 on its own stop, leg 2's entry; leg 2 on the trade's. Each a full loss of its own
    expect(legs.map((l) => [l.slot, l.entry, l.exit, l.stop, l.target, l.contracts, l.pnl])).toEqual([
      [1, 7033.75, 7055.5, 7055.5, 6992, 4, -435],
      [2, 7055.5, 7077, 7077, 6992, 4, -435],
    ]);
    expect(legs.map((l) => Math.round(l.r! * 100) / 100)).toEqual([-1, -1]);
    expect(legs.map((l) => [l.entryTime, l.exitTime])).toEqual([
      [at1 / 1000, Math.floor(out1 / 1000)],
      // No exit time of its own kept: the trade's
      [at2 / 1000, Math.floor(Date.parse("2026-12-11T15:30:33Z") / 1000)],
    ]);
    // A leg whose fill time was never kept is left out; a trade every account took as one has no legs to show
    expect(ideaFromSink(sink())!.legs!.map((l) => l.slot)).toEqual([1]);
    expect(ideaFromSink(sink({ legs: [sink().legs[0], { ...sink().legs[0], account: "other" }] }))!.legs).toBeUndefined();
  });

  it("shows each Risk-Sync idea once, its accounts leg by leg with the copier's copy under it", () => {
    const sinkWithTimes = sink({
      legs: sink().legs.map((l) => ({ ...l, entryTime: l.slot === 1 ? Date.parse("2026-12-11T15:00:06Z") : Date.parse("2026-12-11T15:03:18Z") })),
    });
    const trades = [
      trip({ id: "a" }),
      trip({ id: "b", account: "50KTC-SKU-V2-DLL-10000-00000696", entryPrice: 7055.5, exitPrice: 7077, entryTime: Date.parse("2026-12-11T15:03:18Z") }),
      trip({ id: "c", source: "tradovate", account: "LFE0500000000014", entryPrice: 7034, exitPrice: 7055.5, pnl: -430, fees: 4 }),
      trip({ id: "p", source: "paper", account: undefined }),
    ];
    const ideas = ideasFromLive([sinkWithTimes], [...trades, trip({ id: "own", account: "50KTC-SKU-V2-DLL-10000-00000271", entryTime: Date.parse("2026-12-11T17:00:00Z"), symbol: "MNQ", pnl: 120 })]);
    // The copy is folded into the idea; a trade of its own stays a row
    expect(ideas.map((i) => i.id)).toEqual(["engine-rs-1", "own"]);
    const [idea] = ideas;
    expect(idea.where).toBe("Risk-Sync · 3 accounts");
    expect(idea.pnl).toBe(-435 - 435 - 434);
    expect(idea.parts!.map((p) => [p.slot, p.role, p.name.slice(-5), p.pnl])).toEqual([
      [1, "leg", "·0271", -435],
      [1, "copy", "·0014", -434],
      [2, "leg", "·0696", -435],
    ]);
    expect(idea.parts![1]).toMatchObject({ account: "tradovate:LFE0500000000014", entry: 7034, exit: 7055.5, contracts: 4 });
    // Paper keeps only the paper broker's and hand-entered trades
    expect(ideasFromJournal(trades).map((i) => i.id)).toEqual(["p"]);
  });

  it("lists the accounts, and reads one account's own trades in its dollars", () => {
    const sinkWithTimes = sink({ legs: sink().legs.map((l) => ({ ...l, entryTime: l.slot === 1 ? Date.parse("2026-12-11T15:00:06Z") : Date.parse("2026-12-11T15:03:18Z") })) });
    const trades = [trip({ id: "a" }), trip({ id: "c", source: "tradovate", account: "LFE0500000000014", entryPrice: 7034, exitPrice: 7055.5, pnl: -430, fees: 4 })];
    expect(new Set(liveAccountsOf([sinkWithTimes], trades).map((a) => a.key))).toEqual(
      new Set(["tradovate:LFE0500000000014", "topstepx:50KTC-SKU-V2-DLL-10000-00000271", "topstepx:50KTC-SKU-V2-DLL-10000-00000696"]),
    );
    expect(liveAccountsOf([sinkWithTimes], trades)).toHaveLength(3);

    const lead = accountIdeas([sinkWithTimes], trades, "topstepx:50KTC-SKU-V2-DLL-10000-00000271");
    expect(lead.map((i) => [i.id, i.pnl, i.partOfIdea?.label])).toEqual([["a", -435, "L1 of the MES short idea"]]);
    const copier = accountIdeas([sinkWithTimes], trades, "tradovate:LFE0500000000014");
    expect(copier.map((i) => [i.id, i.pnl, i.partOfIdea?.label])).toEqual([["c", -434, "copy of L1 of the MES short idea"]]);
    // Leg 2's account has no round trip read yet: the leg as the engine kept it
    const second = accountIdeas([sinkWithTimes], trades, "topstepx:50KTC-SKU-V2-DLL-10000-00000696");
    expect(second.map((i) => [i.id, i.pnl, i.entry, i.exit, i.partOfIdea?.label])).toEqual([["engine-rs-1|L2", -435, 7055.5, 7077, "L2 of the MES short idea"]]);
  });

  it("gives an account's trade with no stop of its own its leg's stop and the idea's target (14 Dec 2026)", () => {
    // 14 Dec's MES long: leg 1 filled at 7,166 with its own stop at leg 2's entry (equal division), the Lucid copy too
    const long = sink({
      date: "2026-12-14",
      side: "long",
      entryTime: Date.parse("2026-12-14T14:35:15Z"),
      exitTime: Date.parse("2026-12-14T14:45:14Z"),
      stop: 7143,
      target: 7189,
      legs: [
        { slot: 1, account: "50KTC-SKU-V2-DLL-10000-00000271", accountSource: "engine", venue: "topstepx", triggered: true, result: "W", pnl: 690, contracts: 6, entry: 7166, exit: 7189, planned: 7168.25, entryTime: Date.parse("2026-12-14T14:35:15Z") },
        { slot: 2, account: "50KTC-SKU-V2-DLL-10000-00000696", accountSource: "engine", venue: "topstepx", triggered: false, result: null, pnl: 0, contracts: 7, entry: null, exit: null, planned: 7154.5 },
      ],
    });
    const at = { side: "long" as const, entryTime: Date.parse("2026-12-14T14:35:16Z"), exitTime: Date.parse("2026-12-14T14:45:14Z"), entryPrice: 7166, exitPrice: 7189, qty: 6, pnl: 690 };
    const trades = [
      trip({ id: "lead", ...at, stop: 7154.5, target: 7189 }),
      trip({ id: "copy", ...at, source: "tradovate", account: "LFE0500000000014" }),
    ];
    const [copy] = accountIdeas([long], trades, "tradovate:LFE0500000000014");
    expect(copy).toMatchObject({ id: "copy", stop: 7154.5, target: 7189 });
    expect(copy.r).toBeCloseTo(2, 6);
    // Its own bracket, where the account gave one, is kept
    expect(accountIdeas([long], trades, "topstepx:50KTC-SKU-V2-DLL-10000-00000271")[0]).toMatchObject({ stop: 7154.5, target: 7189 });
    // In building the leg's stop is the trade's
    expect(accountIdeas([{ ...long, style: undefined }], trades, "tradovate:LFE0500000000014")[0]).toMatchObject({ stop: 7143, target: 7189 });
  });

  it("leaves paper Risk-Sync ideas out of Live", () => {
    expect(ideasFromLive([sink({ paper: true })], [])).toEqual([]);
  });
});
