import { describeSymbol } from "../market/symbols";
import type { SinkTrade, Slot } from "./sink";
import { netPnl } from "./stats";
import type { JournalTrade } from "./store";

// A leg of one of the app's own Risk-Sync trades, traded in a TopstepX or
// Tradovate account, also arrives on its own: a round trip read from that
// account's fills. The two are joined, so the Accounts view can say which
// leg a round trip was and the Legs view can show what each account made on
// a leg. The app knows each leg's account and fill price, so the join is
// exact. Imported legs have no account, so they are never joined; the Legs
// and Accounts views keep them apart instead.

export interface LegLink {
  /** Index of the leg in the Risk-Sync trade */
  leg: number;
  slot: Slot;
  trade: JournalTrade;
  /** What the account made on it, after fees where known */
  pnl: number;
}

export interface Links {
  /** Round trips that are a Risk-Sync leg */
  joined: Map<string, { idea: SinkTrade; index: number }>;
  /** Risk-Sync trade id to its legs' round trips */
  legs: Map<string, LegLink[]>;
}

const MINUTE = 60_000;

export function linkLegs(sink: SinkTrade[], singles: JournalTrade[]): Links {
  const links: Links = { joined: new Map(), legs: new Map() };
  const broker = singles.filter((t) => t.source === "topstepx" || t.source === "tradovate");
  if (broker.length === 0) return links;

  // Same account, symbol, direction and entry price, while the trade ran
  for (const idea of sink) {
    if (idea.origin !== "engine" || idea.paper || idea.entryTime === null) continue;
    const from = idea.entryTime - MINUTE;
    const until = (idea.exitTime ?? idea.entryTime + 24 * 60 * MINUTE) + MINUTE;
    // A leg's fill price and its round trip's average entry can differ in the last decimal
    const halfTick = describeSymbol(idea.symbol).tickSize / 2;
    idea.legs.forEach((leg, index) => {
      if (!leg.triggered || leg.entry == null || !leg.account) return;
      const match = broker.find(
        (t) =>
          !links.joined.has(t.id) &&
          t.account === leg.account &&
          t.symbol === (leg.symbol ?? idea.symbol) &&
          t.side === idea.side &&
          Math.abs(t.entryPrice - (leg.entry as number)) < halfTick &&
          t.entryTime >= from &&
          t.entryTime <= until,
      );
      if (!match) return;
      links.joined.set(match.id, { idea, index });
      links.legs.set(idea.id, [...(links.legs.get(idea.id) ?? []), { leg: index, slot: leg.slot, trade: match, pnl: netPnl(match) }]);
    });
  }
  return links;
}
