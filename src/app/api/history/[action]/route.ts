import { SYMBOLS } from "@/lib/market/symbols";
import { archiveSpan } from "@/server/barArchive";
import { cancelImport, costOf, databentoConfigured, importJob, importPlans, startImport } from "@/server/history/databento";
import { refuseUnlessLocal } from "@/server/trading/guard";

// Older minute history bought from Databento (src/server/history/databento.ts).
//   GET  status: whether a key is set, each market's kept minutes, the import running
//   POST cost {symbols, years}: what it would cost (free to ask)
//        import {symbols, years, agreedCost}: buys and keeps it, refused above the agreed price
//        cancel
// Only this computer, and only this app's pages for anything that spends.
// The key is never sent back.

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ action: string }> };

const KNOWN = new Set(SYMBOLS.map((s) => s.symbol));

function choice(body: unknown): { symbols: string[]; years: number } | string {
  const raw = (body && typeof body === "object" ? body : {}) as { symbols?: unknown; years?: unknown };
  const symbols = Array.isArray(raw.symbols) ? raw.symbols.filter((s): s is string => typeof s === "string" && KNOWN.has(s)) : [];
  const years = Number(raw.years);
  if (!symbols.length) return "Pick at least one market.";
  if (!Number.isInteger(years) || years < 1 || years > 10) return "Pick 1 to 10 years.";
  return { symbols: [...new Set(symbols)], years };
}

export async function GET(request: Request, { params }: Context) {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  const { action } = await params;
  if (action !== "status") return Response.json({ ok: false, error: "Unknown action." }, { status: 404 });
  return Response.json(
    {
      ok: true,
      configured: databentoConfigured(),
      job: importJob(),
      kept: SYMBOLS.map((s) => ({ symbol: s.symbol, span: archiveSpan(s.symbol) })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request, { params }: Context) {
  const refused = refuseUnlessLocal(request, true);
  if (refused) return refused;
  const { action } = await params;
  if (action === "cancel") {
    cancelImport();
    return Response.json({ ok: true });
  }
  if (action !== "cost" && action !== "import") return Response.json({ ok: false, error: "Unknown action." }, { status: 404 });
  if (!databentoConfigured()) return Response.json({ ok: false, error: "Paste your Databento key in Settings first." });
  const body = await request.json().catch(() => ({}));
  const picked = choice(body);
  if (typeof picked === "string") return Response.json({ ok: false, error: picked }, { status: 400 });
  const plans = importPlans(picked.symbols, picked.years);
  try {
    if (action === "cost") {
      const cost = await costOf(plans);
      return Response.json({ ok: true, plans, ...cost });
    }
    const agreed = Number((body as { agreedCost?: unknown }).agreedCost);
    if (!Number.isFinite(agreed) || agreed < 0) return Response.json({ ok: false, error: "Check the price first." }, { status: 400 });
    return Response.json(await startImport(plans, agreed));
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "Databento could not be reached." });
  }
}
