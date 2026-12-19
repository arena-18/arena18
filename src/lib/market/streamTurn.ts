// Which tab keeps the live price stream (27 Oct 2026). Each tab of the app holds one stream, and a browser opens only six
// connections to the app at once, so with several tabs open the streams took them all: a prop morning's M2K daily chart
// sat at "Loading chart" while the server answered its bars in a twentieth of a second, as the request could not be sent
// (the trader's Safari held all six). A tab in view streams, and so does the tab looked at last, so a chart left showing
// while the trader is in another app keeps its prices, callouts and notifications; every other tab lets its stream go
// while out of view (RemoteFeed, STANDBY_MS) and fills in what it missed when it comes back.

export interface StreamTurn {
  /** This tab should hold a stream now */
  mine(): boolean;
  /** Called when that may have changed; returns the way to stop */
  watch(onChange: () => void): () => void;
}

/** The rule: in view, or the tab looked at last */
export function holdsStream(visible: boolean, lastSeen: string | null, me: string): boolean {
  return visible || lastSeen === me;
}

/** Every tab streams (tests, the server, a browser with no BroadcastChannel) */
export const ALWAYS_STREAM: StreamTurn = { mine: () => true, watch: () => () => undefined };

/** The browser's tabs agree over a BroadcastChannel which was looked at last */
export function browserTurn(): StreamTurn {
  if (typeof document === "undefined" || typeof BroadcastChannel === "undefined") return ALWAYS_STREAM;
  const me = Math.random().toString(36).slice(2);
  const channel = new BroadcastChannel("sinktrades.stream");
  const listeners = new Set<() => void>();
  let lastSeen: string | null = null;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const claim = () => {
    lastSeen = me;
    channel.postMessage({ seen: me });
    tell();
  };
  channel.addEventListener("message", (event: MessageEvent<{ seen?: string }>) => {
    if (typeof event.data?.seen !== "string") return;
    lastSeen = event.data.seen;
    tell();
  });
  document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? claim() : tell()));
  window.addEventListener("focus", claim);
  if (document.visibilityState === "visible") claim();
  return {
    mine: () => holdsStream(document.visibilityState === "visible", lastSeen, me),
    watch: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}
