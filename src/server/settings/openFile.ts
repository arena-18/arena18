import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { envFilePath } from "./envFile";

// Server only. Opens the settings file, .env.local, for the person at this computer (5 Dec 2026, asked for as a super easy
// way to open it, to turn live trading on): in their text editor, or shown in its folder. The app never turns live trading
// on itself; this only opens the file, with a commented line ready for them to change. Started without a shell, only on
// the file's own path.

/** The commented line a person changes to turn live trading on: the setting alone, so deleting its # leaves exactly
 * LIVE_TRADING=on, with the explanation on the line above it (a note after it would be left in the value) */
export const LIVE_LINE = "# LIVE_TRADING=on";
export const LIVE_HINT = [
  "# To send real orders: delete the # at the start of the next line, save, and restart the app.",
  "# Put the # back to turn it off again.",
  LIVE_LINE,
].join("\n");

const HEADER = [
  "# Arena 18 settings. Your keys are kept here, on this computer only.",
  "",
  LIVE_HINT,
  "",
].join("\n");

/** The file with the live trading line ready: made if missing, the commented line added if it says nothing of live trading */
export function readyEnvText(text: string | null): string {
  if (text === null) return `${HEADER}\n`;
  if (/^\s*#?\s*(?:export\s+)?LIVE_TRADING\s*=/m.test(text)) return text;
  return `${text}${text.endsWith("\n") || text === "" ? "" : "\n"}${LIVE_HINT}\n`;
}

export function readyEnvFile(file = envFilePath()): void {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // No file yet
  }
  const next = readyEnvText(text);
  if (next === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, next, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

/** The program that opens the file in a text editor, or shows it in its folder, on this kind of computer */
export function openerFor(
  platform: NodeJS.Platform,
  how: "file" | "folder",
  file: string,
): [string, string[]] {
  if (platform === "darwin")
    return how === "file" ? ["open", ["-t", file]] : ["open", ["-R", file]];
  // Notepad started through `start`, which returns at once (Notepad itself would wait until it is closed)
  if (platform === "win32")
    return how === "file"
      ? ["cmd.exe", ["/c", "start", "", "notepad.exe", file]]
      : ["explorer.exe", [`/select,${file}`]];
  return ["xdg-open", [how === "file" ? file : path.dirname(file)]];
}

/** Opens it; the error in words, or null */
export function openEnvFile(how: "file" | "folder"): Promise<string | null> {
  const file = envFilePath();
  try {
    readyEnvFile(file);
  } catch (error) {
    return Promise.resolve(
      `Could not make ${file} (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  const [command, args] = openerFor(process.platform, how, file);
  return new Promise((resolve) => {
    const child = execFile(command, args, { timeout: 10_000 }, (error) => {
      // Explorer answers 1 even when it opened the folder
      if (error && !(process.platform === "win32" && how === "folder"))
        resolve(`Could not open it (${error.message}). It is at ${file}.`);
      else resolve(null);
    });
    child.unref();
  });
}
