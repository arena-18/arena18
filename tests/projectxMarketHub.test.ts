import { HubConnectionState, type HubConnection } from "@microsoft/signalr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketHub, REPLACED, RETAKE_AFTER_MS, SETTLED_MS, START_LIMIT_MS, STOP_GRACE_MS, restartDelay, type HubChange } from "@/server/projectx/hub";
import type { ProjectXConfig } from "@/server/projectx/config";

/** A stand-in for SignalR's connection: records what was asked of it and lets a test close it or push events */
class FakeConnection {
  state = HubConnectionState.Disconnected;
  invoked: [string, string][] = [];
  handlers = new Map<string, (...args: unknown[]) => void>();
  private closed: ((error?: Error) => void) | null = null;
  /** For a start told to finish "later": finishes it */
  release?: () => void;
  constructor(private readonly fails: boolean | "hangs" | "later" | "kicked") {}
  on(name: string, handler: (...args: unknown[]) => void) {
    this.handlers.set(name.toLowerCase(), handler);
  }
  stopped = false;
  private reconnecting: (() => void) | null = null;
  private reconnected: (() => void) | null = null;
  onreconnecting(handler: () => void) {
    this.reconnecting = handler;
  }
  onreconnected(handler: () => void) {
    this.reconnected = handler;
  }
  onclose(handler: (error?: Error) => void) {
    this.closed = handler;
  }
  /** SignalR dropping it and getting it back by itself */
  blip() {
    this.state = HubConnectionState.Reconnecting;
    this.reconnecting?.();
    this.state = HubConnectionState.Connected;
    this.reconnected?.();
  }
  async start() {
    if (this.fails === "hangs") return new Promise<void>(() => {});
    if (this.fails === "later") {
      return new Promise<void>((resolve) => {
        this.release = () => {
          this.state = HubConnectionState.Connected;
          resolve();
        };
      });
    }
    if (this.fails === true) throw new Error("refused");
    this.state = HubConnectionState.Connected;
  }
  async stop() {
    this.stopped = true;
    this.state = HubConnectionState.Disconnected;
  }
  async invoke(method: string, contractId: string) {
    this.invoked.push([method, contractId]);
    // ProjectX closing it as a market is subscribed (4 Dec 2026)
    if (this.fails === "kicked") {
      this.dropForGood();
      throw new Error("Invocation canceled due to the underlying connection being closed.");
    }
  }
  /** The server closing it for good, as ProjectX did at 01:03 ET on 30 Nov 2026 */
  dropForGood() {
    this.state = HubConnectionState.Disconnected;
    this.closed?.(new Error("Invocation canceled due to the underlying connection being closed."));
  }
}

const config = { rtcUrl: "https://rtc.example" } as ProjectXConfig;

function hubWith(failures: (boolean | "hangs" | "later" | "kicked")[], keepPrices = false) {
  const made: FakeConnection[] = [];
  const forgetToken = vi.fn();
  const hub = new MarketHub(
    config,
    async () => "token",
    async (symbol) => `CON.F.US.${symbol}.Z26`,
    forgetToken,
    () => {
      const connection = new FakeConnection(failures[made.length] ?? false);
      made.push(connection);
      return connection as unknown as HubConnection;
    },
    keepPrices,
  );
  return { hub, made, forgetToken };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the market hub", () => {
  it("starts again after ProjectX closes the connection for good, resubscribing every market", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([]);
    const changes: HubChange[] = [];
    hub.onChange((change) => changes.push(change));
    await hub.subscribe("MES", () => {});
    await hub.subscribe("MNQ", () => {});
    expect(hub.status().state).toBe("connected");

    made[0].dropForGood();
    expect(hub.status().state).toBe("failed");
    expect(changes).toEqual(["down"]);

    await vi.advanceTimersByTimeAsync(restartDelay(0));
    expect(made).toHaveLength(2);
    expect(hub.status().state).toBe("connected");
    expect(made[1].invoked).toEqual([
      ["SubscribeContractTrades", "CON.F.US.MES.Z26"],
      ["SubscribeContractTrades", "CON.F.US.MNQ.Z26"],
    ]);
    expect(changes).toEqual(["down", "back"]);
  });

  it("keeps trying, backing off, while ProjectX turns it away", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([false, true, true, false]);
    await hub.subscribe("MES", () => {});
    made[0].dropForGood();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(2);
    expect(hub.status().state).toBe("failed");
    // Each try waits longer: 2 s, then 4 s
    await vi.advanceTimersByTimeAsync(1_999);
    expect(made).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(made).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(made).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(made).toHaveLength(4);
    expect(hub.status().state).toBe("connected");
  });

  it("gives up on a start that never answers and tries again", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([false, "hangs", false]);
    await hub.subscribe("MES", () => {});
    made[0].dropForGood();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(2);
    expect(hub.status().state).toBe("connecting");
    // The second try's wait is 2 s
    await vi.advanceTimersByTimeAsync(START_LIMIT_MS + 2_000);
    expect(made).toHaveLength(3);
    expect(hub.status().state).toBe("connected");
    expect(made[2].invoked).toEqual([["SubscribeContractTrades", "CON.F.US.MES.Z26"]]);
  });

  it("does not open a second connection while one is reconnecting", async () => {
    const { hub, made } = hubWith([]);
    await hub.subscribe("MES", () => {});
    made[0].state = HubConnectionState.Reconnecting;
    await hub.subscribe("MNQ", () => {});
    expect(made).toHaveLength(1);
  });

  it("does not start again once nothing wants prices", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([]);
    const stop = await hub.subscribe("MES", () => {});
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made).toHaveLength(1);
    expect(hub.status().state).toBe("idle");
  });

  it("keeps the connection for a page opening its stream again", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([]);
    const stop = await hub.subscribe("MES", () => {});
    stop();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS / 2);
    await hub.subscribe("MES", () => {});
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS * 2);
    expect(made).toHaveLength(1);
    expect(made[0].stopped).toBe(false);
    expect(made[0].invoked.slice(-2)).toEqual([
      ["UnsubscribeContractTrades", "CON.F.US.MES.Z26"],
      ["SubscribeContractTrades", "CON.F.US.MES.Z26"],
    ]);
  });

  it("stops a connection it put away when it reconnects, and tells no page (2 Dec 2026)", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([]);
    const changes: HubChange[] = [];
    hub.onChange((change) => changes.push(change));
    const stop = await hub.subscribe("MES", () => {});
    stop();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    await hub.subscribe("MES", () => {});
    expect(made).toHaveLength(2);
    // The first, put away, coming back by itself as a stray would
    made[0].stopped = false;
    made[0].blip();
    expect(made[0].stopped).toBe(true);
    expect(changes).toEqual([]);
    expect(hub.status().state).toBe("connected");
  });

  it("does not take on a connection that finished starting after the last page left", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith(["later"]);
    const subscribing = hub.subscribe("MES", () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(made).toHaveLength(1);
    // The page leaves while the connection is still starting
    (hub as unknown as { subscriptions: Map<string, unknown> }).subscriptions.clear();
    made[0].release?.();
    await subscribing;
    expect(made[0].stopped).toBe(true);
    expect(hub.status().state).toBe("idle");
  });

  it("drops the session token when ProjectX logs the session out", async () => {
    const { hub, made, forgetToken } = hubWith([]);
    await hub.subscribe("MES", () => {});
    made[0].handlers.get("gatewaylogout")?.();
    expect(forgetToken).toHaveBeenCalledTimes(1);
  });

  it("tells pages nothing came back when ProjectX closes it as it subscribes, and backs off (4 Dec 2026)", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { hub, made } = hubWith([false, "kicked", "kicked", "kicked", false]);
    const changes: HubChange[] = [];
    hub.onChange((change) => changes.push(change));
    await hub.subscribe("MES", () => {});
    expect(hub.isUp()).toBe(true);
    made[0].dropForGood();
    // 1 s, 2 s, 4 s, 8 s: three kicked, then one that holds
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
    expect(made).toHaveLength(4);
    expect(changes).toEqual(["down"]);
    expect(hub.isUp()).toBe(false);
    expect(hub.status().error).toBe("Invocation canceled due to the underlying connection being closed.");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(made).toHaveLength(5);
    expect(changes).toEqual(["down", "back"]);
    expect(hub.isUp()).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("The market stream was closed"));
    // Up a while, the next drop starts again from 1 s
    await vi.advanceTimersByTimeAsync(SETTLED_MS);
    made[4].dropForGood();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(6);
    warn.mockRestore();
  });

  it("says so when another session takes the login's prices, and is live again once trades come (11 Dec 2026)", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([]);
    const changes: HubChange[] = [];
    hub.onChange((change) => changes.push(change));
    await hub.subscribe("MNQ", () => {});
    expect(hub.isUp()).toBe(true);

    made[0].handlers.get("gatewaymarketdatareplaced")?.();
    expect(hub.isUp()).toBe(false);
    expect(hub.status().error).toBe(REPLACED);
    expect(changes).toEqual(["down"]);
    // It does not fight for them unless told to keep them
    await vi.advanceTimersByTimeAsync(RETAKE_AFTER_MS + restartDelay(0) + 1_000);
    expect(made).toHaveLength(1);

    made[0].handlers.get("gatewaytrade")?.("CON.F.US.MNQ.Z26", [{ price: 26_000, volume: 1, timestamp: new Date().toISOString(), type: 0 }]);
    expect(hub.isUp()).toBe(true);
    expect(hub.status().error).toBeNull();
    expect(changes).toEqual(["down", "back"]);
  });

  it("takes the prices back with a new connection when set to keep them", async () => {
    vi.useFakeTimers();
    const { hub, made } = hubWith([], true);
    const changes: HubChange[] = [];
    hub.onChange((change) => changes.push(change));
    await hub.subscribe("MNQ", () => {});
    await hub.subscribe("MES", () => {});

    made[0].handlers.get("gatewaymarketdatareplaced")?.();
    expect(made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETAKE_AFTER_MS);
    expect(made[0].stopped).toBe(true);
    expect(changes).toEqual(["down"]);
    await vi.advanceTimersByTimeAsync(restartDelay(0));
    expect(made).toHaveLength(2);
    expect(made[1].invoked).toEqual([
      ["SubscribeContractTrades", "CON.F.US.MNQ.Z26"],
      ["SubscribeContractTrades", "CON.F.US.MES.Z26"],
    ]);
    expect(hub.isUp()).toBe(true);
    expect(changes).toEqual(["down", "back"]);
    // The old connection's notice, arriving late, starts nothing more
    made[0].handlers.get("gatewaymarketdatareplaced")?.();
    await vi.advanceTimersByTimeAsync(RETAKE_AFTER_MS + restartDelay(1));
    expect(made).toHaveLength(2);
  });

  it("backs off from 1 s to 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(restartDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  });
});
