"use client";

import { useState } from "react";
import { usePersistentStore } from "@/lib/persistentStore";
import { shouldAsk, signUp, updatesStore } from "@/lib/updatesSignup";

/**
 * "Email me when there's a new version", asked after a first win (updatesSignup.ts). One line until answered; a
 * thank-you once joined, which stays until the card it sits in closes; nothing after "No thanks".
 */
export function UpdatesPrompt({ className = "" }: { className?: string }) {
  const answered = usePersistentStore(updatesStore);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; check?: string } | null>(null);
  const [joinedHere, setJoinedHere] = useState(false);

  if (joinedHere) {
    return (
      <p className={`rounded-lg border border-line px-3 py-2 text-xs text-muted ${className}`} role="status">
        <span className="font-semibold text-text">You're on the list.</span> Check your inbox to confirm.
      </p>
    );
  }
  if (!shouldAsk(answered)) return null;

  const join = async () => {
    setBusy(true);
    setSaid(null);
    const result = await signUp(email);
    setBusy(false);
    if (result.ok) {
      updatesStore.set({ state: "joined", at: Date.now() });
      setJoinedHere(true);
      return;
    }
    setSaid({ text: result.message, check: result.check });
  };

  return (
    <form
      className={`flex flex-col gap-2 rounded-lg border border-line px-3 py-2.5 ${className}`}
      aria-label="Email me about new versions"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void join();
      }}
    >
      <span className="text-xs">
        <span className="font-semibold">Want an email when there's a new version?</span> <span className="text-muted">A few a year.</span>
      </span>
      <span className="flex gap-2">
        <input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          aria-label="Your email"
          className="min-w-0 flex-1 rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs"
        />
        <button type="submit" disabled={busy} className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text disabled:opacity-60">
          {busy ? "Sending…" : "Email me"}
        </button>
      </span>
      {said && (
        <p className="text-xs text-loss" role="status">
          {said.check ? (
            <a href={said.check} target="_blank" rel="noreferrer" className="underline">
              {said.text}
            </a>
          ) : (
            said.text
          )}
        </p>
      )}
      <span className="flex items-center justify-between gap-2 text-[11px] text-muted">
        <span>Only your address goes to Kit, our email service. Unsubscribe any time.</span>
        <button type="button" onClick={() => updatesStore.set({ state: "declined", at: Date.now() })} className="shrink-0 font-medium hover:text-text">
          No thanks
        </button>
      </span>
    </form>
  );
}
