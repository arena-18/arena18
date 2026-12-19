import { exitsOf, fitExits } from "@/lib/trading/exitFit";
import type { LiveResult, LiveState } from "@/lib/trading/live";
import type { AccountHandle } from ".";

// Server only. Taking contracts off a real position, and splitting its target (16 Dec 2026). Every step is checked
// against the broker itself, never a remembered picture: the contracts are closed at market, the position is read again
// until it shows them gone, then its stops and targets are cut to what is left (exitFit.ts). If cutting them fails the
// keeper (keeper.ts) goes on trying, with no page open.
//
// A stop and target that came with an entry cancel each other, so neither is ever taken down while it can be made
// smaller: cancelling the target would take the stop with it.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The closing order's fill is looked for this many times, this far apart */
const LOOKS = 12;
const LOOK_MS = 300;
/** Rounds of cutting and reading again before giving up */
const ROUNDS = 4;

const failed = (error: unknown): LiveResult => ({ ok: false, error: error instanceof Error ? error.message : "no answer" });
const held = (state: LiveState) => state.position?.qty ?? 0;

/** Cuts the position's stops and targets to its size, reading it again after each round; null once they fit */
export async function holdExitsToSize(handle: AccountHandle, symbol: string, stopAt: number | null = null, sleep = wait): Promise<string | null> {
  let problem: string | null = null;
  let stopPrice = stopAt;
  /** Orders the broker itself would not resize; one that only went unanswered is tried again, never replaced */
  const refused = new Set<string>();
  const stopOrder = (qty: number, size: number, price: number) =>
    handle.place({ account: handle.account.key, symbol, side: qty > 0 ? "sell" : "buy", qty: size, type: "stop", price, reference: price }).catch(failed);
  for (let round = 0; round < ROUNDS; round++) {
    if (round) await sleep(LOOK_MS * round);
    const state = await handle.state(symbol, true).catch(() => null);
    if (!state) {
      problem = "the account could not be read";
      continue;
    }
    const qty = held(state);
    // Flat: what is left is the keeper's (or the engine's) to clear, as it knows which orders were the trade's
    if (qty === 0) return null;
    const { stops } = exitsOf(state.orders, qty);
    stopPrice = stops.length ? stops.map((o) => o.price).sort((a, b) => Math.sign(qty) * (b - a))[0] : stopPrice;
    const fit = fitExits(state.orders, qty, stopPrice);
    if (!fit.changes.length && !fit.missing) return null;
    problem = null;
    // A stop that has gone is put back before anything else
    if (fit.missing) {
      const added = await stopOrder(qty, fit.missing.qty, fit.missing.price);
      if (!added.ok) problem = added.error;
    }
    for (const change of fit.changes) {
      const was = state.orders.find((o) => o.id === change.orderId)!;
      if (change.qty > 0 && !refused.has(change.orderId)) {
        let answered = true;
        const sized = await handle.modify(change.orderId, change.price, symbol, change.qty).catch((error: unknown) => {
          answered = false;
          return failed(error);
        });
        if (sized.ok) continue;
        problem = sized.error;
        // Replaced on the next round, and only if it is still working then
        if (answered && !sized.unanswered) refused.add(change.orderId);
        continue;
      }
      // Taken down, or put back at its new size where the broker will not resize it: its replacement goes in first
      if (change.qty > 0) {
        const again = await handle
          .place({ account: handle.account.key, symbol, side: was.side, qty: change.qty, type: was.type === "stop" ? "stop" : "limit", price: change.price, reference: change.price })
          .catch(failed);
        if (!again.ok) {
          problem = again.error;
          continue;
        }
      }
      const gone = await handle.cancel(change.orderId).catch(failed);
      if (!gone.ok) {
        problem = gone.error;
        continue;
      }
      // Cancelling one of a linked pair can take the other with it. A stop gone that way goes back at once; with no
      // answer it goes in all the same, as two stops for a moment are safer than none, and the next round trims them
      if (was.type !== "stop" && stopPrice !== null) {
        const now = await handle.state(symbol, true).catch(() => null);
        const left = now ? held(now) : qty;
        const covered = now ? exitsOf(now.orders, left || qty).stops.reduce((n, o) => n + o.qty, 0) : 0;
        if (left !== 0 && covered < Math.abs(left)) {
          const back = await stopOrder(left, Math.abs(left) - covered, stopPrice);
          if (!back.ok) problem = back.error;
        }
      }
    }
  }
  return problem ?? "the broker still shows them at their old size";
}

/** `qty` contracts closed at market and the stop and targets cut to what is left; all of them is Flatten's */
export async function scaleOut(handle: AccountHandle, symbol: string, qty: number, sleep = wait): Promise<LiveResult> {
  const before = await handle.state(symbol, true);
  const was = held(before);
  if (was === 0) return { ok: false, error: "There is no position to take contracts off." };
  if (!Number.isInteger(qty) || qty < 1) return { ok: false, error: "Choose how many contracts to take off." };
  if (qty >= Math.abs(was)) return { ok: false, error: `The position is ${Math.abs(was)}: use Flatten to close all of it.` };
  const { stops } = exitsOf(before.orders, was);
  const stopAt = stops.length ? stops.map((o) => o.price).sort((a, b) => Math.sign(was) * (b - a))[0] : null;
  const sent = await handle.closeSome(symbol, qty).catch(failed);
  if (!sent.ok) return sent;
  let now = was;
  for (let look = 0; look < LOOKS; look++) {
    now = held(await handle.state(symbol, true));
    if (Math.sign(now) !== Math.sign(was) || Math.abs(now) <= Math.abs(was) - qty) break;
    await sleep(LOOK_MS);
  }
  // Its stop filled in the same moment, so the closing order opened the other way: out of that at once
  if (now !== 0 && Math.sign(now) !== Math.sign(was)) {
    const out = await handle.flatten(symbol).catch(failed);
    return out.ok ? { ok: false, error: "Its stop filled in the same moment, so the account was closed flat." } : { ok: false, error: `The account turned the other way and could not be closed: ${out.error} Check it now.` };
  }
  if (Math.abs(now) > Math.abs(was) - qty) return { ok: false, error: `The close of ${qty} was sent but is not filled yet. Check the account before trying again.` };
  const problem = await holdExitsToSize(handle, symbol, stopAt, sleep).catch((error: unknown) => (error instanceof Error ? error.message : "no answer"));
  return problem ? { ok: false, error: `${qty} off, but its stop and target could not be cut to ${Math.abs(now)} yet (${problem}). The app keeps trying; check the account.` } : { ok: true };
}

/**
 * The target split in two. The target that came with the entry becomes the runner's, so the stop it is paired with stays
 * until the last contracts are out, and the nearer one goes in on its own once there is room for it.
 */
export async function splitExit(handle: AccountHandle, symbol: string, first: { qty: number; price: number }, runner: { qty: number; price: number }): Promise<LiveResult> {
  const state = await handle.state(symbol, true);
  const qty = held(state);
  if (Math.abs(qty) < 2) return { ok: false, error: qty === 0 ? "There is no position." : "One contract cannot be split." };
  if (first.qty < 1 || runner.qty < 1 || first.qty + runner.qty !== Math.abs(qty)) return { ok: false, error: "The position changed size; try again." };
  const { targets } = exitsOf(state.orders, qty);
  if (targets.length > 1) return { ok: false, error: "It already has more than one target: drag them instead." };
  const side = qty > 0 ? ("sell" as const) : ("buy" as const);
  const limit = (part: { qty: number; price: number }) =>
    handle.place({ account: handle.account.key, symbol, side, qty: part.qty, type: "limit", price: part.price, reference: part.price }).catch(failed);
  const far = targets.length ? await handle.modify(targets[0].id, runner.price, symbol, runner.qty).catch(failed) : await limit(runner);
  if (!far.ok) return far;
  const near = await limit(first);
  return near.ok ? near : { ok: false, error: `The runner's target is set, but the first was refused: ${near.error}` };
}
