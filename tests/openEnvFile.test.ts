import { describe, expect, it } from "vitest";
import { LIVE_HINT, openerFor, readyEnvText } from "@/server/settings/openFile";

describe("opening the settings file", () => {
  it("makes the file with the live trading line ready, commented out", () => {
    const made = readyEnvText(null);
    expect(made).toContain(LIVE_HINT);
    expect(made).not.toMatch(/^LIVE_TRADING=on/m);
    // Deleting the # leaves the setting alone on its line
    const on = made.replace(/^# LIVE_TRADING=on$/m, "LIVE_TRADING=on");
    expect(on).toMatch(/^LIVE_TRADING=on$/m);
  });

  it("adds the commented line only where live trading is not mentioned", () => {
    expect(readyEnvText("PROJECTX_USERNAME=me")).toBe(
      `PROJECTX_USERNAME=me\n${LIVE_HINT}\n`,
    );
    expect(readyEnvText("A=1\nLIVE_TRADING=on\n")).toBe(
      "A=1\nLIVE_TRADING=on\n",
    );
    expect(readyEnvText("# LIVE_TRADING=on\n")).toBe("# LIVE_TRADING=on\n");
  });

  it("opens it with each kind of computer's own program", () => {
    expect(openerFor("darwin", "file", "/a/.env.local")).toEqual([
      "open",
      ["-t", "/a/.env.local"],
    ]);
    expect(openerFor("darwin", "folder", "/a/.env.local")).toEqual([
      "open",
      ["-R", "/a/.env.local"],
    ]);
    expect(openerFor("linux", "folder", "/a/.env.local")).toEqual([
      "xdg-open",
      ["/a"],
    ]);
    expect(openerFor("win32", "folder", "C:\\a\\.env.local")).toEqual([
      "explorer.exe",
      ["/select,C:\\a\\.env.local"],
    ]);
  });
});
