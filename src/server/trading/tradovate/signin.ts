import type { Browser } from "playwright-core";

// Server only. Signing in to Tradovate for accounts that Tradovate gives no
// API access (prop firm accounts). This opens Google Chrome at Tradovate's
// own sign-in page, on this computer, and the trader signs in there
// themselves, including any check Tradovate asks for. This code only listens
// for the reply Tradovate's page receives and keeps the access token from it.
// It never sees, fills in, or stores the password.
//
// The same approach, minus the typing, is how the trade copier this replaces
// signs in. It is not an
// approved Tradovate integration: use it knowing that.

export interface TradovateGrant {
  accessToken: string;
  /** Unix milliseconds */
  expiresAt: number;
  userId: number | null;
  userName: string | null;
  /**
   * Which side of Tradovate issued the token. Prop firm logins sign in to
   * the demo side, where their accounts live even when funded.
   */
  issuer: "demo" | "live";
  /**
   * What Tradovate's reply said the login still waits on, in its own words (2 Nov 2026: a login
   * signed in and then had every account list refused): its status when not Active, and its policies to accept
   * ("outdatedTaC"). Absent when it waits on nothing
   */
  waiting?: string[];
  /**
   * The API server the reply came from ("https://demo.tradovateapi.com/v1"), used for its side in place of the usual one
   * (2 Nov 2026: a login signed in, then both usual servers answered its account list with 404)
   */
  host?: string;
  /**
   * The token Tradovate's own page sent on its first API request after signing in, when that differs from the reply's;
   * tried once the reply's is not read (Tradovate answers 404, not 401, to a request with no token it can read)
   */
  pageToken?: { token: string; host: string | null };
  /**
   * The servers the reply's `apiHosts` names for each side (2 Nov 2026: a Lucid login's reply carried `apiHosts` and
   * `orgName`, and the usual servers answered its account list with 404 while taking its token elsewhere)
   */
  hosts?: Partial<Record<"demo" | "live", string>>;
}

const SIGN_IN_PAGE = "https://trader.tradovate.com/";
/** The request Tradovate's page makes when the password is accepted */
const TOKEN_REPLY = "auth/accesstokenrequest";
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** Tokens have been seen to last about 90 minutes; assume less if the reply does not say */
const FALLBACK_LIFETIME_MS = 60 * 60_000;

interface TokenReply {
  accessToken?: string;
  expirationTime?: string;
  userId?: number;
  name?: string;
  userStatus?: string;
  [flag: `outdated${string}`]: unknown;
  apiHosts?: unknown;
}

/**
 * Tradovate's API server for a URL on one ("https://demo.tradovateapi.com/v1"), else null. NinjaTrader, which owns
 * Tradovate, hosts some firms' sides: on 2 Nov 2026 Lucid's reply named demo-api.lucid.ninjatrader.com for its demo side
 */
export function apiHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !/^([a-z0-9-]+\.)+(tradovateapi|ninjatrader)\.com$/.test(parsed.hostname)) return null;
    return `${parsed.origin}/v1`;
  } catch {
    return null;
  }
}

/** Every string in a value, with the keys leading to it */
function stringsIn(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((item, i) => stringsIn(item, `${path}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => stringsIn(item, path ? `${path}.${key}` : key));
  }
  return [];
}

/**
 * The servers a sign-in reply's `apiHosts` names, by side: any Tradovate API server in it (a bare host name, an https or
 * wss address), its side read from its key or its name ("demo", "live"; "sim" as demo). Its shape was not documented when
 * this was written, so any nesting is read; a server off tradovateapi.com and ninjatrader.com is never taken, as the token is sent to it.
 */
export function hostsFrom(apiHosts: unknown): Partial<Record<"demo" | "live", string>> {
  const hosts: Partial<Record<"demo" | "live", string>> = {};
  const found = stringsIn(apiHosts)
    // Market data, reporting, replay, risk monitor and user context servers are not the trading API
    .filter(([path, text]) => !/md|report|rpt|risk|replay|context|status/i.test(`${path} ${text.split(".")[0]}`))
    // Exact "demo" and "live" keys first
    .sort(([a], [b]) => Number(!/^(demo|live)$/i.test(a)) - Number(!/^(demo|live)$/i.test(b)));
  for (const [path, text] of found) {
    const url = /^[a-z]+:\/\//i.test(text) ? text.replace(/^wss:/i, "https:") : `https://${text}`;
    const host = apiHost(url);
    if (!host) continue;
    const named = `${path} ${new URL(url).hostname}`.toLowerCase();
    const side = /demo|sim/.test(named) ? "demo" : /live/.test(named) ? "live" : null;
    if (side && !hosts[side]) hosts[side] = host;
  }
  return hosts;
}

/** A reply's `apiHosts` for the log: server names, any long string (could be a key) left out */
export function apiHostsText(apiHosts: unknown): string {
  if (apiHosts === undefined) return "none";
  const text = JSON.stringify(apiHosts, (_, v) => (typeof v === "string" && v.length > 120 ? "(long string)" : v));
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

/** What a token looks like, never the token: its length and parts, for the log when Tradovate will not read it */
export function tokenShape(token: string): string {
  return `${token.length} characters, ${token.split(".").length} parts${/\s/.test(token) ? ", with spaces" : ""}`;
}

/** The token from Tradovate's reply to a sign-in, or null when the reply has none. */
export function grantFrom(reply: TokenReply, now: number, replyUrl = ""): TradovateGrant | null {
  if (!reply.accessToken) return null;
  const expires = reply.expirationTime ? Date.parse(reply.expirationTime) : NaN;
  const waiting = [
    ...(typeof reply.userStatus === "string" && reply.userStatus !== "Active" ? [`status ${reply.userStatus}`] : []),
    ...Object.entries(reply).flatMap(([key, value]) => (key.startsWith("outdated") && value === true ? [key] : [])),
  ];
  return {
    accessToken: reply.accessToken,
    expiresAt: Number.isFinite(expires) ? expires : now + FALLBACK_LIFETIME_MS,
    userId: typeof reply.userId === "number" ? reply.userId : null,
    userName: typeof reply.name === "string" ? reply.name : null,
    issuer: /\/\/demo\./.test(replyUrl) ? "demo" : "live",
    ...(waiting.length ? { waiting } : {}),
    ...(apiHost(replyUrl) ? { host: apiHost(replyUrl)! } : {}),
    ...(Object.keys(hostsFrom(reply.apiHosts)).length ? { hosts: hostsFrom(reply.apiHosts) } : {}),
  };
}

/** The token in a Tradovate WebSocket "authorize" frame ("authorize\n0\n\n<token>"), else null */
export function socketToken(frame: string): string | null {
  const [endpoint, , , body] = frame.split("\n");
  return endpoint === "authorize" && body && /^\S+$/.test(body) ? body : null;
}

/** How long to wait after the token for the page's own first API request */
const PAGE_REQUEST_WAIT_MS = 6_000;

/** Opens the sign-in window and resolves once the trader has signed in. */
export async function signInWithBrowser(): Promise<TradovateGrant> {
  const { chromium } = await import("playwright-core");
  let browser: Browser;
  try {
    // The trader's own Chrome, with a fresh profile that is thrown away afterwards
    browser = await chromium.launch({ channel: "chrome", headless: false });
  } catch {
    throw new Error("Could not open Google Chrome for the Tradovate sign-in. Check that Chrome is installed.");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const page = await (await browser.newContext()).newPage();
    // The page's own API requests after signing in: which server, and the token it sends (kept in memory only)
    const pageRequests: { host: string | null; path: string; token: string | null }[] = [];
    const sockets: string[] = [];
    let replyKeys: string[] = [];
    let replyHosts: unknown;
    let replyOrg: unknown;
    page.on("request", (request) => {
      const host = apiHost(request.url());
      if (!host || request.url().includes("/auth/")) return;
      const auth = request.headers()["authorization"] ?? "";
      const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? null;
      if (pageRequests.length < 30) pageRequests.push({ host, path: new URL(request.url()).pathname, token });
    });
    // The web trader works over a WebSocket, sending its token in an "authorize" frame
    page.on("websocket", (socket) => {
      if (sockets.length < 8) sockets.push(new URL(socket.url()).host + new URL(socket.url()).pathname);
      const host = apiHost(socket.url().replace(/^wss:/, "https:"));
      if (!host) return;
      socket.on("framesent", ({ payload }) => {
        const token = typeof payload === "string" ? socketToken(payload) : null;
        if (token && pageRequests.length < 30) pageRequests.push({ host, path: "/websocket authorize", token });
      });
    });
    const signedIn = new Promise<TradovateGrant>((resolve, reject) => {
      page.on("response", async (response) => {
        if (!response.url().includes(TOKEN_REPLY)) return;
        try {
          const reply = (await response.json()) as TokenReply;
          const grant = grantFrom(reply, Date.now(), response.url());
          if (grant) {
            replyKeys = Object.keys(reply);
            replyHosts = reply.apiHosts;
            replyOrg = (reply as { orgName?: unknown }).orgName;
          }
          // A wrong password or a check shows on Tradovate's page; the trader carries on there
          if (grant) resolve(grant);
        } catch {
          // Not a JSON reply; keep waiting
        }
      });
      page.on("close", () => reject(new Error("The Tradovate window was closed before signing in.")));
      browser.on("disconnected", () => reject(new Error("The Tradovate window was closed before signing in.")));
      timer = setTimeout(() => reject(new Error("Tradovate sign-in timed out after 5 minutes.")), SIGN_IN_TIMEOUT_MS);
    });
    // If opening the page fails, the error below is the one reported
    signedIn.catch(() => {});
    await page.goto(SIGN_IN_PAGE, { waitUntil: "domcontentloaded" });
    await page.bringToFront();
    const grant = await signedIn;
    // Give the page a moment to make its own requests with the token it uses (where its accounts come from)
    await new Promise((resolve) => setTimeout(resolve, PAGE_REQUEST_WAIT_MS));
    const sent = pageRequests.find((r) => r.token && r.token !== grant.accessToken) ?? pageRequests.find((r) => r.token);
    // Names and lengths only, never a token: what to compare when Tradovate will not read one
    console.log(
      `[tradovate] signed in: reply from ${grant.host ?? "an unknown server"}, org ${JSON.stringify(replyOrg ?? null)}, apiHosts ${apiHostsText(replyHosts)} ` +
        `(read as ${JSON.stringify(grant.hosts ?? {})}), fields ${replyKeys.join(",")}, token ${tokenShape(grant.accessToken)}; ` +
        `sockets ${sockets.join(", ") || "none"}; ` +
        (pageRequests.length
          ? `the page's requests: ${pageRequests.map((r) => `${r.host}${r.path.replace(/^\/v1/, "")} ${r.token ? (r.token === grant.accessToken ? "same token" : `other token (${tokenShape(r.token)})`) : "no token"}`).join("; ")}`
          : "the page made no API request"),
    );
    return sent && sent.token !== grant.accessToken ? { ...grant, pageToken: { token: sent.token!, host: sent.host } } : grant;
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}
