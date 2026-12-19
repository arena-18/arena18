import fs from "node:fs";
import path from "node:path";
import { dataFile } from "./dataDir";

// Server only. Chart pictures kept with journal trades, one file each in
// .data/screenshots, named from the trade's id. Pages send them as data URLs
// (what pasting, dropping or the old journal's backup gives) and read them
// back as ordinary images.

const DIR = () => dataFile("screenshots");
const TYPES: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** The largest picture kept: a 4K screenshot as PNG is well under this */
export const MAX_BYTES = 12 * 1024 * 1024;

const nameOf = (id: string) => Buffer.from(id, "utf8").toString("base64url");
const idOf = (name: string) => Buffer.from(name, "base64url").toString("utf8");

export function listScreenshots(): string[] {
  try {
    return fs
      .readdirSync(DIR())
      .filter((f) => !f.endsWith(".tmp"))
      .map((f) => idOf(f.slice(0, f.lastIndexOf("."))));
  } catch {
    return [];
  }
}

function fileFor(id: string): string | null {
  const base = nameOf(id);
  try {
    const found = fs.readdirSync(DIR()).find((f) => f.slice(0, f.lastIndexOf(".")) === base && !f.endsWith(".tmp"));
    return found ? path.join(DIR(), found) : null;
  } catch {
    return null;
  }
}

export function readScreenshot(id: string): { bytes: Buffer; type: string } | null {
  const file = fileFor(id);
  if (!file) return null;
  const ext = file.slice(file.lastIndexOf(".") + 1);
  // The data folder is read at run time; nothing here belongs in the build's traced files
  return { bytes: fs.readFileSync(/*turbopackIgnore: true*/ file), type: TYPES[ext] ?? "application/octet-stream" };
}

/** Saves a data URL as the trade's picture, replacing any it had. Returns an error, or null. */
export function saveScreenshot(id: string, dataUrl: string): string | null {
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return "Not a picture.";
  if (!id || id.length > 200) return "No trade to keep it with.";
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > MAX_BYTES) return "That picture is too big.";
  fs.mkdirSync(DIR(), { recursive: true });
  removeScreenshot(id);
  const file = path.join(/*turbopackIgnore: true*/ DIR(), `${nameOf(id)}.${match[1] === "jpg" ? "jpeg" : match[1]}`);
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
  return null;
}

export function removeScreenshot(id: string): void {
  const file = fileFor(id);
  if (file) fs.rmSync(file, { force: true });
}
