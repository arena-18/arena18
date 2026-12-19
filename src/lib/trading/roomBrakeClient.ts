import { createPersistentStore } from "../persistentStore";

// Each live account's risk before a cut taken from the Risk-Sync card's room brake suggestion (25 Oct 2026,
// trading/roomBrake.ts), so the card can suggest going back to it once the account has room again. A risk lowered by hand
// has no entry and is left alone.
export const brakedFrom = createPersistentStore<{ from: Record<string, number> }>("sinktrades.roombrake.v1", { from: {} });

export function rememberBraked(account: string, full: number): void {
  brakedFrom.set((s) => (s.from[account] !== undefined ? s : { from: { ...s.from, [account]: full } }));
}

export function forgetBraked(account: string): void {
  brakedFrom.set((s) => {
    if (s.from[account] === undefined) return s;
    const from = { ...s.from };
    delete from[account];
    return { from };
  });
}
