import type { BrokerState } from "../broker/types";
import type { JournalTrade } from "../journal/store";
import { boardStatus, readMarket, type BoardMarket, type BoardReply, type BoardStatus, type ReadMarket, type Tone } from "../trading/board";
import { accountHealth, guessSetup, type AccountHealth, type HealthSetup } from "../trading/health";
import type { LiveAccount, LiveOrder } from "../trading/live";

// The Accounts page: one answer first (is anything open that should not be?), then each account's balance and its
// room above the firm's floor, counted in full losses at the risk a trade the Trade page uses. The paper account is
// one of them, played as a prop plan the trader picks, so practice on paper reads like an evaluation.

export const PAPER_KEY = "paper";

/** The plan the paper account plays until the trader picks another */
export const PAPER_DEFAULT: HealthSetup = { plan: "topstep-50k-standard", stage: "evaluation", floor: null };

/** The paper broker's positions and working orders as the orders board reads a real account's */
export function paperBoard(state: BrokerState): BoardMarket[] {
  const working = state.orders.filter((o) => o.status === "working");
  const symbols = new Set([...Object.values(state.positions).filter((p) => p.qty !== 0).map((p) => p.symbol), ...working.map((o) => o.symbol)]);
  return [...symbols].sort().map((symbol) => {
    const orders: LiveOrder[] = [];
    for (const o of working.filter((w) => w.symbol === symbol)) {
      orders.push({ id: o.id, side: o.side, qty: o.qty, type: o.type, price: o.price ?? null, waiting: false });
      // A resting entry's stop and target go in once it fills: shown as waiting, as a real account's are
      if (o.role === "entry" && o.bracket) {
        const out = o.side === "buy" ? "sell" : "buy";
        const { stopPrice, stopTicks, targetPrice, targetTicks } = o.bracket;
        if (stopPrice !== undefined || stopTicks !== undefined) orders.push({ id: `${o.id}:stop`, side: out, qty: o.qty, type: "stop", price: stopPrice ?? null, waiting: true });
        if (targetPrice !== undefined || targetTicks !== undefined) orders.push({ id: `${o.id}:target`, side: out, qty: o.qty, type: "limit", price: targetPrice ?? null, waiting: true });
      }
    }
    const p = state.positions[symbol];
    return { symbol, contract: symbol, position: p && p.qty !== 0 ? { qty: p.qty, avgPrice: p.avgPrice } : null, orders };
  });
}

export interface AccountRow {
  account: LiveAccount;
  health: AccountHealth;
  setup: HealthSetup | null;
  /** The setup is a guess from its name (or the paper account's default), not the trader's */
  guessed: boolean;
  markets: ReadMarket[];
  /** It could not be read */
  error: string | null;
  /** Worst first: danger, check, working (anything open), flat, or unread */
  state: "danger" | "check" | "working" | "flat" | "unread";
  /** "Flat", "1 pos · 2 ord", "Not read" */
  chip: string;
}

export interface AccountsInput {
  paper: BrokerState;
  /** Paper trades count from here (unix ms), after the trader started the paper account again; null for all */
  paperSince: number | null;
  /** The server's board, or null while it has not answered or has no real accounts to read */
  board: BoardReply | null;
  journal: readonly JournalTrade[];
  /** The trader's own setups, by account name */
  setups: Readonly<Record<string, HealthSetup>>;
  /** What one full loss costs: the Trade page's risk a trade, one for every account or each account's own by key */
  perLoss: number | ((account: string) => number);
  kept: ReadonlySet<string>;
  now: number;
}

const rank = { danger: 0, check: 1, working: 2, flat: 3, unread: 4 } as const;

function stateOf(markets: readonly ReadMarket[], error: string | null): Pick<AccountRow, "state" | "chip"> {
  if (error) return { state: "unread", chip: "Not read" };
  const positions = markets.filter((m) => m.position).length;
  const orders = markets.reduce((sum, m) => sum + m.orders.filter((o) => !o.order.waiting).length, 0);
  const tones: Tone[] = markets.flatMap((m) => [...(m.position ? [m.position.tone] : []), ...m.orders.map((o) => o.tone)]);
  const state = tones.includes("danger") ? "danger" : tones.includes("check") ? "check" : positions || orders ? "working" : "flat";
  const chip = positions || orders ? [positions ? `${positions} pos` : "", orders ? `${orders} ord` : ""].filter(Boolean).join(" · ") : "Flat";
  return { state, chip };
}

export function paperAccount(state: BrokerState): LiveAccount {
  return { key: PAPER_KEY, venue: "paper", name: state.accountName || "Paper account", platform: "This computer", balance: state.startingBalance + state.realizedPnl, canTrade: true };
}

/** Every account the page shows, the paper account first, then each real one the server could see */
export function accountRows(input: AccountsInput): AccountRow[] {
  const { paper, paperSince, board, journal, setups, perLoss, kept, now } = input;
  const entries: { account: LiveAccount; markets: BoardMarket[]; error: string | null }[] = [
    { account: paperAccount(paper), markets: paperBoard(paper), error: null },
    ...(board?.accounts ?? []).map((a) => ({ account: a.account, markets: a.markets, error: a.error })),
  ];
  return entries.map(({ account, markets, error }): AccountRow => {
    const paperOne = account.key === PAPER_KEY;
    const own = setups[account.name] ?? null;
    const setup = own ?? (paperOne ? PAPER_DEFAULT : guessSetup(account));
    const trades = journal.filter((t) =>
      paperOne ? t.source === "paper" && (paperSince === null || t.exitTime >= paperSince) : t.account === account.name && (t.source === "topstepx" || t.source === "tradovate"),
    );
    const read = markets.map((m) => readMarket(account.key, m, board?.legs ?? [], kept));
    return {
      account,
      health: accountHealth({ account, setup, trades, perLoss: typeof perLoss === "function" ? perLoss(account.key) : perLoss, now }),
      setup,
      guessed: !own && setup !== null,
      markets: read,
      error,
      ...stateOf(read, error),
    };
  });
}

/** The page's one answer, over every account shown */
export function pageStatus(rows: readonly AccountRow[], tradovateSignedIn: boolean): BoardStatus {
  return boardStatus(
    rows.map((r) => ({ read: r.markets, error: r.error })),
    tradovateSignedIn,
  );
}

/** Rows that need a look first, then the rest as they came */
export const byNeed = (rows: readonly AccountRow[]): AccountRow[] =>
  rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => Math.min(rank[a.row.state], 2) - Math.min(rank[b.row.state], 2) || a.i - b.i)
    .map((x) => x.row);
