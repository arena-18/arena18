import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market/types";
import { ProjectXHistory, toBar } from "@/server/projectx/history";
import { diskShelf, type HistoryShelf } from "@/server/projectx/historyShelf";
import { parseQuote, parseTrades } from "@/server/projectx/hub";
import { ProjectXError, ProjectXRest, type RawBar } from "@/server/projectx/rest";
import { candidateContracts, planSegments, previousContractId } from "@/server/projectx/rolls";
import { et } from "./helpers";

const config = {
  userName: "jane.trader",
  apiKey: "test-key-not-real",
  apiUrl: "https://api.example.test",
  rtcUrl: "https://rtc.example.test",
  live: false,
};

const CONTRACTS = [
  { id: "CON.F.US.ENQ.Z26", name: "NQZ6", description: "E-mini NASDAQ-100: December 2026", tickSize: 0.25, tickValue: 5, activeContract: true, symbolId: "F.US.ENQ" },
  { id: "CON.F.US.ENQ.H27", name: "NQH7", description: "E-mini NASDAQ-100: March 2027", tickSize: 0.25, tickValue: 5, activeContract: false, symbolId: "F.US.ENQ" },
  { id: "CON.F.US.MNQ.Z26", name: "MNQZ6", description: "Micro E-mini NASDAQ-100: December 2026", tickSize: 0.25, tickValue: 0.5, activeContract: true, symbolId: "F.US.MNQ" },
  { id: "CON.F.US.EP.Z26", name: "ESZ6", description: "E-mini S&P 500: December 2026", tickSize: 0.25, tickValue: 12.5, activeContract: true, symbolId: "F.US.EP" },
];

interface Call {
  path: string;
  body: Record<string, unknown>;
  authorization: string | null;
}

/** A stand-in for the ProjectX API that records what it was asked. */
function fakeApi(handlers: Record<string, (body: Record<string, unknown>, call: number) => unknown> = {}) {
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const headers = new Headers(init?.headers);
    calls.push({ path, body, authorization: headers.get("Authorization") });
    counts[path] = (counts[path] ?? 0) + 1;
    const defaults: Record<string, () => unknown> = {
      "/api/Auth/loginKey": () => ({ token: `token-${counts[path]}`, success: true, errorCode: 0 }),
      "/api/Contract/available": () => ({ contracts: CONTRACTS, success: true }),
      "/api/History/retrieveBars": () => ({ bars: [], success: true }),
    };
    const reply = (handlers[path] ?? defaults[path])?.(body, counts[path]);
    if (reply instanceof Response) return reply;
    return new Response(JSON.stringify(reply ?? { success: true }), { status: 200 });
  }) as typeof fetch;
  return { fetcher, calls, count: (path: string) => counts[path] ?? 0 };
}

describe("ProjectX sign-in", () => {
  it("signs in with the username and API key, then reuses the token", async () => {
    const api = fakeApi();
    const rest = new ProjectXRest(config, api.fetcher);
    expect(await rest.getToken()).toBe("token-1");
    expect(await rest.getToken()).toBe("token-1");
    expect(api.count("/api/Auth/loginKey")).toBe(1);
    expect(api.calls[0].body).toEqual({ userName: "jane.trader", apiKey: "test-key-not-real" });
  });

  it("shares one sign-in between requests that arrive together", async () => {
    const api = fakeApi();
    const rest = new ProjectXRest(config, api.fetcher);
    await Promise.all([rest.getToken(), rest.getToken(), rest.activeContract("NQ")]);
    expect(api.count("/api/Auth/loginKey")).toBe(1);
  });

  it("renews the token before its 24 hours are up", async () => {
    const api = fakeApi();
    let now = 0;
    const rest = new ProjectXRest(config, api.fetcher, () => now);
    await rest.getToken();
    now = 22 * 3600_000;
    expect(await rest.getToken()).toBe("token-1");
    now = 23.5 * 3600_000;
    expect(await rest.getToken()).toBe("token-2");
  });

  it("explains a rejected sign-in, which arrives as HTTP 200", async () => {
    const api = fakeApi({ "/api/Auth/loginKey": () => ({ token: null, success: false, errorCode: 3 }) });
    const rest = new ProjectXRest(config, api.fetcher);
    const error = await rest.getToken().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProjectXError);
    expect((error as ProjectXError).auth).toBe(true);
    expect((error as ProjectXError).message).toMatch(/rejected.*error code 3.*username and API key/);
  });

  it("signs in again, once, when a request is answered 401", async () => {
    const api = fakeApi({
      "/api/Contract/available": (_body, call) =>
        call === 1
          ? new Response("", { status: 401 })
          : { contracts: CONTRACTS, success: true },
    });
    const rest = new ProjectXRest(config, api.fetcher);
    expect((await rest.activeContract("NQ")).id).toBe("CON.F.US.ENQ.Z26");
    expect(api.count("/api/Auth/loginKey")).toBe(2);
    expect(api.calls.at(-1)?.authorization).toBe("Bearer token-2");
  });

  it("reports rate limiting in plain words", async () => {
    const api = fakeApi({ "/api/Contract/available": () => new Response("", { status: 429 }) });
    await expect(new ProjectXRest(config, api.fetcher).activeContract("NQ")).rejects.toThrow(/rate-limiting/);
  });

  it("never puts the API key in a URL or a header", async () => {
    const api = fakeApi();
    const rest = new ProjectXRest(config, api.fetcher);
    await rest.activeContract("NQ");
    for (const call of api.calls) {
      expect(call.path).not.toContain(config.apiKey);
      expect(call.authorization ?? "").not.toContain(config.apiKey);
    }
  });
});

describe("ProjectX contracts", () => {
  it("picks the contract that is currently trading", async () => {
    const rest = new ProjectXRest(config, fakeApi().fetcher);
    expect((await rest.activeContract("NQ")).name).toBe("NQZ6");
    expect((await rest.activeContract("ES")).name).toBe("ESZ6");
  });

  it("does not confuse NQ with MNQ", async () => {
    const rest = new ProjectXRest(config, fakeApi().fetcher);
    expect((await rest.activeContract("MNQ")).id).toBe("CON.F.US.MNQ.Z26");
    expect((await rest.activeContract("NQ")).id).toBe("CON.F.US.ENQ.Z26");
  });

  it("falls back to search, then says so when a symbol is not offered", async () => {
    const api = fakeApi({ "/api/Contract/search": () => ({ contracts: [], success: true }) });
    const rest = new ProjectXRest(config, api.fetcher);
    await expect(rest.activeContract("GC")).rejects.toThrow("no tradable contract for GC");
    expect(api.calls.at(-1)?.body).toEqual({ searchText: "GC", live: false });
  });

  it("asks for the contract list once an hour at most", async () => {
    const api = fakeApi();
    const rest = new ProjectXRest(config, api.fetcher);
    await rest.activeContract("NQ");
    await rest.activeContract("ES");
    expect(api.count("/api/Contract/available")).toBe(1);
  });
});

/** Requests for chart bars, leaving out the daily ones used to find contract rolls */
const chartRequests = (calls: Call[]) =>
  calls.filter((c) => c.path === "/api/History/retrieveBars" && c.body.unit !== 4);

describe("ProjectX history", () => {
  const raw = (time: number, close: number, volume = 10): RawBar => ({
    t: new Date(time * 1000).toISOString().replace("Z", "+00:00"),
    o: close - 1,
    h: close + 2,
    l: close - 2,
    c: close,
    v: volume,
  });

  it("converts a bar to the app's format", () => {
    expect(toBar(raw(et(29, 9, 30), 7_750))).toEqual({
      time: et(29, 9, 30),
      open: 7_749,
      high: 7_752,
      low: 7_748,
      close: 7_750,
      volume: 10,
    });
    expect(toBar({ ...raw(0, 1), t: "garbage" })).toBeNull();
  });

  it("returns bars oldest first whatever order they arrive in", async () => {
    const api = fakeApi({
      "/api/History/retrieveBars": () => ({
        bars: [raw(et(29, 9, 40), 3), raw(et(29, 9, 30), 1), raw(et(29, 9, 35), 2)],
        success: true,
      }),
    });
    const rest = new ProjectXRest(config, api.fetcher);
    const bars = await rest.retrieveBars({
      contractId: "CON.F.US.ENQ.Z26",
      start: new Date(0),
      end: new Date(1),
      unit: "minute",
      unitNumber: 5,
      includePartialBar: true,
    });
    expect(bars.map((b) => b.c)).toEqual([1, 2, 3]);
  });

  it("lets a chart's history request go before the archive's, and keeps most of the limit for charts", async () => {
    let now = 1_000_000;
    const sent: { contract: unknown; at: number }[] = [];
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        sent.push({ contract: body.contractId, at: now });
        return { bars: [], success: true };
      },
    });
    const rest = new ProjectXRest(config, api.fetcher, () => now, async (ms) => {
      now += ms;
    });
    await rest.getToken();
    const ask = (contractId: string, background: boolean) =>
      rest.retrieveBars({ contractId, start: new Date(0), end: new Date(1), unit: "minute", unitNumber: 1, includePartialBar: false }, background);
    const start = now;
    const archive = Array.from({ length: 30 }, (_, i) => ask(`archive-${i}`, true));
    const chart = ask("chart", false);
    await Promise.all([...archive, chart]);
    const order = sent.map((s) => s.contract);
    // The archive's first 8 went at once; the chart came next, ahead of the archive's other 22
    expect(order.indexOf("chart")).toBe(8);
    expect(sent[8].at - start).toBeLessThan(1_000);
    // Those waited for the window to move on
    expect(sent[9].at - start).toBeGreaterThanOrEqual(30_000);
  });

  it("splits a long history into requests that fit the 20,000 bar cap", async () => {
    const api = fakeApi();
    const now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    await history.getBars("NQ", "1m");
    const requests = chartRequests(api.calls);
    // 61 days of minutes is 87,840; at 18,000 per request that is 5 requests
    expect(requests).toHaveLength(5);
    for (const request of requests) {
      const minutes =
        (Date.parse(String(request.body.endTime)) - Date.parse(String(request.body.startTime))) / 60_000;
      expect(minutes).toBeLessThanOrEqual(18_000);
      expect(request.body).toMatchObject({ contractId: "CON.F.US.ENQ.Z26", unit: 2, unitNumber: 1, live: false, limit: 20_000 });
    }
    // Windows meet end to start, and only the newest may include the forming bar
    requests.slice(1).forEach((request, i) => {
      expect(request.body.startTime).toBe(requests[i].body.endTime);
    });
    expect(requests.map((r) => r.body.includePartialBar)).toEqual([false, false, false, false, true]);
    expect(Date.parse(String(requests.at(-1)?.body.endTime))).toBe(now);
  });

  it("keeps one copy of a bar returned by two neighbouring requests", async () => {
    const edge = raw(et(20, 12), 5);
    let page = 0;
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) return { bars: [], success: true };
        page += 1;
        return {
          bars: page === 1 ? [raw(et(20, 11, 55), 4), edge] : page === 2 ? [edge, raw(et(20, 12, 5), 6)] : [],
          success: true,
        };
      },
    });
    const now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    const bars = await history.getBars("NQ", "1m");
    expect(bars.map((b) => b.close)).toEqual([4, 5, 6]);
  });

  it("builds daily bars from hourly ones, keyed by trade date", async () => {
    let page = 0;
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) return { bars: [], success: true };
        page += 1;
        return {
          bars:
            page === 1
              ? [
                  // 17:00 on the 28th still belongs to the 28th; 18:00 opens the 29th
                  { ...raw(et(28, 16), 100, 5), h: 110 },
                  raw(et(28, 18), 101, 7),
                  { ...raw(et(29, 9), 120, 9), l: 90 },
                ]
              : [],
          success: true,
        };
      },
    });
    const now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    const bars = await history.getBars("NQ", "1D");
    expect(chartRequests(api.calls)[0].body).toMatchObject({ unit: 3, unitNumber: 1 });
    expect(bars).toEqual([
      { time: Date.UTC(2026, 8, 28) / 1000, open: 99, high: 110, low: 98, close: 100, volume: 5 },
      { time: Date.UTC(2026, 8, 29) / 1000, open: 100, high: 122, low: 90, close: 120, volume: 16 },
    ]);
  });

  it("serves a reload from memory instead of asking ProjectX again: a preload for a minute, a chart for a moment", async () => {
    const api = fakeApi();
    let now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    await history.getBars("NQ", "5m");
    expect(history.asOf("NQ", "5m")).toBe(now);
    expect(history.asOf("NQ", "10m")).toBe(now);
    const after = api.count("/api/History/retrieveBars");
    now += 1_000;
    await history.getBars("NQ", "5m");
    await history.getBars("NQ", "5m", undefined, true);
    expect(api.count("/api/History/retrieveBars")).toBe(after);
    // A chart's own load, a few seconds on, is topped up first, so the page continues it from now
    now += 30_000;
    await history.getBars("NQ", "5m", undefined, true);
    expect(api.count("/api/History/retrieveBars")).toBe(after);
    await history.getBars("NQ", "5m");
    const topped = api.count("/api/History/retrieveBars");
    expect(topped).toBeGreaterThan(after);
    expect(history.asOf("NQ", "5m")).toBe(now);
    now += 60_000;
    await history.getBars("NQ", "5m", undefined, true);
    expect(api.count("/api/History/retrieveBars")).toBeGreaterThan(topped);
  });

  it("tops up a kept history with its newest bars instead of loading it all again", async () => {
    let version = 1;
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) return { bars: [], success: true };
        // The last two hours of whatever is asked for, five minutes apart
        const start = Date.parse(String(body.startTime)) / 1000;
        const end = Date.parse(String(body.endTime)) / 1000;
        const bars: RawBar[] = [];
        for (let t = Math.ceil(Math.max(start, end - 7_200) / 300) * 300; t < end; t += 300) bars.push(raw(t, version));
        return { bars, success: true };
      },
    });
    let now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    const first = await history.getBars("NQ", "5m");
    const loads = chartRequests(api.calls).length;
    version = 2;
    now += 10 * 60_000;
    const second = await history.getBars("NQ", "5m");
    const topUps = chartRequests(api.calls).slice(loads);
    // One request for the last few bars, not the 61 days a whole load asks for
    expect(topUps).toHaveLength(1);
    expect(Date.parse(String(topUps[0].body.endTime)) - Date.parse(String(topUps[0].body.startTime))).toBeLessThan(3_600_000);
    // Kept bars stay; from the first bar the top-up brought, its bars take over, two new ones at the end
    expect(second).toHaveLength(first.length + 2);
    expect(second[0]).toEqual(first[0]);
    expect(second.at(-1)).toMatchObject({ time: et(29, 14, 5), close: 2 });
    // A day away, it is loaded whole again
    now += 5_000 * 300_000;
    await history.getBars("NQ", "5m");
    expect(chartRequests(api.calls).at(-1)!.body.includePartialBar).toBe(true);
    expect(Date.parse(String(chartRequests(api.calls).at(-1)!.body.endTime)) - Date.parse(String(chartRequests(api.calls).at(-1)!.body.startTime))).toBeGreaterThan(3_600_000);
  });

  it("never makes a chart's load wait on one running in the background; a background ask joins a chart's", async () => {
    const api = fakeApi();
    const now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    const background = history.getBars("NQ", "5m", undefined, true);
    const chart = history.getBars("NQ", "5m");
    const joining = history.getBars("NQ", "5m", undefined, true);
    await Promise.all([background, chart, joining]);
    // Two loads of the same history (one 61-day request each), not one and not three
    expect(chartRequests(api.calls)).toHaveLength(2);
    // Each asked which contracts to read once: the chart's own lookup, not the background one's
    const lookups = api.calls.filter((c) => c.path === "/api/History/retrieveBars" && c.body.unit === 4);
    expect(lookups.length).toBe(2 * new Set(lookups.map((c) => c.body.contractId)).size);
  });

  it("starts from the history saved to disk after a restart, asking only for the bars since", async () => {
    const saved = new Map<string, Bar[]>();
    const tails = new Map<string, string | undefined>();
    const shelf: HistoryShelf = {
      read: async (symbol, timeframe) => {
        const bars = saved.get(`${symbol}-${timeframe}`);
        return bars ? { bars, tail: tails.get(`${symbol}-${timeframe}`) } : null;
      },
      write: async (symbol, timeframe, bars, tail) => {
        saved.set(`${symbol}-${timeframe}`, bars);
        tails.set(`${symbol}-${timeframe}`, tail);
      },
    };
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) return { bars: [], success: true };
        const start = Date.parse(String(body.startTime)) / 1000;
        const end = Date.parse(String(body.endTime)) / 1000;
        const bars: RawBar[] = [];
        for (let t = Math.ceil(Math.max(start, end - 7_200) / 300) * 300; t < end; t += 300) bars.push(raw(t, 1));
        return { bars, success: true };
      },
    });
    let now = et(29, 14) * 1000;
    const first = await new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now, shelf).getBars("NQ", "5m");
    // Saved as loaded
    expect(saved.get("NQ-5m")).toEqual(first);
    const loads = chartRequests(api.calls).length;

    // The server restarts 20 minutes later: what was saved, and one request for the bars since
    now += 20 * 60_000;
    const restarted = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now, shelf);
    const again = await restarted.getBars("NQ", "10m");
    const since = chartRequests(api.calls).slice(loads);
    expect(since).toHaveLength(1);
    // About an hour of bars, against the 61 days a whole load asks for
    expect(Date.parse(String(since[0].body.endTime)) - Date.parse(String(since[0].body.startTime))).toBeLessThan(2 * 3_600_000);
    expect(again.length).toBeGreaterThan(0);
    // The saved copy gains the new bars
    expect(saved.get("NQ-5m")!.at(-1)!.time).toBe(et(29, 14, 15));
  });

  it("fills in after a dropped connection from the kept history, timeframes of one market sharing one small request", async () => {
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) return { bars: [], success: true };
        const start = Date.parse(String(body.startTime)) / 1000;
        const end = Date.parse(String(body.endTime)) / 1000;
        const bars: RawBar[] = [];
        for (let t = Math.ceil(Math.max(start, end - 7_200) / 300) * 300; t < end; t += 300) bars.push(raw(t, 1));
        return { bars, success: true };
      },
    });
    let now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    await history.getBars("NQ", "5m");
    const loads = chartRequests(api.calls).length;
    now += 5 * 60_000;
    const tail5 = await history.getBars("NQ", "5m", 3);
    const tail10 = await history.getBars("NQ", "10m", 2);
    // 20m is built from 5m bars too (30m would come from 15m, its own history)
    const tail20 = await history.getBars("NQ", "20m", 1);
    expect(chartRequests(api.calls).length - loads).toBe(1);
    expect(tail5.map((b) => b.time)).toEqual([et(29, 13, 50), et(29, 13, 55), et(29, 14)]);
    expect(tail10.at(-1)!.time).toBe(et(29, 14));
    expect(tail20.at(-1)!.time).toBe(et(29, 14));
  });

  it("keeps history on disk in a form it reads back", async () => {
    const bars = [
      { time: et(29, 9, 30), open: 1, high: 3, low: 0.5, close: 2, volume: 10 },
      { time: et(29, 9, 35), open: 2, high: 2.5, low: 1.75, close: 2.25, volume: 4 },
    ];
    const shelf = diskShelf();
    expect(await shelf.read("NQ", "5m")).toBeNull();
    await shelf.write("NQ", "5m", bars);
    expect(await shelf.read("NQ", "5m")).toEqual({ bars });
    await shelf.write("NQ", "5m", bars, "CON.F.US.ENQ.Z26");
    expect(await shelf.read("NQ", "5m")).toEqual({ bars, tail: "CON.F.US.ENQ.Z26" });
  });

  it("reads each stretch of history from the contract that was the front month", async () => {
    const dailyBar = (date: string, volume: number): RawBar => ({ t: `${date}T00:00:00+00:00`, o: 1, h: 1, l: 1, c: 1, v: volume });
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit !== 4) return { bars: [], success: true };
        // Volumes as ProjectX reported them around the September 2026 roll
        if (body.contractId === "CON.F.US.ENQ.Z26") {
          return { bars: [dailyBar("2026-09-10", 8_928), dailyBar("2026-09-11", 33_346), dailyBar("2026-09-14", 341_924), dailyBar("2026-09-15", 380_822)], success: true };
        }
        if (body.contractId === "CON.F.US.ENQ.U26") {
          return { bars: [dailyBar("2026-09-10", 541_649), dailyBar("2026-09-11", 503_736), dailyBar("2026-09-14", 312_278), dailyBar("2026-09-15", 92_189)], success: true };
        }
        return { bars: [], success: true };
      },
    });
    const now = et(29, 14) * 1000;
    const history = new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now);
    await history.getBars("NQ", "5m");

    const requests = chartRequests(api.calls);
    const september = requests.filter((r) => r.body.contractId === "CON.F.US.ENQ.U26");
    const december = requests.filter((r) => r.body.contractId === "CON.F.US.ENQ.Z26");
    expect(september.length).toBeGreaterThan(0);
    expect(december.length).toBeGreaterThan(0);
    // The handover is the open of trade date 14 September: 18:00 New York on the 13th
    const handover = new Date(et(13, 18) * 1000).toISOString();
    expect(september.at(-1)?.body.endTime).toBe(handover);
    expect(december[0].body.startTime).toBe(handover);
    expect(requests.filter((r) => r.body.includePartialBar)).toHaveLength(1);
    expect(requests.at(-1)?.body).toMatchObject({ contractId: "CON.F.US.ENQ.Z26", includePartialBar: true });
  });

  it("reads a kept history again from the roll once the contract it ends on changes", async () => {
    const dailyBar = (date: string, volume: number): RawBar => ({ t: `${date}T00:00:00+00:00`, o: 1, h: 1, l: 1, c: 1, v: volume });
    const api = fakeApi({
      "/api/History/retrieveBars": (body) => {
        if (body.unit === 4) {
          // The new month takes over on trade date 29 September
          if (body.contractId === "CON.F.US.ENQ.Z26") return { bars: [dailyBar("2026-09-28", 10), dailyBar("2026-09-29", 900)], success: true };
          if (body.contractId === "CON.F.US.ENQ.U26") return { bars: [dailyBar("2026-09-28", 900), dailyBar("2026-09-29", 10)], success: true };
          return { bars: [], success: true };
        }
        const start = Date.parse(String(body.startTime)) / 1000;
        const end = Date.parse(String(body.endTime)) / 1000;
        const bars: RawBar[] = [];
        for (let t = Math.ceil(Math.max(start, et(28, 12)) / 300) * 300; t < end; t += 300) {
          bars.push(raw(t, body.contractId === "CON.F.US.ENQ.Z26" ? 2 : 1));
        }
        return { bars, success: true };
      },
    });
    // Kept from before the roll: September's prices to 13:40, read when September was the last stretch
    const old: Bar[] = [];
    for (let t = et(28, 12); t < et(29, 13, 45); t += 300) old.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 10 });
    const saved = new Map<string, { bars: Bar[]; tail?: string }>([["NQ-5m", { bars: old, tail: "CON.F.US.ENQ.U26" }]]);
    const shelf: HistoryShelf = {
      read: async (symbol, timeframe) => saved.get(`${symbol}-${timeframe}`) ?? null,
      write: async (symbol, timeframe, bars, tail) => {
        saved.set(`${symbol}-${timeframe}`, { bars, tail });
      },
    };
    const now = et(29, 14) * 1000;
    const bars = await new ProjectXHistory(new ProjectXRest(config, api.fetcher, () => now), () => now, shelf).getBars("NQ", "5m");
    // Trade date 29 September opens at 18:00 on the 28th: from there December's prices, before it September's
    expect(bars.filter((b) => b.time >= et(28, 18)).every((b) => b.close === 2)).toBe(true);
    expect(bars.filter((b) => b.time < et(28, 18)).every((b) => b.close === 1)).toBe(true);
    expect(bars.at(-1)!.time).toBe(et(29, 13, 55));
    // Only the bars since the roll were asked for again, not a whole load
    const asked = chartRequests(api.calls);
    expect(asked.every((r) => Date.parse(String(r.body.startTime)) > now - 3 * 86_400_000)).toBe(true);
    expect(saved.get("NQ-5m")!.tail).toBe("CON.F.US.ENQ.Z26");
  });

  it("waits instead of breaking the history rate limit", async () => {
    const api = fakeApi();
    let now = 0;
    const waits: number[] = [];
    const rest = new ProjectXRest(config, api.fetcher, () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    const request = { contractId: "CON.F.US.ENQ.Z26", start: new Date(0), end: new Date(1), unit: "minute" as const, unitNumber: 1, includePartialBar: false };
    await Promise.all(Array.from({ length: 45 }, () => rest.retrieveBars(request)));
    expect(api.count("/api/History/retrieveBars")).toBe(45);
    // 40 go out at once; the rest wait for the 30-second window to move on
    expect(waits.length).toBeGreaterThan(0);
    expect(now).toBeGreaterThanOrEqual(30_000);
  });

  it("tries again after being told it sent too many requests", async () => {
    const api = fakeApi({
      "/api/History/retrieveBars": (_body, call) =>
        call === 1 ? new Response("", { status: 429 }) : { bars: [], success: true },
    });
    const rest = new ProjectXRest(config, api.fetcher, Date.now, async () => {});
    await expect(
      rest.retrieveBars({ contractId: "x", start: new Date(0), end: new Date(1), unit: "minute", unitNumber: 1, includePartialBar: false }),
    ).resolves.toEqual([]);
    expect(api.count("/api/History/retrieveBars")).toBe(2);
  });
});

describe("staying under ProjectX's 200 requests a minute", () => {
  const readOnce = (rest: ProjectXRest) => rest.read("/api/Position/searchOpen", { accountId: 1 });

  function clocked(handlers: Parameters<typeof fakeApi>[0] = {}) {
    const api = fakeApi(handlers);
    let now = 0;
    const waits: number[] = [];
    const rest = new ProjectXRest(config, api.fetcher, () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    return { api, rest, waits, later: (ms: number) => (now += ms) };
  }

  it("stops reading at 140 a minute, so orders still have room", async () => {
    const { api, rest, later } = clocked();
    for (let i = 0; i < 140; i++) await readOnce(rest);
    await expect(readOnce(rest)).rejects.toMatchObject({ rateLimited: true });
    expect(api.count("/api/Position/searchOpen")).toBe(140);
    // An order still goes straight out
    await rest.trade("/api/Order/cancel", { accountId: 1, orderId: 7 });
    expect(api.count("/api/Order/cancel")).toBe(1);
    // A minute on, reads go again
    later(60_001);
    await readOnce(rest);
    expect(api.count("/api/Position/searchOpen")).toBe(141);
  });

  it("lets a read the trader's own action needs go past the polling, up to its own limit (16 Dec 2026)", async () => {
    const { api, rest } = clocked();
    for (let i = 0; i < 140; i++) await readOnce(rest);
    await expect(readOnce(rest)).rejects.toMatchObject({ rateLimited: true });
    await rest.read("/api/Position/searchOpen", { accountId: 1 }, true);
    expect(api.count("/api/Position/searchOpen")).toBe(141);
  });

  it("holds reads back for a moment after ProjectX says too many, but still sends orders", async () => {
    const { api, rest, later } = clocked({
      "/api/Order/searchOpen": (_body, call) => (call === 1 ? new Response("", { status: 429 }) : { orders: [], success: true }),
    });
    await expect(rest.read("/api/Order/searchOpen", { accountId: 1 })).rejects.toMatchObject({ rateLimited: true });
    await expect(readOnce(rest)).rejects.toMatchObject({ rateLimited: true });
    expect(api.count("/api/Position/searchOpen")).toBe(0);
    await rest.trade("/api/Order/modify", { accountId: 1, orderId: 7, stopPrice: 7690 });
    expect(api.count("/api/Order/modify")).toBe(1);
    later(10_001);
    await readOnce(rest);
    expect(api.count("/api/Position/searchOpen")).toBe(1);
  });

  it("sends an order again when ProjectX turned it away for too many requests", async () => {
    const { api, rest, waits } = clocked({
      "/api/Order/place": (_body, call) => (call < 3 ? new Response("", { status: 429 }) : { orderId: 42, success: true }),
    });
    await expect(rest.trade("/api/Order/place", { accountId: 1 })).resolves.toMatchObject({ orderId: 42 });
    expect(api.count("/api/Order/place")).toBe(3);
    expect(waits).toEqual([1_000, 2_000]);
  });

  it("gives up on an order after its retries, saying why", async () => {
    const { api, rest } = clocked({ "/api/Order/place": () => new Response("", { status: 429 }) });
    await expect(rest.trade("/api/Order/place", { accountId: 1 })).rejects.toThrow(/rate-limiting/);
    expect(api.count("/api/Order/place")).toBe(3);
  });

  it("counts chart history on its own limit, not this one", async () => {
    const { api, rest } = clocked();
    const request = { contractId: "CON.F.US.ENQ.Z26", start: new Date(0), end: new Date(1), unit: "minute" as const, unitNumber: 1, includePartialBar: false };
    for (let i = 0; i < 40; i++) await rest.retrieveBars(request);
    for (let i = 0; i < 140; i++) await readOnce(rest);
    expect(api.count("/api/Position/searchOpen")).toBe(140);
  });
});

describe("contract rolls", () => {
  const daily = (date: string, volume: number): RawBar => ({ t: `${date}T00:00:00+00:00`, o: 1, h: 1, l: 1, c: 1, v: volume });
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

  it("steps back through each product's own delivery months", () => {
    expect(previousContractId("CON.F.US.ENQ.Z26", "NQ")).toBe("CON.F.US.ENQ.U26");
    expect(previousContractId("CON.F.US.ENQ.H26", "NQ")).toBe("CON.F.US.ENQ.Z25");
    expect(previousContractId("CON.F.US.CLE.X26", "CL")).toBe("CON.F.US.CLE.V26");
    expect(previousContractId("CON.F.US.CLE.F26", "CL")).toBe("CON.F.US.CLE.Z25");
    expect(previousContractId("CON.F.US.GCE.Z26", "GC")).toBe("CON.F.US.GCE.V26");
    expect(previousContractId("CON.F.US.SIE.H26", "SI")).toBe("CON.F.US.SIE.Z25");
    expect(previousContractId("not a contract", "NQ")).toBeNull();
  });

  it("lists enough earlier contracts to cover the period", () => {
    expect(candidateContracts("CON.F.US.ENQ.Z26", "NQ", 70)).toEqual([
      "CON.F.US.ENQ.Z26",
      "CON.F.US.ENQ.U26",
      "CON.F.US.ENQ.M26",
    ]);
    expect(candidateContracts("CON.F.US.CLE.X26", "CL", 70)).toHaveLength(5);
  });

  it("hands over on the first day the newer contract trades more", () => {
    const segments = planSegments(
      ["Z26", "U26"],
      [
        [daily("2026-09-10", 8_928), daily("2026-09-11", 33_346), daily("2026-09-14", 341_924), daily("2026-09-15", 380_822)],
        [daily("2026-09-10", 541_649), daily("2026-09-11", 503_736), daily("2026-09-14", 312_278), daily("2026-09-15", 92_189)],
      ],
      day("2026-09-01"),
    );
    expect(segments).toEqual([
      { contractId: "U26", fromDay: day("2026-09-01"), toDay: day("2026-09-14") },
      { contractId: "Z26", fromDay: day("2026-09-14"), toDay: null },
    ]);
  });

  it("never goes back to an older contract", () => {
    const segments = planSegments(
      ["Z26", "U26"],
      [
        [daily("2026-09-14", 300), daily("2026-09-15", 10), daily("2026-09-16", 400)],
        [daily("2026-09-14", 200), daily("2026-09-15", 50), daily("2026-09-16", 5)],
      ],
      day("2026-09-14"),
    );
    expect(segments).toEqual([{ contractId: "Z26", fromDay: day("2026-09-14"), toDay: null }]);
  });

  it("skips a thinly traded month that was never the front", () => {
    // Gold: October trades, but December was already the front month
    const segments = planSegments(
      ["Z26", "V26", "Q26"],
      [
        [daily("2026-07-20", 900), daily("2026-07-30", 150_000), daily("2026-09-10", 180_000)],
        [daily("2026-07-20", 300), daily("2026-07-30", 7_000), daily("2026-09-10", 8_000)],
        [daily("2026-07-20", 170_000), daily("2026-07-30", 40_000)],
      ],
      day("2026-07-01"),
    );
    expect(segments.map((s) => s.contractId)).toEqual(["Q26", "Z26"]);
    expect(segments[0].toDay).toBe(day("2026-07-30"));
  });

  it("uses the active contract alone when there is nothing to compare", () => {
    expect(planSegments(["Z26", "U26"], [[], []], 100)).toEqual([
      { contractId: "Z26", fromDay: 100, toDay: null },
    ]);
  });

  it("hands over to the active contract once it trades 1% of the old month, while the old month still trades more", () => {
    // ProjectX's MNQ on 13 Dec 2026: H27 named active, Z26 still far ahead on volume
    const segments = planSegments(
      ["H27", "Z26"],
      [
        [daily("2026-12-09", 20_018), daily("2026-12-10", 33_264), daily("2026-12-11", 45_888), daily("2026-12-14", 263_408)],
        [daily("2026-12-09", 3_578_150), daily("2026-12-10", 4_175_960), daily("2026-12-11", 3_671_188), daily("2026-12-14", 312_131)],
      ],
      day("2026-12-01"),
    );
    expect(segments).toEqual([
      { contractId: "Z26", fromDay: day("2026-12-01"), toDay: day("2026-12-11") },
      { contractId: "H27", fromDay: day("2026-12-11"), toDay: null },
    ]);
  });

  it("hands over on today when the active contract has bars only today", () => {
    const segments = planSegments(
      ["H27", "Z26"],
      [[daily("2026-12-14", 500)], [daily("2026-12-11", 3_000_000), daily("2026-12-14", 312_131)]],
      day("2026-12-10"),
    );
    expect(segments.at(-1)).toEqual({ contractId: "H27", fromDay: day("2026-12-14"), toDay: null });
  });

  it("ends on the active contract even if an older one traded last", () => {
    const segments = planSegments(["Z26", "U26"], [[], [daily("2026-09-10", 500)]], day("2026-09-01"));
    expect(segments.at(-1)).toMatchObject({ contractId: "Z26", toDay: null });
  });
});

describe("ProjectX live trades", () => {
  it("reads a single trade", () => {
    expect(
      parseTrades("NQ", { symbolId: "F.US.ENQ", price: 30_650.25, timestamp: "2026-09-29T17:30:00.500Z", type: 0, volume: 2 }, 0),
    ).toEqual([{ symbol: "NQ", price: 30_650.25, size: 2, time: Date.parse("2026-09-29T17:30:00.500Z") / 1000, side: 1 }]);
  });

  it("keeps ProjectX's Buy or Sell mark as the trade's side", () => {
    const trades = parseTrades("NQ", [{ price: 1, volume: 1, type: 0 }, { price: 1, volume: 1, type: 1 }, { price: 1, volume: 1 }], 0);
    expect(trades.map((t) => t.side)).toEqual([1, -1, undefined]);
  });

  it("reads the best bid and ask, keeping the last known side of an event that carries only one", () => {
    const first = parseQuote("NQ", { bestBid: 30_650, bestAsk: 30_650.25, timestamp: "2026-09-29T17:30:00Z" }, undefined, 0);
    expect(first).toEqual({ symbol: "NQ", bid: 30_650, ask: 30_650.25, time: Date.parse("2026-09-29T17:30:00Z") / 1000 });
    expect(parseQuote("NQ", { bestAsk: 30_650.5 }, first!, 5_000)).toEqual({ symbol: "NQ", bid: 30_650, ask: 30_650.5, time: 5 });
    expect(parseQuote("NQ", { bestAsk: 30_650.5 }, undefined, 0)).toBeNull();
  });

  it("reads a batch of trades", () => {
    const trades = parseTrades(
      "NQ",
      [
        { price: 1, volume: 1, timestamp: "2026-09-29T17:30:00Z" },
        { price: 2, volume: 3, timestamp: "2026-09-29T17:30:01Z" },
      ],
      0,
    );
    expect(trades.map((t) => [t.price, t.size])).toEqual([[1, 1], [2, 3]]);
  });

  it("drops anything without a usable price and tolerates missing fields", () => {
    expect(parseTrades("NQ", [null, {}, { price: "30650" }, { price: Number.NaN }], 0)).toEqual([]);
    expect(parseTrades("NQ", { price: 5 }, 12_000)).toEqual([{ symbol: "NQ", price: 5, size: 0, time: 12 }]);
  });
});
