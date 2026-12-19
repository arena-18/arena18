import { SYMBOLS } from "@/lib/market/symbols";
import { getProjectX } from "@/server/projectx";
import { feedProvider } from "@/server/projectx/config";
import type { LiveTrade } from "@/server/projectx/hub";
import { refuseUnlessOwnDevice } from "@/server/trading/guard";

// Live trades, pushed to the browser as server-sent events.
//   /api/feed/stream?symbols=NQ,ES,YM
// Events: "trades" (a batch, sent a few times a second), "hub" ({ up }: whether
// ProjectX's connection is delivering prices, sent once the markets are
// subscribed and when it drops), "problem" (a symbol could not be subscribed),
// and "beat" every 15s, which keeps the connection open through quiet markets and
// tells the page it is alive.

export const dynamic = "force-dynamic";

/** Trades are batched so a fast market does not mean thousands of messages a second */
const FLUSH_MS = 100;
const KEEP_ALIVE_MS = 15_000;

export async function GET(request: Request): Promise<Response> {
  // Prices and news are for this computer's pages (and the owner's own phone), like every other route
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  if (feedProvider() !== "projectx") {
    return Response.json({ error: "No live data feed is configured" }, { status: 404 });
  }
  const requested = (new URL(request.url).searchParams.get("symbols") ?? "").split(",");
  // Any of the markets this app knows. There was a cap of 12, but the charts keep
  // markets they have left for a few minutes, and switching through a few groups
  // went past it: the stream was turned away and every chart stopped updating.
  const symbols = SYMBOLS.map((s) => s.symbol).filter((symbol) => requested.includes(symbol));
  if (symbols.length === 0) {
    return Response.json({ error: "Ask for at least one known symbol" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      let pending: LiveTrade[] = [];
      const stops: (() => void)[] = [];

      const write = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };
      const event = (name: string, data: unknown) =>
        write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

      const flush = setInterval(() => {
        if (pending.length === 0) return;
        event("trades", pending);
        pending = [];
      }, FLUSH_MS);
      // An event rather than a comment, so the page can tell a quiet market from a dead stream
      const keepAlive = setInterval(() => event("beat", {}), KEEP_ALIVE_MS);

      function close() {
        if (!open) return;
        open = false;
        clearInterval(flush);
        clearInterval(keepAlive);
        for (const stop of stops) stop();
        try {
          controller.close();
        } catch {
          // Already closed by the browser going away
        }
      }
      request.signal.addEventListener("abort", close);

      write("retry: 2000\n\n");
      let hub;
      try {
        hub = getProjectX().hub;
      } catch (error) {
        event("problem", { message: error instanceof Error ? error.message : "Not configured" });
        close();
        return;
      }
      // The page is told when ProjectX's connection drops, and once it is back the stream is closed: the browser opens it
      // again by itself and fills in every chart's bars from the server, so the minutes missed meanwhile are not a gap
      stops.push(
        hub.onChange((change) => {
          if (change === "down") {
            event("hub", { up: false });
          } else {
            close();
          }
        }),
      );
      const subscribing = symbols.map((symbol) =>
        hub
          // With ProjectX's Buy or Sell mark (26 Oct 2026, for the chart's order flow: the forming candle's bubbles and delta)
          .subscribe(symbol, (trade) =>
            pending.push({ symbol: trade.symbol, price: trade.price, size: trade.size, time: trade.time, n: trade.n, ...(trade.side ? { side: trade.side } : {}) }),
          )
          .then((stop) => {
            // The browser may have left while the subscription was being set up
            if (open) stops.push(stop);
            else stop();
          })
          .catch((error: unknown) => {
            event("problem", {
              symbol,
              message: error instanceof Error ? error.message : "Could not subscribe",
            });
          }),
      );
      // The page says Live only once ProjectX's connection is up: a stream opening while it is down (4 Dec 2026, ProjectX
      // closing a connection as it subscribed) flashed Live before every drop
      const live = hub;
      void Promise.allSettled(subscribing).then(() => event("hub", { up: live.isUp() }));
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
