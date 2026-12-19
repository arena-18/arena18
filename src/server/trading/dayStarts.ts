import fs from "node:fs";
import path from "node:path";
import { tradeDay } from "@/lib/market/time";
import { dayResult } from "@/lib/risksync/lossLimit";
import type { LiveAccount } from "@/lib/trading/live";
import { dataFile } from "../dataDir";

// Server only. Each account's balance at the start of the trading day (25 Oct 2026, for the loss limit a day,
// src/lib/risksync/lossLimit.ts): the first balance this server sees after the 18:00 open, for real and paper accounts,
// kept in .data/day-starts.json so an update's restart keeps it. An account first seen mid-day (a Tradovate login signed
// in late) counts from then.

const FILE = dataFile("day-starts.json");

interface DayStarts {
  day: number;
  balances: Record<string, number>;
}

const kept = globalThis as typeof globalThis & { __sinktradesDayStarts?: DayStarts };

function load(): DayStarts {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8")) as DayStarts;
    if (typeof data.day === "number" && data.balances && typeof data.balances === "object") return data;
  } catch {
    // No file yet
  }
  return { day: 0, balances: {} };
}

function save(data: DayStarts): void {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data));
  fs.renameSync(temporary, FILE);
}

/** Keeps the first balance seen today for each account, and returns today's starting balances by key */
export function noteDayStarts(accounts: readonly Pick<LiveAccount, "key" | "balance">[], now = Date.now()): Record<string, number> {
  const day = tradeDay(now / 1000);
  let data = (kept.__sinktradesDayStarts ??= load());
  if (data.day !== day) data = kept.__sinktradesDayStarts = { day, balances: {} };
  const fresh = accounts.filter((a) => typeof a.balance === "number" && data.balances[a.key] === undefined);
  if (fresh.length) {
    for (const a of fresh) data.balances[a.key] = a.balance as number;
    try {
      save(data);
    } catch (error) {
      console.error("Could not save the day's starting balances", error);
    }
  }
  return data.balances;
}

/** The accounts with what each made since the 18:00 open (`today`), noting any first seen */
export function withToday<T extends Pick<LiveAccount, "key" | "balance">>(accounts: readonly T[], now = Date.now()): (T & { today: number | null })[] {
  const starts = noteDayStarts(accounts, now);
  return accounts.map((a) => ({ ...a, today: dayResult(a.balance, starts[a.key]) }));
}
