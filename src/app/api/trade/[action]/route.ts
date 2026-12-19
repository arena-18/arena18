import { SYMBOLS } from "@/lib/market/symbols";
import type { LiveOrderRequest } from "@/lib/trading/live";
import { lossLimitBlock } from "@/lib/trading/manageTrade";
import { ProjectXError } from "@/server/projectx/rest";
import { forgetBoard, orderBoard } from "@/server/trading/board";
import { withToday } from "@/server/trading/dayStarts";
import { liveTradingOn, PRICES_SIMULATED, realPricesOn, refuseUnlessLocal, TRADING_OFF } from "@/server/trading/guard";
import { keepAdd, keptPlan, lossLimit, patchKeptPlan, setKeptPlan, setLossLimit, startTradeKeeper } from "@/server/trading/keeper";
import { captureTradovateFills, forgetAccounts, liveAccounts, startFillCapture, tradableAccount, tradovate, TradingError } from "@/server/trading";
import { scaleOut, splitExit } from "@/server/trading/scaleOut";
import { checkProtect, patchFrom, planFrom } from "@/server/trading/orderChecks";
import { TradovateError } from "@/server/trading/tradovate/client";

// Real accounts: what they hold, and the orders the trader sends them.
//   GET  accounts, board (every account's positions and orders, every market), state?account=&symbol=, fills?account=&symbol=
//   POST tradovate-signin (opens a Chrome window at Tradovate's own sign-in page), tradovate-signout,
//        order, modify, reduce (part of a position off), split (its target in two), cancel, flatten, cancel-all (one symbol), flatten-all (whole account), manage (the trade's plan
//        for the server's keeper, and the day's loss limit)
// Only this computer may call these, and only this app's pages may change an account (see guard.ts). Nothing here
// sends an order without the trader clicking; the keeper (keeper.ts) only ever takes risk off.

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ action: string }> };

const KNOWN_SYMBOLS = new Set(SYMBOLS.map((s) => s.symbol));

function failed(error: unknown): Response {
  const known = error instanceof TradingError || error instanceof ProjectXError || error instanceof TradovateError;
  const detail = error instanceof Error ? error.message : String(error);
  // A broker's own refusal reads fine as it is; anything else is this app's fault and says so
  const message = known ? detail : `This app's server hit a problem (${detail}). Check the account before trying again.`;
  const signedOut = (error instanceof ProjectXError && error.auth) || (error instanceof TradovateError && error.signedOut);
  const status = error instanceof TradingError ? 400 : signedOut ? 401 : 502;
  return Response.json({ ok: false, error: message }, { status });
}

function symbolFrom(value: unknown): string {
  const symbol = String(value ?? "").toUpperCase();
  if (!KNOWN_SYMBOLS.has(symbol)) throw new TradingError(`Unknown symbol ${symbol || "(none)"}.`);
  return symbol;
}

export async function GET(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessLocal(request, false);
  if (refused) return refused;
  const { action } = await context.params;
  try {
    if (action === "accounts") {
      return Response.json({
        ok: true,
        enabled: liveTradingOn(),
        // With what each made since the 18:00 open, for the loss limit a day
        accounts: withToday(await liveAccounts(true)),
        tradovate: tradovate().sessionList(),
        lossLimit: lossLimit(),
      });
    }
    if (action === "board") return Response.json({ ok: true, ...(await orderBoard()) });
    if (action === "state") {
      const url = new URL(request.url);
      const key = url.searchParams.get("account") ?? "";
      const symbol = symbolFrom(url.searchParams.get("symbol"));
      const account = await tradableAccount(key);
      const kept = keptPlan(key, symbol);
      return Response.json({
        ok: true,
        state: await account.state(symbol),
        kept: kept
          ? { side: kept.side, firstStop: kept.firstStop, autoBe: kept.autoBe, beDone: kept.beDone, trail: kept.trail, placedAt: kept.placedAt, problem: kept.problem ?? null }
          : null,
      });
    }
    if (action === "fills") {
      const url = new URL(request.url);
      const account = await tradableAccount(url.searchParams.get("account") ?? "");
      return Response.json({ ok: true, fills: await account.fills(symbolFrom(url.searchParams.get("symbol"))) });
    }
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessLocal(request, true);
  if (refused) return refused;
  const { action } = await context.params;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    // The keeper only ever takes risk off, so its plans and the loss limit are kept with live trading off too
    if (action === "manage") {
      if (typeof body.lossLimit === "number") setLossLimit(body.lossLimit);
      if (typeof body.account === "string" && body.symbol !== undefined) {
        const symbol = symbolFrom(body.symbol);
        await tradableAccount(body.account);
        if (body.patch !== undefined) {
          if (!patchKeptPlan(body.account, symbol, patchFrom(body.patch))) return Response.json({ ok: false, error: "This app is not keeping a trade there." });
        } else {
          setKeptPlan(body.account, symbol, body.plan === null ? null : planFrom(body.plan, body.account, symbol));
        }
      }
      return Response.json({ ok: true });
    }

    // Lucid and Tradeify (8 Dec 2026): the trader signs in on Tradovate's own page in a Chrome window this opens, and the
    // server keeps the session it is handed, never the password (tradovate/signin.ts). Signing in only reads accounts,
    // so it works with live trading off
    if (action === "tradovate-signin") {
      const accounts = await tradovate().connect();
      forgetAccounts();
      forgetBoard();
      // Tradovate keeps only recent fills: save what it has now, and keep saving, for the journal
      startFillCapture();
      void captureTradovateFills().catch(() => undefined);
      return Response.json({ ok: true, accounts });
    }
    if (action === "tradovate-signout") {
      tradovate().signOut(String(body.session ?? ""));
      forgetAccounts();
      forgetBoard();
      return Response.json({ ok: true });
    }

    if (!liveTradingOn()) return Response.json({ ok: false, error: TRADING_OFF }, { status: 403 });
    const key = String(body.account ?? "");
    const account = await tradableAccount(key);
    // Anything sent from here on changes what the orders board shows
    forgetBoard();
    if (action === "order") {
      const symbol = symbolFrom(body.symbol);
      const order: LiveOrderRequest = {
        account: key,
        symbol,
        side: body.side as LiveOrderRequest["side"],
        qty: Number(body.qty),
        type: body.type as LiveOrderRequest["type"],
        price: typeof body.price === "number" ? body.price : undefined,
        reference: Number(body.reference),
        stopPrice: typeof body.stopPrice === "number" ? body.stopPrice : undefined,
        targetPrice: typeof body.targetPrice === "number" ? body.targetPrice : undefined,
      };
      if (body.protect === true) {
        await checkProtect(account, order);
      } else {
        // A new trade is planned on the chart, which must be showing the market
        if (!realPricesOn()) return Response.json({ ok: false, error: PRICES_SIMULATED }, { status: 403 });
        // A new trade waits for tomorrow once the day's loss limit is reached, read on the balance as it is now
        const now = (await liveAccounts(true)).find((a) => a.key === key) ?? account.account;
        const [withDay] = withToday([now]);
        const block = lossLimitBlock(withDay.today ?? 0, lossLimit());
        if (block) return Response.json({ ok: false, error: block });
      }
      const result = await account.place(order);
      if (result.ok) {
        const plan = planFrom(body.plan, key, symbol);
        if (plan) setKeptPlan(key, symbol, plan);
        else if (typeof body.addTo === "number") {
          // An add to the trade on: kept with it, or from now where the trade was placed elsewhere
          if (!keptPlan(key, symbol)) setKeptPlan(key, symbol, planFrom({ side: order.side === "buy" ? "long" : "short" }, key, symbol));
          keepAdd(key, symbol, { orderId: order.type === "market" ? null : (result.orderId ?? null), qty: body.addTo + order.qty, target: order.targetPrice ?? null });
        }
        // A stop or target added to a position placed elsewhere: the keeper clears it once the position is closed
        else if (body.protect === true && !keptPlan(key, symbol)) {
          setKeptPlan(key, symbol, planFrom({ side: order.side === "sell" ? "long" : "short" }, key, symbol));
        }
      }
      return Response.json(result);
    }
    if (action === "modify") {
      const price = Number(body.price);
      if (!Number.isFinite(price)) throw new TradingError("Enter a price.");
      return Response.json(await account.modify(String(body.orderId ?? ""), price, symbolFrom(body.symbol)));
    }
    // Part of the position off, or its target split: both only take risk off, and end with the stop the position's size
    if (action === "reduce") return Response.json(await scaleOut(account, symbolFrom(body.symbol), Number(body.qty)));
    if (action === "split") {
      const part = (value: unknown) => {
        const p = (value ?? {}) as { qty?: unknown; price?: unknown };
        if (!Number.isInteger(p.qty) || typeof p.price !== "number" || !(p.price > 0)) throw new TradingError("Choose the two targets.");
        return { qty: p.qty as number, price: p.price };
      };
      const symbol = symbolFrom(body.symbol);
      const result = await splitExit(account, symbol, part(body.first), part(body.runner));
      // The keeper cuts the stop as the first target fills, so the trade has to be one it keeps
      if (result.ok && !keptPlan(key, symbol)) {
        const { position } = await account.state(symbol, true);
        if (position) setKeptPlan(key, symbol, planFrom({ side: position.qty > 0 ? "long" : "short" }, key, symbol));
      }
      return Response.json(result);
    }
    if (action === "cancel") return Response.json(await account.cancel(String(body.orderId ?? "")));
    if (action === "flatten") return Response.json(await account.flatten(symbolFrom(body.symbol)));
    if (action === "cancel-all") return Response.json(await account.cancelAll(symbolFrom(body.symbol)));
    if (action === "flatten-all") return Response.json(await account.flattenAll());
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  } catch (error) {
    return failed(error);
  } finally {
    // The keeper starts with the first request after a restart too, for plans kept on disk
    startTradeKeeper();
  }
}
