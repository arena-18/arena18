
// Where each prop firm is, and the developer's own affiliate link or code for it, shown when a backtest passes, fails or
// pays out. Until a firm's affiliate is filled in, its button is a plain link to the firm and nothing claims a
// commission. Firms' affiliate programs (read 1 Dec 2026): Topstep by approval, with a code that gives a first-time
// buyer a discount; Tradeify by application, a referral link; Lucid's program closed to applications.
//
// To fill one in: set `affiliate` with the link the firm gave you (`url`), the code buyers type (`code`), or both,
// and `perk` with what the buyer gets in the firm's own words ("20% off your first purchase").

export interface Affiliate {
  url?: string;
  code?: string;
  perk?: string;
}

export interface FirmLink {
  firm: string;
  /** The firm's own site */
  url: string;
  affiliate: Affiliate | null;
}

export const FIRM_LINKS: FirmLink[] = [
  { firm: "Topstep", url: "https://www.topstep.com", affiliate: null },
  { firm: "Lucid", url: "https://lucidtrading.com", affiliate: null },
  { firm: "Tradeify", url: "https://tradeify.co", affiliate: null },
  { firm: "Take Profit Trader", url: "https://takeprofittrader.com", affiliate: null },
  { firm: "Tradeday", url: "https://www.tradeday.com", affiliate: null },
  { firm: "FundedNext", url: "https://fundednext.com/futures", affiliate: null },
];

/** The address a firm's button opens: the affiliate link when there is one, else the firm's site */
export const firmHref = (link: FirmLink): string => link.affiliate?.url ?? link.url;

/** Whether any firm's link pays the developer, which the card then says plainly */
export const anyAffiliate = (links: readonly FirmLink[]): boolean => links.some((l) => l.affiliate !== null);

/** The firms in the order a card lists them: the run's own firm first. None for a firm with no link here (the trader's own plan), as the others do not sell its plan */
export function firmsFor(firm: string, links: readonly FirmLink[] = FIRM_LINKS): FirmLink[] {
  if (!links.some((l) => l.firm === firm)) return [];
  return [...links].sort((a, b) => Number(b.firm === firm) - Number(a.firm === firm));
}
