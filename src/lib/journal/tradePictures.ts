// What a trade's chart pictures are kept under (4 Dec 2026). The picture at entry is taken before the trade is in the
// journal, so the key is one both moments know: a paper position's market and the moment it opened (the closed trade
// keeps it as its entry time), a backtest trade's order id. Pictures are `<key>~armed` (at entry) and `<key>~closed`
// (at exit), and the trader's own `<key>~added-<time>` (screenshots.ts).

export const paperPictures = (symbol: string, openedAtMs: number): string => `paper-${symbol}-${openedAtMs}`;

export const backtestPictures = (orderId: string): string => `bt-${orderId}`;

export const entryPicture = (key: string): string => `${key}~armed`;
export const exitPicture = (key: string): string => `${key}~closed`;
