"use client";

import { createPersistentStore } from "../persistentStore";
import { clampLosses, EVAL_LOSSES, FUNDED_LOSSES } from "./passOdds";

// How many full losses the trader sizes evaluations and funded accounts for (22 Dec 2026): read by the journal's Losing
// runs alone. It never changes, holds or warns of an order.

export type SizedStage = "evaluation" | "funded";

export const sizingStore = createPersistentStore<Record<SizedStage, number>>("sinktrades.journal.sizing.v1", { evaluation: EVAL_LOSSES, funded: FUNDED_LOSSES });

export const setLosses = (stage: SizedStage, losses: number): void => sizingStore.set((s) => ({ ...s, [stage]: clampLosses(losses) }));
