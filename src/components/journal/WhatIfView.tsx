"use client";

import { useMemo } from "react";
import { NO_CHANGE, whatIf, type Change, type Line, type Target } from "@/lib/journal/whatIf";
import type { RuleSeed } from "@/lib/journal/rules";
import { rText } from "@/lib/journal/ideas";
import { useAims } from "./aimsStore";
import { useJournal } from "./journalContext";
import { BUTTON, Curve, plural, Segments } from "./parts";

// What if (17 Dec 2026): change one thing about every trade taken and see the same trades added up both ways, always in
// R, so a day traded at twice the size does not answer for the rest.

const r = (value: number) => rText(value).replace("-", "−");

const TARGET: readonly { value: Target | 0; name: string }[] = [
  { value: 0, name: "As traded" },
  { value: 1, name: "1R" },
  { value: 1.5, name: "1.5R" },
  { value: 2, name: "2R" },
  { value: 3, name: "3R" },
];
const LAST = [
  { value: 0, name: "Any time" },
  { value: 840, name: "14:00" },
  { value: 720, name: "12:00" },
  { value: 660, name: "11:00" },
  { value: 600, name: "10:00" },
];
const MAX = [
  { value: 0, name: "Any" },
  { value: 1, name: "1" },
  { value: 2, name: "2" },
  { value: 3, name: "3" },
];
const REST = [
  { value: 0, name: "No change" },
  { value: 20, name: "Wait 20 minutes" },
  { value: 1440, name: "Done for the day" },
];

export function WhatIfView({ change, onChange }: { change: Change; onChange(change: Change): void }) {
  const { seen, historyOf, makeRule, source } = useJournal();
  const { aims, left } = useAims(seen, historyOf, change.target !== null);
  const read = useMemo(() => whatIf(seen, change, aims), [seen, change, aims]);
  const changes = [change.target, change.last, change.max, change.rest].filter((v) => v !== null).length;
  const gap = read.changed.total - read.asTraded.total;
  const reading = change.target !== null && left > 0;
  const rule: RuleSeed | null =
    changes !== 1 || gap <= 0.05
      ? null
      : change.last !== null
        ? { kind: "last", value: change.last }
        : change.max !== null
          ? { kind: "max", value: change.max }
          : change.rest !== null
            ? change.rest >= 1440
              ? { kind: "losses", value: 1 }
              : { kind: "cool", value: change.rest }
            : null;
  const verdict =
    read.was.length === 0
      ? reading
        ? "Playing your trades…"
        : "No trades to play this on yet."
      : !changes
        ? "Pick a change above."
        : Math.abs(gap) < 0.05
          ? "No difference over these trades."
          : gap < 0
            ? `${r(gap)}. What you did was better.`
            : read.newest === null
              ? `${r(gap)} better, on too few trades to trust.`
              : read.newest
                ? `${r(gap)} better, and your newest third says the same.`
                : `${r(gap)} better in all, but not on your newest third. Don’t trust it yet.`;
  const set = (key: keyof Change, value: number) => onChange({ ...change, [key]: value === 0 ? null : value });
  const row = (name: string, read: (line: Line) => string, was: Line, now: Line) => (
    <tr key={name} className="border-b border-line last:border-b-0">
      <th scope="row" className="py-2 text-left font-normal text-muted">
        {name}
      </th>
      <td className="tabular py-2 text-right font-mono text-muted">{read(was)}</td>
      <td className="tabular py-2 text-right font-mono">{changes ? read(now) : "–"}</td>
    </tr>
  );
  const option = (name: string, control: React.ReactNode) => (
    <div className="flex flex-col gap-1.5 sm:grid sm:grid-cols-[7rem_1fr] sm:items-center">
      <span className="text-xs text-muted">{name}</span>
      <div className="overflow-x-auto">{control}</div>
    </div>
  );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">What if you’d traded it differently?</h1>
        <p className="max-w-prose text-sm text-muted">Your own trades, played again on the minutes that followed each entry. Change one thing and watch the line.</p>
      </div>
      <div className="flex flex-col gap-3">
        {option("Target", <Segments label="Target" value={change.target ?? 0} options={TARGET} onPick={(v) => onChange({ ...change, target: v === 0 ? null : v })} />)}
        {option("Last entry", <Segments label="Last entry" value={change.last ?? 0} options={LAST} onPick={(v) => set("last", v)} />)}
        {option("Trades a day", <Segments label="Trades a day" value={change.max ?? 0} options={MAX} onPick={(v) => set("max", v)} />)}
        {option("After a loss", <Segments label="After a loss" value={change.rest ?? 0} options={REST} onPick={(v) => set("rest", v)} />)}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <p className="text-xl leading-snug" aria-live="polite">
          {verdict}
        </p>
        {rule && (
          <button type="button" className={BUTTON} onClick={() => makeRule(rule)}>
            Make it a rule
          </button>
        )}
        {changes > 0 && (
          <button type="button" className="text-xs text-muted underline-offset-2 hover:text-text hover:underline" onClick={() => onChange(NO_CHANGE)}>
            Start over
          </button>
        )}
      </div>
      {reading && <p className="text-xs text-muted">Reading the candles of {plural(left, "more trade")}. The numbers fill in as they come.</p>}
      {read.was.length > 1 && (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex gap-5 text-xs text-muted">
              <span className="flex items-center gap-2">
                <i className="h-0.5 w-4 bg-muted" />
                As you traded it
              </span>
              {changes > 0 && (
                <span className="flex items-center gap-2 text-text">
                  <i className="h-0.5 w-4 bg-text" />
                  With the change
                </span>
              )}
            </div>
            <Curve
              dates={read.dates}
              series={[
                { name: "As traded", values: read.was, ink: "muted" },
                ...(changes ? [{ name: "Changed", values: read.now, ink: "text" as const }] : []),
              ]}
              money={false}
              height={270}
            />
          </div>
          <table className="w-full max-w-lg text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th />
                <th scope="col" className="py-2 text-right font-normal">
                  As traded
                </th>
                <th scope="col" className="py-2 text-right font-normal">
                  With the change
                </th>
              </tr>
            </thead>
            <tbody>
              {[
                row("Result", (l) => r(l.total), read.asTraded, read.changed),
                row("A trade", (l) => (l.trades ? r(l.total / l.trades) : "–"), read.asTraded, read.changed),
                row("Won", (l) => (l.trades ? `${Math.round((l.wins / l.trades) * 100)}%` : "–"), read.asTraded, read.changed),
                row("Worst fall", (l) => r(l.fall).replace("+", ""), read.asTraded, read.changed),
                row("Trades", (l) => String(l.trades), read.asTraded, read.changed),
              ]}
            </tbody>
          </table>
        </>
      )}
      <div className="flex max-w-prose flex-col gap-1.5 text-xs text-muted">
        <p>Looking back always finds something. Change one thing, not four, and forward-test it before you size up.</p>
        {change.target !== null && <p>Played from your entry with your first stop left alone, out at the target, the stop or the 17:00 close. A minute that touched both counts as the stop. Fees are not counted.</p>}
        {(read.noStop > 0 || (read.noCandles > 0 && !reading)) && (
          <p>
            Left out of both sides:{" "}
            {[read.noStop > 0 ? `${plural(read.noStop, "trade")} with no stop to measure by` : "", read.noCandles > 0 && !reading ? `${plural(read.noCandles, "trade")} with no candles kept${source === "live" ? " for that day, or a day not over yet" : ""}` : ""].filter(Boolean).join(", ")}.
          </p>
        )}
      </div>
    </div>
  );
}
