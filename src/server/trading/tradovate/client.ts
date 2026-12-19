import type { TradovateGrant } from "./signin";

// Server only. Requests to Tradovate's REST API with an access token from the
// sign-in window. The token is renewed before it runs out; if Tradovate will
// not renew it, the trader has to sign in again.
// Reference: https://api.tradovate.com

export type TradovateEnv = "demo" | "live";

const HOSTS: Record<TradovateEnv, string> = {
  demo: "https://demo.tradovateapi.com/v1",
  live: "https://live.tradovateapi.com/v1",
};
const RENEW_BEFORE_MS = 15 * 60_000;
/** After Tradovate says "too many requests", send nothing for this long */
const COOL_DOWN_MS = 60_000;

export class TradovateError extends Error {
  constructor(
    message: string,
    /** True when the sign-in has run out and the trader must sign in again */
    readonly signedOut = false,
  ) {
    super(message);
  }
}

type Fetcher = typeof fetch;

export class TradovateClient {
  private renewing: Promise<void> | null = null;
  private quietUntil = 0;

  constructor(
    private grant: TradovateGrant,
    private readonly fetcher: Fetcher = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  get userId(): number | null {
    return this.grant.userId;
  }

  get userName(): string | null {
    return this.grant.userName;
  }

  /** What the sign-in's reply said the login still waits on (signin.ts `waiting`) */
  get waiting(): string[] {
    return this.grant.waiting ?? [];
  }

  get expiresAt(): number {
    return this.grant.expiresAt;
  }

  private async token(): Promise<string> {
    if (this.now() > this.grant.expiresAt - RENEW_BEFORE_MS) {
      this.renewing ??= this.renew().finally(() => {
        this.renewing = null;
      });
      await this.renewing;
    }
    return this.grant.accessToken;
  }

  private async renew(): Promise<void> {
    const stillValid = this.now() < this.grant.expiresAt;
    // The side that issued the token first; the other if that one will not
    const sides: TradovateEnv[] = this.grant.issuer === "demo" ? ["demo", "live"] : ["live", "demo"];
    for (const env of sides) {
      try {
        const response = await this.fetcher(`${this.hostFor(env)}/auth/renewAccessToken`, {
          headers: { Authorization: `Bearer ${this.grant.accessToken}`, Accept: "application/json" },
        });
        const body = response.ok ? ((await response.json()) as { accessToken?: string; expirationTime?: string }) : {};
        const expires = body.expirationTime ? Date.parse(body.expirationTime) : NaN;
        if (body.accessToken && Number.isFinite(expires)) {
          this.grant = { ...this.grant, accessToken: body.accessToken, expiresAt: expires };
          return;
        }
      } catch {
        // Try the other side; failing both, the old token is used while it lasts
      }
    }
    if (!stillValid) throw new TradovateError("The Tradovate sign-in has run out. Sign in again.", true);
  }

  async get<T>(env: TradovateEnv, path: string): Promise<T> {
    return this.call<T>(env, "GET", path);
  }

  async post<T>(env: TradovateEnv, path: string, body: unknown): Promise<T> {
    return this.call<T>(env, "POST", path, body);
  }

  /** The server for a side: the one the reply's apiHosts names, else the one the reply came from for its side, else the usual */
  private hostFor(env: TradovateEnv): string {
    return this.grant.hosts?.[env] ?? (this.grant.host && this.grant.issuer === env ? this.grant.host : HOSTS[env]);
  }

  private async call<T>(env: TradovateEnv, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const response = await this.send(env, method, path, body);
    // Tradovate answers 404, not 401, to a request carrying no token it can read: try the one its own page sent, once
    if (response.status === 404 && this.grant.pageToken) {
      const { token, host } = this.grant.pageToken;
      this.grant = { ...this.grant, accessToken: token, ...(host ? { host } : {}), pageToken: undefined };
      return this.read<T>(path, await this.send(env, method, path, body));
    }
    return this.read<T>(path, response);
  }

  private async send(env: TradovateEnv, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    if (this.now() < this.quietUntil) {
      throw new TradovateError("Tradovate asked for fewer requests. Waiting a minute before trying again.");
    }
    const token = await this.token();
    return this.fetcher(`${this.hostFor(env)}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async read<T>(path: string, response: Response): Promise<T> {
    if (response.status === 401) {
      throw new TradovateError(
        "Tradovate signed this session out, perhaps because the same login signed in somewhere else. Sign in again.",
        true,
      );
    }
    if (response.status === 429) {
      this.quietUntil = this.now() + COOL_DOWN_MS;
      throw new TradovateError("Tradovate asked for fewer requests. Waiting a minute before trying again.");
    }
    if (!response.ok) {
      // What Tradovate said, a line of it, so a refusal can be told apart
      const said = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160);
      if (response.status === 404 && !said) {
        // Its answer to a request with no token it can read, or one longer than its servers take (about 8,000 characters)
        throw new TradovateError(`the sign-in's token was not read on ${path} (HTTP 404)`);
      }
      throw new TradovateError(`Tradovate ${path} failed (HTTP ${response.status}${said ? `: ${said}` : ""})`);
    }
    const reply = (await response.json()) as T & { "p-ticket"?: string; errorText?: string };
    if (reply && typeof reply === "object" && "p-ticket" in reply) {
      this.quietUntil = this.now() + COOL_DOWN_MS;
      throw new TradovateError("Tradovate asked for fewer requests. Waiting a minute before trying again.");
    }
    return reply;
  }
}
