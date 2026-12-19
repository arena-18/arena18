// Account names a trader can read (10 Oct 2026): brokers name prop accounts by codes ("FTDFYSLX10000000001",
// "EXPRESS-V2-CT-DLL-10000-00001234"), which cut off to the same few letters in a narrow panel. Shown instead: the
// trader's own label for the account (the journal's, `accountNotes`), else its firm and kind where the name or venue
// says them, and the last four digits that tell accounts apart. The firm from a name is this app's guess from the
// names the trader's accounts carry.

/** The firm an account is at, from its venue or its name */
export function firmOf(key: string, name: string): string | null {
  if (key.startsWith("topstepx:")) return "Topstep";
  if (key.startsWith("paper:")) return null;
  if (/TDFY/i.test(name)) return "Tradeify";
  if (/^L(F|P)[A-Z]?\d/i.test(name)) return "Lucid";
  return null;
}

/** A journal account's short name from its broker name and platform alone, when its key is not at hand */
export function journalName(name: string, platform: string, label?: string | null): string {
  const key = platform === "TopstepX" ? `topstepx:${name}` : platform === "Tradovate" ? `tradovate:${name}` : name;
  return shortName(key, name, label);
}

/** A short name: the label, else firm, kind and the last four digits, else the name as the broker gives it */
export function shortName(key: string, name: string, label?: string | null): string {
  if (label?.trim()) return label.trim();
  const firm = firmOf(key, name);
  const digits = name.match(/(\d{4})\D*$/)?.[1];
  if (!firm || !digits) return name;
  const kind = firm === "Topstep" ? (/EXPRESS/i.test(name) ? " Express" : /50KTC|TC-|COMBINE/i.test(name) ? " Combine" : "") : "";
  return `${firm}${kind} ·${digits}`;
}
