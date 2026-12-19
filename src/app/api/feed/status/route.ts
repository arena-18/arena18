import { SYMBOLS } from "@/lib/market/symbols";
import { getProjectX } from "@/server/projectx";
import { feedProvider, readConfig } from "@/server/projectx/config";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// Tells the browser which data feed this app is running on. With ?check=1 it
// also tries the connection end to end and reports what happened, without
// ever returning the credentials or the session token.

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  // Prices and news are for this computer's pages (and the owner's own phone), like every other route
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const provider = feedProvider();
  if (provider === "sim") return Response.json({ provider, ready: true });

  const settings = readConfig();
  if ("missing" in settings) {
    return Response.json({
      provider,
      ready: false,
      problem: `Missing ${settings.missing.join(" and ")} in .env.local`,
    });
  }

  const { rest, hub } = getProjectX();
  const body: Record<string, unknown> = {
    provider,
    ready: true,
    firm: new URL(settings.config.apiUrl).host,
    subscription: settings.config.live ? "live" : "simulated accounts",
    stream: hub.status(),
  };
  if (new URL(request.url).searchParams.get("check") !== "1") return Response.json(body);

  try {
    await rest.getToken();
    const contracts = await Promise.allSettled(
      SYMBOLS.map(async ({ symbol }) => ({ symbol, contract: (await rest.activeContract(symbol)).name })),
    );
    body.signedIn = true;
    body.contracts = Object.fromEntries(
      contracts.map((result, i) => [
        SYMBOLS[i].symbol,
        result.status === "fulfilled" ? result.value.contract : "not available",
      ]),
    );
  } catch (error) {
    body.ready = false;
    body.signedIn = false;
    body.problem = error instanceof Error ? error.message : "Could not reach ProjectX";
  }
  return Response.json(body);
}
