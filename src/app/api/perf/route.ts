import { appendStalls } from "@/server/perfLog";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// The pages' stalls, kept on this computer (src/lib/perfWatch.ts, src/server/perfLog.ts).
//   POST /api/perf { stalls: [...] }   appended to .data/perf/<date>.jsonl

export const dynamic = "force-dynamic";

const MOST = 200;

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { stalls?: unknown } | null;
  if (!Array.isArray(body?.stalls) || body.stalls.length > MOST) return Response.json({ ok: false, error: `Up to ${MOST} stalls.` }, { status: 400 });
  // Only plain records of the page's own timing
  const stalls = body.stalls.filter((s) => s && typeof s === "object" && JSON.stringify(s).length < 4_000);
  return Response.json({ ok: true, kept: appendStalls(stalls) });
}
