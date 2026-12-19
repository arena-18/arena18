// Server only. Reads the ProjectX connection settings from the environment.
// Credentials never leave the server: the browser talks to this app's own
// /api/feed routes, not to ProjectX.

export interface ProjectXConfig {
  userName: string;
  apiKey: string;
  apiUrl: string;
  rtcUrl: string;
  /** Which data subscription to read: false = simulated accounts, true = live */
  live: boolean;
}

export type FeedProvider = "sim" | "projectx";

export function feedProvider(): FeedProvider {
  return process.env.DATA_FEED?.trim().toLowerCase() === "projectx" ? "projectx" : "sim";
}

/** The settings, or the names of the ones that are missing. */
export function readConfig(): { config: ProjectXConfig } | { missing: string[] } {
  const userName = process.env.PROJECTX_USERNAME?.trim() ?? "";
  const apiKey = process.env.PROJECTX_API_KEY?.trim() ?? "";
  const missing = [
    ...(userName ? [] : ["PROJECTX_USERNAME"]),
    ...(apiKey ? [] : ["PROJECTX_API_KEY"]),
  ];
  if (missing.length > 0) return { missing };
  const trim = (url: string) => url.trim().replace(/\/+$/, "");
  return {
    config: {
      userName,
      apiKey,
      apiUrl: trim(process.env.PROJECTX_API_URL ?? "https://api.topstepx.com"),
      rtcUrl: trim(process.env.PROJECTX_RTC_URL ?? "https://rtc.topstepx.com"),
      live: process.env.PROJECTX_LIVE?.trim().toLowerCase() === "true",
    },
  };
}
