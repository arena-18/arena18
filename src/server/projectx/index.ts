import { ProjectXAccounts } from "./account";
import { readConfig } from "./config";
import { ProjectXHistory } from "./history";
import { diskShelf } from "./historyShelf";
import { HUB_CODE, MarketHub } from "./hub";
import type { ProjectXConfig } from "./config";
import { ProjectXError, ProjectXRest } from "./rest";
import { UserHub } from "./userHub";

// Server only. The one ProjectX connection for this app process.

export interface ProjectX {
  rest: ProjectXRest;
  history: ProjectXHistory;
  hub: MarketHub;
  accounts: ProjectXAccounts;
  /** The accounts' orders and positions, pushed as they change */
  user: UserHub;
}

// Kept on globalThis so a code reload in development reuses the live
// connection instead of opening another beside it.
const store = globalThis as typeof globalThis & { __sinktradesProjectX?: ProjectX; __sinktradesStaleHubSaid?: boolean };

export function getProjectX(): ProjectX {
  const kept = store.__sinktradesProjectX;
  if (kept) {
    // Kept from before the user hub existed (a development reload)
    kept.user ??= new UserHub(readConfigOrThrow(), kept.rest);
    // A market hub made by older code keeps running it after a development reload: said once, as only a restart mends it
    if ((kept.hub as { code?: number }).code !== HUB_CODE && !store.__sinktradesStaleHubSaid) {
      store.__sinktradesStaleHubSaid = true;
      console.warn("[projectx] The live price connection is running code from before a change. Restart the dev server.");
    }
    return kept;
  }
  const settings = readConfig();
  if ("missing" in settings) {
    throw new ProjectXError(
      `Missing ${settings.missing.join(" and ")} in .env.local. See .env.example.`,
      true,
    );
  }
  const rest = new ProjectXRest(settings.config);
  // Loaded history is kept on disk, so a restart asks ProjectX only for the bars since
  const history = new ProjectXHistory(rest, Date.now, diskShelf());
  const hub = marketHub(settings.config, rest);
  store.__sinktradesProjectX = { rest, history, hub, accounts: new ProjectXAccounts(rest), user: new UserHub(settings.config, rest) };
  return store.__sinktradesProjectX;
}

function marketHub(config: ProjectXConfig, rest: ProjectXRest): MarketHub {
  return new MarketHub(
    config,
    () => rest.getToken(),
    async (symbol) => (await rest.activeContract(symbol)).id,
    () => rest.forgetToken(),
    undefined,
    // This copy keeps the login's live prices when another session takes them (see REPLACED in hub.ts)
    process.env.PROJECTX_KEEP_PRICES === "on",
  );
}

function readConfigOrThrow() {
  const settings = readConfig();
  if ("missing" in settings) throw new ProjectXError(`Missing ${settings.missing.join(" and ")} in .env.local. See .env.example.`, true);
  return settings.config;
}

/** Whether a ProjectX connection has been made in this process (a changed key then needs a restart) */
export const projectXStarted = (): boolean => Boolean(store.__sinktradesProjectX);
