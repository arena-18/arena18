import fs from "node:fs";
import path from "node:path";

// Server only. The keys a person pastes into Settings are written to .env.local on their own computer, where the app
// has always read them, and take effect in the running server at once. Nothing here ever hands a value back: the page
// is told only whether each one is set. Only these names can be written.

export const SETTABLE = ["PROJECTX_USERNAME", "PROJECTX_API_KEY", "DATA_FEED", "DATABENTO_API_KEY"] as const;
export type Settable = (typeof SETTABLE)[number];

const MAX_LENGTH = 500;

/** The file written: .env.local beside the app, or SINKTRADES_ENV_FILE (tests and test copies) */
export const envFilePath = (): string => process.env.SINKTRADES_ENV_FILE || path.join(/* turbopackIgnore: true */ process.cwd(), ".env.local");

/** A value fit for one line of the file, or why not */
export function cleanValue(raw: unknown): string | { error: string } {
  if (typeof raw !== "string") return { error: "Enter a value." };
  const value = raw.trim();
  if (!value) return { error: "Enter a value." };
  if (value.length > MAX_LENGTH) return { error: "That is longer than any key." };
  if (/[\r\n\0"'`\\]|\s/.test(value)) return { error: "A key has no spaces, quotes or line breaks. Check what was pasted." };
  return value;
}

/** The file's text with each name set to its value, or taken out for null; other lines kept as they are */
export function editEnv(text: string, changes: Partial<Record<Settable, string | null>>): string {
  const names = Object.keys(changes) as Settable[];
  const lines = text.split(/\r?\n/);
  const done = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(line);
    const name = match?.[1] as Settable | undefined;
    if (name && names.includes(name)) {
      const value = changes[name];
      if (value !== null && value !== undefined && !done.has(name)) out.push(`${name}=${value}`);
      done.add(name);
      continue;
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  for (const name of names) {
    const value = changes[name];
    if (!done.has(name) && value !== null && value !== undefined) out.push(`${name}=${value}`);
  }
  return `${out.join("\n")}\n`;
}

/** Writes the changes to the file (readable by this user only) and to the running server's environment */
export function writeEnv(changes: Partial<Record<Settable, string | null>>): void {
  const file = envFilePath();
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // No file yet
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, editEnv(text, changes), { mode: 0o600 });
  fs.renameSync(temporary, file);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null || value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Whether a name has a value in the running server, never the value */
export const isSet = (name: Settable): boolean => Boolean(process.env[name]?.trim());
