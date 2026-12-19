import { cleanAlert } from "@/lib/alerts/alerts";
import { alertsNow, clearEvents, fireFromPage, removeAlerts, setAlert } from "@/server/alerts";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// The trader's price alerts (src/server/alerts.ts).
//   GET  /api/alerts?after=N   every alert, the fires after N, whether the server watches the prices itself
//   POST /api/alerts {action: "set", alert} | {action: "remove", ids} | {action: "clear"}
//        | {action: "fire", id, seen, price, level}   (a page watching the simulator)
// Alerts send no orders; they are this computer's and the trader's own devices'.

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const after = Number(new URL(request.url).searchParams.get("after")) || 0;
  return Response.json({ ok: true, ...alertsNow(after) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  if (action === "set") {
    const alert = cleanAlert(body?.alert);
    if (!alert) return Response.json({ ok: false, error: "That is not an alert this app can keep." }, { status: 400 });
    setAlert(alert);
  } else if (action === "remove") {
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
    removeAlerts(ids);
  } else if (action === "clear") {
    clearEvents();
  } else if (action === "fire") {
    const price = Number(body?.price);
    const level = Number(body?.level);
    if (typeof body?.id !== "string" || !Number.isFinite(price) || !Number.isFinite(level)) return Response.json({ ok: false, error: "Not a fire." }, { status: 400 });
    fireFromPage(body.id, Number(body?.seen) || 0, price, level);
  } else {
    return Response.json({ ok: false, error: "Unknown action." }, { status: 400 });
  }
  return Response.json({ ok: true, ...alertsNow(Number(body?.after) || 0) });
}
