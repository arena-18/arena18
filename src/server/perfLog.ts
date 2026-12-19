import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./dataDir";

// Server only. The pages' stalls (src/lib/perfWatch.ts), a line each, in .data/perf/<New York date>.jsonl, so a slow
// trading session can be read back afterwards: when the page froze, for how long, and what of the app's own work ran
// then. Capped a day, as a runaway page must not fill the disk.

const MAX_DAY_BYTES = 5_000_000;
const day = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

export function appendStalls(lines: unknown[]): number {
  const dir = path.join(dataDir(), "perf");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${day()}.jsonl`);
  const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
  const text = lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
  if (size + text.length > MAX_DAY_BYTES) return 0;
  fs.appendFileSync(file, text);
  return lines.length;
}
