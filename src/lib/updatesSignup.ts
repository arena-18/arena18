"use client";

import { createPersistentStore } from "./persistentStore";

// The optional "email me about new versions" signup in the app (19 Dec 2026). The app keeps everything on this
// computer; this is the one place it sends something elsewhere, and only the address typed, only on a press. It goes
// to Kit, the email service, through its public form (no key: the same request a form on any web page makes). The app
// asks once a trader has had a first win (a backtest day finished, a week card made); "No thanks" hides it for good.

/**
 * Kit's public form for new-version emails ("Arena 18 updates"), whose confirmation email is about updates. The landing
 * page's desktop box posts here too; its phone box posts to the install-link form, whose email carries the link.
 */
export const SIGNUP_FORM = "https://app.kit.com/forms/10357013/subscriptions";

export interface UpdatesState {
  /** Not asked yet or not answered; joined (Kit took the address); or turned down */
  state: "new" | "joined" | "declined";
  at: number | null;
}

export const updatesStore = createPersistentStore<UpdatesState>("sinktrades.updates.v1", { state: "new", at: null });

/** Whether to show the prompt: only until it is answered */
export function shouldAsk(state: UpdatesState): boolean {
  return state.state === "new";
}

export type SignupResult = { ok: true } | { ok: false; message: string; check?: string };

/** A plain check before sending: something@something.something */
export function looksLikeEmail(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text.trim());
}

/** Reads Kit's reply: success, a reason it refused, or a page it wants a suspicious signup to pass first */
export function readReply(reply: unknown): SignupResult {
  const r = (reply ?? {}) as { status?: string; url?: string; errors?: { messages?: unknown[] } };
  if (r.status === "success") return { ok: true };
  if (r.status === "quarantined" && typeof r.url === "string" && /^https:\/\//.test(r.url)) {
    return { ok: false, message: "One more step: Kit wants to check you're not a bot.", check: r.url };
  }
  const why = r.errors?.messages?.find((m): m is string => typeof m === "string");
  return { ok: false, message: why ? `${why.replace(/\.$/, "")}.` : "That didn't go through. Try again in a moment." };
}

/** Sends the address to Kit's form */
export async function signUp(email: string, send: typeof fetch = fetch): Promise<SignupResult> {
  if (!looksLikeEmail(email)) return { ok: false, message: "Enter your email address." };
  const body = new FormData();
  body.append("email_address", email.trim());
  try {
    const response = await send(SIGNUP_FORM, { method: "POST", body, headers: { Accept: "application/json" } });
    return readReply(await response.json());
  } catch {
    return { ok: false, message: "Couldn't reach the email service. Check your connection and try again." };
  }
}
