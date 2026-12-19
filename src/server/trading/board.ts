import type { BoardAccount, BoardLeg, BoardReply } from "@/lib/trading/board";
import { riskSync } from "../risksync";
import { liveTradingOn } from "./guard";
import { accountBoard, liveAccounts, tradovate } from ".";

// Server only. The orders board's picture (src/lib/trading/board.ts): every
// real account's positions and working orders in every market, and the
// running Risk-Sync legs that name them. Read only. One read is shared for a
// few seconds, so the menu's check on every page and the board itself cost
// ProjectX little (TopstepX snapshots come from the user hub when it is in step).

const SHARE_MS = 2_500;

let latest: { at: number; reply: Promise<BoardReply> } | null = null;

async function read(): Promise<BoardReply> {
  const accounts = await liveAccounts();
  const read = await Promise.all(
    accounts.map(async (account): Promise<BoardAccount> => {
      try {
        return { account, markets: await accountBoard(account), error: null };
      } catch (error) {
        return { account, markets: [], error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
  const legs: BoardLeg[] = riskSync()
    .list()
    .filter((idea) => !idea.paper && (idea.status === "armed" || idea.status === "active" || idea.status === "closing"))
    .flatMap((idea) => idea.legs.map((leg) => ({ ideaId: idea.id, account: leg.account, symbol: leg.symbol ?? idea.symbol, slot: leg.slot, status: leg.status, orderId: leg.orderId })));
  return { at: Date.now(), enabled: liveTradingOn(), tradovateSignedIn: tradovate().sessionList().length > 0, accounts: read, legs };
}

export function orderBoard(): Promise<BoardReply> {
  if (latest && Date.now() - latest.at < SHARE_MS) return latest.reply;
  const reply = read();
  latest = { at: Date.now(), reply };
  // A failed read is not shared
  reply.catch(() => {
    if (latest?.reply === reply) latest = null;
  });
  return reply;
}

/** After the trader cancels or flattens, the next look reads again */
export function forgetBoard(): void {
  latest = null;
}
