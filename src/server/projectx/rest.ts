import type { ProjectXConfig } from "./config";

// Server only. The ProjectX Gateway REST API: sign-in, contracts, history.
// Reference: https://gateway.docs.projectx.com

/** Tokens last 24 hours; renew with room to spare */
const TOKEN_LIFETIME_MS = 23 * 60 * 60 * 1000;
const CONTRACT_CACHE_MS = 60 * 60 * 1000;
/** The API returns at most this many bars per request */
export const MAX_BARS_PER_REQUEST = 20_000;
/** ProjectX allows 50 history requests per 30 seconds; stay under it */
const HISTORY_REQUESTS_PER_WINDOW = 40;
const HISTORY_WINDOW_MS = 30_000;
/**
 * Of those, what background loads (the bar archive, preloaded timeframes) may
 * use, so a chart always finds room. Before this, the archive's run after each
 * start queued ahead of the charts, and a chart switching market waited half a
 * minute; with 20, a burst of background loads still took enough that the
 * charts' own loads after a restart waited 23 s (measured 1 Oct 2026).
 */
const BACKGROUND_PER_WINDOW = 8;
/** While only background loads wait, how often to look for a chart's request */
const BACKGROUND_LOOK_MS = 250;
const RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_WAIT_MS = 5_000;
/**
 * Everything else shares 200 requests a minute (ProjectX's rate limits page,
 * checked 30 Sep 2026). Reads stop well short of it, so orders always have
 * room; orders stop just short of it.
 */
const REQUEST_WINDOW_MS = 60_000;
const READ_LIMIT = 140;
/**
 * The reads a trader's own action needs (flatten, a moved stop, scaling out) go on past the others (16 Dec 2026, found on
 * a stand-in with the push feed down: the engine's polling had used the reads up, and a flatten cancelled an account's
 * stop and then could not read it to close the position)
 */
const ACTION_READ_LIMIT = 185;
const ORDER_LIMIT = 195;
/** After ProjectX answers "too many requests", reads hold off this long so its count can come down */
const COOL_DOWN_MS = 10_000;
/**
 * An order answered "too many requests" was turned away before it was
 * looked at, so it is sent again after these waits.
 */
const ORDER_RETRY_WAITS_MS = [1_000, 2_000];
const ORDER_PATHS = new Set(["/api/Order/place", "/api/Order/modify", "/api/Order/cancel"]);
const MONTH_CODES = "FGHJKMNQUVXZ";

export class ProjectXError extends Error {
  constructor(
    message: string,
    /** True when the cause is the sign-in, not the request */
    readonly auth = false,
    /** True when ProjectX answered "too many requests" */
    readonly rateLimited = false,
  ) {
    super(message);
  }
}

export interface Contract {
  id: string;
  name: string;
  description: string;
  tickSize: number;
  tickValue: number;
  activeContract: boolean;
  symbolId: string;
}

export interface RawBar {
  /** ISO timestamp of the bar's open */
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type BarUnit = "second" | "minute" | "hour" | "day";
const UNIT_CODES: Record<BarUnit, number> = { second: 1, minute: 2, hour: 3, day: 4 };

interface Envelope {
  success?: boolean;
  errorCode?: number;
  errorMessage?: string | null;
}

export type Fetcher = typeof fetch;
type Sleep = (ms: number) => Promise<void>;

export class ProjectXRest {
  private token: { value: string; issuedAt: number } | null = null;
  private signingIn: Promise<string> | null = null;
  private contracts: { list: Contract[]; loadedAt: number } | null = null;
  /** When each recent history request was sent */
  private historySent: number[] = [];
  /** History requests waiting for a turn, in the order they asked */
  private historyWaiting: { background: boolean; go: () => void }[] = [];
  private historyPumping = false;
  /** When each recent request of any other kind was sent */
  private sent: number[] = [];
  private coolUntil = 0;

  constructor(
    private readonly config: ProjectXConfig,
    private readonly fetcher: Fetcher = fetch,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /**
   * Resolves when another history request may be sent without breaking the
   * rate limit. Charts' requests go first, in order; background ones after,
   * within their share.
   */
  private historySlot(background = false): Promise<void> {
    const turn = new Promise<void>((go) => this.historyWaiting.push({ background, go }));
    void this.pumpHistory();
    return turn;
  }

  private async pumpHistory(): Promise<void> {
    if (this.historyPumping) return;
    this.historyPumping = true;
    try {
      while (this.historyWaiting.length) {
        const cutoff = this.now() - HISTORY_WINDOW_MS;
        this.historySent = this.historySent.filter((sentAt) => sentAt > cutoff);
        const chart = this.historyWaiting.findIndex((w) => !w.background);
        const limit = chart >= 0 ? HISTORY_REQUESTS_PER_WINDOW : BACKGROUND_PER_WINDOW;
        if (this.historySent.length < limit) {
          this.historySent.push(this.now());
          this.historyWaiting.splice(Math.max(chart, 0), 1)[0].go();
          continue;
        }
        // Until enough sent requests leave the window; a chart asking meanwhile is not kept waiting behind the archive
        const wait = this.historySent[this.historySent.length - limit] - cutoff + 50;
        await this.sleep(chart >= 0 ? wait : Math.min(wait, BACKGROUND_LOOK_MS));
      }
    } finally {
      this.historyPumping = false;
    }
  }

  private recent(): number {
    const cutoff = this.now() - REQUEST_WINDOW_MS;
    while (this.sent.length && this.sent[0] <= cutoff) this.sent.shift();
    return this.sent.length;
  }

  /**
   * A read goes out only when it leaves orders their room and ProjectX is
   * not cooling down; otherwise it is not sent, and the caller keeps what it
   * last saw and asks again later.
   */
  private readSlot(forAction: boolean): void {
    if (!forAction && this.now() < this.coolUntil) {
      throw new ProjectXError("ProjectX is rate-limiting requests. Try again in a moment.", false, true);
    }
    if (this.recent() >= (forAction ? ACTION_READ_LIMIT : READ_LIMIT)) {
      throw new ProjectXError("Holding back to stay under ProjectX's 200 requests a minute. Try again in a moment.", false, true);
    }
    this.sent.push(this.now());
  }

  /** An order waits (rarely, and briefly) only if it would break the limit itself. */
  private async orderSlot(): Promise<void> {
    while (this.recent() >= ORDER_LIMIT) await this.sleep(this.sent[0] + REQUEST_WINDOW_MS - this.now() + 20);
    this.sent.push(this.now());
  }

  /** A valid session token, signing in when there is none or it is about to expire. */
  async getToken(): Promise<string> {
    if (this.token && this.now() - this.token.issuedAt < TOKEN_LIFETIME_MS) {
      return this.token.value;
    }
    // Several requests arriving together share one sign-in
    this.signingIn ??= this.signIn().finally(() => {
      this.signingIn = null;
    });
    return this.signingIn;
  }

  /** Drops the session token (ProjectX logged the session out), so the next request or connection signs in again */
  forgetToken(): void {
    this.token = null;
  }

  private async signIn(): Promise<string> {
    const response = await this.fetcher(`${this.config.apiUrl}/api/Auth/loginKey`, {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "text/plain" },
      body: JSON.stringify({ userName: this.config.userName, apiKey: this.config.apiKey }),
    });
    if (!response.ok) {
      throw new ProjectXError(`Sign-in failed (HTTP ${response.status})`, true);
    }
    const body = (await response.json()) as Envelope & { token?: string };
    // A rejected sign-in still answers HTTP 200; the body says what happened
    if (!body.success || !body.token) {
      throw new ProjectXError(
        `Sign-in was rejected${body.errorMessage ? `: ${body.errorMessage}` : ` (error code ${body.errorCode ?? "unknown"})`}. Check the username and API key.`,
        true,
      );
    }
    this.token = { value: body.token, issuedAt: this.now() };
    return body.token;
  }

  private async post<T extends Envelope>(
    path: string,
    payload: unknown,
    retry = true,
    throwOnRefusal = true,
    forAction = false,
  ): Promise<T> {
    const token = await this.getToken();
    const history = path === "/api/History/retrieveBars";
    if (ORDER_PATHS.has(path)) await this.orderSlot();
    else if (!history) this.readSlot(forAction);
    const response = await this.fetcher(`${this.config.apiUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        accept: "text/plain",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (response.status === 401 && retry) {
      // The token was revoked or expired early: sign in again, once
      this.token = null;
      return this.post<T>(path, payload, false, throwOnRefusal, forAction);
    }
    if (response.status === 429) {
      if (!history) this.coolUntil = this.now() + COOL_DOWN_MS;
      throw new ProjectXError(
        "ProjectX is rate-limiting requests. Try again in a moment.",
        false,
        true,
      );
    }
    if (!response.ok) throw new ProjectXError(`${path} failed (HTTP ${response.status})`);
    const body = (await response.json()) as T;
    if (body.success === false && throwOnRefusal) {
      throw new ProjectXError(
        `${path} was refused${body.errorMessage ? `: ${body.errorMessage}` : ` (error code ${body.errorCode ?? "unknown"})`}`,
      );
    }
    return body;
  }

  /**
   * For the account endpoints that only look things up (search accounts,
   * positions, orders, trades). Order placement is deliberately not reachable
   * through here.
   */
  async read<T extends object>(
    path:
      | "/api/Account/search"
      | "/api/Position/searchOpen"
      | "/api/Order/searchOpen"
      | "/api/Order/search"
      | "/api/Trade/search",
    payload: unknown,
    /** Part of something the trader is doing now: goes ahead of the app's own polling, and is asked again if turned away */
    forAction = false,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.post<T & Envelope>(path, payload, true, true, forAction);
      } catch (error) {
        const limited = error instanceof ProjectXError && error.rateLimited;
        if (!forAction || !limited || attempt >= ORDER_RETRY_WAITS_MS.length) throw error;
        await this.sleep(ORDER_RETRY_WAITS_MS[attempt]);
      }
    }
  }

  /**
   * Sends, changes or cancels an order: the only three paths that trade, so
   * nothing else that does can be reached by accident. ProjectX's answer comes
   * back even when it refuses, so the caller can say why.
   */
  async trade<T extends object>(
    path: "/api/Order/place" | "/api/Order/modify" | "/api/Order/cancel",
    payload: unknown,
  ): Promise<T & Envelope> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.post<T & Envelope>(path, payload, true, false);
      } catch (error) {
        const limited = error instanceof ProjectXError && error.rateLimited;
        if (!limited || attempt >= ORDER_RETRY_WAITS_MS.length) throw error;
        await this.sleep(ORDER_RETRY_WAITS_MS[attempt]);
      }
    }
  }

  private async availableContracts(): Promise<Contract[]> {
    if (this.contracts && this.now() - this.contracts.loadedAt < CONTRACT_CACHE_MS) {
      return this.contracts.list;
    }
    const body = await this.post<Envelope & { contracts?: Contract[] }>("/api/Contract/available", {
      live: this.config.live,
    });
    this.contracts = { list: body.contracts ?? [], loadedAt: this.now() };
    return this.contracts.list;
  }

  /**
   * The contract currently trading for a root symbol such as "NQ". Matched on
   * the ticker (NQZ6 = NQ + month code + year) so "NQ" never picks up "MNQ".
   */
  async activeContract(symbol: string): Promise<Contract> {
    const ticker = new RegExp(`^${symbol}[${MONTH_CODES}]\\d{1,2}$`);
    const pick = (list: Contract[]) => {
      const matches = list.filter((contract) => ticker.test(contract.name));
      return matches.find((contract) => contract.activeContract) ?? matches[0];
    };
    let found = pick(await this.availableContracts());
    if (!found) {
      const body = await this.post<Envelope & { contracts?: Contract[] }>("/api/Contract/search", {
        searchText: symbol,
        live: this.config.live,
      });
      found = pick(body.contracts ?? []);
    }
    if (!found) throw new ProjectXError(`ProjectX has no tradable contract for ${symbol}`);
    return found;
  }

  /** Bars between two moments, oldest first. One request; at most 20,000 bars. `background` lets the charts go first. */
  async retrieveBars(
    request: {
      contractId: string;
      start: Date;
      end: Date;
      unit: BarUnit;
      unitNumber: number;
      includePartialBar: boolean;
    },
    background = false,
  ): Promise<RawBar[]> {
    const payload = {
      contractId: request.contractId,
      live: this.config.live,
      startTime: request.start.toISOString(),
      endTime: request.end.toISOString(),
      unit: UNIT_CODES[request.unit],
      unitNumber: request.unitNumber,
      limit: MAX_BARS_PER_REQUEST,
      includePartialBar: request.includePartialBar,
    };
    for (let attempt = 0; ; attempt++) {
      await this.historySlot(background);
      try {
        const body = await this.post<Envelope & { bars?: RawBar[] }>(
          "/api/History/retrieveBars",
          payload,
        );
        return [...(body.bars ?? [])].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
      } catch (error) {
        const limited = error instanceof ProjectXError && error.rateLimited;
        if (!limited || attempt >= RATE_LIMIT_RETRIES) throw error;
        await this.sleep(RATE_LIMIT_WAIT_MS);
      }
    }
  }
}
