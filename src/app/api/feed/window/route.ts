import { SYMBOLS } from "@/lib/market/symbols";
import { parseTimeframe } from "@/lib/market/types";
import { historyWindow } from "@/server/history/window";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// Bars from the minutes this computer keeps (ProjectX's after 60 days, and any bought from Databento), for replays and
// backtests of days older than the live feed reaches.
//   /api/feed/window?symbol=MNQ&timeframe=1m&from=T&end=T   every bar from `from` to before `end` (unix seconds)
//   /api/feed/window?symbol=MNQ&timeframe=5m&end=T&count=N  the N bars before `end`
// Bars come back as rows, [time, open, high, low, close, volume], as a window of minutes holds tens of thousands.

export const dynamic = "force-dynamic";

/** The longest stretch asked for at once: a replay's window is about three weeks */
const MOST_DAYS = 45;

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const params = new URL(request.url).searchParams;
  const symbol = SYMBOLS.find((s) => s.symbol === params.get("symbol"))?.symbol;
  const asked = params.get("timeframe") ?? "";
  const timeframe = parseTimeframe(asked) === asked ? parseTimeframe(asked) : null;
  const end = Number(params.get("end"));
  const fromText = params.get("from");
  const from = fromText === null ? undefined : Number(fromText);
  const count = Number(params.get("count") ?? 5000);
  if (!symbol || !timeframe) return Response.json({ error: "Unknown symbol or timeframe" }, { status: 400 });
  if (!Number.isFinite(end) || (from !== undefined && !(Number.isFinite(from) && from < end)))
    return Response.json({ error: "Give an end, and a from before it" }, { status: 400 });
  if (from !== undefined && end - from > MOST_DAYS * 86_400) return Response.json({ error: `At most ${MOST_DAYS} days at once` }, { status: 400 });
  if (!(Number.isInteger(count) && count > 0 && count <= 5000)) return Response.json({ error: "count must be from 1 to 5000" }, { status: 400 });
  const bars = historyWindow(symbol, timeframe, end, count, from);
  return Response.json({ rows: bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]) }, { headers: { "Cache-Control": "no-store" } });
}
