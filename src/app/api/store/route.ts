import { readStore, savedSince, validValues, writeValues } from "@/server/appStore";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// The pages' saved settings and journal, kept on this computer.
//   GET  /api/store            everything saved, and the server's time
//   GET  /api/store?after=T    only the keys saved at or after T (unix ms), for a page catching up
//   POST /api/store {values, base}   save these keys (null removes one); a key
//                                    another window saved after `base` comes back
//                                    as a conflict instead

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const after = Number(new URL(request.url).searchParams.get("after"));
  const now = Date.now();
  const store = Number.isFinite(after) && after > 0 ? savedSince(after) : readStore();
  // Never kept by the browser: the app must always start from what is saved now
  return Response.json({ ok: true, values: store.values, savedAt: store.savedAt, now }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { values?: unknown; base?: unknown } | null;
  const values = validValues(body?.values);
  if (!values) return Response.json({ ok: false, error: "Only this app's own settings can be saved." }, { status: 400 });
  const base: Record<string, number> = {};
  if (body?.base && typeof body.base === "object") {
    for (const [key, at] of Object.entries(body.base as Record<string, unknown>)) if (typeof at === "number") base[key] = at;
  }
  try {
    return Response.json({ ok: true, ...writeValues(values, base) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "Could not save." }, { status: 500 });
  }
}
