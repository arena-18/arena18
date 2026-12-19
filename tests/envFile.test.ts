import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanValue, editEnv, isSet, writeEnv } from "@/server/settings/envFile";

describe("keys pasted into Settings", () => {
  it("sets, replaces and takes out only the names given, keeping every other line", () => {
    const text = "# Live prices\nPROJECTX_USERNAME=old\nLIVE_TRADING=\nexport DATABENTO_API_KEY=db-old\n";
    expect(editEnv(text, { PROJECTX_USERNAME: "me", PROJECTX_API_KEY: "k1" })).toBe(
      "# Live prices\nPROJECTX_USERNAME=me\nLIVE_TRADING=\nexport DATABENTO_API_KEY=db-old\nPROJECTX_API_KEY=k1\n",
    );
    expect(editEnv(text, { DATABENTO_API_KEY: null, PROJECTX_USERNAME: null })).toBe("# Live prices\nLIVE_TRADING=\n");
    expect(editEnv("", { DATA_FEED: "projectx" })).toBe("DATA_FEED=projectx\n");
    // A name written twice keeps one line
    expect(editEnv("DATA_FEED=sim\nDATA_FEED=sim\n", { DATA_FEED: "projectx" })).toBe("DATA_FEED=projectx\n");
  });

  it("refuses what could break the file or add another setting", () => {
    expect(cleanValue("  abc123  ")).toBe("abc123");
    for (const bad of ["", "two words", "a\nLIVE_TRADING=on", 'a"b', 7, "x".repeat(501)]) expect(typeof cleanValue(bad)).toBe("object");
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "envfile-"));
  const file = path.join(dir, ".env.local");
  afterEach(() => {
    delete process.env.SINKTRADES_ENV_FILE;
    delete process.env.DATABENTO_API_KEY;
  });

  it("writes the file for this user only and the running server at once", () => {
    process.env.SINKTRADES_ENV_FILE = file;
    writeEnv({ DATABENTO_API_KEY: "db-test" });
    expect(fs.readFileSync(file, "utf8")).toBe("DATABENTO_API_KEY=db-test\n");
    // Windows has no such modes: there the file is private by being in the person's own user folder
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(isSet("DATABENTO_API_KEY")).toBe(true);
    writeEnv({ DATABENTO_API_KEY: null });
    expect(isSet("DATABENTO_API_KEY")).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("\n");
  });
});
