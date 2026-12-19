import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fromOwnDevice, liveTradingOn, realPricesOn, refuseUnlessLocal, refuseUnlessOwnDevice } from "@/server/trading/guard";

const request = (headers: Record<string, string>) => new Request("http://localhost:3000/api/trade/order", { method: "POST", headers });

describe("who may trade", () => {
  afterEach(() => {
    delete process.env.LIVE_TRADING;
  });

  it("lets this app's own pages on this computer through", () => {
    expect(refuseUnlessLocal(request({ host: "localhost:3000", origin: "http://localhost:3000", "x-sinktrades": "1" }), true)).toBeNull();
    expect(refuseUnlessLocal(request({ host: "127.0.0.1:3000", "x-sinktrades": "1" }), true)).toBeNull();
    expect(refuseUnlessLocal(request({ host: "[::1]:3000" }), false)).toBeNull();
  });

  it("refuses another machine's address, even for reading", () => {
    expect(refuseUnlessLocal(request({ host: "192.168.1.20:3000" }), false)?.status).toBe(403);
    // A site that points its own name at this computer still sends its own Host
    expect(refuseUnlessLocal(request({ host: "evil.example:3000", "x-sinktrades": "1" }), true)?.status).toBe(403);
  });

  it("refuses a change without the app's header or from another origin", () => {
    expect(refuseUnlessLocal(request({ host: "localhost:3000" }), true)?.status).toBe(403);
    expect(
      refuseUnlessLocal(request({ host: "localhost:3000", origin: "https://evil.example", "x-sinktrades": "1" }), true)?.status,
    ).toBe(403);
  });

  it("lets the trader's own devices on their tailnet reach their data, never the orders", () => {
    const phone = { host: "mac.tail1234.ts.net", origin: "https://mac.tail1234.ts.net", "tailscale-user-login": "trader@example.com", "x-sinktrades": "1" };
    expect(fromOwnDevice(request(phone))).toBe(true);
    expect(refuseUnlessOwnDevice(request(phone), true)).toBeNull();
    // Orders and anything else that changes an account stay on this computer
    expect(refuseUnlessLocal(request(phone), true)?.status).toBe(403);
    expect(refuseUnlessLocal(request(phone), false)?.status).toBe(403);
    // This computer itself still passes
    expect(refuseUnlessOwnDevice(request({ host: "localhost:3000", "x-sinktrades": "1" }), true)).toBeNull();
  });

  it("refuses a tailnet name without Tailscale's user, the public internet through Funnel, and other names", () => {
    expect(fromOwnDevice(request({ host: "mac.tail1234.ts.net" }))).toBe(false);
    expect(fromOwnDevice(request({ host: "mac.tail1234.ts.net", "tailscale-user-login": " " }))).toBe(false);
    expect(
      fromOwnDevice(request({ host: "mac.tail1234.ts.net", "tailscale-user-login": "trader@example.com", "tailscale-funnel-request": "?1" })),
    ).toBe(false);
    expect(fromOwnDevice(request({ host: "evil.example", "tailscale-user-login": "trader@example.com" }))).toBe(false);
    expect(fromOwnDevice(request({ host: "ts.net.evil.example", "tailscale-user-login": "trader@example.com" }))).toBe(false);
    expect(refuseUnlessOwnDevice(request({ host: "192.168.1.20:3000" }), false)?.status).toBe(403);
  });

  it("still asks the phone's changes for the app's header and its own origin", () => {
    const phone = { host: "mac.tail1234.ts.net", "tailscale-user-login": "trader@example.com" };
    expect(refuseUnlessOwnDevice(request(phone), true)?.status).toBe(403);
    expect(refuseUnlessOwnDevice(request({ ...phone, "x-sinktrades": "1", origin: "https://evil.example" }), true)?.status).toBe(403);
    expect(refuseUnlessOwnDevice(request(phone), false)).toBeNull();
  });

  it("keeps live trading off unless LIVE_TRADING=on", () => {
    expect(liveTradingOn()).toBe(false);
    process.env.LIVE_TRADING = "yes";
    expect(liveTradingOn()).toBe(false);
    process.env.LIVE_TRADING = "on";
    expect(liveTradingOn()).toBe(true);
    // A note left after it on the line: Next's env loader reads "LIVE_TRADING=on   <- remove the # ..." as this
    process.env.LIVE_TRADING = "on   <- remove the";
    expect(liveTradingOn()).toBe(true);
    process.env.LIVE_TRADING = "online";
    expect(liveTradingOn()).toBe(false);
  });
});

// 15 Dec 2026, before the repo went public: four read routes (chart history, the live stream, the feed's status and
// the news) answered any Host, so a site pointing its own name at this computer could have read them.
describe("every route checks who is asking", () => {
  const routes = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? routes(join(dir, entry.name)) : entry.name === "route.ts" ? [join(dir, entry.name)] : [],
    );

  it("has a local-only check in each handler", () => {
    const files = routes(join(process.cwd(), "src/app/api"));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const handlers = source.match(/export async function (GET|POST|PUT|DELETE|PATCH)\b/g) ?? [];
      const checks = source.match(/refuseUnless(Local|OwnDevice)\(/g) ?? [];
      expect(handlers.length, file).toBeGreaterThan(0);
      expect(checks.length, file).toBeGreaterThanOrEqual(handlers.length);
    }
  });

  it("turns away another site's name on the news route before reading anything", async () => {
    const { GET } = await import("@/app/api/news/route");
    const answer = await GET(new Request("http://evil.example:3000/api/news?from=0&to=10", { headers: { host: "evil.example:3000" } }));
    expect(answer.status).toBe(403);
  });
});

// 15 Dec 2026: a Tradovate account can be signed in with no ProjectX key, when the chart draws generated prices
describe("a new real trade needs the market's own prices", () => {
  const before = process.env.DATA_FEED;
  afterEach(() => {
    if (before === undefined) delete process.env.DATA_FEED;
    else process.env.DATA_FEED = before;
  });

  it("reads the prices as real only with the live feed chosen", () => {
    delete process.env.DATA_FEED;
    expect(realPricesOn()).toBe(false);
    process.env.DATA_FEED = "sim";
    expect(realPricesOn()).toBe(false);
    process.env.DATA_FEED = " ProjectX ";
    expect(realPricesOn()).toBe(true);
  });

  it("is asked before a new order and before arming on real accounts, and nowhere that only takes risk off", () => {
    const order = readFileSync(join(process.cwd(), "src/app/api/trade/[action]/route.ts"), "utf8");
    const arm = readFileSync(join(process.cwd(), "src/app/api/risksync/[action]/route.ts"), "utf8");
    expect(order.match(/realPricesOn\(\)/g)).toHaveLength(1);
    expect(order.indexOf("realPricesOn()")).toBeLessThan(order.indexOf("account.place(order)"));
    expect(order.indexOf("realPricesOn()")).toBeGreaterThan(order.indexOf("body.protect === true"));
    expect(arm.match(/realPricesOn\(\)/g)).toHaveLength(1);
    expect(arm.indexOf("realPricesOn()")).toBeLessThan(arm.indexOf("engine.arm(request)"));
  });
});
