import { updateStatus } from "@/server/update";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// This copy's version, the newest one out, and how to update (src/server/update.ts).
//   GET   { ok, version, latest, newer, command, system }

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  return Response.json({ ok: true, ...(await updateStatus()) }, { headers: { "Cache-Control": "no-store" } });
}
