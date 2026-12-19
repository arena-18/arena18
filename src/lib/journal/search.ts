import { SYMBOLS } from "../market/symbols";
import { sessionMinute, type Fact } from "./facts";
import { outcomeOf, weekStart } from "./ideas";
import { MISTAKES } from "./mistakes";
import { formatMinute } from "./ruleText";
import type { RuleSeed } from "./rules";

// The journal's search box (17 Dec 2026): plain words in place of a wall of filters. "mnq shorts after 11 that broke the
// plan" reads as four things at once; two of the same kind ("mnq or mes") mean either. Words it does not know are looked
// for in the notes, and every part it understood is shown back, so a misread is seen at once.

export interface Chip {
  /** What it is about: the same group means either, different groups mean both */
  group: string;
  text: string;
  test(fact: Fact): boolean;
  rule?: RuleSeed;
}

export interface Search {
  chips: Chip[];
  test(fact: Fact): boolean;
  /** The rule this would be, when it is one thing a rule can hold */
  rule: RuleSeed | null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SMALL = new Set("that the trade trades on in my i with and of plan all show me when a an for where which were did is are at from to by or setup setups day days only every".split(" "));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "11", "9:30" or "2pm" as minutes since midnight; a bare hour under 7 is the afternoon's */
function minuteOf(hour: string, minute: string | undefined, half: string | undefined): number | null {
  let h = Number(hour);
  if (h > 23 || Number(minute ?? 0) > 59) return null;
  if (half === "pm" && h < 12) h += 12;
  else if (half === "am" && h === 12) h = 0;
  else if (!half && h < 7) h += 12;
  return h * 60 + Number(minute ?? 0);
}

const shiftDate = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export function readSearch(query: string, { setups, today }: { setups: readonly string[]; today: string }): Search {
  let left = ` ${query.toLowerCase().replace(/[,.?!"“”]/g, " ").replace(/\s+/g, " ")} `;
  const chips: Chip[] = [];
  const take = (pattern: RegExp, read: (match: string[]) => Chip | null) => {
    left = left.replace(pattern, (...match) => {
      const chip = read(match as string[]);
      if (!chip) return match[0] as string;
      if (!chips.some((c) => c.group === chip.group && c.text === chip.text)) chips.push(chip);
      return " ";
    });
  };
  // The trader's own names first, so "after lunch fade" is a setup before "after" is read
  for (const name of [...setups].sort((a, b) => b.length - a.length))
    take(new RegExp(`(?<=\\s)${escape(name.toLowerCase())}s?(?=\\s)`, "g"), () => ({ group: "setup", text: name, test: (f) => f.setup === name }));
  for (const name of MISTAKES)
    take(new RegExp(`\\b${escape(name.toLowerCase())}s?\\b`, "g"), () => ({ group: "slip", text: name, test: (f) => f.slipped.includes(name) }));
  take(/\b(?:within (\d+) (?:minutes|mins?) of|(?:soon |right )?after) (?:a |my )?loss\b/g, (m) => {
    const minutes = Number(m[1] ?? 20);
    return { group: "hot", text: `within ${minutes} minutes of a loss`, test: (f) => f.sinceLoss !== null && f.sinceLoss < minutes, rule: { kind: "cool", value: minutes } };
  });
  const TIME = "(\\d{1,2})(?::(\\d\\d))?\\s?(am|pm)?";
  take(new RegExp(`\\b(?:after|from|since) ${TIME}\\b`, "g"), (m) => {
    const at = minuteOf(m[1], m[2], m[3]);
    return at === null ? null : { group: "after", text: `after ${formatMinute(at)}`, test: (f) => sessionMinute(f.minute) >= sessionMinute(at), rule: { kind: "last", value: at } };
  });
  take(new RegExp(`\\b(?:before|until) ${TIME}\\b`, "g"), (m) => {
    const at = minuteOf(m[1], m[2], m[3]);
    return at === null ? null : { group: "before", text: `before ${formatMinute(at)}`, test: (f) => sessionMinute(f.minute) < sessionMinute(at) };
  });
  take(/\blast (\d+) days\b/g, (m) => {
    const from = shiftDate(today, -Number(m[1]));
    return { group: "when", text: `last ${m[1]} days`, test: (f) => f.idea.date > from };
  });
  take(/\b(this|last) (week|month)\b/g, (m) => {
    const month = m[2] === "month";
    const start = month ? `${today.slice(0, 8)}01` : weekStart(today);
    const from = m[1] === "this" ? start : month ? `${shiftDate(start, -1).slice(0, 8)}01` : shiftDate(start, -7);
    return { group: "when", text: `${m[1]} ${m[2]}`, test: (f) => f.idea.date >= from && (m[1] === "this" || f.idea.date < start) };
  });
  take(/\b(first|second|third|1st|2nd|3rd) trades?\b/g, (m) => {
    const n = { first: 1, "1st": 1, second: 2, "2nd": 2 }[m[1]] ?? 3;
    return n === 3
      ? { group: "nth", text: "third trade or later", test: (f) => f.nth >= 3, rule: { kind: "max", value: 2 } }
      : { group: "nth", text: `${n === 1 ? "first" : "second"} trade of the day`, test: (f) => f.nth === n };
  });
  for (const { symbol } of SYMBOLS)
    take(new RegExp(`\\b${symbol.toLowerCase()}\\b`, "g"), () => ({ group: "market", text: symbol, test: (f) => f.idea.symbol === symbol, rule: { kind: "market", value: symbol } }));
  take(/\b(longs?|buys?|shorts?|sells?)\b/g, (m) => {
    const side = /^[lb]/.test(m[1]) ? "long" : "short";
    return { group: "side", text: `${side}s`, test: (f) => f.idea.side === side };
  });
  take(/\b(mon|tue|tues|wed|wednes|thu|thurs|fri)(?:days?)?\b/g, (m) => {
    const d = WEEKDAYS.findIndex((name) => name.toLowerCase().startsWith(m[1].slice(0, 3)));
    return { group: "weekday", text: `${WEEKDAYS[d]}s`, test: (f) => f.weekday === d, rule: { kind: "weekday", value: d } };
  });
  MONTHS.forEach((name, i) =>
    take(new RegExp(`\\b${name === "May" ? "may" : `${name.slice(0, 3).toLowerCase()}(?:${name.slice(3).toLowerCase()})?`}\\b`, "g"), () => ({
      group: "when",
      text: name,
      test: (f) => Number(f.idea.date.slice(5, 7)) === i + 1,
    })),
  );
  take(/\b(broke|broken|breaking)\b/g, () => ({ group: "kept", text: "broke the plan", test: (f) => f.kept === false }));
  take(/\b(kept|keeping|by the plan)\b/g, () => ({ group: "kept", text: "kept the plan", test: (f) => f.kept === true }));
  take(/\b(unmarked|not marked)\b/g, () => ({ group: "kept", text: "not looked back on", test: (f) => f.kept === undefined }));
  take(/\b(winners?|won|wins?|winning)\b/g, () => ({ group: "result", text: "winners", test: (f) => outcomeOf(f.idea) === "win" }));
  take(/\b(losers?|lost|loss|losses|losing)\b/g, () => ({ group: "result", text: "losers", test: (f) => outcomeOf(f.idea) === "loss" }));
  for (const w of left.split(/\s+/)) {
    if (!w || SMALL.has(w)) continue;
    chips.push({ group: `word:${w}`, text: `note says “${w}”`, test: (f) => f.note.toLowerCase().includes(w) });
  }
  const groups = new Map<string, Chip[]>();
  for (const chip of chips) groups.set(chip.group, [...(groups.get(chip.group) ?? []), chip]);
  return {
    chips,
    test: (fact) => [...groups.values()].every((group) => group.some((chip) => chip.test(fact))),
    rule: chips.length === 1 ? (chips[0].rule ?? null) : null,
  };
}
