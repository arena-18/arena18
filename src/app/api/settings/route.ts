import { dataDir } from "@/server/dataDir";
import { projectXStarted } from "@/server/projectx";
import { feedProvider } from "@/server/projectx/config";
import { cleanValue, envFilePath, isSet, writeEnv, type Settable } from "@/server/settings/envFile";
import { openEnvFile } from "@/server/settings/openFile";
import { forgetVenues } from "@/server/trading";
import { liveTradingOn, refuseUnlessLocal } from "@/server/trading/guard";

// Settings: which connections are set up, and the keys a person pastes in.
//   GET   what is set (never a value), the feed in use, live trading, where things are saved
//   POST  {projectx: {userName, apiKey} | null}, {databento: key | null}, {feed: "projectx" | "sim"},
//         {open: "file" | "folder"} (.env.local in a text editor, or shown in its folder, on this computer)
// Only this computer, and only this app's own pages, may change them (guard.ts). Keys go to .env.local and are never
// sent back.

export const dynamic = "force-dynamic";

const kept = globalThis as typeof globalThis & { __sinktradesRestartFor?: string | null };

function status() {
  return {
    ok: true,
    projectx: isSet("PROJECTX_USERNAME") && isSet("PROJECTX_API_KEY"),
    feed: feedProvider(),
    databento: isSet("DATABENTO_API_KEY"),
    liveTrading: liveTradingOn(),
    envFile: envFilePath(),
    dataDir: dataDir(),
    /** A key changed after ProjectX had connected: the running connection still uses the old one */
    restartFor: kept.__sinktradesRestartFor ?? null,
  };
}

export async function GET(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  return Response.json(status(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessLocal(request, true);
  if (refused) return refused;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.open === "file" || body.open === "folder") {
    const error = await openEnvFile(body.open);
    return Response.json(error ? { ok: false, error } : { ok: true, file: envFilePath() }, { status: error ? 500 : 200 });
  }
  const changes: Partial<Record<Settable, string | null>> = {};

  if ("projectx" in body) {
    if (body.projectx === null) Object.assign(changes, { PROJECTX_USERNAME: null, PROJECTX_API_KEY: null, DATA_FEED: null });
    else {
      const given = (body.projectx ?? {}) as { userName?: unknown; apiKey?: unknown };
      const userName = cleanValue(given.userName);
      const apiKey = cleanValue(given.apiKey);
      if (typeof userName !== "string") return Response.json({ ok: false, error: `Username: ${userName.error}` }, { status: 400 });
      if (typeof apiKey !== "string") return Response.json({ ok: false, error: `API key: ${apiKey.error}` }, { status: 400 });
      // A key is added to see live prices, so prices switch to ProjectX with it
      Object.assign(changes, { PROJECTX_USERNAME: userName, PROJECTX_API_KEY: apiKey, DATA_FEED: "projectx" });
    }
  }
  if ("databento" in body) {
    if (body.databento === null) changes.DATABENTO_API_KEY = null;
    else {
      const key = cleanValue(body.databento);
      if (typeof key !== "string") return Response.json({ ok: false, error: key.error }, { status: 400 });
      changes.DATABENTO_API_KEY = key;
    }
  }
  if ("feed" in body) {
    if (body.feed !== "projectx" && body.feed !== "sim") return Response.json({ ok: false, error: "Unknown feed." }, { status: 400 });
    if (body.feed === "projectx" && !(isSet("PROJECTX_USERNAME") && isSet("PROJECTX_API_KEY"))) {
      return Response.json({ ok: false, error: "Add your ProjectX key first." }, { status: 400 });
    }
    changes.DATA_FEED = body.feed === "projectx" ? "projectx" : null;
  }
  if (!Object.keys(changes).length) return Response.json({ ok: false, error: "Nothing to change." }, { status: 400 });

  try {
    writeEnv(changes);
  } catch (error) {
    return Response.json({ ok: false, error: `Could not write ${envFilePath()} (${error instanceof Error ? error.message : String(error)}).` }, { status: 500 });
  }
  if ("PROJECTX_API_KEY" in changes || "PROJECTX_USERNAME" in changes) {
    // A connection made with the old key keeps it until the app restarts; before any, the next use reads the new one
    if (projectXStarted()) kept.__sinktradesRestartFor = changes.PROJECTX_API_KEY ? "to use your new ProjectX key" : "to finish removing your ProjectX key";
    else {
      forgetVenues();
    }
  }
  return Response.json(status());
}
