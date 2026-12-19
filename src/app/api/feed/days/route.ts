import { SYMBOLS } from "@/lib/market/symbols";
import { archiveSpan } from "@/server/barArchive";
import { sessionDays } from "@/server/history/window";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// The sessions the kept minutes cover, for dealing backtest days from all of them.
//   /api/feed/days?symbol=MNQ   { days: { ny: [dates], london: [...], ... }, span: { first, last } | null }

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const symbol = SYMBOLS.find((s) => s.symbol === new URL(request.url).searchParams.get("symbol"))?.symbol;
  if (!symbol) return Response.json({ error: "Unknown symbol" }, { status: 400 });
  const span = archiveSpan(symbol);
  return Response.json({ days: span ? sessionDays(symbol) : {}, span }, { headers: { "Cache-Control": "no-store" } });
}
