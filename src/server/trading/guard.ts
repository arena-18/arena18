import { TRADE_HEADER } from "@/lib/trading/live";

// Server only. Who may reach the routes that read real accounts and send real
// orders. This app has no sign-in of its own, so the answer is: only pages
// this app served, opened on this same computer. Since 6 Nov 2026 the trader's
// own devices on their tailnet may also read and save their data and read
// accounts (`refuseUnlessOwnDevice`); orders stay on this computer.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True once the trader has added LIVE_TRADING=on to .env.local. */
export function liveTradingOn(): boolean {
  // The first word, so a note left after it on the line ("on   <- …") still reads as on
  return process.env.LIVE_TRADING?.trim().split(/\s+/)[0]?.toLowerCase() === "on";
}

export const TRADING_OFF =
  "Live trading is switched off. Add the line LIVE_TRADING=on to .env.local and restart the app to turn it on.";

/**
 * Whether the charts run on the market's own prices (15 Dec 2026, before the repo went public). A new trade's entry,
 * stop and target are read off the chart, and a Tradovate account can be signed in with no ProjectX key, when the
 * chart draws generated prices: a real order planned on those would rest, fill or stop out at prices the market never
 * traded. So a new real trade is refused then. Closing, cancelling and protecting what is already on never are.
 */
export function realPricesOn(): boolean {
  return process.env.DATA_FEED?.trim().toLowerCase() === "projectx";
}

export const PRICES_SIMULATED =
  "The charts are on simulated prices, not the market's, so no new trade is sent to a real account. Add your ProjectX key in Settings, under Prices, for live prices.";

function hostName(host: string | null): string | null {
  if (!host) return null;
  // "[::1]:3000" keeps its brackets; "localhost:3000" loses the port
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
}

/**
 * Null when the request may go ahead, otherwise the response refusing it.
 * Reads need a local Host. Anything that changes an account also needs this
 * app's header, which a page from another site cannot add without the
 * browser asking first, and an Origin that is this app.
 */
export function refuseUnlessLocal(request: Request, changesAccount: boolean): Response | null {
  const name = hostName(request.headers.get("host"));
  // Checking the Host header also stops a site that points its own name at this computer
  if (!name || !LOCAL_HOSTS.has(name)) {
    return Response.json({ ok: false, error: "Trading is only available on this computer." }, { status: 403 });
  }
  return changesAccount ? refuseUnlessFromApp(request) : null;
}

/**
 * True for a request from the trader's own phone (6 Nov 2026, for backtesting and the journal on a phone):
 * it reached this app through `tailscale serve`, which proxies the computer's tailnet name (a `*.ts.net` address
 * only Tailscale can point anywhere, and only inside the trader's tailnet) to 127.0.0.1, where the app listens.
 * Serve adds the signed-in user's `Tailscale-User-Login` to requests from the tailnet's people and leaves it off
 * for Funnel (the public internet) and tagged machines, so a request needs that header and no Funnel mark. A local
 * process could forge both, but local processes are trusted already.
 */
export function fromOwnDevice(request: Request): boolean {
  const name = hostName(request.headers.get("host"));
  if (!name) return false;
  if (LOCAL_HOSTS.has(name)) return true;
  return (
    name.endsWith(".ts.net") &&
    !!request.headers.get("tailscale-user-login")?.trim() &&
    request.headers.get("tailscale-funnel-request") === null
  );
}

/**
 * Null when the request may go ahead, otherwise the response refusing it. For what the trader's own devices may
 * reach (saved data, pictures, and reading accounts), never for anything that sends, moves or cancels an order,
 * which stays `refuseUnlessLocal`. Changes need the app's header and an Origin that is this app, as there.
 */
export function refuseUnlessOwnDevice(request: Request, changes: boolean): Response | null {
  if (!fromOwnDevice(request)) {
    return Response.json({ ok: false, error: "Only open on this computer and your own devices." }, { status: 403 });
  }
  return changes ? refuseUnlessFromApp(request) : null;
}

function refuseUnlessFromApp(request: Request): Response | null {
  const host = request.headers.get("host");
  if (request.headers.get(TRADE_HEADER) !== "1") {
    return Response.json({ ok: false, error: "Request not sent by this app." }, { status: 403 });
  }
  const origin = request.headers.get("origin");
  if (origin) {
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (originHost !== host) {
      return Response.json({ ok: false, error: "Request not sent by this app." }, { status: 403 });
    }
  }
  return null;
}
