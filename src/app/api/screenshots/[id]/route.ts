import { readScreenshot, removeScreenshot } from "@/server/screenshotFiles";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// One trade's chart picture.
//   GET    /api/screenshots/<trade id>   the picture
//   DELETE /api/screenshots/<trade id>   remove it

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const found = readScreenshot(decodeURIComponent((await context.params).id));
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(found.bytes), { headers: { "Content-Type": found.type, "Cache-Control": "private, max-age=31536000, immutable" } });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  removeScreenshot(decodeURIComponent((await context.params).id));
  return Response.json({ ok: true });
}
