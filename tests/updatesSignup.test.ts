import { describe, expect, it } from "vitest";
import { looksLikeEmail, readReply, shouldAsk, signUp, SIGNUP_FORM } from "@/lib/updatesSignup";

describe("the new-version email signup", () => {
  it("asks only until answered", () => {
    expect(shouldAsk({ state: "new", at: null })).toBe(true);
    expect(shouldAsk({ state: "joined", at: 1 })).toBe(false);
    expect(shouldAsk({ state: "declined", at: 1 })).toBe(false);
  });

  it("checks the address before sending anything", async () => {
    expect(looksLikeEmail(" trader@example.com ")).toBe(true);
    expect(looksLikeEmail("a@b")).toBe(false);
    expect(looksLikeEmail("no at sign.com")).toBe(false);
    let sent = 0;
    const result = await signUp("a@b", (async () => {
      sent++;
      return new Response("{}");
    }) as typeof fetch);
    expect(result).toEqual({ ok: false, message: "Enter your email address." });
    expect(sent).toBe(0);
  });

  it("reads Kit's replies", () => {
    expect(readReply({ status: "success" })).toEqual({ ok: true });
    expect(readReply({ status: "failed", errors: { fields: ["email_address"], messages: ["Email address is invalid"] } })).toEqual({ ok: false, message: "Email address is invalid." });
    expect(readReply({ status: "quarantined", url: "https://app.kit.com/check" })).toMatchObject({ ok: false, check: "https://app.kit.com/check" });
    // A check page that is not a secure web address is not offered as a link
    const unsafe = readReply({ status: "quarantined", url: "javascript:alert(1)" });
    expect(unsafe.ok).toBe(false);
    expect("check" in unsafe ? unsafe.check : undefined).toBeUndefined();
    expect(readReply(null)).toMatchObject({ ok: false });
  });

  it("posts only the address, to Kit's form", async () => {
    let seen: { url: string; field: FormDataEntryValue | null; keys: string[] } | null = null;
    const result = await signUp(" trader@example.com ", (async (url: string, init: RequestInit) => {
      const body = init.body as FormData;
      seen = { url, field: body.get("email_address"), keys: [...body.keys()] };
      return new Response(JSON.stringify({ status: "success" }));
    }) as unknown as typeof fetch);
    expect(result).toEqual({ ok: true });
    expect(seen).toEqual({ url: SIGNUP_FORM, field: "trader@example.com", keys: ["email_address"] });
  });

  it("says so when Kit can't be reached", async () => {
    const result = await signUp("trader@example.com", (async () => {
      throw new TypeError("offline");
    }) as typeof fetch);
    expect(result).toMatchObject({ ok: false });
  });
});
