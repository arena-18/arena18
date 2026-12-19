import { cleanAutoBe } from "@/lib/risksync/manage";
import { cleanPassClose } from "@/lib/risksync/passLine";
import { SYMBOLS } from "@/lib/market/symbols";
import { RISK_STYLES, type RiskStyle } from "@/lib/risksync/sizing";
import { PLACEMENT_GAP, PLACEMENT_MAX, PLACEMENT_MIN, type AccountSettings, type Limits, type Placement, type Slot } from "@/lib/risksync/sizing";
import {
  GRADES,
  isPaperAccount,
  MOODS,
  TRADE_KINDS,
  type ArmRequest,
  type Grade,
  type Mood,
  type MoveBy,
  type ThoughtRequest,
  type TradePlan,
} from "@/lib/risksync/types";
import { paperAccounts, riskSync } from "@/server/risksync";
import { liveTradingOn, PRICES_SIMULATED, realPricesOn, refuseUnlessLocal, refuseUnlessOwnDevice, TRADING_OFF } from "@/server/trading/guard";
import { withToday } from "@/server/trading/dayStarts";
import type { TradeContext } from "@/lib/journal/context";

// Risk-Sync trades (the public edition's own setup, switched on in Settings; src/server/risksync).
//   GET  list, paper
//   POST arm, reprice {id, stop?, target?, by?}, move-entry {id, entry}, auto-be {id, atR?, ticks?}, cancel-unfilled {id},
//        flatten {id}, close-account {id, account}, close-at-pass {id, account, on, plan, stage, balance, buffer},
//        dismiss {id}, paper-reset,
//        think {id, text, mood?, price?, openPnl?, openR?}, unthink {id, thoughtId}, plan {id, grade?, thesis?}
// Only this computer may call these, and only this app's pages may change a
// trade (see guard.ts). Arming and moving levels need live trading switched
// on, except on paper accounts, which send no real orders; cancelling,
// flattening and auto break-even always work, since they only take risk off.

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ action: string }> };

const KNOWN_SYMBOLS = new Set(SYMBOLS.map((s) => s.symbol));

class BadRequest extends Error {}

/** Moves the trader can ask for; "auto" is the engine's own */
const MOVE_BY: MoveBy[] = ["hand", "be", "target"];

const number = (value: unknown, name: string): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new BadRequest(`Enter ${name}.`);
  return n;
};

/** Per-account risk, caps and loss limits a day, keeping only sensible numbers. */
function limitsFrom(value: unknown): Limits {
  const raw = (value && typeof value === "object" ? value : {}) as { accounts?: unknown; maxContracts?: unknown; lossLimit?: unknown };
  const accounts: Record<string, AccountSettings> = {};
  if (raw.accounts && typeof raw.accounts === "object") {
    for (const [key, settings] of Object.entries(raw.accounts as Record<string, { risk?: unknown; maxContracts?: unknown; lossLimit?: unknown }>)) {
      const risk = Number(settings?.risk);
      const max = Number(settings?.maxContracts);
      const loss = Number(settings?.lossLimit);
      accounts[key] = { ...(risk > 0 ? { risk } : {}), ...(max >= 1 ? { maxContracts: Math.floor(max) } : {}), ...(loss > 0 ? { lossLimit: loss } : {}) };
    }
  }
  const max = Number(raw.maxContracts);
  const loss = Number(raw.lossLimit);
  return { accounts, maxContracts: max >= 1 ? Math.floor(max) : null, ...(loss > 0 ? { lossLimit: loss } : {}) };
}

/** Where legs 2 and 3 go, when the trader placed them; within the same limits the chart keeps them to. */
function placementFrom(value: unknown): Placement | undefined {
  if (value === undefined || value === null) return undefined;
  const [second, third] = Array.isArray(value) && value.length === 2 ? value.map(Number) : [NaN, NaN];
  if (!(second >= PLACEMENT_MIN - 1e-9 && third <= PLACEMENT_MAX + 1e-9 && third - second >= PLACEMENT_GAP - 1e-9)) {
    throw new BadRequest("Legs 2 and 3 must sit in order between leg 1 and the stop.");
  }
  return [second, third];
}

function armRequest(body: Record<string, unknown>): ArmRequest {
  const symbol = String(body.symbol ?? "").toUpperCase();
  if (!KNOWN_SYMBOLS.has(symbol)) throw new BadRequest("Unknown symbol.");
  if (body.side !== "long" && body.side !== "short") throw new BadRequest("Choose long or short.");
  if (body.leaderType !== "market" && body.leaderType !== "limit" && body.leaderType !== "stop") {
    throw new BadRequest("Unknown entry type for leg 1.");
  }
  const slots = (Array.isArray(body.slots) ? body.slots : []).slice(0, 3).map((slot): Slot | null => {
    if (!slot || typeof slot !== "object") return null;
    const { primary, followers } = slot as { primary?: unknown; followers?: unknown };
    if (typeof primary !== "string" || !primary) return null;
    return { primary, followers: Array.isArray(followers) ? followers.filter((f): f is string => typeof f === "string" && f.length > 0) : [] };
  });
  return {
    symbol,
    side: body.side,
    leaderType: body.leaderType,
    entry: number(body.entry, "leg 1's entry"),
    stop: number(body.stop, "the stop"),
    target: body.target === null || body.target === undefined ? null : number(body.target, "the target"),
    riskPerAccount: number(body.riskPerAccount, "the risk per account"),
    buffer: Math.max(0, Number(body.buffer) || 0),
    slots,
    limits: limitsFrom(body.limits),
    placement: placementFrom(body.placement),
    // How the legs are sized and stopped (left out before 12 Oct 2026, so a live trade armed in another style ran as
    // building), and a target pinned at R from leg 1's fill
    ...(RISK_STYLES.includes(body.style as RiskStyle) && body.style !== "building" ? { style: body.style as RiskStyle } : {}),
    // Up to 30R: with every account's stop at leg 2's entry a 3R box is 9R of that stop (29 Oct 2026)
    ...(typeof body.targetR === "number" && body.targetR > 0 && body.targetR <= 30 ? { targetR: body.targetR } : {}),
    ...(body.wide === true ? { wide: true as const } : {}),
    // Minis where they fit (option C, 19 Oct 2026)
    ...(body.minis === true ? { minis: true } : {}),
    ...(cleanAutoBe(body.autoBe) ? { autoBe: cleanAutoBe(body.autoBe) } : {}),
    plan: planFrom(body.plan),
    ...(body.bias === 1 || body.bias === 0 || body.bias === -1 ? { bias: body.bias } : {}),
    ...(structureFrom(body.structure) ? { structure: structureFrom(body.structure) } : {}),
  };
}

/** What an idea was taken into, keeping only what is known: the red news nearest its arming */
function structureFrom(value: unknown): TradeContext | undefined {
  const news = (value as { news?: unknown } | null)?.news as Record<string, unknown> | undefined;
  if (!news || typeof news !== "object") return undefined;
  const side = (x: unknown) => {
    const v = x as { name?: unknown; minutes?: unknown } | undefined;
    return v && typeof v.name === "string" && typeof v.minutes === "number" && Number.isFinite(v.minutes) ? { name: v.name.slice(0, 80), minutes: Math.round(v.minutes) } : undefined;
  };
  const before = side(news.before);
  const after = side(news.after);
  return { news: { ...(before ? { before } : {}), ...(after ? { after } : {}), day: news.day === true } };
}

/** A trade's grade and why, keeping only a known grade and a line of text */
function planFrom(value: unknown): TradePlan | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as { grade?: unknown; thesis?: unknown; kind?: unknown };
  const grade = GRADES.find((g) => g === raw.grade) as Grade | undefined;
  const thesis = typeof raw.thesis === "string" ? raw.thesis.trim().slice(0, 2_000) : "";
  const kind = TRADE_KINDS.find((k) => k === raw.kind);
  return grade || thesis || kind ? { ...(grade ? { grade } : {}), ...(thesis ? { thesis } : {}), ...(kind ? { kind } : {}) } : undefined;
}

/** A thought and the moment it was written in, keeping only what makes sense */
function thoughtRequest(body: Record<string, unknown>): ThoughtRequest {
  const optional = (value: unknown) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));
  const mood = MOODS.find((m) => m === body.mood) as Mood | undefined;
  return {
    text: typeof body.text === "string" ? body.text : "",
    ...(mood ? { mood } : {}),
    price: optional(body.price),
    openPnl: optional(body.openPnl),
    openR: optional(body.openR),
  };
}

function failed(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ ok: false, error: message }, { status: error instanceof BadRequest ? 400 : 502 });
}

export async function GET(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessOwnDevice(request, false);
  if (refused) return refused;
  const { action } = await context.params;
  // `checked`: when each running trade's accounts were last read, with the server's clock now to measure it against
  if (action === "list") {
    const engine = riskSync();
    return Response.json({ ok: true, enabled: liveTradingOn(), ideas: engine.list(), checked: engine.checkedAt(), now: Date.now() });
  }
  if (action === "paper") {
    const paper = paperAccounts();
    // The chart's symbol, so a paper market order has a price the moment it is armed
    const symbol = new URL(request.url).searchParams.get("symbol")?.toUpperCase();
    if (symbol && KNOWN_SYMBOLS.has(symbol)) paper.warm(symbol);
    return Response.json({ ok: true, accounts: withToday(paper.accounts()), summary: paper.summary(), fills: paper.fills(), prices: paper.prices() });
  }
  return Response.json({ ok: false, error: "Not found" }, { status: 404 });
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const refused = refuseUnlessLocal(request, true);
  if (refused) return refused;
  const { action } = await context.params;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const engine = riskSync();
    const id = String(body.id ?? "");
    if (action === "arm") {
      const request = armRequest(body);
      const keys = request.slots.flatMap((slot) => (slot ? [slot.primary, ...slot.followers] : []));
      const paperOnly = keys.length > 0 && keys.every(isPaperAccount);
      if (!paperOnly && !liveTradingOn()) return Response.json({ ok: false, error: TRADING_OFF }, { status: 403 });
      if (!paperOnly && !realPricesOn()) return Response.json({ ok: false, error: PRICES_SIMULATED }, { status: 403 });
      return Response.json(await engine.arm(request));
    }
    if ((action === "reprice" || action === "move-entry") && !liveTradingOn() && !engine.list().find((i) => i.id === id)?.paper) {
      return Response.json({ ok: false, error: TRADING_OFF }, { status: 403 });
    }
    if (action === "reprice") {
      const by = MOVE_BY.find((b) => b === body.by) ?? "hand";
      return Response.json(
        await engine.reprice(
          id,
          {
            stop: body.stop === undefined ? undefined : number(body.stop, "the stop"),
            target: body.target === undefined ? undefined : number(body.target, "the target"),
          },
          by,
        ),
      );
    }
    if (action === "move-entry") return Response.json(await engine.moveEntry(id, number(body.entry, "leg 1's entry")));
    if (action === "auto-be") return Response.json(await engine.setAutoBe(id, cleanAutoBe(body) ?? null));
    if (action === "cancel-unfilled") return Response.json(await engine.cancelUnfilled(id));
    if (action === "flatten") return Response.json(await engine.flatten(id));
    if (action === "scale-out") return Response.json(await engine.scaleOut(id, body.part === "one" ? "one" : "half"));
    if (action === "close-account") return Response.json(await engine.closeAccount(id, String(body.account ?? "")));
    if (action === "close-at-pass") {
      const rule = body.on === false ? null : cleanPassClose(body);
      if (body.on !== false && !rule) return Response.json({ ok: false, error: "A plan, stage and balance are needed to close at the pass mark." });
      return Response.json(await engine.setPassClose(id, String(body.account ?? ""), rule));
    }
    if (action === "dismiss") return Response.json(await engine.dismiss(id));
    // Thoughts send no orders, so they work with live trading off
    if (action === "think") return Response.json(await engine.think(id, thoughtRequest(body)));
    if (action === "unthink") return Response.json(await engine.unthink(id, String(body.thoughtId ?? "")));
    if (action === "plan") return Response.json(await engine.setPlan(id, planFrom(body) ?? {}));
    if (action === "paper-reset") {
      if (engine.list().some((i) => i.paper && (i.status === "armed" || i.status === "active" || i.status === "closing"))) {
        return Response.json({ ok: false, error: "Flatten the running paper trades first." });
      }
      paperAccounts().reset();
      return Response.json({ ok: true });
    }
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  } catch (error) {
    return failed(error);
  }
}
