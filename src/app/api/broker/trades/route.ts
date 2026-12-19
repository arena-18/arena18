import { getProjectX } from "@/server/projectx";
import { feedProvider } from "@/server/projectx/config";
import { ProjectXError } from "@/server/projectx/rest";
import { tradovateTrades } from "@/server/trading";
import { refuseUnlessLocal } from "@/server/trading/guard";

// Completed trades from the trader's broker accounts, for the journal (11 Dec 2026: the journal read them through this
// route, which the public edition had left out, so no live trade ever reached it).
//   /api/broker/trades?days=30
// TopstepX from its own trade history; Tradovate from the fills this app has
// saved, since Tradovate keeps only recent ones.

export const dynamic = "force-dynamic";

const MAX_DAYS = 365;
/** At most this many closed accounts are read besides the active ones, each two requests */
const MAX_ALSO = 12;

interface TradeSource {
  broker: "TopstepX" | "Tradovate";
  connected: boolean;
  trades: unknown[];
  error?: string;
  /** Tradovate: when the saved history of each account begins */
  since?: { account: string; since: number }[];
  /** Tradovate: symbols left out because this app has no contract size for them */
  unknownSymbols?: string[];
}

async function topstepx(days: number, also: string[]): Promise<TradeSource> {
  if (feedProvider() !== "projectx") return { broker: "TopstepX", connected: false, trades: [] };
  try {
    const { trades } = await getProjectX().accounts.trades(days, also);
    return { broker: "TopstepX", connected: true, trades };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read trades";
    return { broker: "TopstepX", connected: !(error instanceof ProjectXError && error.auth), trades: [], error: message };
  }
}

async function tradovate(days: number): Promise<TradeSource> {
  try {
    const found = await tradovateTrades(days);
    return {
      broker: "Tradovate",
      // Saved trades still show after the sign-in is forgotten on a restart
      connected: found.signedIn || found.since.length > 0,
      trades: found.trades,
      since: found.since,
      unknownSymbols: found.unknownSymbols,
      ...(found.problems.length ? { error: found.problems.join(" ") } : {}),
    };
  } catch (error) {
    return { broker: "Tradovate", connected: false, trades: [], error: error instanceof Error ? error.message : "Could not read Tradovate fills" };
  }
}

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  const daysText = new URL(request.url).searchParams.get("days") ?? "30";
  const days = Number(daysText);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
    return Response.json({ error: `days must be a whole number from 1 to ${MAX_DAYS}` }, { status: 400 });
  }
  // TopstepX accounts no longer active that the journal holds trades from in the period, read as well
  const also = (new URL(request.url).searchParams.get("accounts") ?? "").split(",").map((name) => name.trim()).filter(Boolean).slice(0, MAX_ALSO);
  const sources = await Promise.all([topstepx(days, also), tradovate(days)]);
  return Response.json({ sources });
}
