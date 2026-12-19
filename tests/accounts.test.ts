import { describe, expect, it } from "vitest";
import { accountRows, byNeed, pageStatus, paperBoard, PAPER_KEY, type AccountsInput } from "@/lib/accounts/accounts";
import { EMPTY_BROKER_STATE } from "@/lib/broker/paperBroker";
import type { BrokerState, Order, Position } from "@/lib/broker/types";
import type { JournalTrade } from "@/lib/journal/store";
import type { BoardReply } from "@/lib/trading/board";
import { et } from "./helpers";

const order = (change: Partial<Order>): Order => ({
  id: "o1",
  symbol: "MNQ",
  side: "buy",
  qty: 2,
  type: "limit",
  price: 100,
  role: "entry",
  status: "working",
  createdAt: 0,
  ...change,
});

const position = (qty: number): Position => ({
  symbol: "MNQ",
  qty,
  avgPrice: 100,
  openedAt: 0,
  entryQty: Math.abs(qty),
  entryValue: 100 * Math.abs(qty),
  exitQty: 0,
  exitValue: 0,
  realized: 0,
  fills: [],
});

const paper = (change: Partial<BrokerState> = {}): BrokerState => ({ ...EMPTY_BROKER_STATE, ...change });

const input = (change: Partial<AccountsInput> = {}): AccountsInput => ({
  paper: paper(),
  paperSince: null,
  board: null,
  journal: [],
  setups: {},
  perLoss: 200,
  kept: new Set(),
  now: et(15, 12) * 1000,
  ...change,
});

const trade = (pnl: number, day: number, change: Partial<JournalTrade> = {}): JournalTrade => ({
  id: `t${day}${pnl}`,
  source: "paper",
  symbol: "MNQ",
  side: "long",
  qty: 1,
  entryTime: et(day, 9, 40) * 1000,
  exitTime: et(day, 10) * 1000,
  entryPrice: 100,
  exitPrice: 101,
  pnl,
  setup: "",
  tags: [],
  notes: "",
  rating: null,
  fills: [],
  ...change,
});

describe("the paper account on the board", () => {
  it("reads a resting entry with its bracket as covered, and a bare one as a check", () => {
    const covered = paperBoard(paper({ orders: [order({ bracket: { stopPrice: 90, targetPrice: 110 } })] }));
    expect(covered[0].orders.map((o) => [o.type, o.waiting])).toEqual([
      ["limit", false],
      ["stop", true],
      ["limit", true],
    ]);
    const rows = accountRows(input({ paper: paper({ orders: [order({ bracket: { stopPrice: 90 } })] }) }));
    expect(rows[0].state).toBe("working");
    expect(rows[0].chip).toBe("1 ord");

    const bare = accountRows(input({ paper: paper({ orders: [order({})] }) }));
    expect(bare[0].state).toBe("check");
  });

  it("calls a position without a stop danger, and one with a stop working", () => {
    const naked = accountRows(input({ paper: paper({ positions: { MNQ: position(2) } }) }));
    expect(naked[0]).toMatchObject({ state: "danger", chip: "1 pos" });
    expect(pageStatus(naked, true).state).toBe("danger");

    const stopped = accountRows(
      input({ paper: paper({ positions: { MNQ: position(2) }, orders: [order({ id: "s", side: "sell", type: "stop", price: 90, role: "stop-loss" })] }) }),
    );
    expect(stopped[0]).toMatchObject({ state: "working", chip: "1 pos · 1 ord" });
    expect(pageStatus(stopped, true).state).toBe("working");
  });

  it("is all clear when flat, and leaves cancelled and filled orders out", () => {
    const rows = accountRows(input({ paper: paper({ orders: [order({ status: "cancelled" }), order({ id: "2", status: "filled" })] }) }));
    expect(rows[0]).toMatchObject({ state: "flat", chip: "Flat" });
    expect(pageStatus(rows, true).state).toBe("clear");
  });
});

describe("each account's room", () => {
  it("plays the paper account as a Topstep 50K evaluation until another plan is picked", () => {
    const [row] = accountRows(input({ paper: paper({ realizedPnl: 500 }), journal: [trade(500, 15)] }));
    expect(row.account.key).toBe(PAPER_KEY);
    expect(row.guessed).toBe(true);
    // Topstep's 50K floor starts $2,000 under the start: $2,500 of room at $200 a loss is 12 losses
    expect(row.health).toMatchObject({ balance: 50_500, floor: 48_000, room: 2_500, lives: 12 });
    const lucid = accountRows(input({ setups: { "Paper account": { plan: "lucid-50k-flex", stage: "evaluation", floor: null } } }))[0];
    expect(lucid.guessed).toBe(false);
    expect(lucid.health.plan?.firm).toBe("Lucid");
  });

  it("counts only the paper trades since the account last started again", () => {
    const journal = [trade(1_000, 10), trade(-200, 14)];
    const all = accountRows(input({ paper: paper({ realizedPnl: 800 }), journal }))[0];
    const since = accountRows(input({ paper: paper({ realizedPnl: -200 }), journal, paperSince: et(11, 12) * 1000 }))[0];
    // The 10 Sep win trailed the floor up to $49,000 in the first; after starting again it is forgotten
    expect(all.health.floor).toBe(49_000);
    expect(since.health.floor).toBe(48_000);
  });

  it("adds each real account the server read, with a guessed plan, and one it could not read as unread", () => {
    const board: BoardReply = {
      at: 0,
      enabled: false,
      tradovateSignedIn: false,
      legs: [],
      accounts: [
        { account: { key: "topstepx:1", venue: "topstepx", name: "EXPRESS-V2-1", platform: "TopstepX", balance: 51_000, canTrade: true }, markets: [], error: null },
        {
          account: { key: "topstepx:2", venue: "topstepx", name: "50KTC-2", platform: "TopstepX", balance: null, canTrade: true },
          markets: [],
          error: "timed out",
        },
        {
          account: { key: "topstepx:3", venue: "topstepx", name: "50KTC-3", platform: "TopstepX", balance: 50_000, canTrade: true },
          markets: [{ symbol: "MES", contract: "MESZ6", position: { qty: -1, avgPrice: 7000 }, orders: [] }],
          error: null,
        },
      ],
    };
    const rows = accountRows(input({ board }));
    expect(rows.map((r) => r.state)).toEqual(["flat", "flat", "unread", "danger"]);
    expect(rows[1].health.line).toMatch(/^Funded/);
    expect(rows[1].guessed).toBe(true);
    expect(byNeed(rows).map((r) => r.account.key)).toEqual(["topstepx:3", PAPER_KEY, "topstepx:1", "topstepx:2"]);
    expect(pageStatus(rows, true).state).toBe("danger");
    expect(pageStatus(rows.slice(0, 3), true)).toMatchObject({ state: "unseen", flat: 2, failed: 1 });
  });
});
