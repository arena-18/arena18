import { SYMBOLS } from "@/lib/market/symbols";
import { parseTimeframe } from "@/lib/market/types";
import { getProjectX } from "@/server/projectx";
import { feedProvider } from "@/server/projectx/config";
import { ProjectXError } from "@/server/projectx/rest";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// Chart history from the live data provider.
//   /api/feed/bars?symbol=NQ&timeframe=5m           full history
//   /api/feed/bars?symbol=NQ&timeframe=5m&recent=300  just the tail
//   &background=1   loaded ahead of need: a chart's own load goes first

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  // Prices and news are for this computer's pages (and the owner's own phone), like every other route
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  if (feedProvider() !== "projectx") {
    return Response.json({ error: "No live data feed is configured" }, { status: 404 });
  }
  const params = new URL(request.url).searchParams;
  const symbol = SYMBOLS.find((s) => s.symbol === params.get("symbol"))?.symbol;
  // Any timeframe, written as the app writes it ("90m", "7h", "1D")
  const asked = params.get("timeframe") ?? "";
  const timeframe = parseTimeframe(asked) === asked ? parseTimeframe(asked) : null;
  if (!symbol || !timeframe) {
    return Response.json({ error: "Unknown symbol or timeframe" }, { status: 400 });
  }
  const recentText = params.get("recent");
  const recent = recentText === null ? undefined : Number(recentText);
  if (recent !== undefined && !(Number.isInteger(recent) && recent > 0 && recent <= 5000)) {
    return Response.json({ error: "recent must be a whole number from 1 to 5000" }, { status: 400 });
  }

  try {
    const history = getProjectX().history;
    const bars = await history.getBars(symbol, timeframe, recent, params.get("background") === "1");
    // As of when the bars were read from ProjectX, not now: a page continues them with the trades since, and fills in
    // what it missed when that was a while ago (a kept copy whose top-up failed)
    return Response.json({ bars, loadedAt: history.asOf(symbol, timeframe) ?? Date.now() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load history";
    const status = error instanceof ProjectXError && error.auth ? 401 : 502;
    return Response.json({ error: message }, { status });
  }
}
