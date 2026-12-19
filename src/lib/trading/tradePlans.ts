"use client";

import { createPersistentStore } from "../persistentStore";
import type { TradePlan } from "./manageTrade";

/** What each market's trade was placed with, by market: its first stop (1R is measured to it) and auto break-even */
export const tradePlans = createPersistentStore<Record<string, TradePlan>>("sinktrades.trade.plans.v1", {});
