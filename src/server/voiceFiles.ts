import fs from "node:fs";
import path from "node:path";
import { dataFile } from "./dataDir";

// Server only. Voice takes for the Share Studio's replay (8 Dec 2026): what the trader said over a trade's replay, one
// file a take in .data/voice, as the browser recorded it. They stay on this computer; nothing is sent anywhere else.

const DIR = () => dataFile("voice");
/** What a browser's recorder gives, by the file's ending */
const TYPES: Record<string, string> = { webm: "audio/webm", mp4: "audio/mp4", ogg: "audio/ogg" };
/** The largest take kept: about half an hour as recorded */
export const MAX_VOICE_BYTES = 40 * 1024 * 1024;

const nameOf = (id: string) => Buffer.from(id, "utf8").toString("base64url");

function fileFor(id: string): string | null {
  const base = nameOf(id);
  try {
    const found = fs.readdirSync(DIR()).find((f) => f.slice(0, f.lastIndexOf(".")) === base && !f.endsWith(".tmp"));
    return found ? path.join(DIR(), found) : null;
  } catch {
    return null;
  }
}

export function readVoice(id: string): { bytes: Buffer; type: string } | null {
  const file = fileFor(id);
  if (!file) return null;
  const ext = file.slice(file.lastIndexOf(".") + 1);
  // The data folder is read at run time; nothing here belongs in the build's traced files
  return { bytes: fs.readFileSync(/*turbopackIgnore: true*/ file), type: TYPES[ext] ?? "application/octet-stream" };
}

/** Keeps a take under its id, replacing any there. Returns an error, or null. */
export function saveVoice(id: string, bytes: Buffer, type: string): string | null {
  const ext = Object.keys(TYPES).find((key) => type.split(";")[0].trim() === TYPES[key]);
  if (!ext) return "Not a recording this app keeps.";
  if (!id || id.length > 200) return "No trade to keep it with.";
  if (bytes.length === 0) return "The recording is empty.";
  if (bytes.length > MAX_VOICE_BYTES) return "That recording is too long.";
  fs.mkdirSync(DIR(), { recursive: true });
  removeVoice(id);
  const file = path.join(/*turbopackIgnore: true*/ DIR(), `${nameOf(id)}.${ext}`);
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
  return null;
}

export function removeVoice(id: string): void {
  const file = fileFor(id);
  if (file) fs.rmSync(file, { force: true });
}
