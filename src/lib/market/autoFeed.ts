import { SIMULATED, setFeedStatus } from "./feedStatus";
import { RemoteFeed } from "./remoteFeed";
import { SimulatedFeed } from "./simFeed";
import type { Bar, BarsOptions, MarketDataFeed, Print, Quote, Timeframe, Unsubscribe } from "./types";

interface StatusReply {
  provider?: "sim" | "projectx";
  ready?: boolean;
  problem?: string;
}

/**
 * Asks the server which data feed is configured and hands every request to
 * it. When live data is configured but not working, this reports the problem
 * and shows nothing. It never quietly falls back to simulated prices.
 */
export class AutoFeed implements MarketDataFeed {
  readonly id = "auto";
  readonly label = "Market data";
  private resolved: MarketDataFeed | null = null;
  private readonly choosing: Promise<MarketDataFeed>;

  constructor(fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.choosing = this.choose(fetcher);
    // Failures surface where the data is asked for, not as an unhandled rejection
    this.choosing.catch(() => {});
  }

  get kind(): MarketDataFeed["kind"] {
    return this.resolved?.kind ?? "simulated";
  }

  private async choose(fetcher: typeof fetch): Promise<MarketDataFeed> {
    let reply: StatusReply;
    try {
      reply = (await (await fetcher("/api/feed/status")).json()) as StatusReply;
    } catch {
      const detail = "Could not reach the app's own server to find out which data feed to use.";
      setFeedStatus({ state: "problem", label: "Data problem", detail });
      throw new Error(detail);
    }
    if (reply.provider === "projectx") {
      if (!reply.ready) {
        const detail = reply.problem ?? "ProjectX is selected but not set up.";
        setFeedStatus({ state: "problem", label: "Data problem", detail });
        throw new Error(detail);
      }
      this.resolved = new RemoteFeed({ label: "ProjectX" });
      // Pages without a chart open no price stream, but the connection is still the live one
      setFeedStatus({
        state: "live",
        label: "Live · ProjectX",
        detail: "Real-time prices from ProjectX.",
      });
      return this.resolved;
    }
    setFeedStatus(SIMULATED);
    this.resolved = new SimulatedFeed();
    return this.resolved;
  }

  async getBars(symbol: string, timeframe: Timeframe, options?: BarsOptions): Promise<Bar[]> {
    return (await this.choosing).getBars(symbol, timeframe, options);
  }

  subscribeBars(symbol: string, timeframe: Timeframe, onBar: (bar: Bar) => void): Unsubscribe {
    return this.later((feed) => feed.subscribeBars(symbol, timeframe, onBar));
  }

  subscribeQuote(symbol: string, onQuote: (quote: Quote) => void): Unsubscribe {
    return this.later((feed) => feed.subscribeQuote(symbol, onQuote));
  }

  subscribePrints(symbol: string, onPrint: (print: Print) => void): Unsubscribe {
    return this.later((feed) => feed.subscribePrints?.(symbol, onPrint) ?? (() => {}));
  }

  /** Subscribes once the feed is known; the returned function cancels either way. */
  private later(subscribe: (feed: MarketDataFeed) => Unsubscribe): Unsubscribe {
    let stop: Unsubscribe | null = null;
    let cancelled = false;
    this.choosing
      .then((feed) => {
        if (!cancelled) stop = subscribe(feed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }
}
