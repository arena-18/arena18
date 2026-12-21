// The Trade page's settings, kept with the app's saved data: in a module of their own so the first run (on every page)
// can set the market and risk without loading the Trade page.

import type { HtfSettings } from "@/lib/htf/panels";
import type { SetupKey } from "@/lib/market/setups";
import type { Timeframe } from "@/lib/market/types";
import type { Layout, Link, Pane } from "@/lib/market/workspace";
import { createPersistentStore } from "@/lib/persistentStore";
import type { PanelMode } from "./slidePanel";

export const TRADE_SETTINGS_KEY = "sinktrades.trade.v1";

export interface TradeSettings {
  symbol: string;
  timeframe: Timeframe;
  /** Dollars a trade risks at its stop */
  risk: number;
  /** The R new boxes' targets start pinned at */
  targetR: number;
  /** On paper, Long and Short place at once with no box to confirm (a real account's one-click lasts the page's life) */
  oneClick?: boolean;
  /** A short sound when a position opens, grows or closes; on when absent */
  sound?: boolean;
  /** The charts on screen (the one worked on mirrored in `symbol` and `timeframe`), how they sit and which is worked on */
  panes?: Pane[];
  layout?: Layout;
  active?: number;
  /** What the charts share; apart when absent */
  link?: Link;
  /** Crosshair and scrolling follow each other; on when absent */
  sync?: boolean;
  /** The higher-timeframe candles past the last candle: on, and which timeframes (HTF_DEFAULT when absent) */
  htf?: HtfSettings;
  /** The trade panel docked beside the charts or sliding in over them; when absent, by the screen's width (slidePanel.tsx) */
  panel?: PanelMode;
  /** How each setup's charts were last arranged, so pressing it again puts them back so */
  arranged?: Partial<Record<SetupKey, Layout>>;
  /** Dollars past an account's pass or payout mark its pass line aims for (src/lib/risksync/passLine.ts); DEFAULT_PASS_BUFFER when absent */
  passBuffer?: number;
  /**
   * Whether the Trade page's card trades several accounts now (the legs: copy trading, Risk-Sync) rather than one, and
   * whether it ever has (`riskSync`, which keeps the engine's running trades read; a switch in Settings until 15 Dec 2026)
   */
  riskSync?: boolean;
  riskSyncMode?: boolean;
  /**
   * Each real account's own risk a trade, by account key (5 Dec 2026); an account without one, and the paper account,
   * take `risk`
   */
  riskByAccount?: Record<string, number>;
  /** Dollars past the risk a One account order may take to come closest to it (8 Dec 2026); DEFAULT_BUFFER when absent */
  buffer?: number;
  /**
   * The day's finished trades on the charts (finishedTrades.ts, 21 Dec 2026): all hidden with X, shown when absent,
   * and those put away one by one from their ×, by box key, for the trading day they were put away on
   */
  doneHidden?: boolean;
  doneAway?: { date: string; keys: string[] };
}

/** The order card's buffer when none is set: Risk-Sync's own default */
export const DEFAULT_BUFFER = 50;

/** The risk a trade on this account takes: its own, else the default (the paper account's) */
export function riskFor(settings: Pick<TradeSettings, "risk" | "riskByAccount">, account: string): number {
  return settings.riskByAccount?.[account] ?? settings.risk;
}

/** The risk typed for an account: the paper account sets the default, a real one keeps its own; null puts it back on the default */
export function setRiskFor(account: string, risk: number | null): void {
  tradeSettings.set((s) => {
    if (account === "paper") return risk === null ? s : { ...s, risk };
    const own = { ...s.riskByAccount };
    if (risk === null) delete own[account];
    else own[account] = risk;
    return { ...s, riskByAccount: own };
  });
}

/** The market, timeframe, risk and target last used, kept with the app's saved data */
export const tradeSettings = createPersistentStore<TradeSettings>(TRADE_SETTINGS_KEY, { symbol: "MNQ", timeframe: "5m", risk: 200, targetR: 1.5 });

/** The Trade page's card put on Several accounts, where copying and Risk-Sync are set up: for links from other pages */
export function showSeveralAccounts(): void {
  tradeSettings.set((s) => ({ ...s, riskSync: true, riskSyncMode: true }));
}
