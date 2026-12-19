import fs from "node:fs";
import path from "node:path";
import type { Idea } from "@/lib/risksync/types";
import type { IdeaStore } from "./engine";
import { dataFile } from "../dataDir";

// Server only. Risk-Sync trades are written to .data/risk-sync.json (ignored
// by git) after every change, so a restarted app picks up watching them.

const FILE = dataFile("risk-sync.json");
/** Finished trades beyond this many are dropped from the file */
const KEEP_FINISHED = 50;

export const fileStore: IdeaStore = {
  load() {
    try {
      const ideas = JSON.parse(fs.readFileSync(FILE, "utf8")) as Idea[];
      return Array.isArray(ideas) ? ideas : [];
    } catch {
      return [];
    }
  },
  save(ideas) {
    const live = ideas.filter((i) => i.status === "armed" || i.status === "active" || i.status === "closing");
    const finished = ideas.filter((i) => !live.includes(i)).slice(0, KEEP_FINISHED);
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    // Written beside it first, so a crash mid-write never leaves half a file
    const temporary = `${FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify([...live, ...finished], null, 2));
    fs.renameSync(temporary, FILE);
  },
};
