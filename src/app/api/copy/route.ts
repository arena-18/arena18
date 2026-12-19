import { MAX_RATIO, ratioOf, type Follower } from "@/lib/copy/mirror";
import { copierStatus, setCopier } from "@/server/copy/copier";
import { refuseUnlessLocal } from "@/server/trading/guard";

// Copy trading (src/server/copy/copier.ts).
//   GET  the settings, the leader's positions, each follower and whether it is in step, and the copier's log
//   POST the settings: { on, leader, followers: [{ key, ratio, max, on }] }
// Only this computer, and only this app's pages may change it (guard.ts): switched on, it sends real orders.

export const dynamic = "force-dynamic";

const MOST_CONTRACTS = 200;

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  return Response.json({ ok: true, ...(await copierStatus()) }, { headers: { "Cache-Control": "no-store" } });
}

function followerOf(value: unknown): Follower | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const key = typeof v.key === "string" ? v.key : "";
  const ratio = ratioOf(v.ratio);
  const max = Math.floor(Number(v.max));
  if (!key || ratio === null || !(max >= 1) || max > MOST_CONTRACTS) return null;
  return { key, ratio: Math.min(ratio, MAX_RATIO), max, on: v.on !== false };
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, true);
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "Not JSON." }, { status: 400 });
  }
  const list = Array.isArray(body.followers) ? body.followers.map(followerOf) : [];
  if (list.some((f) => f === null)) return Response.json({ ok: false, error: "Each follower needs a multiplier and a max of 1 to 200 contracts." }, { status: 400 });
  try {
    const error = await setCopier({ on: body.on === true, leader: typeof body.leader === "string" && body.leader ? body.leader : null, followers: list as Follower[] });
    if (error) return Response.json({ ok: false, error }, { status: 400 });
    return Response.json({ ok: true, ...(await copierStatus()) });
  } catch (error) {
    return Response.json({ ok: false, error: `Could not change copying: ${error instanceof Error ? error.message : String(error)}` }, { status: 502 });
  }
}
