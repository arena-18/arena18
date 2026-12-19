"use client";

import { createPersistentStore } from "../../persistentStore";
import { buildCustomPlan, CUSTOM_PREFIX, type CustomPlanInput } from "./customPlan";
import { setOwnPlans } from "./firms";
import type { PropPlan } from "./rules";

// The trader's own plans, kept with the app's saved data. Every lookup of a plan by id (firms.ts) reads them from here,
// so a run or an account set up on one finds its rules; a plan put away stays readable for those.

interface PlanBook {
  plans: CustomPlanInput[];
}

export const planStore = createPersistentStore<PlanBook>("sinktrades.plans.v1", { plans: [] });

let builtFrom: readonly CustomPlanInput[] | null = null;
let built: PropPlan[] = [];
const all = (): PropPlan[] => {
  const { plans } = planStore.get();
  if (plans !== builtFrom) {
    builtFrom = plans;
    built = plans.map(buildCustomPlan);
  }
  return built;
};
setOwnPlans(all);

/** The plans offered for a new run or account: those not put away */
export function offeredPlans(book: PlanBook): PropPlan[] {
  return book.plans.filter((p) => !p.hidden).map(buildCustomPlan);
}

export const newPlanId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const isCustomId = (id: string): boolean => id.startsWith(CUSTOM_PREFIX);

export function savePlan(input: CustomPlanInput): void {
  planStore.set((book) => ({ plans: book.plans.some((p) => p.id === input.id) ? book.plans.map((p) => (p.id === input.id ? input : p)) : [...book.plans, input] }));
}

/** Puts a plan away: kept for the runs and accounts on it, no longer offered */
export function hidePlan(id: string): void {
  planStore.set((book) => ({ plans: book.plans.map((p) => (p.id === id ? { ...p, hidden: true } : p)) }));
}
