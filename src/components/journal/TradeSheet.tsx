"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { markupReturn } from "@/components/share/markupSession";
import { TradeNewsLine } from "@/components/chart/NewsParts";
import { ShareStudio } from "@/components/share/ShareStudio";
import { chartFocus } from "@/components/trade/chartFocus";
import { valueOf, type Fact } from "@/lib/journal/facts";
import { setIdeaNote } from "@/lib/journal/ideaNotes";
import { outcomeOf, type IdeaPart } from "@/lib/journal/ideas";
import { verdict } from "@/lib/journal/lookBack";
import { formatMoney } from "@/lib/journal/stats";
import { planKey, TARGETS } from "@/lib/journal/whatIf";
import { formatPrice, getSymbol } from "@/lib/market/symbols";
import { useJournal } from "./journalContext";
import { Chip, clockOf, dateOf, figure, plural, resultOf, toneOf } from "./parts";
import { SetupField, Slipped, TradeNote } from "./TradeAnswers";
import { TradeChart } from "./TradeChart";
import { TradePictures } from "./TradePictures";
import { useAims } from "./aimsStore";

// A trade opened from anywhere in the journal (17 Dec 2026): played back on its own candles, what the trader said about
// it, what other targets would have made, and how trades like it went. ← and → step through the list it came from.

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function TradeSheet({ fact, list, onStep, onClose }: { fact: Fact; list: readonly string[]; onStep(id: string): void; onClose(): void }) {
  const { seen, money, historyOf, simulated, today } = useJournal();
  const router = useRouter();
  // Back from marking the trade up on the chart (markupSession.ts): straight into its cards
  const [sharing, setSharing] = useState(() => markupReturn.peek() === fact.idea.id);
  useEffect(() => {
    if (markupReturn.peek() === fact.idea.id) markupReturn.done();
  }, [fact.idea.id]);
  const { idea } = fact;
  const info = getSymbol(idea.symbol);
  const result = resultOf(fact, money);
  const at = list.indexOf(idea.id);
  const before = list[at - 1];
  const after = list[at + 1];
  const last = fact.exits[fact.exits.length - 1];
  const one = useMemo(() => [fact], [fact]);
  const { aims, left } = useAims(one, historyOf, true);
  const played = aims[idea.id]?.plan === planKey(idea) ? aims[idea.id] : null;

  useEffect(() => {
    if (sharing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") return document.querySelectorAll('[role="dialog"]').length > 1 ? undefined : onClose();
      if (typing(event.target)) return;
      if (event.key === "ArrowLeft" && before) onStep(before);
      if (event.key === "ArrowRight" && after) onStep(after);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [before, after, onStep, onClose, sharing]);

  if (sharing)
    return (
      <ShareStudio
        trade={{
          id: idea.id,
          symbol: idea.symbol,
          side: idea.side,
          entryTime: idea.entryTime,
          exitTime: idea.exitTime,
          entry: idea.entry,
          exit: idea.exit,
          stop: idea.stop ?? null,
          target: idea.target ?? null,
          contracts: idea.contracts,
          pnl: idea.pnl,
          r: idea.r,
        }}
        legs={(idea.legs ?? []).map((l) => ({
          slot: l.slot,
          trade: { id: idea.id, symbol: idea.symbol, side: idea.side, entryTime: l.entryTime, exitTime: l.exitTime, entry: l.entry, exit: l.exit, stop: l.stop ?? null, target: l.target ?? null, contracts: l.contracts, pnl: l.pnl, r: l.r },
        }))}
        source={historyOf(idea)}
        simulated={simulated(idea)}
        onClose={() => setSharing(false)}
      />
    );
  const step = (to: string | undefined, name: string, sign: string) => (
    <button type="button" disabled={!to} onClick={() => to && onStep(to)} aria-label={name} title={`${name} · ${sign === "‹" ? "←" : "→"}`} className="grid h-8 w-8 place-items-center rounded-lg text-lg text-muted hover:bg-surface-2 hover:text-text disabled:opacity-30">
      {sign}
    </button>
  );
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 md:items-center md:p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={`${idea.symbol} ${idea.side}, ${dateOf(idea.date, today)}`} className="flex max-h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-line bg-bg shadow-2xl md:rounded-2xl">
        <div className="flex items-center gap-1 border-b border-line py-2 pl-5 pr-2">
          <span className="min-w-0 flex-1 truncate text-sm">
            <b className="font-semibold">
              {idea.symbol} {idea.side} {idea.contracts || ""}
            </b>{" "}
            <span className="text-muted">
              {dateOf(idea.date, today)}, {clockOf(idea.entryTime)} to {clockOf(last.time)}
            </span>
          </span>
          {list.length > 1 && step(before, "Trade before", "‹")}
          {list.length > 1 && step(after, "Trade after", "›")}
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-lg text-muted hover:bg-surface-2 hover:text-text">
            ×
          </button>
        </div>
        <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_21rem] md:overflow-hidden">
          <div className="flex min-w-0 flex-col md:min-h-0 md:overflow-y-auto">
            <div className="relative h-72 shrink-0 md:h-[26rem]">
              <TradeChart key={idea.id} fact={fact} auto />
              {simulated(idea) && <span className="absolute left-3 top-3 rounded bg-warn-bg px-1.5 py-0.5 text-[10px] font-semibold text-warn">SIMULATED PRICES</span>}
            </div>
            <div className="hidden flex-col gap-3 p-5 text-xs md:flex">
              <TradePictures keyOf={idea.pictures} />
            </div>
          </div>
          <div className="flex flex-col gap-5 border-t border-line p-5 text-sm md:min-h-0 md:overflow-y-auto md:border-l md:border-t-0">
            <div className="flex flex-col gap-1">
              <span className={`tabular font-mono text-4xl font-semibold ${toneOf(result.value)}`}>{result.text}</span>
              <span>{fact.kept === undefined ? "Did you keep your plan?" : verdict(fact.kept, outcomeOf(idea))}</span>
              <span className="tabular font-mono text-xs text-muted">
                {idea.r !== null && `${money ? figure(idea.r, false) : figure(idea.pnl, true)} · `}
                {formatPrice(idea.entry, info)} → {fact.exits.map((e) => formatPrice(e.price, info)).join(", ")}
              </span>
            </div>
            <div className="flex gap-1.5">
              {([true, false] as const).map((kept) => (
                <Chip key={String(kept)} on={fact.kept === kept} onPress={() => setIdeaNote(idea.id, { kept: fact.kept === kept ? undefined : kept })}>
                  {kept ? "Kept the plan" : "Broke it"}
                </Chip>
              ))}
            </div>
            <Slipped fact={fact} />
            <SetupField fact={fact} />
            <TradeNote fact={fact} />
            {idea.stop !== undefined && idea.r !== null && (
              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted">If you had left it for</span>
                {played ? (
                  <div className="grid grid-cols-4 gap-1.5">
                    {TARGETS.map((target) => {
                      const r = played.r[target];
                      return (
                        <div key={target} className="flex flex-col items-center gap-0.5 rounded-lg border border-line py-1.5 font-mono text-xs">
                          <span className="text-muted">{target}R</span>
                          <span className={`tabular font-semibold ${toneOf(r)}`}>{figure(r, false)}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted">{left ? "Playing it out…" : "Needs that day’s candles, once the day is over."}</p>
                )}
                {played && <p className="text-xs text-muted">{played.run < 0.05 ? "It never went your way." : `It went ${played.run.toFixed(1)}R your way before the stop or the close.`}</p>}
              </div>
            )}
            <Alike fact={fact} seen={seen} money={money} />
            {idea.parts && idea.parts.length > 0 && <IdeaParts parts={idea.parts} info={info} />}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              <TradeNewsLine at={idea.entryTime} />
            </div>
            <div className="flex flex-col gap-3 text-xs md:hidden">
              <TradePictures keyOf={idea.pictures} />
            </div>
            <div className="mt-auto flex gap-5 text-xs font-medium">
              <button type="button" className="hover:underline" title="Mark the trade up as clean cards for social media, and replay it as a short video" onClick={() => setSharing(true)}>
                Share
              </button>
              <button
                type="button"
                className="hover:underline"
                title="Opens the Trade page on this market, replaying from the minute the trade went in"
                onClick={() => {
                  chartFocus.set({ symbol: idea.symbol, at: idea.entryTime });
                  router.push("/");
                }}
              >
                View on chart →
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Trades of the same setup, else of the same market and side, around the same time of day */
function Alike({ fact, seen, money }: { fact: Fact; seen: readonly Fact[]; money: boolean }) {
  const late = (f: Fact) => f.minute >= 660 && f.minute < 1080;
  const like = seen.filter((f) => f.idea.id !== fact.idea.id && late(f) === late(fact) && (fact.setup ? f.setup === fact.setup : f.idea.symbol === fact.idea.symbol && f.idea.side === fact.idea.side));
  const values = like.flatMap((f) => valueOf(f, money) ?? []);
  if (values.length < 3) return null;
  const average = values.reduce((s, v) => s + v, 0) / values.length;
  const won = like.filter((f) => outcomeOf(f.idea) === "win").length;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted">
        {fact.setup ?? `${fact.idea.symbol} ${fact.idea.side}s`}, {late(fact) ? "after" : "before"} 11:00
      </span>
      <p>
        {plural(like.length, "other")} like it, {Math.round((won / like.length) * 100)}% won, <span className={`font-mono ${toneOf(average)}`}>{figure(average, money)}</span> a trade.
      </p>
    </div>
  );
}

/** An idea's accounts, leg by leg: each account's fill, exit and dollars, a copier's copy marked as one */
function IdeaParts({ parts, info }: { parts: IdeaPart[]; info: ReturnType<typeof getSymbol> }) {
  const price = (p: number | null) => (p === null ? "–" : formatPrice(p, info));
  const slots = [...new Set(parts.map((p) => p.slot))];
  // Every account in the one trade (copy trading with Risk-Sync off): no leg named
  const plain = slots.length === 1 && slots[0] === 1;
  return (
    <div className="flex flex-col gap-2" aria-label={plain ? "Accounts" : "Legs and accounts"}>
      <span className="text-muted">{plain ? "Accounts" : "Legs and accounts"}</span>
      {slots.map((slot) => {
        const leg = parts.filter((p) => p.slot === slot);
        const total = leg.reduce((sum, p) => sum + p.pnl, 0);
        return (
          <div key={slot} className="flex flex-col rounded-md border border-line">
            <div className="flex items-baseline justify-between border-b border-line px-2 py-1">
              <span className="font-semibold">{plain ? "All accounts" : `L${slot}`}</span>
              <span className={`tabular font-mono ${total > 0 ? "text-gain" : "text-calm"}`}>{formatMoney(total, true)}</span>
            </div>
            {leg.map((p) => (
              <div key={`${p.account}|${p.role}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-3 px-2 py-1">
                <span className="truncate">
                  {p.name}
                  {p.role === "copy" && <span className="text-muted"> · copy</span>}
                </span>
                <span className="tabular font-mono text-muted">
                  {p.contracts ?? "–"} · {price(p.entry)} → {price(p.exit)}
                </span>
                <span className={`tabular font-mono ${p.pnl > 0 ? "text-gain" : "text-calm"}`}>{formatMoney(p.pnl, true)}</span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
