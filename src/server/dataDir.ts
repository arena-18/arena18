import path from "node:path";

// Server only. Where this app keeps what it saves on the trader's computer:
// running Risk-Sync trades, paper accounts, Tradovate fills, and the
// browser's settings, journal and chart pictures. `.data/` in the app's folder
// (not in git), unless SINKTRADES_DATA_DIR points elsewhere, as it does for a
// test copy of the app so it never touches the real data.

export function dataDir(): string {
  const custom = process.env.SINKTRADES_DATA_DIR?.trim();
  return custom ? path.resolve(custom) : path.join(process.cwd(), ".data");
}

export function dataFile(...parts: string[]): string {
  return path.join(dataDir(), ...parts);
}
