import type { NextConfig } from "next";

// Next.js reports anonymous usage to its maker unless told not to; this app tells people nothing is sent anywhere
process.env.NEXT_TELEMETRY_DISABLED = "1";

const nextConfig: NextConfig = {
  // A test copy builds into its own folder (NEXT_DIST_DIR=.next-test), so it
  // never replaces the build the running app is serving
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The dev badge sits on top of the data notice in the sidebar
  devIndicators: false,
  // A test copy built with NEXT_SOURCE_MAPS=1 ships its source maps, so a profile of it names the app's own functions
  productionBrowserSourceMaps: process.env.NEXT_SOURCE_MAPS === "1",
  // Both load parts of themselves at runtime, which bundling breaks: SignalR
  // its WebSocket transport, playwright-core the Chrome it drives for the
  // Tradovate sign-in window
  serverExternalPackages: ["@microsoft/signalr", "playwright-core"],
};

export default nextConfig;
