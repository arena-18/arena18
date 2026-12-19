import { listScreenshots, saveScreenshot } from "@/server/screenshotFiles";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// Chart pictures kept with journal trades, on this computer.
//   GET  /api/screenshots                       the trade ids that have one
//   POST /api/screenshots {items: [{id, image}]} save these (data URLs)

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  return Response.json({ ok: true, ids: listScreenshots() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { items?: { id?: unknown; image?: unknown }[] } | null;
  const items = Array.isArray(body?.items) ? body.items : [];
  const saved: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const item of items) {
    const id = typeof item.id === "string" ? item.id : "";
    const error = typeof item.image === "string" ? saveScreenshot(id, item.image) : "Not a picture.";
    if (error) failed.push({ id, error });
    else saved.push(id);
  }
  return Response.json({ ok: failed.length === 0, saved, failed });
}
