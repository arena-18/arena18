"use client";

import { useId } from "react";
import type { Fact } from "@/lib/journal/facts";
import { setIdeaNote } from "@/lib/journal/ideaNotes";
import { MISTAKES } from "@/lib/journal/mistakes";
import { useJournal } from "./journalContext";
import { Chip, NoteField } from "./parts";

/** What slipped, on a trade that broke the plan */
export function Slipped({ fact }: { fact: Fact }) {
  if (fact.kept !== false) return null;
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-muted">What slipped?</span>
      <div className="flex flex-wrap gap-1.5">
        {MISTAKES.map((name) => {
          const on = fact.slipped.includes(name);
          return (
            <Chip key={name} on={on} onPress={() => setIdeaNote(fact.idea.id, { kept: false, slipped: on ? fact.slipped.filter((s) => s !== name) : [...fact.slipped, name] })}>
              {name}
            </Chip>
          );
        })}
      </div>
    </div>
  );
}

/** The trader's own name for the setup: the ones used before a press away, or a new one typed */
export function SetupField({ fact }: { fact: Fact }) {
  const { setups } = useJournal();
  const id = useId();
  return (
    <label className="flex items-center gap-3 text-xs">
      <span className="text-muted">Setup</span>
      <input
        key={fact.idea.id}
        list={id}
        defaultValue={fact.setup ?? ""}
        maxLength={40}
        placeholder="Name it, if it has one"
        onBlur={(event) => {
          const name = event.target.value.trim();
          // The same name in other capitals is the same setup
          const same = setups.find((s) => s.toLowerCase() === name.toLowerCase());
          setIdeaNote(fact.idea.id, { setup: (same ?? name) || undefined });
        }}
        className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm outline-none! placeholder:text-muted focus:border-text"
      />
      <datalist id={id}>
        {setups.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </label>
  );
}

export function TradeNote({ fact }: { fact: Fact }) {
  return <NoteField key={fact.idea.id} value={fact.note} onSave={(note) => setIdeaNote(fact.idea.id, { note })} label="A line for later you" placeholder="A line for later you" />;
}
