// Runs once when the server starts: the server's own stall log, and the keeping of 1-minute bars past
// ProjectX's 60 days when live prices are configured.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startLagWatch } = await import("./server/lagWatch");
  startLagWatch();
  // Risk-Sync trades armed before a restart are watched again, with or without a page open
  const { riskSync } = await import("./server/risksync");
  riskSync();
  const { feedProvider, readConfig } = await import("./server/projectx/config");
  // Real accounts' trades kept between the trader's clicks: break-even, the trail, leftovers cleared
  if (!("missing" in readConfig())) {
    const { startTradeKeeper } = await import("./server/trading/keeper");
    startTradeKeeper();
    // Copy trading carries on after a restart, whether or not a page is open
    const { startCopier } = await import("./server/copy/copier");
    startCopier();
  }
  // Price alerts set before a restart carry on, watched here on live prices
  const { startAlerts } = await import("./server/alerts");
  startAlerts();
  if (feedProvider() === "projectx") {
    const { startBarArchive } = await import("./server/barArchive");
    const { getProjectX } = await import("./server/projectx");
    const { SYMBOLS } = await import("./lib/market/symbols");
    startBarArchive(
      () => SYMBOLS.map((s) => s.symbol),
      // In the background, so a chart's load never waits behind the archive's
      (symbol, recent) => getProjectX().history.getBars(symbol, "1m", recent, true),
    );
  }
}
