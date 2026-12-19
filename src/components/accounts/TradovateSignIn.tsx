"use client";

import { useState } from "react";
import { signInTradovate, signOutTradovate, useAccounts } from "@/lib/broker/activeAccount";
import { createPersistentStore, usePersistentStore } from "@/lib/persistentStore";

// Signing in to Tradovate for Lucid and Tradeify accounts (8 Dec 2026, asked for as "stupid easy and obvious": the
// server could sign in since the engine was lifted, but no page had a button). One button wherever accounts are picked:
// Settings, the Accounts page and the Risk-Sync card. The first press says plainly what it does; after that it opens
// Tradovate's own sign-in page in a Chrome window at once. The password is typed there and never reaches this app.

const noticeStore = createPersistentStore<{ seen: boolean }>("sinktrades.tradovate.v1", { seen: false });

const button = "rounded-md border border-line px-3 py-1.5 text-xs font-semibold hover:bg-surface-2 disabled:opacity-40";
const primary = "rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text disabled:opacity-40";

interface Props {
  /** Less room, as in the Trade page's panel: no opening sentence */
  compact?: boolean;
}

export function TradovateSignIn({ compact }: Props) {
  const view = useAccounts();
  const seen = usePersistentStore(noticeStore).seen;
  const [asking, setAsking] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const logins = view.tradovate;

  const open = async () => {
    noticeStore.set(() => ({ seen: true }));
    setAsking(false);
    setProblem(null);
    setWaiting(true);
    setProblem(await signInTradovate());
    setWaiting(false);
  };

  return (
    <div className="flex flex-col gap-2 text-xs">
      {!compact && logins.length === 0 && !waiting && (
        <p className="text-muted">Lucid and Tradeify accounts trade through Tradovate. Sign in once and they show with your other accounts.</p>
      )}
      {logins.map((login) => (
        <div key={login.id} className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate">
            <span className="mr-1.5 inline-block size-1.5 rounded-full bg-gain-bg align-middle" />
            {login.name ?? "Tradovate"} · {login.accounts} {login.accounts === 1 ? "account" : "accounts"}
            <span className="text-muted"> · signed in</span>
          </span>
          <button type="button" onClick={() => void signOutTradovate(login.id)} className="shrink-0 text-muted underline hover:text-text">
            Sign out
          </button>
        </div>
      ))}
      {waiting ? (
        <p className="rounded-md bg-surface-2 px-2.5 py-2">
          <span className="font-semibold">A Chrome window opened at Tradovate.</span> Sign in there. It closes by itself and your accounts show here.
        </p>
      ) : asking ? (
        <div className="flex flex-col gap-2 rounded-md border border-line p-2.5">
          <p className="font-semibold">Before you sign in</p>
          <ul className="flex list-disc flex-col gap-1 pl-4 text-muted">
            <li>A Chrome window opens at Tradovate&apos;s own sign-in page. You type your password there, never here.</li>
            <li>The app keeps the session on this computer only, until the app restarts. Then you sign in again.</li>
            <li>Tradovate may sign you out elsewhere, such as TradingView, as it limits sessions.</li>
            <li>This is not an official Tradovate connection. Check your firm&apos;s rules on tools that place orders.</li>
          </ul>
          <div className="flex gap-2">
            <button type="button" onClick={() => void open()} className={primary}>
              Open Tradovate sign-in
            </button>
            <button type="button" onClick={() => setAsking(false)} className={button}>
              Not now
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => (seen ? void open() : setAsking(true))} className={`${logins.length ? button : primary} self-start`}>
          {logins.length ? "Sign in with another login" : "Sign in to Tradovate · Lucid, Tradeify"}
        </button>
      )}
      {problem && <p className="text-loss">{problem}</p>}
    </div>
  );
}
