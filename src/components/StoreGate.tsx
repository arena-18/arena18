"use client";

import { useEffect, type ReactNode } from "react";
import { moveBrowserPictures } from "@/lib/journal/screenshots";
import { hydrate, useStoreStatus } from "@/lib/serverStore";
import { startPerfWatch } from "@/lib/perfWatch";
// The trader's own prop plans are read wherever a plan is looked up, so their store is loaded with the page
import "@/lib/practice/prop/planStore";

/**
 * Shows the app once the settings and journal kept on the computer are
 * loaded into this browser (a few milliseconds on the same computer), so
 * nothing starts from an old copy and then saves over the computer's.
 */
export function StoreGate({ children }: { children: ReactNode }) {
  const { phase, connected } = useStoreStatus();
  useEffect(() => {
    void hydrate();
    startPerfWatch();
  }, []);
  useEffect(() => {
    if (phase === "ready" && connected) void moveBrowserPictures();
  }, [phase, connected]);
  return phase === "ready" ? children : null;
}
