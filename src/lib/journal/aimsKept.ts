"use client";

import { createPersistentStore } from "../persistentStore";
import type { Aims } from "./whatIf";

/** Each trade played to 1R, 1.5R, 2R and 3R (whatIf.ts), by its id */
export const aimsKept = createPersistentStore<Record<string, Aims>>("sinktrades.journal.aims.v1", {});
