"use client";

import { createPersistentStore } from "../persistentStore";
import { sameRule, type Rule, type RuleSeed } from "./rules";
import { todayTradeDate } from "./days";

/** The trader's rules, made in the journal and checked on the Trade page */
export const rulesStore = createPersistentStore<{ rules: Rule[] }>("sinktrades.journal.rules.v1", { rules: [] });

/** Adds a rule, or changes how the same one already there is kept */
export function saveRule(seed: RuleSeed, stop: boolean): void {
  rulesStore.set(({ rules }) =>
    rules.some((r) => sameRule(r, seed))
      ? { rules: rules.map((r) => (sameRule(r, seed) ? { ...r, stop } : r)) }
      : { rules: [...rules, { ...seed, id: `rule-${Date.now().toString(36)}`, stop, since: todayTradeDate() } as Rule] },
  );
}

export const removeRule = (id: string): void => rulesStore.set(({ rules }) => ({ rules: rules.filter((r) => r.id !== id) }));
