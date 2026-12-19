import { usdNews } from "@/server/news";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// US news from Forex Factory's calendar (src/server/news.ts, src/lib/news/news.ts).
//   GET ?from=<unix>&to=<unix>[&medium=1]   { ok, events, weekAt, historyAt, error }
// Red (high impact) events only unless `medium`; read only.

export const dynamic = "force-dynamic";

const MOST_SPAN = 20 * 366 * 86_400;

export async function GET(request: Request): Promise<Response> {
  // Prices and news are for this computer's pages (and the owner's own phone), like every other route
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const params = new URL(request.url).searchParams;
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > MOST_SPAN) {
    return Response.json({ ok: false, error: "Give from and to (unix seconds), at most 20 years apart." }, { status: 400 });
  }
  const medium = params.get("medium") === "1";
  const news = await usdNews();
  const events = news.events.filter((e) => e.at >= from && e.at < to && (medium || e.impact === "high"));
  return Response.json({ ok: true, events, weekAt: news.weekAt, historyAt: news.historyAt, error: news.error }, { headers: { "Cache-Control": "no-store" } });
}
