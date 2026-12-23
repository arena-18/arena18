"use client";

import { createPersistentStore } from "../persistentStore";
import type { Fact } from "./facts";

// The model the trader is counting trades of (22 Dec 2026): a name they give it once, and the moment it began. A
// changed model starts a count of its own, and the one before keeps its trades and its count.

export interface Model {
  id: string;
  name: string;
  /** Unix seconds: trades from here on are its own; 0 for the first, which has every trade before the second */
  from: number;
}

export const FIRST: Model = { id: "first", name: "Your model", from: 0 };

/** Oldest first; empty until the trader names one */
export const modelStore = createPersistentStore<{ models: Model[] }>("sinktrades.journal.models.v1", { models: [] });

const ONLY_FIRST: readonly Model[] = [FIRST];

export const modelsOf = (models: readonly Model[]): readonly Model[] => (models.length ? models : ONLY_FIRST);

/** A model's own trades: from its start to the next one's */
export function tradesOf(facts: readonly Fact[], models: readonly Model[], id: string): Fact[] {
  const at = models.findIndex((m) => m.id === id);
  const model = models[at];
  if (!model) return [];
  const until = models[at + 1]?.from ?? Infinity;
  return facts.filter((f) => f.idea.entryTime >= model.from && f.idea.entryTime < until);
}

/** The model trades count toward now */
export const currentModel = (models: readonly Model[]): Model => modelsOf(models)[modelsOf(models).length - 1];

const MOST = 40;
const clean = (name: string) => name.trim().slice(0, MOST);

export function renameModel(id: string, name: string): void {
  const next = clean(name);
  if (next) modelStore.set(({ models }) => ({ models: modelsOf(models).map((m) => (m.id === id ? { ...m, name: next } : m)) }));
}

/** Starts a count from now under a new name */
export function startModel(name: string, now = Math.floor(Date.now() / 1000)): void {
  const next = clean(name);
  if (next) modelStore.set(({ models }) => ({ models: [...modelsOf(models), { id: `model-${now.toString(36)}`, name: next, from: now }] }));
}

/** Takes back the newest count; its trades go back to the one before */
export const undoModel = (): void => modelStore.set(({ models }) => ({ models: models.length > 1 ? models.slice(0, -1) : models }));
