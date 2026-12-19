import { readStore, replaceValues, saveBackup, validValues } from "@/server/appStore";
import { refuseUnlessLocal, refuseUnlessOwnDevice } from "@/server/trading/guard";

// Backups of the saved settings and journal.
//   GET  /api/store/backup                      everything saved, as a file to download
//   POST /api/store/backup {label, values}      keep a copy of these values (what a browser had)
//   POST /api/store/backup {restore: values}    replace everything with a backup's values

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  const now = new Date();
  const body = JSON.stringify({ app: "sinktrades", version: 1, savedAt: now.getTime(), values: readStore().values }, null, 1);
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="arena18-backup-${now.toISOString().slice(0, 10)}.json"`,
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  // A browser's first sync keeps a copy of what it had, so the trader's own phone may too (6 Nov 2026); replacing
  // everything with a backup stays on this computer
  const refused = refuseUnlessOwnDevice(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { label?: unknown; values?: unknown; restore?: unknown } | null;
  if (body?.restore !== undefined) {
    const local = refuseUnlessLocal(request, true);
    if (local) return local;
    const values = validValues(body.restore);
    if (!values || Object.values(values).some((v) => v === null)) {
      return Response.json({ ok: false, error: "That is not an Arena 18 backup." }, { status: 400 });
    }
    replaceValues(values as Record<string, string>);
    return Response.json({ ok: true });
  }
  const values = validValues(body?.values);
  if (!values) return Response.json({ ok: false, error: "Only this app's own settings can be backed up." }, { status: 400 });
  const file = saveBackup(typeof body?.label === "string" ? body.label : "browser", values as Record<string, string>);
  return Response.json({ ok: true, file });
}
