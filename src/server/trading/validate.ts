import { roundToTick } from "@/lib/market/symbols";
import { bracketProblem, snapBracket } from "@/lib/trading/checks";
import { MAX_LIVE_QTY, type LiveOrderRequest } from "@/lib/trading/live";

// Server only. Checks an order before it goes to a real broker. The browser
// checks too, but a request is never trusted just because a page sent it.

/** Why the order cannot be sent as asked, or null when it can. */
export function checkOrder(request: LiveOrderRequest, tickSize: number): string | null {
  if (request.side !== "buy" && request.side !== "sell") return "Choose buy or sell";
  if (!Number.isInteger(request.qty) || request.qty < 1 || request.qty > MAX_LIVE_QTY) {
    return `Quantity must be a whole number from 1 to ${MAX_LIVE_QTY}`;
  }
  if (request.type !== "market" && request.type !== "limit" && request.type !== "stop") {
    return "Unknown order type";
  }
  if (request.type !== "market" && !(typeof request.price === "number" && request.price > 0)) {
    return "Enter a price for this order";
  }
  const reference = entryReference(request, tickSize);
  if (!(reference > 0)) return "No price to measure the stop and target from";
  const bracket = snapBracket(
    { stopPrice: request.stopPrice, targetPrice: request.targetPrice },
    tickSize,
  );
  return bracketProblem(
    request.side,
    reference,
    bracket,
    request.type === "market" ? "the current price" : "the entry",
  );
}

/**
 * What the stop and target are measured from: a resting order's own price,
 * or for a market order the price the page saw when it was sent.
 */
export function entryReference(request: LiveOrderRequest, tickSize: number): number {
  const at = request.type === "market" ? request.reference : request.price;
  return typeof at === "number" && Number.isFinite(at) ? roundToTick(at, tickSize) : NaN;
}
