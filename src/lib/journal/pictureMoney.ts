// Pictures to share without the money (2 Oct 2026, "R only" in the chart
// settings): every dollar figure is taken out of a caption and of the chart's
// own labels, so a trade can be posted showing R and prices but not the
// size of the accounts behind it.

/** A dollar amount: "+$1,487.50", "−$597.50", "$200" */
const MONEY = /[+\-−]?\$[\d,]+(?:\.\d+)?(?:[kKmM])?/g;

/** The text with its dollar amounts taken out */
export function stripMoney(text: string): string {
  return text
    .replace(MONEY, "")
    // The separators either side of one taken out become one
    .replace(/·(\s*·)+/g, "·")
    .replace(/^\s*·\s*/, "")
    .replace(/\s*·\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** A copy with every string inside it stripped of dollar amounts (arrays, plain objects and maps; sets left as they are) */
export function withoutMoney<T>(value: T): T {
  if (typeof value === "string") return stripMoney(value) as T;
  if (Array.isArray(value)) return value.map(withoutMoney) as T;
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, withoutMoney(v)])) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutMoney(v)])) as T;
  }
  return value;
}
