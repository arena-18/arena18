/**
 * What the app noted about the market as a trade was armed, kept with the trade and its journal entry.
 * The shape is open: a screen adds what it reads then (red news near the entry, the day's range), and an entry
 * saved before a field existed simply lacks it.
 */
export type TradeContext = Record<string, unknown>;
