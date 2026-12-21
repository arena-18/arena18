"use client";

// What the Trade page shows while a trade is marked up for its share cards (markupSession.ts): who is being marked up
// and the buttons that save a card, on the replay's strip, and what was saved, in the panel.

import { dateText } from "@/lib/share/card";
import type { MarkupSession } from "./markupSession";

const quiet = "h-7 shrink-0 rounded-md border border-line px-2 font-medium hover:bg-surface-2 disabled:opacity-40";

/** Before the replay's controls: whose cards these are */
export function MarkupLead({ session }: { session: MarkupSession }) {
  const { trade } = session;
  return (
    <span className="flex min-w-0 items-center gap-2" title="What you draw here is kept for this trade's cards, apart from the market's own drawings">
      <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">Marking up</span>
      <span className="truncate text-muted">
        {trade.symbol} {trade.side} · {dateText(trade.entryTime)}
      </span>
    </span>
  );
}

/** After the replay's controls: the moment shown, Save card and Done */
export function MarkupTail(props: { stage: "before" | "in" | "out"; several: number; clean: boolean; onClean(clean: boolean): void; onEntry(): void; onAfter(): void; onSave(): void; onSaveAll(): void; onDone(): void }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={props.onEntry} aria-pressed={props.stage !== "out"} title="Every chart as it stood when the trade went in: nothing after the entry shows, and a card saved now ends there" className={`${quiet} ${props.stage !== "out" ? "bg-surface-2" : ""}`}>
        Entry
      </button>
      <button type="button" onClick={props.onAfter} aria-pressed={props.stage === "out"} title="Every chart with the whole trade on it" className={`${quiet} ${props.stage === "out" ? "bg-surface-2" : ""}`}>
        After
      </button>
      <button type="button" onClick={() => props.onClean(!props.clean)} aria-pressed={!props.clean} title="Your indicators on the charts while you mark up; off, the candles, the trade and what you draw" className={`${quiet} ${props.clean ? "" : "bg-surface-2"}`}>
        Indicators
      </button>
      <span className="mx-1 h-4 w-px bg-line" />
      {props.several > 1 && (
        <button type="button" onClick={props.onSaveAll} title={`A card for each of the ${props.several} charts on screen · ⇧⌘↵`} className={quiet}>
          Save all {props.several}
        </button>
      )}
      <button type="button" onClick={props.onSave} title="Save what the chart worked on shows as a card of this trade: its market, timeframe, the candles in view and what is drawn · ⌘↵" className="h-7 shrink-0 rounded-md bg-accent px-3 font-semibold text-accent-text hover:opacity-90">
        Save card
      </button>
      <button type="button" onClick={props.onDone} title="Back to the trade's cards in the share studio" className={quiet}>
        Done
      </button>
    </span>
  );
}

/** In the panel: how it works, the market's own lines brought in, and the cards saved so far */
export function MarkupPanel(props: { session: MarkupSession; symbol: string; said: string | null; onBring(): void; onRemove(id: string): void; onDone(): void }) {
  const { saved } = props.session;
  return (
    <div className="flex flex-col gap-3 p-3 text-xs">
      <div>
        <h2 className="text-sm font-semibold">Mark up for share cards</h2>
        <p className="mt-1 leading-relaxed text-muted">
          Switch markets and timeframes, draw, then Save card. Each save is a card of this trade: the chart worked on, as it shows. What you draw stays with this trade, not on your live chart.
        </p>
      </div>
      <button type="button" onClick={props.onBring} title={`Copies of ${props.symbol}'s own drawings from the live chart, for this trade's cards; the live ones stay as they are`} className={`${quiet} self-start`}>
        Bring in {props.symbol}&apos;s own lines
      </button>
      {props.said && (
        <p role="status" className="rounded-md bg-surface-2 px-2 py-1.5 text-muted">
          {props.said}
        </p>
      )}
      <div>
        <h3 className="font-medium">
          Saved this time <span className="font-normal text-muted">· {saved.length}</span>
        </h3>
        {saved.length === 0 ? (
          <p className="mt-1 text-muted">Nothing yet. ⌘↵ saves the chart worked on.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {saved.map((s, i) => (
              <li key={s.id} className="flex items-center gap-2 rounded-md border border-line px-2 py-1">
                <span className="tabular w-4 text-muted">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                <button type="button" onClick={() => props.onRemove(s.id)} aria-label={`Take off ${s.name}`} title="Take this card off again" className="text-muted hover:text-text">
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button type="button" onClick={props.onDone} className="h-8 rounded-md bg-accent px-3 text-xs font-semibold text-accent-text hover:opacity-90">
        Done · open the cards
      </button>
    </div>
  );
}
