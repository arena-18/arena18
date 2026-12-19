import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { Bar, Timeframe } from "@/lib/market/types";
import { dataFile } from "../dataDir";

// Server only. The chart history the server has loaded, kept on disk so a
// restart (each app update) starts from it and asks ProjectX only for the
// bars since, instead of loading every market whole again. One gzipped file
// per market and timeframe asked of ProjectX, .data/history/<SYMBOL>-<TF>.json.gz,
// each [time, open, high, low, close, volume] rows in time order. The last
// bar may have been forming when saved; the top-up after a restart asks for a
// few bars before it again, so it is put right.

export interface HistoryShelf {
  /** The bars, and the contract (and trade date) their newest stretch was read from, when saved with one */
  read(symbol: string, timeframe: Timeframe): Promise<{ bars: Bar[]; tail?: string } | null>;
  write(symbol: string, timeframe: Timeframe, bars: Bar[], tail?: string): Promise<void>;
}

type Row = [number, number, number, number, number, number];
const VERSION = 1;

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const fileOf = (symbol: string, timeframe: Timeframe) => dataFile("history", `${symbol}-${timeframe}.json.gz`);

export function diskShelf(): HistoryShelf {
  return {
    async read(symbol, timeframe) {
      try {
        const kept = JSON.parse((await gunzip(await fs.readFile(fileOf(symbol, timeframe)))).toString("utf8")) as { v?: number; rows?: Row[]; tail?: unknown };
        if (kept.v !== VERSION || !Array.isArray(kept.rows)) return null;
        const bars = kept.rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
        return typeof kept.tail === "string" ? { bars, tail: kept.tail } : { bars };
      } catch {
        // None kept yet, or unreadable: loaded whole as before
        return null;
      }
    },
    async write(symbol, timeframe, bars, tail) {
      const file = fileOf(symbol, timeframe);
      const rows: Row[] = bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(`${file}.tmp`, await gzip(JSON.stringify({ v: VERSION, rows, ...(tail ? { tail } : {}) })));
      await fs.rename(`${file}.tmp`, file);
    },
  };
}
