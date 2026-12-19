import { beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../package.json";
import { reportUrl } from "@/lib/update";
import { newerVersion } from "@/lib/version";
import { updateCommand, updateStatus } from "@/server/update";

const replying = (body: unknown, ok = true) => vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 404 })) as unknown as typeof fetch;

describe("telling people a newer version is out", () => {
  beforeEach(() => {
    delete (globalThis as { __sinktradesUpdate?: unknown }).__sinktradesUpdate;
    delete process.env.UPDATE_CHECK;
  });

  it("compares versions as numbers", () => {
    expect(newerVersion("0.10.0", "0.9.9")).toBe(true);
    expect(newerVersion("1.0.0", "1.0.0")).toBe(false);
    expect(newerVersion("0.9.0", "1.0.0")).toBe(false);
  });

  it("asks GitHub once, then keeps the answer for half a day", async () => {
    const fetcher = replying({ version: "99.0.0" });
    expect(await updateStatus(fetcher, 0)).toMatchObject({ version: pkg.version, latest: "99.0.0", newer: true });
    await updateStatus(fetcher, 11 * 3_600_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await updateStatus(fetcher, 13 * 3_600_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("says nothing when GitHub has no answer, an odd one, or the check is off", async () => {
    expect(await updateStatus(replying({}, false), 0)).toMatchObject({ latest: null, newer: false });
    expect(await updateStatus(replying({ version: "<b>9</b>" }), 4_000_000)).toMatchObject({ latest: null, newer: false });
    process.env.UPDATE_CHECK = "off";
    const fetcher = replying({ version: "99.0.0" });
    expect(await updateStatus(fetcher, 9e9)).toMatchObject({ latest: null, newer: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("gives the line for how this copy was installed", () => {
    expect(updateCommand("darwin", false, "/a")).toMatch(/^curl .*install\.sh \| sh$/);
    expect(updateCommand("win32", false, "C:\\a")).toMatch(/^irm .*install\.ps1 \| iex$/);
    expect(updateCommand("darwin", true, "/a b")).toBe('cd "/a b" && git pull && npm run app:update');
  });

  it("fills in only the version and system on a report", () => {
    const body = new URL(reportUrl({ version: "0.1.0", latest: null, newer: false, command: "secret/path", system: "darwin arm64" })).searchParams.get("body")!;
    expect(body).toContain("Arena 18 0.1.0 on darwin arm64");
    expect(body).not.toContain("secret/path");
  });
});
