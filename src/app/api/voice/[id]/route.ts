import { MAX_VOICE_BYTES, readVoice, removeVoice, saveVoice } from "@/server/voiceFiles";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// One voice take for a trade's replay.
//   GET    /api/voice/<take id>   the recording
//   PUT    /api/voice/<take id>   keep it (the body is the recording, its Content-Type what the browser recorded)
//   DELETE /api/voice/<take id>   remove it

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const found = readVoice(decodeURIComponent((await context.params).id));
  if (!found) return new Response("Not found", { status: 404 });
  // A take is never changed under its id, so a browser may keep it
  return new Response(new Uint8Array(found.bytes), { headers: { "Content-Type": found.type, "Cache-Control": "private, max-age=31536000, immutable" } });
}

export async function PUT(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_VOICE_BYTES) return Response.json({ error: "That recording is too long." }, { status: 413 });
  const bytes = Buffer.from(await request.arrayBuffer());
  const error = saveVoice(decodeURIComponent((await context.params).id), bytes, request.headers.get("content-type") ?? "");
  return error ? Response.json({ error }, { status: 400 }) : Response.json({ ok: true });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  removeVoice(decodeURIComponent((await context.params).id));
  return Response.json({ ok: true });
}
